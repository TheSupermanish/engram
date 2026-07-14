/**
 * ENGRAM on LOCOMO — our engine on the SAME benchmark as the Mem0/A-MEM baselines.
 * Uses the episodic raw layer (embed-only, NO per-turn LLM extraction) → ingest is seconds, not
 * the ~600-800 LLM calls Mem0 needs. Retrieval = BM25 multi-signal + vector (+ rerank/graph when
 * available) over verbatim turns, so the answerable specifics are actually present.
 *
 *   MEMORY_PROVIDER=hybrid LOCOMO_LIMIT=1 npx tsx src/eval/locomoEngram.ts
 */

import { loadEnv } from "../env.js";
loadEnv();

import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { makeProvider } from "../providers/factory.js";
import { MemoryAgent } from "../engine/memoryAgent.js";
import { DEFAULT_WEIGHTS } from "../types.js";
import { answer } from "./answerer.js";
import { judge } from "./judge.js";

const CAT: Record<number, string> = { 1: "multi-hop", 2: "temporal", 3: "open-domain", 4: "single-hop", 5: "adversarial" };
interface Turn { speaker: string; text: string }
interface QA { question: string; answer: string | number; category: number }
interface Sample { sample_id: string; conversation: Record<string, unknown>; qa: QA[] }

function pct(s: number[], p: number) { return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : 0; }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Retry a flaky async op (transient DashScope/Vertex 400/429/5xx) with linear backoff. */
async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; await sleep(1500 * (i + 1)); }
  }
  throw last;
}
function sessions(conv: Record<string, unknown>) {
  return Object.keys(conv).filter((k) => /^session_\d+$/.test(k) && Array.isArray(conv[k]))
    .sort((a, b) => Number(a.split("_")[1]) - Number(b.split("_")[1]))
    .map((k) => ({ date: String(conv[`${k}_date_time`] ?? ""), turns: conv[k] as Turn[] }));
}

