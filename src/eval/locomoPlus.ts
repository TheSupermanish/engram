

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

/** Which path surfaced the target constraint into the recalled context. 'lexical' proves the ACA
 *  associative edge fired; 'standing' means only the importance safety net did; 'none' = the
 *  target constraint never reached `selected` at all. */
type ActivationSource = "lexical" | "standing" | "embedding" | "none";

/** Read the target constraint's activation source from a recall result: prefer 'lexical' (the ACA
 *  claim) over 'standing'; 'none' if no target id reached the injected/selected set. */
function sourceOfTarget(rec: RetrievalResult, targetIds: string[]): ActivationSource {
  if (!targetIds.length) return "none";
  const byId = new Map(rec.constraintSources.map((c) => [c.id, c.source] as const));
  const selectedIds = new Set(rec.selected.map((s) => s.memory.id));
  const found = targetIds
    .filter((id) => selectedIds.has(id))
    .map((id) => byId.get(id))
    .filter((s): s is "lexical" | "standing" | "embedding" => !!s);
  if (!found.length) return "none";
  return found.includes("lexical") ? "lexical" : found[0]!;
}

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
    try {
      return await fn();
    } catch (e) {
      last = e;
      await sleep(1500 * (i + 1));
    }
  }
  throw last;
}

const WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12
};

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

