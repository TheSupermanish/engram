/**
 * LongMemEval harness — uses the REAL QwenCloud provider (via makeProvider/loadEnv).
 *
 * For each instance:
 *   1. Fresh MemoryAgent; ingest every turn of every haystack session (write path).
 *   2. Recall against the question under a token budget (read path), timed.
 *   3. Generate an answer from the recalled memories (abstain if absent).
 *   4. LLM-judge the answer vs gold.
 *
 * Reports the three numbers that decide "best AND fastest":
 *   - accuracy overall + per question_type
 *   - recall latency p50 / p95
 *   - tokens injected per query (memory context size)
 *
 *   npm run eval                 # bundled sample
 *   LONGMEMEVAL_PATH=... npm run eval     # official longmemeval_s.json
 *   EVAL_LIMIT=20 npm run eval            # cap instances (cost control)
 */

import { loadEnv } from "../env.js";
loadEnv();

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeProvider } from "../providers/factory.js";
import { MemoryAgent } from "../engine/memoryAgent.js";
import { loadDataset } from "./loader.js";
import { isAbstention, type LongMemInstance, type QuestionType } from "./types.js";
import type { Memory } from "../types.js";
import { answer } from "./answerer.js";
import { judge } from "./judge.js";

/**
 * Disk cache of extracted memories, keyed by question_id. Ingesting a haystack costs ~50 LLM
 * calls; caching means ranking/retrieval experiments re-run for free (just recall+answer+judge).
 * Set MEMCACHE_DIR to relocate; delete the dir to force re-ingestion.
 */
const CACHE_DIR = process.env.MEMCACHE_DIR ?? join(process.cwd(), ".memcache");

/**
 * Ingestion mode — for the paper-faithful ABLATION (raw → +extraction → hybrid):
 *   raw     = episodic layer only (index turns verbatim; high recall, no LLM extraction)
 *   extract = semantic layer only (LLM-extracted consolidated facts, chunked not truncated)
 *   hybrid  = both layers (the full tiered memory the design doc prescribes)
 */
const INGEST_MODE = (process.env.INGEST_MODE ?? "raw") as "raw" | "extract" | "hybrid";
// Provider tag — embeddings differ in dim/space across providers, so caches must not mix.
const PROVIDER_TAG = process.env.MEMORY_PROVIDER ?? "qwen";

function cachePath(id: string): string {
  return join(CACHE_DIR, `${PROVIDER_TAG}__${id.replace(/[^\w.-]/g, "_")}__${INGEST_MODE}.json`);
}
function loadCachedMemories(id: string): Memory[] | null {
  const p = cachePath(id);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8")) as Memory[];
  } catch {
    return null;
  }
}
function saveCachedMemories(id: string, memories: Memory[]): void {
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(cachePath(id), JSON.stringify(memories));
}

/** Diagnose whether the gold answer survived EXTRACTION (is it anywhere in the store?). */
function goldInStore(memories: { text: string }[], gold: string): string {
  const g = gold.toLowerCase();
  if (memories.some((m) => m.text.toLowerCase().includes(g))) return "EXACT (extraction ok → retrieval miss)";
  const words = g.split(/\W+/).filter((w) => w.length > 4);
  const hits = words.filter((w) => memories.some((m) => m.text.toLowerCase().includes(w)));
  if (hits.length) return `PARTIAL keywords present: [${hits.join(", ")}] (likely retrieval/ranking miss)`;
  return "ABSENT (extraction dropped it — never stored)";
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx]!;
}

interface Row {
  type: QuestionType | "abstention";
  correct: boolean;
  recallMs: number;
  tokens: number;
}

/** Episodic layer: index every turn verbatim (embed-only). High recall, no extraction LLM.
 *  Per-session so each memory gets that session's date as its valid-from (bi-temporal). */
async function ingestRaw(agent: MemoryAgent, instance: LongMemInstance): Promise<number> {
  let stored = 0;
  for (let si = 0; si < instance.haystack_sessions.length; si++) {
    const turns = instance.haystack_sessions[si]!.map((t) => `${t.role}: ${t.content}`);
    if (!turns.length) continue;
    const r = await agent.rememberRaw(turns, {
      qid: instance.question_id,
      layer: "episodic",
      sessionDate: instance.haystack_dates?.[si],
    });
    stored += r.stored;
  }
  return stored;
}

/** Chars per extraction call — CHUNK long sessions instead of truncating (the bug that
 *  silently dropped answers). Kept under the extractor's internal input cap. */
const EXTRACT_CHUNK_CHARS = 5500;

/** Semantic layer: LLM-extract consolidated facts per session, chunking long sessions. */
async function ingestExtract(agent: MemoryAgent, instance: LongMemInstance): Promise<void> {
  for (let si = 0; si < instance.haystack_sessions.length; si++) {
    const session = instance.haystack_sessions[si]!;
    const text = session.map((t) => `${t.role}: ${t.content}`).join("\n").trim();
    if (!text) continue;
    for (let i = 0; i < text.length; i += EXTRACT_CHUNK_CHARS) {
      try {
        await agent.remember(text.slice(i, i + EXTRACT_CHUNK_CHARS), {
          qid: instance.question_id,
          layer: "semantic",
          sessionDate: instance.haystack_dates?.[si],
        });
      } catch {
        // skip a chunk that fails to ingest rather than abort
      }
    }
  }
}

