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
import { isConstraint, type Memory, type ScoredMemory, type ScoringWeights } from "../types.js";
import { cosine, type VectorStore } from "../store/vectorStore.js";
import type { Reranker } from "./reranker.js";
import type { MemoryGraph } from "./graph.js";
import { bm25ScoreMap } from "./bm25.js";
import { filterTemporal } from "./temporal.js";
import { scoreMemory } from "./scorer.js";
import { activateConstraints, STALE_SKIP_THRESHOLD, stalenessWeight } from "./constraints.js";
import { estimateTokens, MS_PER_DAY } from "../util/tokens.js";

export interface RetrieveOptions {
  /** Hard cap on tokens of memory text injected into context. */
  tokenBudget: number;
  /** How many vector candidates to over-fetch before re-ranking. */
  candidates: number;
  /** Use the cross-encoder reranker for relevance (set by the router). */
  useRerank: boolean;
  /** Expand the candidate set via graph neighbours before ranking (set by the router). */
  useGraph: boolean;
  /** Associatively activate constraints and inject them. */
  useConstraints?: boolean;
  /** Gate constraint injection by staleness. */
  staleGate?: boolean;
  /** World-time anchor set by the router (routeQuery → resolveQueryTime): a ms timestamp for
   *  point-in-time questions, or "latest" for knowledge-update/now questions. Point-in-time is
   *  applied as a SOFT rank term (scorer.temporalFit), never a hard filter, so evidence is never
   *  hidden; only "latest" hard-drops tombstoned (superseded) facts. Undefined → no temporal effect. */
  tQuery?: number | "latest";
  weights: ScoringWeights;
}

/** Wave 2: cosine threshold for concept-embedding constraint activation (query vec vs a
 *  constraint's governs-tag embedding). Provisional 0.5 per F18: the diagnostic (acaDiag.ts) found
 *  RELEVANT query↔governs cosines cluster at 0.54–0.56, so the original 0.6 fired 0% of the time.
 *  Still uncalibrated for precision — needs an interference-scale sweep. Env-overridable. */
const EMBED_ACTIVATION_THRESHOLD = Number(process.env.ACA_EMBED_THRESHOLD ?? 0.5);

/** How many top vector hits to seed graph expansion from. */
const GRAPH_SEED_COUNT = 5;
/** Cap on graph-expanded memories added to the candidate pool. */
const GRAPH_EXPAND_LIMIT = 20;

export interface RetrievalResult {
  selected: ScoredMemory[];
  /** Everything that was ranked, for eval/inspection. */
  ranked: ScoredMemory[];
  tokensUsed: number;
  reranked: boolean;
  /** How many memories the graph layer added beyond the vector candidates. */
  graphExpanded: number;
  /** How many associatively-activated constraints were injected. */
  constraintsInjected: number;
  /**
   * Per-constraint activation source for eval telemetry, reported for the FULL activated+standing
   * set BEFORE the staleGate/budget filter — so "activated but gated/budgeted out" is
   * distinguishable from "never activated". 'lexical' = reached via a governs-concept edge;
   * 'standing' = importance safety net only; 'embedding' = reserved for future concept-embedding
   * activation (never emitted today). Empty unless useConstraints is on.
   */
  constraintSources: { id: string; source: 'lexical' | 'standing' | 'embedding' }[];
}

const STOPWORDS = new Set([
  "the", "and", "for", "you", "what", "where", "when", "should",
  "would", "could", "with", "that", "this", "have", "has", "are",
  "was", "were", "will", "can", "i", "my", "me", "we", "our", "do",
  "does", "tonight", "today", "now",
]);

