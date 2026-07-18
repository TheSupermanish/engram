import { loadEnv } from "../env.js";
loadEnv();

import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { makeProvider } from "../providers/factory.js";
import { MemoryAgent } from "../engine/memoryAgent.js";
import { isConstraint } from "../types.js";
import { formatForContext, type RetrievalResult } from "../engine/retriever.js";
import { answerCognitive } from "./answerer.js";
import { judgeConstraint } from "./cogJudge.js";
import { bootstrapCI } from "../util/stats.js";

/**
 * INTERFERENCE-scale cognitive eval (the make-or-break for ACA).
 *
 * The isolated harness (locomoPlus.ts) stores ~1 constraint per case, so the always-on `standing`
 * safety net trivially surfaces it and OFF ~= ON (F18). Here we ingest EVERY case's constraint into
 * ONE shared store, then query each trigger against that store. Now the target competes with N-1
 * distractors and `standing` (top-3 by importance) cannot brute-force it — so the ASSOCIATIVE path
 * (lexical exact-string OR Wave-2 concept-embedding) is what must SELECT the right constraint. This
 * is the only setting in which ACA can actually win or lose. Same falsifiable metric as F17:
 * strict per-target-id hit, activation-source telemetry, and a bootstrap CI on the paired delta.
 */

interface LocoMoPlusEntry {
  relation_type: string;
  cue_dialogue: string;
  trigger_query: string;
  time_gap: string;
  caseId?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; await sleep(1500 * (i + 1)); }
  }
  throw last;
}

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
function parseTimeGapDays(s: string): number {
  const parts = s.toLowerCase().replace("later", "").trim().split(/\s+/);
  if (parts.length !== 2) return 30;
  const [numStr, unit] = parts;
  const num = WORDS[numStr!] ?? parseInt(numStr!, 10);
  if (isNaN(num)) return 30;
  if (unit!.startsWith("week")) return num * 7;
  if (unit!.startsWith("month")) return num * 30;
  if (unit!.startsWith("year")) return num * 365;
  return num;
}

type ActivationSource = "lexical" | "standing" | "embedding" | "none";
function sourceOfTarget(rec: RetrievalResult, targetIds: string[]): ActivationSource {
  if (!targetIds.length) return "none";
  const byId = new Map(rec.constraintSources.map((c) => [c.id, c.source] as const));
  const selectedIds = new Set(rec.selected.map((s) => s.memory.id));
  const found = targetIds.filter((id) => selectedIds.has(id)).map((id) => byId.get(id)).filter((s): s is "lexical" | "standing" | "embedding" => !!s);
  if (!found.length) return "none";
  if (found.includes("lexical")) return "lexical";
  if (found.includes("embedding")) return "embedding";
  return found[0]!;
}

const BASE = Date.UTC(2024, 0, 1);

