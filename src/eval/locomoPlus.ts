

import { loadEnv } from "../env.js";
loadEnv();

import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { makeProvider } from "../providers/factory.js";
import { MemoryAgent } from "../engine/memoryAgent.js";
import { isConstraint } from "../types.js";
import { formatForContext } from "../engine/retriever.js";
import { answerCognitive } from "./answerer.js";
import { judgeConstraint } from "./cogJudge.js";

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
    hitOn: boolean;
    hitGate: boolean;
    jOffScore: number;
    jOnScore: number;
    jGateScore: number;
  };
  // Checkpointing: append each case result to a JSONL so a killed run RESUMES instead of losing
  // everything. Re-running the same command (same LP_PER_TYPE) skips already-done cases.
  const RESULTS_PATH =
    process.env.LP_RESULTS ?? join(process.cwd(), ".data", `locomoplus_results_pt${LP_PER_TYPE}.jsonl`);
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
      await withRetry(() => agent.remember(cue_dialogue, { caseId }));

      clockMs = BASE + parseTimeGapDays(time_gap) * 86400000;

      const [recOff, recOn, recGate] = await Promise.all([
        withRetry(() => agent.recall(trigger, { useConstraints: false, reinforce: false })),
        withRetry(() => agent.recall(trigger, { useConstraints: true, staleGate: false, reinforce: false })),
        withRetry(() => agent.recall(trigger, { useConstraints: true, staleGate: true, reinforce: false })),
      ]);

      const hitOn = recOn.selected.some((s) => isConstraint(s.memory));
      const hitGate = recGate.selected.some((s) => isConstraint(s.memory));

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
      
      const rec: CaseResult = { caseId, relation_type, hitOn, hitGate, jOffScore: jOff.score, jOnScore: jOn.score, jGateScore: jGate.score };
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

  const byType: Record<string, { n: number; off: number; on: number; gate: number; onHits: number; gateHits: number }> = {};
  for (const r of results) {
    if (!byType[r.relation_type]) byType[r.relation_type] = { n: 0, off: 0, on: 0, gate: 0, onHits: 0, gateHits: 0 };
    const entry = byType[r.relation_type]!;
    entry.n++;
    entry.off += r.jOffScore;
    entry.on += r.jOnScore;
    entry.gate += r.jGateScore;
    if (r.hitOn) entry.onHits++;
    if (r.hitGate) entry.gateHits++;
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
    "on-hit": `${((stats.onHits / stats.n) * 100).toFixed(1)}%`,
    "gate-hit": `${((stats.gateHits / stats.n) * 100).toFixed(1)}%`,
  }));
  console.table(tableData);

  const deltaOn = onScore - offScore;
  const deltaGate = gateScore - offScore;
  const stateGateVsOn = byType["state"] ? (byType["state"]!.gate - byType["state"]!.on) / byType["state"]!.n : 0;
  
  const summary = `OFF ${(offScore * 100).toFixed(1)}% | ACA ${(onScore*100).toFixed(1)}% (+${(deltaOn*100).toFixed(1)}) | ACA+gate ${(gateScore*100).toFixed(1)}% (+${(deltaGate*100).toFixed(1)}); state gate-vs-on: ${(stateGateVsOn * 100).toFixed(1)} pts`;
  console.log(`\nSummary: ${summary}`);
}

main().catch((e) => {
  console.error("Harness failed:", e);
  process.exit(1);
});