/** Lowercase word tokens of length >= 3, deduped, minus a tiny stopword set. */
export function queryConcepts(query: string): string[] {
    const tokens = query.toLowerCase().match(/\b\w+\b/g) ?? [];
    const concepts = tokens.filter(t => t.length >= 3 && !STOPWORDS.has(t));
    return [...new Set(concepts)];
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
    return { selected: [], ranked: [], tokensUsed: 0, reranked: false, graphExpanded: 0, constraintsInjected: 0, constraintSources: [] };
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

  // --- Start packing ---
  let constraintsInjected = 0;
  const constraintsToInject: ScoredMemory[] = [];
  let constraintTokensUsed = 0;
  let constraintSources: RetrievalResult["constraintSources"] = [];

  if (opts.useConstraints && graph) {
    // Seed activation with concepts from the query and top-ranked episodic candidates.
    const episodicEntities = ranked.slice(0, 8).flatMap(s => s.memory.entities);
    const concepts = queryConcepts(query);
    const seeds = [...new Set([...concepts, ...episodicEntities])];
    const { activated, standing, sources } = activateConstraints(store, graph, seeds, { standingLimit: 3 });

    // Wave 2b: a CONCEPT-focused query vector for embedding activation. F19 diagnostic showed the
    // full trigger sentence diluted the query<->governs cosine into 0.35-0.56; embedding just the
    // query concepts lifts the relevant match ~+0.06-0.14, clearing the threshold. One extra embed
    // call, only when constraints are engaged.
    let actVec = queryVec;
    if (concepts.length) {
      try {
        const [cv] = await embedder.embed([concepts.join(", ")]);
        if (cv) actVec = cv;
      } catch { /* keep the full-query vector on embed failure */ }
    }

    // Wave 2: concept-embedding activation. Exact-string governs matching misses the cue-trigger
    // disconnect (F17: lexical path fires ~15%). Bridge it densely — match the query embedding
    // against each constraint's governs embedding (embedded at ingest, so no recall-time embed call).
    // ADDITIVE: the standing safety net is preserved (removing it on activation risks the proven
    // value win; see the adversarial review). Source precedence: lexical > embedding > standing.
    const srcMap = new Map<string, 'lexical' | 'standing' | 'embedding'>(sources);
    const embActivated: Memory[] = [];
    for (const m of allMems) {
      if (!isConstraint(m) || !m.governsEmbedding?.length) continue;
      if (srcMap.get(m.id) === 'lexical') continue;
      if (cosine(actVec, m.governsEmbedding) >= EMBED_ACTIVATION_THRESHOLD) {
        embActivated.push(m);
        srcMap.set(m.id, 'embedding');
      }
    }

    // Merge lexical + embedding-activated + standing (deduped); order = injection priority.
    const seenC = new Set<string>();
    let constraints: Memory[] = [];
    for (const m of [...activated, ...embActivated, ...standing]) {
      if (seenC.has(m.id)) continue;
      seenC.add(m.id);
      constraints.push(m);
    }
    // Telemetry BEFORE the gate/budget filter, so an activated-but-dropped constraint is still
    // reported with its true source (falsifiable-metric requirement).
    constraintSources = constraints.map((mem) => ({ id: mem.id, source: srcMap.get(mem.id) ?? 'standing' }));
    const constraintBudget = Math.round(opts.tokenBudget * 0.3);

    if (opts.staleGate) {
      const weighted = constraints.map(mem => {
        const ageDays = (now - (mem.validFrom ?? mem.createdAt)) / MS_PER_DAY;
        const w = stalenessWeight(mem.kind, ageDays);
        return { mem, w };
      }).filter(({ w }) => w > STALE_SKIP_THRESHOLD);

      weighted.sort((a, b) => (b.w * b.mem.importance) - (a.w * a.mem.importance));
      constraints = weighted.map(({ mem }) => mem);
    }

    for (const mem of constraints) {
      const cost = estimateTokens(mem.text);
      if (constraintTokensUsed + cost > constraintBudget) continue;
      constraintsToInject.push({
        memory: mem,
        score: 1.0, // Non-episodic; score is not from ranking.
        components: { relevance: 1, recency: 0, importance: mem.importance, frequency: 0, temporal: 0 }
      });
      constraintTokensUsed += cost;
    }
    constraintsInjected = constraintsToInject.length;
  }

  // Pack episodic memories into the remaining budget.
  const episodicSelected: ScoredMemory[] = [];
  let episodicTokensUsed = 0;
  const remainingBudget = opts.tokenBudget - constraintTokensUsed;
  const alreadyInjectedIds = new Set(constraintsToInject.map(c => c.memory.id));

  for (const sm of ranked) {
    // ADDITIVE mode (F21 fix). Skip ONLY a constraint already injected via the associative path.
    // Every other memory — including constraints the associative path did NOT activate — competes
    // for the remaining budget by RELEVANCE, exactly as in the OFF arm. So ACA strictly ADDS
    // associatively-surfaced constraints on top of relevance retrieval instead of REPLACING it. The
    // prior replace-mode (`|| (useConstraints && isConstraint)`) dropped a relevance-retrievable
    // constraint whenever the associative path missed it (~78% of the time), which structurally
    // handicapped the ON arm and made the interference test unfair to ACA. See FINDINGS F21.
    if (alreadyInjectedIds.has(sm.memory.id)) continue;
    const cost = estimateTokens(sm.memory.text);
    if (episodicTokensUsed + cost > remainingBudget) continue;
    episodicSelected.push(sm);
    episodicTokensUsed += cost;
  }

  // Constraints go first to frame the context.
  const selected = [...constraintsToInject, ...episodicSelected];
  const tokensUsed = constraintTokensUsed + episodicTokensUsed;

  return { selected, ranked, tokensUsed, reranked, graphExpanded, constraintsInjected, constraintSources };
}

/** Format selected memories for injection into the model context. */
export function formatForContext(selected: ScoredMemory[]): string {
  if (!selected.length) return "(no relevant memories)";
  return selected.map((s) => {
    if (s.memory.kind && s.memory.kind !== "episodic") {
      return `- [${s.memory.kind.toUpperCase()}] ${s.memory.text}`;
    }
    return `- ${s.memory.text}`;
  }).join("\n");
}

export function selectedMemories(result: RetrievalResult): Memory[] {
  return result.selected.map((s) => s.memory);
}
