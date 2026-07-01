/**
 * Mem0 on LOCOMO — faithful reproduction of the Mem0 paper's benchmark (arXiv:2504.19413 §3).
 * LOCOMO: 10 multi-session conversations, ~199 QA each. We ingest each conversation ONCE through
 * Mem0's two-phase pipeline, then answer its questions and LLM-judge. Category 5 (adversarial) is
 * EXCLUDED exactly as the paper does (no ground truth). Primary metric = LLM-as-Judge (the paper's
 * headline ~66.9%). Session date-times are prepended to turns for temporal grounding.
 *
 *   LOCOMO_LIMIT=1 LOCOMO_QA_LIMIT=40 npx tsx src/eval/locomoHarness.ts
 */

import { loadEnv } from "../env.js";
loadEnv();

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeProvider } from "../providers/factory.js";
import { Mem0 } from "../mem0/mem0.js";
import { answer } from "./answerer.js";
import { judge } from "./judge.js";

const CAT: Record<number, string> = { 1: "multi-hop", 2: "temporal", 3: "open-domain", 4: "single-hop", 5: "adversarial" };

interface LocomoTurn { speaker: string; text: string; dia_id?: string }
interface LocomoQA { question: string; answer: string | number; category: number; evidence?: string[] }
interface LocomoSample { sample_id: string; conversation: Record<string, unknown>; qa: LocomoQA[] }

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/** Ordered [sessionKey, dateStr, turns[]] for a LOCOMO conversation. */
function sessions(conv: Record<string, unknown>): { date: string; turns: LocomoTurn[] }[] {
  const keys = Object.keys(conv)
    .filter((k) => /^session_\d+$/.test(k) && Array.isArray(conv[k]))
    .sort((a, b) => Number(a.split("_")[1]) - Number(b.split("_")[1]));
  return keys.map((k) => ({ date: String(conv[`${k}_date_time`] ?? ""), turns: conv[k] as LocomoTurn[] }));
}

async function main() {
  const { provider, name } = makeProvider();
  const path = process.env.LOCOMO_PATH ?? join(process.cwd(), ".data", "locomo10.json");
  const data = JSON.parse(readFileSync(path, "utf8")) as LocomoSample[];
  const sampleLimit = Number(process.env.LOCOMO_LIMIT ?? data.length);
  const qaLimit = process.env.LOCOMO_QA_LIMIT ? Number(process.env.LOCOMO_QA_LIMIT) : Infinity;
  const k = Number(process.env.MEM0_TOPK ?? 10);

  console.log(`\n=== Mem0 on LOCOMO (provider: ${name}) — reproducing the paper's benchmark ===`);
  console.log(`samples: ${sampleLimit}/${data.length}, top-k=${k}, category 5 (adversarial) excluded\n`);

  const rows: { cat: number; correct: boolean; ms: number }[] = [];

  for (let si = 0; si < Math.min(sampleLimit, data.length); si++) {
    const sample = data[si]!;
    const mem = new Mem0(provider, { recentWindow: 10, topSimilar: 10 });
    const sess = sessions(sample.conversation);
    const t0 = Date.now();
    let turns = 0;
    for (const s of sess) {
      for (const turn of s.turns) {
        try {
          await mem.addMessage(turn.speaker, s.date ? `[${s.date}] ${turn.text}` : turn.text);
          turns++;
        } catch { /* skip */ }
      }
    }
    console.log(`[sample ${si + 1}/${sampleLimit}] ${sample.sample_id}: ingested ${turns} turns → ${mem.size()} memories (${Math.round((Date.now() - t0) / 1000)}s)`);

    const qas = sample.qa.filter((q) => q.category !== 5).slice(0, qaLimit);
    let done = 0;
    for (const qa of qas) {
      const tq = Date.now();
      const hits = await mem.search(qa.question, k);
      const ms = Date.now() - tq;
      const ctx = hits.map((m) => `- ${m.text}`).join("\n") || "(none)";
      const modelAnswer = await answer(provider, qa.question, ctx);
      const verdict = await judge(provider, qa.question, String(qa.answer), modelAnswer, false);
      rows.push({ cat: qa.category, correct: verdict.correct, ms });
      done++;
      if (done % 10 === 0) process.stdout.write(`  ..${done}/${qas.length} QA\n`);
    }
    const sAcc = rows.filter((r) => r.correct).length / rows.length;
    console.log(`  sample done: running J-accuracy ${(sAcc * 100).toFixed(1)}% over ${rows.length} QA`);
  }

  const overall = rows.filter((r) => r.correct).length / rows.length;
  const byCat = new Map<number, { n: number; c: number }>();
  for (const r of rows) {
    const e = byCat.get(r.cat) ?? { n: 0, c: 0 };
    e.n++; e.c += r.correct ? 1 : 0; byCat.set(r.cat, e);
  }
  const lat = rows.map((r) => r.ms).sort((a, b) => a - b);

  console.log(`\n--- Mem0 on LOCOMO — RESULTS (LLM-as-Judge) ---`);
  console.log(`Overall J-accuracy: ${(overall * 100).toFixed(1)}%  (${rows.length} QA)   [paper Mem0 ≈ 66.9%]`);
  for (const [cat, e] of [...byCat.entries()].sort((a, b) => a[0] - b[0]))
    console.log(`  ${String(CAT[cat] ?? cat).padEnd(12)} ${((e.c / e.n) * 100).toFixed(1)}%  (${e.c}/${e.n})`);
  console.log(`Search latency: p50 ${pct(lat, 50)}ms  p95 ${pct(lat, 95)}ms\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