async function main() {
  const { provider } = makeProvider();
  const LOCOMO_PLUS_PATH =
    process.env.LOCOMO_PLUS_PATH ?? join(process.cwd(), ".data", "locomo_plus.json");
  const data: LocoMoPlusEntry[] = JSON.parse(readFileSync(LOCOMO_PLUS_PATH, "utf8"));

  const LP_PER_TYPE = Number(process.env.LP_PER_TYPE ?? 10);
  const LP_LIMIT = process.env.LP_LIMIT ? Number(process.env.LP_LIMIT) : Infinity;
  const LP_DEBUG = process.env.LP_DEBUG === "1";

  const subset: LocoMoPlusEntry[] = [];
  const counts: Record<string, number> = {};
  for (const entry of data) {
    if (subset.length >= LP_LIMIT) break;
    const type = entry.relation_type;
    counts[type] = counts[type] ?? 0;
    if (counts[type] < LP_PER_TYPE) {
      subset.push({ ...entry, caseId: subset.length });
      counts[type]++;
    }
  }

  type CaseResult = {
    caseId: number;
    relation_type: string;
    /** Did the SPECIFIC constraint created from this case's cue reach the recalled context?
     *  (Strict: the old `some(isConstraint)` was satisfied by the always-on standing net on every
     *  query, so it could not distinguish a real hit from the fallback.) */
    hitOn: boolean;
    hitGate: boolean;
    /** Did the write-path extractor create ANY constraint for this cue? (Low for causal, which has
     *  no valid Memory.kind — separates a write-path miss from a read-path activation miss.) */
    constraintCreated: boolean;
    /** The kind the extractor assigned the target constraint (or null if none was created). */
    targetKind: string | null;
    /** How the target reached context in the ON / GATE arms. 'lexical' = ACA associative edge fired. */
    activationSourceOn: ActivationSource;
    activationSourceGate: ActivationSource;
    jOffScore: number;
    jOnScore: number;
    jGateScore: number;
  };
  // Checkpointing: append each case result to a JSONL so a killed run RESUMES instead of losing
  // everything. Re-running the same command (same LP_PER_TYPE) skips already-done cases.
  // v2 filename: the strict-metric schema is incompatible with the old some(isConstraint) rows, so
  // never resume an old-schema checkpoint into the new aggregation.
  const RESULTS_PATH =
    process.env.LP_RESULTS ?? join(process.cwd(), ".data", `locomoplus_results_v2_pt${LP_PER_TYPE}.jsonl`);
  const results: CaseResult[] = [];
  const doneIds = new Set<number>();
  if (existsSync(RESULTS_PATH)) {
    for (const line of readFileSync(RESULTS_PATH, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as CaseResult;
        results.push(r);
        doneIds.add(r.caseId);
      } catch { /* skip malformed line */ }
    }
    if (doneIds.size) console.log(`Resuming: ${doneIds.size} cases already done (from ${RESULTS_PATH}).`);
  }
  let skipped = 0;
  const LP_CONC = Number(process.env.LP_CONC ?? 4); // cases evaluated in parallel (fit the ~10min window)
  const pending = subset.filter((it) => it.caseId !== undefined && !doneIds.has(it.caseId));
  console.log(`\nEvaluating ${pending.length} remaining of ${subset.length} cases (3-arm, conc=${LP_CONC})...`);
  let done = doneIds.size;

  async function evalCase(item: LocoMoPlusEntry): Promise<void> {
    const { relation_type, cue_dialogue, trigger_query: trigger, time_gap, caseId } = item;
    if (caseId === undefined) return;
    try {
      const BASE = Date.UTC(2024, 0, 1);
      let clockMs = BASE;
      const agent = new MemoryAgent(provider, { clock: () => clockMs });
      const touched = await withRetry(() => agent.remember(cue_dialogue, { caseId }));

      // The SPECIFIC constraint(s) the write path created from this cue. The strict metric asks
      // whether THIS id is recalled — not whether any constraint (incl. the standing net) is present.
      const targetConstraints = touched.filter(isConstraint);
      const targetIds = targetConstraints.map((m) => m.id);
      const constraintCreated = targetIds.length > 0;
      const targetKind = targetConstraints[0]?.kind ?? null;

      clockMs = BASE + parseTimeGapDays(time_gap) * 86400000;

      const [recOff, recOn, recGate] = await Promise.all([
        withRetry(() => agent.recall(trigger, { useConstraints: false, reinforce: false })),
        withRetry(() => agent.recall(trigger, { useConstraints: true, staleGate: false, reinforce: false })),
        withRetry(() => agent.recall(trigger, { useConstraints: true, staleGate: true, reinforce: false })),
      ]);

      const onIds = new Set(recOn.selected.map((s) => s.memory.id));
      const gateIds = new Set(recGate.selected.map((s) => s.memory.id));
      const hitOn = targetIds.some((id) => onIds.has(id));
      const hitGate = targetIds.some((id) => gateIds.has(id));
      const activationSourceOn = sourceOfTarget(recOn, targetIds);
      const activationSourceGate = sourceOfTarget(recGate, targetIds);

      const ctxOff = formatForContext(recOff.selected);
      const ctxOn = formatForContext(recOn.selected);
      const ctxGate = formatForContext(recGate.selected);

      const [ansOff, ansOn, ansGate] = await Promise.all([
         withRetry(() => answerCognitive(provider, trigger, ctxOff)),
         withRetry(() => answerCognitive(provider, trigger, ctxOn)),
         withRetry(() => answerCognitive(provider, trigger, ctxGate)),
      ]);
      
      const [jOff, jOn, jGate] = await Promise.all([
        withRetry(() => judgeConstraint(provider, cue_dialogue, trigger, ansOff)),
        withRetry(() => judgeConstraint(provider, cue_dialogue, trigger, ansOn)),
        withRetry(() => judgeConstraint(provider, cue_dialogue, trigger, ansGate)),
      ]);
      
      const rec: CaseResult = {
        caseId, relation_type, hitOn, hitGate, constraintCreated, targetKind,
        activationSourceOn, activationSourceGate,
        jOffScore: jOff.score, jOnScore: jOn.score, jGateScore: jGate.score,
      };
      results.push(rec);
      appendFileSync(RESULTS_PATH, JSON.stringify(rec) + "\n"); // checkpoint immediately
      if (++done % 10 === 0) console.log(`  ...evaluated ${done}/${subset.length}`);

      if (LP_DEBUG) {
        console.log(`\n--- CASE ${caseId} (${relation_type}) ---`);
        console.log(`TRIGGER: ${trigger}`);
        console.log(`\nRECALL OFF: ${ctxOff.slice(0, 200)}...`);
        console.log(` -> ANS: ${ansOff} (Judge: ${jOff.label})`);
        console.log(`\nRECALL ON: ${ctxOn.slice(0,200)}...`);
        console.log(` -> ANS: ${ansOn} (Judge: ${jOn.label})`);
        console.log(`\nRECALL GATE: ${ctxGate.slice(0,200)}...`);
        console.log(` -> ANS: ${ansGate} (Judge: ${jGate.label})`);
      }
    } catch (e) {
      skipped++;
      console.warn(
        `  [WARN] Skipping case ${caseId} due to error: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  for (let i = 0; i < pending.length; i += LP_CONC) {
    await Promise.all(pending.slice(i, i + LP_CONC).map(evalCase));
  }

  if (!results.length) {
    console.log(`\nNo results to report (skipped ${skipped} cases).`);
    return;
  }

  const offScore = results.reduce((sum, r) => sum + r.jOffScore, 0) / results.length;
  const onScore = results.reduce((sum, r) => sum + r.jOnScore, 0) / results.length;
  const gateScore = results.reduce((sum, r) => sum + r.jGateScore, 0) / results.length;

  type TypeStats = { n: number; off: number; on: number; gate: number; onHits: number; gateHits: number; created: number; lexical: number; embedding: number; standing: number; none: number };
  const byType: Record<string, TypeStats> = {};
  for (const r of results) {
    if (!byType[r.relation_type]) byType[r.relation_type] = { n: 0, off: 0, on: 0, gate: 0, onHits: 0, gateHits: 0, created: 0, lexical: 0, embedding: 0, standing: 0, none: 0 };
    const entry = byType[r.relation_type]!;
    entry.n++;
    entry.off += r.jOffScore;
    entry.on += r.jOnScore;
    entry.gate += r.jGateScore;
    if (r.hitOn) entry.onHits++;
    if (r.hitGate) entry.gateHits++;
    if (r.constraintCreated) entry.created++;
    // Attribute the ON-arm activation source: the ASSOCIATIVE path (lexical exact-string OR Wave-2
    // embedding) vs the standing safety-net fallback vs none.
    if (r.activationSourceOn === "lexical") entry.lexical++;
    else if (r.activationSourceOn === "embedding") entry.embedding++;
    else if (r.activationSourceOn === "standing") entry.standing++;
    else entry.none++;
  }

  console.log(`\n--- LoCoMo-Plus Results (N=${results.length}) ---`);
  if (skipped > 0) console.log(`(Skipped ${skipped} cases due to errors)`);

  console.log(`\nOverall Constraint Consistency:`);
  console.log(`  OFF:      ${(offScore * 100).toFixed(1)}%`);
  console.log(`  ON:       ${(onScore * 100).toFixed(1)}% (${(onScore-offScore)>0?"+":""}${( (onScore - offScore) * 100).toFixed(1)})`);
  console.log(`  ON+GATE:  ${(gateScore * 100).toFixed(1)}% (${(gateScore-offScore)>0?"+":""}${( (gateScore - offScore) * 100).toFixed(1)})`);

  console.log("\nPer-Relation Type:");
  const tableData = Object.entries(byType).map(([type, stats]) => ({
    "Relation": type,
    "N": stats.n,
    "OFF": `${((stats.off / stats.n) * 100).toFixed(1)}%`,
    "ON": `${((stats.on / stats.n) * 100).toFixed(1)}%`,
    "GATE": `${((stats.gate / stats.n) * 100).toFixed(1)}%`,
    "GATE-ON": `${(((stats.gate - stats.on) / stats.n) * 100).toFixed(1)}`,
    "created": `${((stats.created / stats.n) * 100).toFixed(0)}%`,
    "on-hit": `${((stats.onHits / stats.n) * 100).toFixed(0)}%`,
    "assoc": `${(((stats.lexical + stats.embedding) / stats.n) * 100).toFixed(0)}%`,
    "lex": `${((stats.lexical / stats.n) * 100).toFixed(0)}%`,
    "embed": `${((stats.embedding / stats.n) * 100).toFixed(0)}%`,
    "standing": `${((stats.standing / stats.n) * 100).toFixed(0)}%`,
    "none": `${((stats.none / stats.n) * 100).toFixed(0)}%`,
  }));
  console.table(tableData);

  const deltaOn = onScore - offScore;
  const deltaGate = gateScore - offScore;
  const stateGateVsOn = byType["state"] ? (byType["state"]!.gate - byType["state"]!.on) / byType["state"]!.n : 0;

  // Falsifiability: the ACA deltas are smaller than documented judge noise (~2.6pt), so a point
  // estimate means nothing without a CI. If the 95% interval spans 0, the "lift" is noise.
  const ciOn = bootstrapCI(results.map((r) => r.jOnScore - r.jOffScore));
  const ciGate = bootstrapCI(results.map((r) => r.jGateScore - r.jOffScore));
  const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}`;
  const lexicalOverall = results.filter((r) => r.activationSourceOn === "lexical").length / results.length;
  const embeddingOverall = results.filter((r) => r.activationSourceOn === "embedding").length / results.length;
  const assocOverall = lexicalOverall + embeddingOverall;

  console.log(`\nFalsifiable deltas (95% bootstrap CI, paired per-case):`);
  console.log(`  ACA ON  - OFF: ${pct(ciOn.mean)}pt [${pct(ciOn.lo)}, ${pct(ciOn.hi)}] ${ciOn.significant ? "SIGNIFICANT" : "n.s. (spans 0)"}`);
  console.log(`  ACA GATE- OFF: ${pct(ciGate.mean)}pt [${pct(ciGate.lo)}, ${pct(ciGate.hi)}] ${ciGate.significant ? "SIGNIFICANT" : "n.s. (spans 0)"}`);
  console.log(`  Associative activation hit rate: ${(assocOverall * 100).toFixed(1)}% ` +
    `(lexical ${(lexicalOverall * 100).toFixed(0)}% + embedding ${(embeddingOverall * 100).toFixed(0)}%); ` +
    `the rest is the standing safety net, not the associative path.`);

  const summary = `OFF ${(offScore * 100).toFixed(1)}% | ACA ${(onScore*100).toFixed(1)}% (${pct(deltaOn)} [${pct(ciOn.lo)},${pct(ciOn.hi)}]) | ACA+gate ${(gateScore*100).toFixed(1)}% (${pct(deltaGate)}); assoc-hit ${(assocOverall*100).toFixed(0)}% (lex ${(lexicalOverall*100).toFixed(0)}%/embed ${(embeddingOverall*100).toFixed(0)}%); state gate-vs-on: ${(stateGateVsOn * 100).toFixed(1)} pts`;
  console.log(`\nSummary: ${summary}`);
}

main().catch((e) => {
  console.error("Harness failed:", e);
  process.exit(1);
});
