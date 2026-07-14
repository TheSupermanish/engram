
import { loadEnv } from "../env.js";
loadEnv();

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeProvider } from "../providers/factory.js";
import { MemoryAgent } from "../engine/memoryAgent.js";
import { isConstraint } from "../types.js";
import { formatForContext } from "../engine/retriever.js";
import { answerCognitive } from "./answerer.js";
import { judgeConstraint } from "./cogJudge.js";
import type { Memory } from "../types.js";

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

  const results: {
    relation_type: string;
    hitOn: boolean;
    jOnScore: number;
    jOffScore: number;
  }[] = [];
  let skipped = 0;
  console.log(`\nEvaluating ${subset.length} cases (ISOLATED store: one cue per case, no interference)...`);
  let done = 0;
  for (const item of subset) {
    const { relation_type, cue_dialogue, trigger_query: trigger, caseId } = item;
    if (caseId === undefined) continue;

    try {
      // Fresh, isolated store per case: only THIS cue is remembered. So ON = the single relevant
      // constraint injected+applied, OFF = no memory. Isolates the answer-side value of the
      // constraint (does injecting+applying it make the reply consistent?) from retrieval selectivity.
      const agent = new MemoryAgent(provider);
      await withRetry(() => agent.remember(cue_dialogue, { caseId }));

      const recOn = await withRetry(() =>
        agent.recall(trigger, { useConstraints: true, reinforce: false })
      );
      const recOff = await withRetry(() =>
        agent.recall(trigger, { useConstraints: false, reinforce: false })
      );

      const hitOn = recOn.selected.some((s) => isConstraint(s.memory));

      const ctxOn = formatForContext(recOn.selected);
      const ctxOff = formatForContext(recOff.selected);

      const ansOn = await withRetry(() => answerCognitive(provider, trigger, ctxOn));
      const ansOff = await withRetry(() => answerCognitive(provider, trigger, ctxOff));

      const jOn = await withRetry(() => judgeConstraint(provider, cue_dialogue, trigger, ansOn));
      const jOff = await withRetry(() => judgeConstraint(provider, cue_dialogue, trigger, ansOff));

      results.push({ relation_type, hitOn, jOnScore: jOn.score, jOffScore: jOff.score });
      if (++done % 10 === 0) console.log(`  ...evaluated ${done}/${subset.length}`);

      if (LP_DEBUG) {
        console.log(`
--- CASE ${caseId} (${relation_type}) ---`);
        console.log(`TRIGGER: ${trigger}`);
        console.log(`CTX ON (first 200): ${ctxOn.slice(0, 200)}...`);
        console.log(`ANS ON: ${ansOn} (Judge: ${jOn.label})`);
        console.log(`ANS OFF: ${ansOff} (Judge: ${jOff.label})`);
      }
    } catch (e) {
      skipped++;
      console.warn(
        `  [WARN] Skipping case ${caseId} due to error: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  if (!results.length) {
    console.log(`
No results to report (skipped ${skipped} cases).`);
    return;
  }

  const onScore = results.reduce((sum, r) => sum + r.jOnScore, 0) / results.length;
  const offScore = results.reduce((sum, r) => sum + r.jOffScore, 0) / results.length;
  const delta = onScore - offScore;

  const byType: Record<string, { n: number; on: number; off: number; hits: number }> = {};
  for (const r of results) {
    if (!byType[r.relation_type]) byType[r.relation_type] = { n: 0, on: 0, off: 0, hits: 0 };
    const entry = byType[r.relation_type]!;
    entry.n++;
    entry.on += r.jOnScore;
    entry.off += r.jOffScore;
    if (r.hitOn) entry.hits++;
  }

  const totalHits = results.filter((r) => r.hitOn).length;
  const totalHitRate = totalHits / results.length;

  console.log(`
--- LoCoMo-Plus Results (N=${results.length}) ---`);
  if (skipped > 0) console.log(`(Skipped ${skipped} cases due to errors)`);

  console.log(`
Overall Constraint Consistency:`);
  console.log(`  ACA-ON:  ${(onScore * 100).toFixed(1)}%`);
  console.log(`  ACA-OFF: ${(offScore * 100).toFixed(1)}%`);
  console.log(`  Delta:   ${(delta * 100).toFixed(1)} pts`);

  console.log("\nPer-Relation Type:");
  const tableData = Object.entries(byType).map(([type, stats]) => ({
    "Relation Type": type,
    "N": stats.n,
    "On Score": `${((stats.on / stats.n) * 100).toFixed(1)}%`,
    "Off Score": `${((stats.off / stats.n) * 100).toFixed(1)}%`,
    "Delta": `${(((stats.on - stats.off) / stats.n) * 100).toFixed(1)} pts`,
    "Retrieval Hit Rate": `${((stats.hits / stats.n) * 100).toFixed(1)}%`,
  }));
  console.table(tableData);

  const summary = `ACA lift: +${(delta * 100).toFixed(1)} pts consistency (on ${(onScore * 100).toFixed(
    1
  )}% vs off ${(offScore * 100).toFixed(1)}%), retrieval-hit ${(totalHitRate * 100).toFixed(1)}%`;
  console.log(`
Summary: ${summary}`);
}

main().catch((e) => {
  console.error("Harness failed:", e);
  process.exit(1);
});