async function ingest(agent: MemoryAgent, instance: LongMemInstance): Promise<number> {
  if (INGEST_MODE === "extract") {
    await ingestExtract(agent, instance);
    return agent.allMemories().length;
  }
  if (INGEST_MODE === "hybrid") {
    const n = await ingestRaw(agent, instance);
    await ingestExtract(agent, instance);
    return n;
  }
  return ingestRaw(agent, instance); // default: raw episodic
}

async function main() {
  const { provider, reranker, name } = makeProvider();
  if (name !== "qwen") {
    console.warn(`\n⚠ provider is "${name}", not qwen — set .env to benchmark on QwenCloud.\n`);
  }
  const { instances, source } = loadDataset();
  const limit = process.env.EVAL_LIMIT ? Number(process.env.EVAL_LIMIT) : instances.length;
  const subset = instances.slice(0, limit);

  console.log(`\n=== LongMemEval harness (provider: ${name}) ===`);
  console.log(`dataset: ${source} — running ${subset.length}/${instances.length} instances\n`);

  const rows: Row[] = [];

  let idx = 0;
  for (const instance of subset) {
    idx++;
    const agent = new MemoryAgent(provider, {
      retrieve: { tokenBudget: 1024, candidates: 50 },
      reranker,
    });
    const ti = Date.now();
    const cached = loadCachedMemories(instance.question_id);
    if (cached) {
      agent.import(cached);
      process.stdout.write(
        `[${idx}/${subset.length}] loaded ${cached.length} cached memories ... `
      );
    } else {
      const nTurns = await ingest(agent, instance);
      const mems = agent.allMemories();
      // Only cache a SUCCESSFUL ingestion — never persist an empty/failed one (it would be
      // silently reused and poison future runs).
      if (mems.length > 0) saveCachedMemories(instance.question_id, mems);
      process.stdout.write(
        `[${idx}/${subset.length}] indexed ${nTurns} turns (${Math.round((Date.now() - ti) / 1000)}s, ${mems.length} memories${mems.length ? ", cached" : ", NOT cached"}) ... `
      );
    }

    const t0 = Date.now();
    const recall = await agent.recall(instance.question);
    const recallMs = Date.now() - t0;

    const memoryContext = recall.selected.map((s) => `- ${s.memory.text}`).join("\n") || "(none)";
    const modelAnswer = await answer(provider, instance.question, memoryContext);

    const abs = isAbstention(instance);
    const verdict = await judge(provider, instance.question, instance.answer, modelAnswer, abs);

    rows.push({
      type: abs ? "abstention" : instance.question_type,
      correct: verdict.correct,
      recallMs,
      tokens: recall.tokensUsed,
    });

    console.log(
      `${verdict.correct ? "✓" : "✗"} [${abs ? "abstention" : instance.question_type}] ${instance.question_id}` +
        `  (route=${recall.kind}${recall.reranked ? "+rerank" : ""}` +
        `${recall.graphExpanded ? `+graph(${recall.graphExpanded})` : ""}, recall ${recallMs}ms, ${recall.tokensUsed} tok)`
    );
    if (!verdict.correct) {
      console.log(`    Q: ${instance.question}`);
      console.log(`    gold: ${instance.answer}`);
      console.log(`    got:  ${modelAnswer.replace(/\n/g, " ").slice(0, 160)}`);
      console.log(`    judge: ${verdict.reason}`);
      // DIAGNOSIS: is the answer lost at extraction (not stored) or retrieval (not recalled)?
      console.log(`    gold-in-store: ${goldInStore(agent.allMemories(), instance.answer)}`);
      console.log(`    top recalled:`);
      for (const s of recall.selected.slice(0, 3)) {
        console.log(`       • (${s.score.toFixed(2)}) ${s.memory.text.slice(0, 90)}`);
      }
    }
  }

  // --- aggregate ---
  const overall = rows.filter((r) => r.correct).length / rows.length;
  const byType = new Map<string, { n: number; correct: number }>();
  for (const r of rows) {
    const e = byType.get(r.type) ?? { n: 0, correct: 0 };
    e.n += 1;
    e.correct += r.correct ? 1 : 0;
    byType.set(r.type, e);
  }
  const latencies = rows.map((r) => r.recallMs).sort((a, b) => a - b);
  const tokens = rows.map((r) => r.tokens);
  const avgTokens = tokens.reduce((s, x) => s + x, 0) / tokens.length;

  console.log(`\n--- RESULTS ---`);
  console.log(`Accuracy (overall): ${(overall * 100).toFixed(1)}%  (${rows.length} questions)`);
  for (const [type, e] of byType) {
    console.log(`  ${type.padEnd(26)} ${((e.correct / e.n) * 100).toFixed(1)}%  (${e.correct}/${e.n})`);
  }
  console.log(`\nRecall latency: p50 ${percentile(latencies, 50)}ms  p95 ${percentile(latencies, 95)}ms`);
  console.log(`Tokens injected/query: avg ${avgTokens.toFixed(0)} (budget 1024)`);
  console.log();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