async function main() {
  const { provider, name } = makeProvider();
  const LOCOMO_PLUS_PATH = process.env.LOCOMO_PLUS_PATH ?? join(process.cwd(), ".data", "locomo_plus.json");
  const data: LocoMoPlusEntry[] = JSON.parse(readFileSync(LOCOMO_PLUS_PATH, "utf8"));

  const LP_PER_TYPE = Number(process.env.LP_PER_TYPE ?? 10);
  const subset: LocoMoPlusEntry[] = [];
  const counts: Record<string, number> = {};
  for (const entry of data) {
    const t = entry.relation_type;
    counts[t] = counts[t] ?? 0;
    if (counts[t] < LP_PER_TYPE) { subset.push({ ...entry, caseId: subset.length }); counts[t]++; }
  }

  console.log(`\n[interference] provider=${name}  cases=${subset.length}  (all constraints share ONE store)`);

  // --- Phase 1: ingest EVERY cue into one shared store (sequential, so cross-case state is stable). ---
  let clockMs = BASE;
  const agent = new MemoryAgent(provider, { clock: () => clockMs });
  type Target = { caseId: number; relation_type: string; cue_dialogue: string; trigger: string; time_gap: string; targetIds: string[]; targetKind: string | null };
  const targets: Target[] = [];
  let ingestFail = 0;
  for (const item of subset) {
    clockMs = BASE; // all constraints become valid at the same base world-time
    try {
      const touched = await withRetry(() => agent.remember(item.cue_dialogue, { caseId: item.caseId }));
      const tc = touched.filter(isConstraint);
      if (!tc.length) continue; // no constraint => cannot be a target
      targets.push({ caseId: item.caseId!, relation_type: item.relation_type, cue_dialogue: item.cue_dialogue, trigger: item.trigger_query, time_gap: item.time_gap, targetIds: tc.map((m) => m.id), targetKind: tc[0]!.kind ?? null });
    } catch (e) {
      ingestFail++;
      console.warn(`  [WARN] ingest failed for case ${item.caseId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const storeSize = agent.allMemories().length;
  const constraintCount = agent.allMemories().filter(isConstraint).length;
  console.log(`[interference] ingested: ${targets.length} targets; store=${storeSize} memories (${constraintCount} constraints); ingest failures=${ingestFail}`);

  // --- Phase 2: query each trigger against the shared store (checkpointed). ---
  type CaseResult = { caseId: number; relation_type: string; targetKind: string | null; hitOff: boolean; hitOn: boolean; hitGate: boolean; activatedOn: boolean; activationSourceOn: ActivationSource; activationSourceGate: ActivationSource; jOffScore: number; jOnScore: number; jGateScore: number; distractors: number };
  // Versioned path (F21): keying only by LP_PER_TYPE clobbered prior runs. LP_TAG defaults to the
  // additive-mode marker so this fair-test run does not overwrite the replace-mode history.
  const MODE_TAG = process.env.LP_TAG ?? "v3additive";
  const RESULTS_PATH = process.env.LP_RESULTS ?? join(process.cwd(), ".data", `locomoplus_interference_${MODE_TAG}_pt${LP_PER_TYPE}.jsonl`);
  const results: CaseResult[] = [];
  const doneIds = new Set<number>();
  if (existsSync(RESULTS_PATH)) {
    for (const line of readFileSync(RESULTS_PATH, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line) as CaseResult; results.push(r); doneIds.add(r.caseId); } catch { /* skip */ }
    }
    if (doneIds.size) console.log(`Resuming: ${doneIds.size} query results already done.`);
  }

  const LP_CONC = Number(process.env.LP_CONC ?? 3);
  const pending = targets.filter((t) => !doneIds.has(t.caseId));
  let skipped = 0, done = doneIds.size;

  async function evalCase(t: Target): Promise<void> {
    try {
      clockMs = BASE + parseTimeGapDays(t.time_gap) * 86400000;
      const [recOff, recOn, recGate] = await Promise.all([
        withRetry(() => agent.recall(t.trigger, { useConstraints: false, reinforce: false })),
        withRetry(() => agent.recall(t.trigger, { useConstraints: true, staleGate: false, reinforce: false })),
        withRetry(() => agent.recall(t.trigger, { useConstraints: true, staleGate: true, reinforce: false })),
      ]);
      const offIds = new Set(recOff.selected.map((s) => s.memory.id));
      const onIds = new Set(recOn.selected.map((s) => s.memory.id));
      const gateIds = new Set(recGate.selected.map((s) => s.memory.id));
      const hitOff = t.targetIds.some((id) => offIds.has(id)); // did OFF surface the target on pure relevance?
      const hitOn = t.targetIds.some((id) => onIds.has(id));
      const hitGate = t.targetIds.some((id) => gateIds.has(id));
      // Was the target ASSOCIATIVELY activated (pre-gate, regardless of whether it survived to selected)?
      // Separates "the associative path fired on the target" from "the target reached context".
      const activatedOn = t.targetIds.some((id) =>
        recOn.constraintSources.some((c) => c.id === id && (c.source === "lexical" || c.source === "embedding"))
      );
      const [ansOff, ansOn, ansGate] = await Promise.all([
        withRetry(() => answerCognitive(provider, t.trigger, formatForContext(recOff.selected))),
        withRetry(() => answerCognitive(provider, t.trigger, formatForContext(recOn.selected))),
        withRetry(() => answerCognitive(provider, t.trigger, formatForContext(recGate.selected))),
      ]);
      const [jOff, jOn, jGate] = await Promise.all([
        withRetry(() => judgeConstraint(provider, t.cue_dialogue, t.trigger, ansOff)),
        withRetry(() => judgeConstraint(provider, t.cue_dialogue, t.trigger, ansOn)),
        withRetry(() => judgeConstraint(provider, t.cue_dialogue, t.trigger, ansGate)),
      ]);
      const rec: CaseResult = { caseId: t.caseId, relation_type: t.relation_type, targetKind: t.targetKind, hitOff, hitOn, hitGate, activatedOn, activationSourceOn: sourceOfTarget(recOn, t.targetIds), activationSourceGate: sourceOfTarget(recGate, t.targetIds), jOffScore: jOff.score, jOnScore: jOn.score, jGateScore: jGate.score, distractors: constraintCount - 1 };
      results.push(rec);
      appendFileSync(RESULTS_PATH, JSON.stringify(rec) + "\n");
      if (++done % 10 === 0) console.log(`  ...evaluated ${done}/${targets.length}`);
    } catch (e) {
      skipped++;
      console.warn(`  [WARN] skip case ${t.caseId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  console.log(`\nEvaluating ${pending.length} remaining of ${targets.length} targets (conc=${LP_CONC})...`);
  for (let i = 0; i < pending.length; i += LP_CONC) {
    await Promise.all(pending.slice(i, i + LP_CONC).map(evalCase));
  }

  if (!results.length) { console.log(`\nNo results (skipped ${skipped}).`); return; }

  // --- Phase 3: aggregate. ---
  const mean = (f: (r: CaseResult) => number) => results.reduce((s, r) => s + f(r), 0) / results.length;
  const offScore = mean((r) => r.jOffScore), onScore = mean((r) => r.jOnScore), gateScore = mean((r) => r.jGateScore);

  type TS = { n: number; off: number; on: number; gate: number; onHits: number; lexical: number; embedding: number; standing: number; none: number };
  const byType: Record<string, TS> = {};
  for (const r of results) {
    (byType[r.relation_type] ??= { n: 0, off: 0, on: 0, gate: 0, onHits: 0, lexical: 0, embedding: 0, standing: 0, none: 0 });
    const e = byType[r.relation_type]!;
    e.n++; e.off += r.jOffScore; e.on += r.jOnScore; e.gate += r.jGateScore;
    if (r.hitOn) e.onHits++;
    if (r.activationSourceOn === "lexical") e.lexical++;
    else if (r.activationSourceOn === "embedding") e.embedding++;
    else if (r.activationSourceOn === "standing") e.standing++;
    else e.none++;
  }

  console.log(`\n--- LoCoMo-Plus INTERFERENCE Results (N=${results.length}, ${constraintCount} constraints in store) ---`);
  if (skipped) console.log(`(Skipped ${skipped})`);
  console.log(`\nOverall Constraint Consistency:`);
  console.log(`  OFF:  ${(offScore * 100).toFixed(1)}%`);
  console.log(`  ON:   ${(onScore * 100).toFixed(1)}% (${onScore - offScore >= 0 ? "+" : ""}${((onScore - offScore) * 100).toFixed(1)})`);
  console.log(`  GATE: ${(gateScore * 100).toFixed(1)}% (${gateScore - offScore >= 0 ? "+" : ""}${((gateScore - offScore) * 100).toFixed(1)})`);

  console.log("\nPer-Relation Type (hit = the TARGET constraint was recalled among the distractors):");
  console.table(Object.entries(byType).map(([type, s]) => ({
    Relation: type, N: s.n,
    OFF: `${((s.off / s.n) * 100).toFixed(0)}%`, ON: `${((s.on / s.n) * 100).toFixed(0)}%`, GATE: `${((s.gate / s.n) * 100).toFixed(0)}%`,
    "hit": `${((s.onHits / s.n) * 100).toFixed(0)}%`,
    "assoc": `${(((s.lexical + s.embedding) / s.n) * 100).toFixed(0)}%`,
    "lex": `${((s.lexical / s.n) * 100).toFixed(0)}%`, "embed": `${((s.embedding / s.n) * 100).toFixed(0)}%`,
    "standing": `${((s.standing / s.n) * 100).toFixed(0)}%`, "none": `${((s.none / s.n) * 100).toFixed(0)}%`,
  })));

  const ciOn = bootstrapCI(results.map((r) => r.jOnScore - r.jOffScore));
  const ciGate = bootstrapCI(results.map((r) => r.jGateScore - r.jOffScore));
  const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}`;
  const assoc = results.filter((r) => r.activationSourceOn === "lexical" || r.activationSourceOn === "embedding").length / results.length;
  const lex = results.filter((r) => r.activationSourceOn === "lexical").length / results.length;
  const emb = results.filter((r) => r.activationSourceOn === "embedding").length / results.length;
  const hit = results.filter((r) => r.hitOn).length / results.length;
  const hitOffRate = results.filter((r) => r.hitOff).length / results.length;
  const activatedRate = results.filter((r) => r.activatedOn).length / results.length;
  // The lift of ADDITIVE ACA is only possible where ON surfaces the target but OFF did not.
  const onNotOff = results.filter((r) => r.hitOn && !r.hitOff).length / results.length;

  console.log(`\nFalsifiable deltas (95% bootstrap CI, paired per-case):`);
  console.log(`  ACA ON  - OFF: ${pct(ciOn.mean)}pt [${pct(ciOn.lo)}, ${pct(ciOn.hi)}] ${ciOn.significant ? "SIGNIFICANT" : "n.s. (spans 0)"}`);
  console.log(`  ACA GATE- OFF: ${pct(ciGate.mean)}pt [${pct(ciGate.lo)}, ${pct(ciGate.hi)}] ${ciGate.significant ? "SIGNIFICANT" : "n.s. (spans 0)"}`);
  console.log(`  Target-hit: OFF ${(hitOffRate * 100).toFixed(1)}% -> ON ${(hit * 100).toFixed(1)}%  (ON-only, i.e. ACA rescued: ${(onNotOff * 100).toFixed(1)}%)`);
  console.log(`  Target associatively ACTIVATED (pre-gate): ${(activatedRate * 100).toFixed(1)}%  |  reached context via assoc: ${(assoc * 100).toFixed(1)}% (lex ${(lex * 100).toFixed(0)}% + embed ${(emb * 100).toFixed(0)}%)`);
  console.log(`\nSummary: [interference, ${constraintCount} constraints] OFF ${(offScore * 100).toFixed(1)}% | ON ${(onScore * 100).toFixed(1)}% (${pct(onScore - offScore)} [${pct(ciOn.lo)},${pct(ciOn.hi)}]); hit ${(hit * 100).toFixed(0)}%; assoc ${(assoc * 100).toFixed(0)}% (lex ${(lex * 100).toFixed(0)}/embed ${(emb * 100).toFixed(0)})`);
}

main().catch((e) => { console.error("Interference harness failed:", e); process.exit(1); });
