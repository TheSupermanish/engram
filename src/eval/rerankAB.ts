/**
 * CLEAN single-variable reranker A/B on LOCOMO (banks / refutes the F15 factual win properly).
 *
 * F15's "+5.3 = reranker" was RETRACTED (F21) because that delta swapped FOUR things at once
 * (chat + embed + judge + rerank). This harness isolates the reranker as the ONLY variable:
 *   - SAME provider (chat + embed + judge), SAME cached index, SAME candidates/graph/temporal.
 *   - The ONLY difference between the two arms is whether the cross-encoder reranker is passed.
 *   - Every QA is run through BOTH arms in the same process (paired), so the LLM-judge is identical
 *     and run-to-run judge drift cancels in the paired delta.
 *   - rec.reranked is ASSERTED per arm (OFF must be false, ON must be true) — the reranker silently
 *     degrades to cosine on error (retriever.ts:159), so an un-asserted ON run can secretly BE the
 *     OFF run. We fail loud if the ON arm did not actually rerank.
 *   - bootstrap 95% CI on the paired per-QA delta (stats.ts) — if it spans 0 the win is noise.
 *   - Checkpointed to JSONL (resumable; F11/F19 lessons: never lose a long run, never clobber).
 *
 *   MEMORY_PROVIDER=hybrid GEMINI_PROJECT=gemini-cli-manish-mac-mini \
 *     LOCOMO_LIMIT=10 npx tsx src/eval/rerankAB.ts
 */

import { loadEnv } from "../env.js";
loadEnv();

import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { makeProvider } from "../providers/factory.js";
import { MemoryAgent } from "../engine/memoryAgent.js";
import { DEFAULT_WEIGHTS } from "../types.js";
import { answer } from "./answerer.js";
import { judge } from "./judge.js";
import { bootstrapCI } from "../util/stats.js";

const CAT: Record<number, string> = { 1: "multi-hop", 2: "temporal", 3: "open-domain", 4: "single-hop", 5: "adversarial" };
interface Turn { speaker: string; text: string }
interface QA { question: string; answer: string | number; category: number }
interface Sample { sample_id: string; conversation: Record<string, unknown>; qa: QA[] }
interface PairRow { sample_id: string; qi: number; cat: number; off: boolean; on: boolean }

function pct(s: number[], p: number) { return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : 0; }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
function ctxOf(rec: { selected: { memory: { text: string; validFrom?: number | null } }[] }): string {
  return [...rec.selected]
    .sort((a, b) => (a.memory.validFrom ?? 0) - (b.memory.validFrom ?? 0))
    .map((m) => `- ${m.memory.text}`)
    .join("\n") || "(none)";
}

