/**
 * Retriever (design doc §4.3) — the hot path, token-budgeted.
 *
 * Flow:
 *   1. Vector candidate generation (over-fetch `candidates`).
 *   2. Relevance: cross-encoder rerank (qwen3-rerank) when `useRerank`, else cosine→[0,1].
 *   3. Re-rank with the full memory score (relevance + recency + importance + frequency).
 *   4. Extractive packing into a hard TOKEN BUDGET.
 *
 * v2 adds the selective graph layer behind this same interface.
 */

import type { EmbeddingProvider } from "../providers/provider.js";
import type { Memory, ScoredMemory, ScoringWeights } from "../types.js";
import { cosine, type VectorStore } from "../store/vectorStore.js";
import type { Reranker } from "./reranker.js";
import type { MemoryGraph } from "./graph.js";
import { bm25ScoreMap } from "./bm25.js";
import { filterTemporal } from "./temporal.js";
import { scoreMemory } from "./scorer.js";

export interface RetrieveOptions {
  /** Hard cap on tokens of memory text injected into context. */
  tokenBudget: number;
  /** How many vector candidates to over-fetch before re-ranking. */
  candidates: number;
  /** Use the cross-encoder reranker for relevance (set by the router). */
  useRerank: boolean;
  /** Expand the candidate set via graph neighbours before ranking (set by the router). */
  useGraph: boolean;
  /** World-time anchor set by the router (routeQuery → resolveQueryTime): a ms timestamp for
   *  point-in-time questions, or "latest" for knowledge-update/now questions. Point-in-time is
   *  applied as a SOFT rank term (scorer.temporalFit), never a hard filter, so evidence is never
   *  hidden; only "latest" hard-drops tombstoned (superseded) facts. Undefined → no temporal effect. */
  tQuery?: number | "latest";
  weights: ScoringWeights;
}

/** How many top vector hits to seed graph expansion from. */
const GRAPH_SEED_COUNT = 5;
/** Cap on graph-expanded memories added to the candidate pool. */
const GRAPH_EXPAND_LIMIT = 20;

/** Cheap, model-agnostic token estimate (~4 chars/token). Swap for a real tokenizer later. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface RetrievalResult {
  selected: ScoredMemory[];
  /** Everything that was ranked, for eval/inspection. */
  ranked: ScoredMemory[];
  tokensUsed: number;
  reranked: boolean;
  /** How many memories the graph layer added beyond the vector candidates. */
  graphExpanded: number;
}

export async function retrieve(
  embedder: EmbeddingProvider,
  store: VectorStore,
  query: string,
  now: number,
  opts: RetrieveOptions,
  reranker?: Reranker,
  graph?: MemoryGraph
): Promise<RetrievalResult> {
  const [queryVec] = await embedder.embed([query]);
  if (!queryVec) {
    return { selected: [], ranked: [], tokensUsed: 0, reranked: false, graphExpanded: 0 };
  }

  let candidates = store.search(queryVec, opts.candidates);

  // Multi-signal retrieval (Mem0-style): add BM25 keyword candidates. Vector search alone
  // ranks content-free filler ("Thank you") near real facts and can miss exact-term matches;
  // BM25 recovers literal term overlap (e.g. "degree" → the "Business Administration" turn).
  const allMems = store.all();
  const bm25 = bm25ScoreMap(allMems.map((m) => ({ id: m.id, text: m.text })), query);
  let bm25Max = 0;
  for (const v of bm25.values()) if (v > bm25Max) bm25Max = v;
  if (bm25.size) {
    const have = new Set(candidates.map((c) => c.memory.id));
    const topBm = [...bm25.entries()].sort((a, b) => b[1] - a[1]).slice(0, opts.candidates);
    for (const [id] of topBm) {
      if (have.has(id)) continue;
      const m = store.get(id);
      if (!m) continue;
      candidates.push({ memory: m, similarity: cosine(queryVec, m.embedding) });
      have.add(id);
    }
  }

  // Graph expansion: pull in facts connected (by shared entity) to the top vector hits.
  let graphExpanded = 0;
  if (opts.useGraph && graph && candidates.length) {
    const have = new Set(candidates.map((c) => c.memory.id));
    const seeds = candidates.slice(0, GRAPH_SEED_COUNT).map((c) => c.memory.id);
    for (const id of graph.neighbors(seeds, GRAPH_EXPAND_LIMIT)) {
      if (have.has(id)) continue;
      const m = store.get(id);
      if (!m) continue;
      candidates.push({ memory: m, similarity: cosine(queryVec, m.embedding) });
      have.add(id);
      graphExpanded++;
    }
  }

  // Bi-temporal handling. Point-in-time anchors are applied SOFTLY in scoreMemory (below) so we
  // never hide a fact stated later about an earlier time. Only "latest" hard-drops tombstoned
  // facts (valid===false) — a no-op until the supersession path tombstones anything, and correct
  // once it does. Facts with no temporal info always pass.
  if (opts.tQuery === "latest") {
    const keep = new Set(filterTemporal(candidates.map((c) => c.memory), "latest").map((m) => m.id));
    candidates = candidates.filter((c) => keep.has(c.memory.id));
  }

  // Relevance signal: cross-encoder rerank (accurate) or cosine→[0,1] (fast).
  let relevances: number[];
  let reranked = false;
  if (opts.useRerank && reranker && candidates.length) {
    try {
      relevances = await reranker.rerank(
        query,
        candidates.map((c) => c.memory.text)
      );
      reranked = true;
    } catch {
      // Rerank unavailable (e.g. quota) — degrade to cosine relevance rather than crash.
      relevances = candidates.map((c) => (c.similarity + 1) / 2);
    }
  } else {
    // Multi-signal fusion: vector cosine + normalized BM25 keyword score.
    relevances = candidates.map((c) => {
      const cosNorm = (c.similarity + 1) / 2;
      const kw = bm25Max > 0 ? (bm25.get(c.memory.id) ?? 0) / bm25Max : 0;
      return 0.5 * cosNorm + 0.5 * kw;
    });
  }

  const ranked = candidates
    .map((c, i) => scoreMemory(c.memory, relevances[i] ?? 0, now, opts.weights, opts.tQuery))
    .sort((a, b) => b.score - a.score);

  // Extractive packing into the token budget.
  const selected: ScoredMemory[] = [];
  let tokensUsed = 0;
  for (const sm of ranked) {
    const cost = estimateTokens(sm.memory.text);
    if (tokensUsed + cost > opts.tokenBudget) continue;
    selected.push(sm);
    tokensUsed += cost;
  }

  return { selected, ranked, tokensUsed, reranked, graphExpanded };
}

/** Format selected memories for injection into the model context. */
export function formatForContext(selected: ScoredMemory[]): string {
  if (!selected.length) return "(no relevant memories)";
  return selected.map((s) => `- ${s.memory.text}`).join("\n");
}

export function selectedMemories(result: RetrievalResult): Memory[] {
  return result.selected.map((s) => s.memory);
}