async function main() {
  const { provider, reranker, name } = makeProvider();
  const data = JSON.parse(readFileSync(process.env.LOCOMO_PATH ?? join(process.cwd(), ".data", "locomo10.json"), "utf8")) as Sample[];
  const N = Math.min(Number(process.env.LOCOMO_LIMIT ?? data.length), data.length);
  const qaLimit = process.env.LOCOMO_QA_LIMIT ? Number(process.env.LOCOMO_QA_LIMIT) : Infinity;
  const cacheDir = join(process.cwd(), ".data", "engramcache"); mkdirSync(cacheDir, { recursive: true });
  const tag = "engram_" + name.replace(/[^\w.-]/g, "_"); // cache tag — index is retrieval-config-independent
  // retrieval-config knobs for the ablation (do NOT affect the cached raw index)
  const CAND = Number(process.env.CANDIDATES ?? 20);
  const TOKB = Number(process.env.TOKEN_BUDGET ?? 2000);
  const FORCE_GRAPH = process.env.FORCE_GRAPH === "1";
  // Temporal soft-rank weight (scorer.temporalFit). Env-gated so baseline (TEMP_W=0) and variant
  // can be A/B'd on the same provider/conversation to clear the LLM-judge noise floor.
  const TEMP_W = Number(process.env.TEMP_W ?? DEFAULT_WEIGHTS.temporal);
  const weights = { ...DEFAULT_WEIGHTS, temporal: TEMP_W };
  const cfgTag = `${tag}__c${CAND}_t${TOKB}${FORCE_GRAPH ? "_g" : ""}_tw${TEMP_W}`;
  console.log(`\n=== ENGRAM on LOCOMO (provider: ${name}) ===\nsamples: ${N}/${data.length}, cat 5 excluded · candidates=${CAND} tokenBudget=${TOKB} forceGraph=${FORCE_GRAPH} temporalW=${TEMP_W}\n`);

  const rows: { cat: number; correct: boolean; ms: number }[] = [];
  let skipped = 0;
  for (let si = 0; si < N; si++) {
    const s = data[si]!;
    const agent = new MemoryAgent(provider, { retrieve: { candidates: CAND, tokenBudget: TOKB }, reranker, weights });
    const cacheFile = join(cacheDir, `${s.sample_id}__${tag}.json`);
    const t0 = Date.now();
    if (existsSync(cacheFile)) {
      agent.import(JSON.parse(readFileSync(cacheFile, "utf8")));
      console.log(`[${si + 1}] ${s.sample_id}: loaded ${agent.stats().active} memories`);
    } else {
      let attempted = 0;
      let stored = 0;
      let dropped = 0;
      for (const sess of sessions(s.conversation)) {
        const turns = sess.turns.map((t) => `[${sess.date}] ${t.speaker}: ${t.text}`);
        attempted += turns.filter((t) => t.trim().length > 0).length;
        // withRetry wraps the whole batched ingest; rememberRaw ALSO retries per-batch and
        // reports any turns it still had to drop, so a transient blip can't silently shrink
        // the index and get baked into the cache below.
        const r = await withRetry(() => agent.rememberRaw(turns, { sessionDate: sess.date }));
        stored += r.stored;
        dropped += r.dropped;
      }
      // Coverage gate: only trust (and cache) a FULL ingest. A short index depresses accuracy
      // non-reproducibly, so refuse to cache it — the next run re-ingests instead of inheriting a hole.
      if (dropped > 0 || stored < attempted) {
        console.warn(`[${si + 1}] ${s.sample_id}: INGEST SHORTFALL — stored ${stored}/${attempted} (dropped ${dropped}). NOT caching; re-run to complete.`);
      } else {
        writeFileSync(cacheFile, JSON.stringify(agent.allMemories()));
      }
      console.log(`[${si + 1}] ${s.sample_id}: indexed ${agent.stats().active}/${attempted} raw memories (${Math.round((Date.now() - t0) / 1000)}s)`);
    }
    const qas = s.qa.filter((q) => q.category !== 5).slice(0, qaLimit);
    for (const qa of qas) {
      const tq = Date.now();
      try {
        // Each external call retried on a transient blip; a QA that still fails is SKIPPED
        // (not counted) rather than aborting the whole 10-conversation run.
        const rec = await withRetry(() => agent.recall(qa.question, { forceGraph: FORCE_GRAPH }));
        const ms = Date.now() - tq;
        // Time-CoT (DyG-RAG): present evidence in world-time order so the model can reason about
        // sequence ("what happened before/after / most recently") instead of a scrambled bag.
        const ctx =
          [...rec.selected]
            .sort((a, b) => (a.memory.validFrom ?? 0) - (b.memory.validFrom ?? 0))
            .map((m) => `- ${m.memory.text}`)
            .join("\n") || "(none)";
        const modelAnswer = await withRetry(() => answer(provider, qa.question, ctx));
        const verdict = await withRetry(() => judge(provider, qa.question, String(qa.answer), modelAnswer, false));
        rows.push({ cat: qa.category, correct: verdict.correct, ms });
        if (process.env.LOCOMO_DEBUG) {
          console.log(`${verdict.correct ? "✓" : "✗"} [${CAT[qa.category]}] ${qa.question} | gold: ${qa.answer}`);
          console.log(`   ans: ${modelAnswer.replace(/\n/g, " ").slice(0, 100)}`);
        }
      } catch (e) {
        skipped++;
        console.log(`  [${si + 1}] SKIP (transient): ${String((e as Error)?.message ?? e).slice(0, 80)}`);
      }
    }
    console.log(`  [${si + 1}] ${rows.filter((r) => r.correct).length}/${rows.length} correct so far${skipped ? ` (${skipped} skipped)` : ""}`);
  }

  if (rows.length === 0) {
    console.log("\nNo QA scored (all skipped or none matched) — not logging a row to RUNS.md.");
    return;
  }
  const overall = rows.filter((r) => r.correct).length / rows.length;
  const byCat = new Map<number, { n: number; c: number }>();
  for (const r of rows) { const e = byCat.get(r.cat) ?? { n: 0, c: 0 }; e.n++; e.c += r.correct ? 1 : 0; byCat.set(r.cat, e); }
  const lat = rows.map((r) => r.ms).sort((a, b) => a - b);
  console.log(`\n--- ENGRAM on LOCOMO — RESULTS (LLM-as-Judge) ---`);
  console.log(`Overall J-accuracy: ${(overall * 100).toFixed(1)}%  (${rows.length} QA${skipped ? `, ${skipped} skipped on transient errors` : ""})   [Mem0 paper ≈ 66.9%]`);
  for (const [c, e] of [...byCat].sort((a, b) => a[0] - b[0])) console.log(`  ${String(CAT[c] ?? c).padEnd(12)} ${((e.c / e.n) * 100).toFixed(1)}%  (${e.c}/${e.n})`);
  console.log(`Recall latency: p50 ${pct(lat, 50)}ms  p95 ${pct(lat, 95)}ms`);

  const runs = join(process.cwd(), "RUNS.md");
  if (existsSync(runs)) appendFileSync(runs, `| ${new Date().toISOString()} | ${cfgTag} | LOCOMO | ${N} conv / ${rows.length} QA | ${(overall * 100).toFixed(1)}% | ~66.9% | ${pct(lat, 50)}ms |\n`);
  console.log(`\nlogged → RUNS.md`);
}

main().catch((e) => { console.error(e); process.exit(1); });