async function main() {
  const { provider, reranker, name } = makeProvider();
  if (!reranker) throw new Error("No reranker in this provider stack — the A/B is meaningless. Use MEMORY_PROVIDER=hybrid or qwen.");

  const data = JSON.parse(readFileSync(process.env.LOCOMO_PATH ?? join(process.cwd(), ".data", "locomo10.json"), "utf8")) as Sample[];
  const N = Math.min(Number(process.env.LOCOMO_LIMIT ?? data.length), data.length);
  const qaLimit = process.env.LOCOMO_QA_LIMIT ? Number(process.env.LOCOMO_QA_LIMIT) : Infinity;

  const CAND = Number(process.env.CANDIDATES ?? 20);
  const TOKB = Number(process.env.TOKEN_BUDGET ?? 2000);
  const TEMP_W = Number(process.env.TEMP_W ?? 0); // F15 ran temporal OFF; keep the same single variable
  const weights = { ...DEFAULT_WEIGHTS, temporal: TEMP_W };

  const cacheDir = join(process.cwd(), ".data", "engramcache"); mkdirSync(cacheDir, { recursive: true });
  const tag = "engram_" + name.replace(/[^\w.-]/g, "_");
  const rerankId = process.env.RERANKER === "gemini" ? "gemini-rerank" : (process.env.QWEN_RERANK_MODEL ?? "qwen3-rerank");
  const outDir = join(process.cwd(), ".data", "rerankAB"); mkdirSync(outDir, { recursive: true });
  // Output path is versioned by every knob that changes the numbers, so runs never clobber (F19).
  const runKey = `${tag}__c${CAND}_t${TOKB}_tw${TEMP_W}__${rerankId}__n${N}`;
  const outFile = join(outDir, `${runKey}.jsonl`);

  console.log(`\n=== CLEAN reranker A/B on LOCOMO (provider: ${name}) ===`);
  console.log(`samples: ${N}/${data.length}, cat 5 excluded · candidates=${CAND} tokenBudget=${TOKB} temporalW=${TEMP_W}`);
  console.log(`single variable: reranker OFF (cosine+BM25) vs ON (${rerankId}) — everything else identical`);
  console.log(`checkpoint → ${outFile}\n`);

  // Resume: load any rows already scored so a re-run continues instead of re-billing them.
  const done = new Map<string, PairRow>();
  if (existsSync(outFile)) {
    for (const line of readFileSync(outFile, "utf8").split("\n").filter(Boolean)) {
      try { const r = JSON.parse(line) as PairRow; done.set(`${r.sample_id}#${r.qi}`, r); } catch { /* skip bad line */ }
    }
    console.log(`resuming: ${done.size} QA already scored\n`);
  }

  const rows: PairRow[] = [...done.values()];
  let skipped = 0;
  let onRerankViolations = 0; // ON arm had candidates but did NOT rerank (silent cosine degrade)
  let offRerankViolations = 0; // OFF arm somehow reranked
  const lat: number[] = [];

  for (let si = 0; si < N; si++) {
    const s = data[si]!;
    const cacheFile = join(cacheDir, `${s.sample_id}__${tag}.json`);
    if (!existsSync(cacheFile)) {
      console.warn(`[${si + 1}] ${s.sample_id}: NO cached index for stack "${tag}" — skipping this conversation.`);
      console.warn(`      (available: ${readdirSync(cacheDir).filter((f) => f.startsWith(s.sample_id)).join(", ") || "none"})`);
      continue;
    }
    const snapshot = JSON.parse(readFileSync(cacheFile, "utf8"));
    // Two agents from the SAME index; the ONLY difference is the reranker.
    const agentOff = new MemoryAgent(provider, { retrieve: { candidates: CAND, tokenBudget: TOKB }, weights });
    const agentOn = new MemoryAgent(provider, { retrieve: { candidates: CAND, tokenBudget: TOKB }, reranker, weights });
    agentOff.import(snapshot);
    agentOn.import(snapshot);
    console.log(`[${si + 1}] ${s.sample_id}: loaded ${agentOn.stats().active} memories`);

    const qas = s.qa.filter((q) => q.category !== 5).slice(0, qaLimit);
    for (let qi = 0; qi < qas.length; qi++) {
      const key = `${s.sample_id}#${qi}`;
      if (done.has(key)) continue;
      const qa = qas[qi]!;
      const tq = Date.now();
      try {
        // reinforce:false — reads must not mutate memory strength (would desync the two arms).
        const recOff = await withRetry(() => agentOff.recall(qa.question, { reinforce: false }));
        const recOn = await withRetry(() => agentOn.recall(qa.question, { reinforce: false }));

        // Integrity: the ONLY thing that should differ is rerank. Assert it actually did.
        if (recOff.reranked) offRerankViolations++;
        if (!recOn.reranked && (recOn.selected.length > 0 || recOn.ranked.length > 0)) onRerankViolations++;

        const ansOff = await withRetry(() => answer(provider, qa.question, ctxOf(recOff)));
        const ansOn = await withRetry(() => answer(provider, qa.question, ctxOf(recOn)));
        const jOff = await withRetry(() => judge(provider, qa.question, String(qa.answer), ansOff, false));
        const jOn = await withRetry(() => judge(provider, qa.question, String(qa.answer), ansOn, false));

        const row: PairRow = { sample_id: s.sample_id, qi, cat: qa.category, off: jOff.correct, on: jOn.correct };
        rows.push(row);
        appendFileSync(outFile, JSON.stringify(row) + "\n"); // checkpoint immediately
        lat.push(Date.now() - tq);
        if (process.env.LOCOMO_DEBUG) {
          console.log(`  ${jOff.correct ? "✓" : "✗"}off ${jOn.correct ? "✓" : "✗"}on [${CAT[qa.category]}] ${qa.question.slice(0, 70)}`);
        }
      } catch (e) {
        skipped++;
        console.log(`  [${si + 1}] SKIP (transient): ${String((e as Error)?.message ?? e).slice(0, 90)}`);
      }
    }
    const offc = rows.filter((r) => r.off).length, onc = rows.filter((r) => r.on).length;
    console.log(`  [${si + 1}] running: OFF ${offc}/${rows.length}  ON ${onc}/${rows.length}${skipped ? ` (${skipped} skipped)` : ""}`);
  }

  if (rows.length === 0) { console.log("\nNo QA scored — nothing to report."); return; }

  // ---- Results ----
  const offCorrect = rows.filter((r) => r.off).length;
  const onCorrect = rows.filter((r) => r.on).length;
  const offPct = (offCorrect / rows.length) * 100;
  const onPct = (onCorrect / rows.length) * 100;
  const deltas = rows.map((r) => (r.on ? 1 : 0) - (r.off ? 1 : 0)); // paired per-QA delta
  const ci = bootstrapCI(deltas.map((d) => d * 100)); // in percentage points

  const byCat = new Map<number, { n: number; off: number; on: number }>();
  for (const r of rows) {
    const e = byCat.get(r.cat) ?? { n: 0, off: 0, on: 0 };
    e.n++; e.off += r.off ? 1 : 0; e.on += r.on ? 1 : 0; byCat.set(r.cat, e);
  }

  console.log(`\n--- CLEAN reranker A/B — RESULTS (LLM-as-Judge, ${name}) ---`);
  console.log(`N = ${rows.length} QA (paired)${skipped ? `, ${skipped} skipped` : ""}`);
  console.log(`OFF (cosine):    ${offPct.toFixed(1)}%  (${offCorrect}/${rows.length})`);
  console.log(`ON  (reranker):  ${onPct.toFixed(1)}%  (${onCorrect}/${rows.length})`);
  console.log(`ON − OFF = ${(onPct - offPct >= 0 ? "+" : "")}${(onPct - offPct).toFixed(1)}pt   95% CI [${ci.lo.toFixed(1)}, ${ci.hi.toFixed(1)}]   ${ci.significant ? "SIGNIFICANT ✅" : "n.s. (spans 0)"}`);
  console.log(`\nby category:`);
  for (const [c, e] of [...byCat].sort((a, b) => a[0] - b[0])) {
    console.log(`  ${String(CAT[c] ?? c).padEnd(12)} OFF ${((e.off / e.n) * 100).toFixed(1)}%  ON ${((e.on / e.n) * 100).toFixed(1)}%  (n=${e.n})`);
  }
  console.log(`\nrerank integrity: ON-arm-did-not-rerank violations = ${onRerankViolations}, OFF-arm-reranked violations = ${offRerankViolations}`);
  if (onRerankViolations > 0) console.log(`  ⚠️  the ON arm silently fell back to cosine on ${onRerankViolations} QA — the reranker was NOT fully exercised. Treat the number as contaminated.`);
  if (lat.length) console.log(`per-QA (both arms) latency: p50 ${pct([...lat].sort((a, b) => a - b), 50)}ms`);

  const runs = join(process.cwd(), "RUNS.md");
  if (existsSync(runs)) {
    appendFileSync(runs, `| ${new Date().toISOString()} | ${runKey}_RERANK-OFF | LOCOMO | ${N} conv / ${rows.length} QA | ${offPct.toFixed(1)}% | ~66.9% | - |\n`);
    appendFileSync(runs, `| ${new Date().toISOString()} | ${runKey}_RERANK-ON | LOCOMO | ${N} conv / ${rows.length} QA | ${onPct.toFixed(1)}% | ~66.9% | - |\n`);
    console.log(`\nlogged both arms → RUNS.md`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
