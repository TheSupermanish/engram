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

import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { makeProvider } from "../providers/factory.js";
import { Mem0, type Mem0Memory } from "../mem0/mem0.js";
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

  type Row = { cat: number; correct: boolean; ms: number };
  const conc = Number(process.env.LOCOMO_CONCURRENCY ?? 1); // conversations are independent → safe to parallelize

  const cacheDir = join(process.cwd(), ".data", "mem0cache");
  mkdirSync(cacheDir, { recursive: true });
  const provTag = name.replace(/[^\w.-]/g, "_"); // cache keyed by provider (= embedding space)

  async function runSample(si: number): Promise<Row[]> {
    const sample = data[si]!;
    const mem = new Mem0(provider, { recentWindow: 10, topSimilar: 10 });
    const cacheFile = join(cacheDir, `${sample.sample_id}__${provTag}.json`);

    // Ingest by MESSAGE PAIRS (the paper's unit), RESUMABLE: checkpoint every N pairs so an
    // external kill never wastes progress — a re-run resumes from where it stopped.
    const flat = sessions(sample.conversation).flatMap((s) => s.turns.map((t) => ({ date: s.date, ...t })));
    const totalPairs = Math.ceil(flat.length / 2);
    const CHECKPOINT = 15;
    let start = 0;
    if (existsSync(cacheFile)) {
      const c = JSON.parse(readFileSync(cacheFile, "utf8")) as { ingestedPairs: number; memories: Mem0Memory[] };
      mem.import(c.memories ?? []);
      start = c.ingestedPairs ?? 0;
      console.log(`[sample ${si + 1}] ${sample.sample_id}: resumed ${mem.size()} memories, ${start}/${totalPairs} pairs done`);
    }
    if (start < totalPairs) {
      const t0 = Date.now();
      const save = (p: number) => writeFileSync(cacheFile, JSON.stringify({ ingestedPairs: p, memories: mem.export() }));
      for (let pi = start; pi < totalPairs; pi++) {
        const a = flat[pi * 2]!, b = flat[pi * 2 + 1];
        const content = `[${a.date}] ${a.speaker}: ${a.text}` + (b ? `\n${b.speaker}: ${b.text}` : "");
        try { await mem.addMessage("conversation", content); } catch { /* skip */ }
        if ((pi + 1) % CHECKPOINT === 0) {
          save(pi + 1);
          console.log(`  [sample ${si + 1}] ingest ${pi + 1}/${totalPairs} pairs · ${mem.size()} memories`);
        }
      }
      save(totalPairs);
      console.log(`[sample ${si + 1}] ${sample.sample_id}: ingested ${totalPairs} pairs → ${mem.size()} memories (${Math.round((Date.now() - t0) / 1000)}s, checkpointed)`);
    }
    const qas = sample.qa.filter((q) => q.category !== 5).slice(0, qaLimit);
    const out: Row[] = [];
    for (const qa of qas) {
      const tq = Date.now();
      const hits = await mem.search(qa.question, k);
      const ms = Date.now() - tq;
      const ctx = hits.map((m) => `- ${m.text}`).join("\n") || "(none)";
      const modelAnswer = await answer(provider, qa.question, ctx);
      const verdict = await judge(provider, qa.question, String(qa.answer), modelAnswer, false);
      out.push({ cat: qa.category, correct: verdict.correct, ms });
      if (process.env.LOCOMO_DEBUG) {
        console.log(`\n${verdict.correct ? "✓" : "✗"} [${CAT[qa.category]}] ${qa.question}`);
        console.log(`   gold: ${qa.answer}`);
        console.log(`   answer: ${modelAnswer.replace(/\n/g, " ").slice(0, 120)}`);
        console.log(`   retrieved top-3:`);
        for (const h of hits.slice(0, 3)) console.log(`     • ${h.text.slice(0, 100)}`);
      }
    }
    console.log(`  [sample ${si + 1}] done: ${out.filter((r) => r.correct).length}/${out.length} correct`);
    return out;
  }

  const N = Math.min(sampleLimit, data.length);
  const rows: Row[] = [];
  for (let start = 0; start < N; start += conc) {
    const batch = [];
    for (let si = start; si < Math.min(start + conc, N); si++) batch.push(runSample(si));
    for (const r of await Promise.all(batch)) rows.push(...r);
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

  // --- persistent logging (per-run JSON in .data/logs + a committed RUNS.md summary) ---
  const stamp = Date.now();
  const result = {
    ts: new Date(stamp).toISOString(),
    provider: name,
    dataset: "LOCOMO",
    samples: N,
    qa: rows.length,
    overallJ: +(overall * 100).toFixed(1),
    byCategory: Object.fromEntries([...byCat].map(([c, e]) => [String(CAT[c] ?? c), +((e.c / e.n) * 100).toFixed(1)])),
    p50ms: pct(lat, 50),
    p95ms: pct(lat, 95),
    paperRef: 66.9,
  };
  const logDir = join(process.cwd(), ".data", "logs");
  mkdirSync(logDir, { recursive: true });
  writeFileSync(join(logDir, `locomo-${stamp}.json`), JSON.stringify(result, null, 2));
  const runs = join(process.cwd(), "RUNS.md");
  if (!existsSync(runs))
    writeFileSync(runs, "# Run Log\n\nEvery real benchmark run, appended automatically.\n\n| when (UTC) | provider | dataset | scope | overall (LLM-judge) | vs paper | recall p50 |\n|---|---|---|---|---|---|---|\n");
  appendFileSync(runs, `| ${result.ts} | ${name} | LOCOMO | ${N} conv / ${rows.length} QA | ${result.overallJ}% | ~66.9% | ${result.p50ms}ms |\n`);
  console.log(`logged → .data/logs/locomo-${stamp}.json + RUNS.md`);
}

main().catch((e) => { console.error(e); process.exit(1); });
