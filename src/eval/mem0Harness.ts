/**
 * Mem0 on LongMemEval — the REAL run (faithful replication + real Qwen models).
 * Ingests each haystack turn through Mem0's two-phase pipeline, retrieves for the question,
 * answers, and LLM-judges. Reports accuracy (overall + per type), recall latency, memory count.
 *
 *   LONGMEMEVAL_PATH=/path/longmemeval_s.json EVAL_LIMIT=2 NODE_OPTIONS=--max-old-space-size=4096 \
 *     npx tsx src/eval/mem0Harness.ts
 */

import { loadEnv } from "../env.js";
loadEnv();

import { makeProvider } from "../providers/factory.js";
import { Mem0 } from "../mem0/mem0.js";
import { loadDataset } from "./loader.js";
import { isAbstention, type LongMemInstance, type QuestionType } from "./types.js";
import { answer } from "./answerer.js";
import { judge } from "./judge.js";

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

async function main() {
  const { provider, name } = makeProvider();
  const { instances, source } = loadDataset();
  const limit = process.env.EVAL_LIMIT ? Number(process.env.EVAL_LIMIT) : instances.length;
  const subset = instances.slice(0, limit);
  const k = Number(process.env.MEM0_TOPK ?? 10);

  console.log(`\n=== Mem0 replication on LongMemEval (provider: ${name}) ===`);
  console.log(`dataset: ${source} — ${subset.length}/${instances.length} instances, top-k=${k}\n`);

  const rows: { type: QuestionType | "abstention"; correct: boolean; recallMs: number; mems: number }[] = [];

  let idx = 0;
  for (const inst of subset) {
    idx++;
    const mem = new Mem0(provider, { recentWindow: 10, topSimilar: 10 });
    const ti = Date.now();
    let turns = 0;
    for (const session of inst.haystack_sessions) {
      for (const t of session) {
        try {
          await mem.addMessage(t.role, t.content);
          turns++;
        } catch {
          /* skip a failed turn */
        }
      }
    }
    process.stdout.write(
      `[${idx}/${subset.length}] ingested ${turns} turns → ${mem.size()} memories (${Math.round((Date.now() - ti) / 1000)}s) ... `
    );

    const t0 = Date.now();
    const hits = await mem.search(inst.question, k);
    const recallMs = Date.now() - t0;
    const ctx = hits.map((m) => `- ${m.text}`).join("\n") || "(none)";
    const modelAnswer = await answer(provider, inst.question, ctx);
    const abs = isAbstention(inst);
    const verdict = await judge(provider, inst.question, inst.answer, modelAnswer, abs);

    rows.push({ type: abs ? "abstention" : inst.question_type, correct: verdict.correct, recallMs, mems: mem.size() });
    console.log(`${verdict.correct ? "✓" : "✗"} [${abs ? "abstention" : inst.question_type}] ${inst.question_id} (recall ${recallMs}ms)`);
    if (!verdict.correct) {
      console.log(`    Q: ${inst.question}`);
      console.log(`    gold: ${inst.answer}`);
      console.log(`    got:  ${modelAnswer.replace(/\n/g, " ").slice(0, 150)}`);
    }
  }

  const overall = rows.filter((r) => r.correct).length / rows.length;
  const byType = new Map<string, { n: number; c: number }>();
  for (const r of rows) {
    const e = byType.get(r.type) ?? { n: 0, c: 0 };
    e.n++; e.c += r.correct ? 1 : 0; byType.set(r.type, e);
  }
  const lat = rows.map((r) => r.recallMs).sort((a, b) => a - b);
  console.log(`\n--- Mem0 RESULTS ---`);
  console.log(`Accuracy (overall): ${(overall * 100).toFixed(1)}%  (${rows.length} questions)`);
  for (const [t, e] of byType) console.log(`  ${t.padEnd(26)} ${((e.c / e.n) * 100).toFixed(1)}%  (${e.c}/${e.n})`);
  console.log(`Recall latency: p50 ${pct(lat, 50)}ms  p95 ${pct(lat, 95)}ms`);
  console.log(`Avg memories/instance: ${Math.round(rows.reduce((s, r) => s + r.mems, 0) / rows.length)}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
