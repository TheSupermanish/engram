/**
 * MemoryAgent — orchestrates the write path (remember) and read path (recall).
 *
 * This is the v0 surface the rest of the system (and the eval harness) builds on:
 *   - remember(turn): extract atomic facts -> ADD/UPDATE/DELETE/NOOP -> embed + store.
 *   - recall(query):  vector candidates -> re-rank -> pack to token budget; reinforce hits.
 *   - forget():       Ebbinghaus sweep, archiving low-retention memories.
 *
 * Tiering (working/short/mid/long-term) and the selective graph layer land in v1 behind
 * these same methods (design doc §4.1, §6).
 */

import { randomUUID } from "node:crypto";
import type { Provider } from "../providers/provider.js";
import { Memory, isConstraint, ScoringWeights } from "../types.js";
import { DEFAULT_WEIGHTS } from "../types.js";
import { InMemoryVectorStore, type VectorStore } from "../store/vectorStore.js";
import { extractMemories } from "./extractor.js";
import {
  retrieve,
  formatForContext,
  type RetrieveOptions,
  type RetrievalResult,
} from "./retriever.js";
import {
  DEFAULT_FORGETTING,
  reinforce,
  sweep,
  type ForgettingConfig,
} from "./forgetting.js";
import { routeQuery } from "./router.js";
import type { Reranker } from "./reranker.js";
import { MemoryGraph } from "./graph.js";

/** Parse a date-ish value (ISO or anything Date.parse understands) to ms, else null.
 *  Relative phrases ("last week") aren't resolved here → null → caller falls back to session time. */
function parseDate(v: unknown): number | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/** Cheap, LLM-free entity heuristic for raw-indexed memories: proper-noun-ish capitalized
 *  tokens. Gives the graph layer something to link on without an extraction call. */
function naiveEntities(text: string): string[] {
  const caps = text.match(/\b[A-Z][a-zA-Z]{2,}\b/g) ?? [];
  return [...new Set(caps.map((s) => s.toLowerCase()))].slice(0, 8);
}

export interface MemoryAgentConfig {
  weights?: ScoringWeights;
  forgetting?: ForgettingConfig;
  retrieve?: Partial<Omit<RetrieveOptions, "useRerank" | "weights">>;
  /** Cross-encoder reranker; when present, the router enables it for hard queries. */
  reranker?: Reranker;
  /** Injected for testability; defaults to Date.now. */
  clock?: () => number;
  /** Master switch to enable associative constraint retrieval. */
  useConstraints?: boolean;
}

export class MemoryAgent {
  private store: VectorStore;
  private graph = new MemoryGraph();
  private archive: Memory[] = [];
  private weights: ScoringWeights;
  private forgetting: ForgettingConfig;
  private base: { tokenBudget: number; candidates: number };
  private reranker?: Reranker;
  private clock: () => number;
  private useConstraints: boolean;

  constructor(
    private provider: Provider,
    cfg: MemoryAgentConfig = {},
    store: VectorStore = new InMemoryVectorStore()
  ) {
    this.store = store;
    this.weights = cfg.weights ?? DEFAULT_WEIGHTS;
    this.forgetting = cfg.forgetting ?? DEFAULT_FORGETTING;
    this.reranker = cfg.reranker;
    this.clock = cfg.clock ?? Date.now;
    this.useConstraints = cfg.useConstraints ?? false;
    this.base = {
      tokenBudget: cfg.retrieve?.tokenBudget ?? 512,
      candidates: cfg.retrieve?.candidates ?? 20,
    };
  }

  /** Write path. Returns the memories created/updated this turn. */
  async remember(turn: string, meta: Record<string, unknown> = {}): Promise<Memory[]> {
    const now = this.clock();

    // Find existing memories related to this turn so the extractor can UPDATE/DELETE them.
    // Keep the write path fast: no reinforcement, no rerank.
    const related = (await this.recall(turn, { reinforce: false, route: false })).selected.map(
      (s) => s.memory
    );

    const ops = await extractMemories(this.provider, turn, related);
    const touched: Memory[] = [];

    // Apply DELETEs immediately; collect ADD/UPDATE ops needing an embedding.
    const writeOps = [];
    for (const op of ops) {
      if (op.op === "NOOP") continue;
      if (op.op === "DELETE" && op.targetId) {
        this.store.delete(op.targetId);
        this.graph.unlink(op.targetId);
        continue;
      }
      if (op.text) writeOps.push(op);
    }
    if (!writeOps.length) return touched;

    // World/event time for valid-from: the session date (if provided) else ingestion time.
    const sessionTime = parseDate(meta.sessionDate);
    const baseTime = sessionTime ?? now;

    // Batch-embed every new/updated fact in ONE call (was one call per fact — the main
    // ingestion cost on real haystacks).
    const embeddings = await this.provider.embed(writeOps.map((o) => o.text!));

    // Wave 2: batch-embed each constraint's `governs` tags at ingest, so concept-embedding
    // activation on the recall hot path needs NO extra embed call. Index-aligned with writeOps.
    const govStrings = writeOps.map((o) =>
      o.governs && o.governs.length && isConstraint({ kind: o.kind }) ? o.governs.join(", ") : ""
    );
    const govToEmbed = govStrings.filter((s) => s);
    const govEmbList = govToEmbed.length ? await this.provider.embed(govToEmbed) : [];
    const govEmbByIdx = new Map<number, number[]>();
    let gi = 0;
    govStrings.forEach((s, i) => {
      if (!s) return;
      const e = govEmbList[gi++];
      if (e) govEmbByIdx.set(i, e);
    });

    for (let i = 0; i < writeOps.length; i++) {
      const op = writeOps[i]!;
      const embedding = embeddings[i];
      if (!embedding) continue;
      const validFrom = parseDate(op.validAt) ?? baseTime;

      if (op.op === "UPDATE" && op.targetId) {
        const existing = this.store.get(op.targetId);
        if (existing) {
          existing.text = op.text!;
          existing.embedding = embedding;
          existing.importance = op.importance ?? existing.importance;
          existing.entities = op.entities ?? existing.entities;
          existing.lastAccessedAt = now;
          existing.validFrom = validFrom;
          existing.kind = op.kind ?? existing.kind;
          existing.governs = op.governs ?? existing.governs;
          if (govEmbByIdx.has(i)) existing.governsEmbedding = govEmbByIdx.get(i);

          this.store.upsert(existing);
          this.graph.link(existing.id, existing.entities);
          if (isConstraint(existing)) {
            this.graph.link(existing.id, existing.governs ?? []);
          }
          this.graph.addTriples(existing.id, op.triples ?? []);
          touched.push(existing);
          continue;
        }
      }

      // ADD (or UPDATE whose target vanished).
      const memory: Memory = {
        id: randomUUID(),
        text: op.text!,
        embedding,
        entities: op.entities ?? [],
        importance: op.importance ?? 0.5,
        strength: 0,
        createdAt: now,
        lastAccessedAt: now,
        accessCount: 0,
        meta,
        validFrom,
        validTo: null,
        valid: true,
        kind: op.kind ?? "episodic",
        governs: op.governs ?? [],
        governsEmbedding: govEmbByIdx.get(i),
      };
      this.store.upsert(memory);
      this.graph.link(memory.id, memory.entities);
      if (isConstraint(memory)) {
        this.graph.link(memory.id, memory.governs ?? []);
      }
      this.graph.addTriples(memory.id, op.triples ?? []);
      touched.push(memory);
    }

    return touched;
  }

  /**
   * Read path. The router picks the retrieval strategy per query (fast vector-only for simple
   * lookups; widen + rerank for multi-hop/temporal).
   *   - reinforce=false: don't strengthen memories (for internal lookups).
   *   - route=false: force the fast path, no rerank (used by the write-path related-lookup).
   */
  async recall(
    query: string,
    opts: { reinforce?: boolean; route?: boolean; forceGraph?: boolean; useConstraints?: boolean, staleGate?: boolean } = {}
  ): Promise<RetrievalResult & { kind: string }> {
    const now = this.clock();
    const decision =
      opts.route === false
        ? { kind: "simple" as const, ...this.base, useRerank: false, useGraph: false, tQuery: undefined }
        : routeQuery(query, this.base);

    const result = await retrieve(
      this.provider,
      this.store,
      query,
      now,
      {
        tokenBudget: decision.tokenBudget,
        candidates: decision.candidates,
        useRerank: decision.useRerank,
        useGraph: opts.forceGraph || decision.useGraph,
        useConstraints: opts.useConstraints ?? this.useConstraints ?? false,
        staleGate: opts.staleGate ?? false,
        tQuery: decision.tQuery,
        weights: this.weights,
      },
      this.reranker,
      this.graph
    );

    if (opts.reinforce !== false) {
      for (const sm of result.selected) reinforce(sm.memory, now);
    }
    return { ...result, kind: decision.kind };
  }

  /** Convenience: the memory block to inject into a prompt. */
  async recallContext(query: string): Promise<string> {
    const result = await this.recall(query);
    return formatForContext(result.selected);
  }

  /** Run a forgetting sweep; archived memories are removed from the active store.
   *  Pass `atMs` to evaluate retention at a projected time (e.g. "what fades in 90 days"). */
  forget(atMs?: number): { archived: number } {
    const now = atMs ?? this.clock();
    const ids = sweep(this.store.all(), now, this.forgetting);
    for (const id of ids) {
      const m = this.store.get(id);
      if (m) {
        this.archive.push(m);
        this.store.delete(id);
        this.graph.unlink(id);
      }
    }
    return { archived: ids.length };
  }

  /** Highest-importance standing constraints (goals/values/prefs), for always-on injection. */
  standingConstraints(limit = 5): Memory[] {
    return this.store
      .all()
      .filter(isConstraint)
      .sort((a, b) => {
        if (b.importance !== a.importance) {
          return b.importance - a.importance;
        }
        return b.lastAccessedAt - a.lastAccessedAt;
      })
      .slice(0, limit);
  }

  stats() {
    return { active: this.store.size(), archived: this.archive.length, graph: this.graph.stats() };
  }

  /** Force-graph snapshot for visualization: entity nodes + memory nodes (with text) + edges. */
  graphSnapshot(entityCap = 60, memoryCap = 200) {
    const snap = this.graph.snapshot(entityCap, memoryCap);
    const memories = snap.memories.map((id) => ({
      id,
      text: this.store.get(id)?.text ?? "(archived)",
    }));
    return { entities: snap.entities, edges: snap.edges, relations: snap.relations, memories };
  }

  /** For eval/diagnostics only: all active memories. */
  allMemories(): Memory[] {
    return this.store.all();
  }

  /** Load pre-extracted memories directly (bypasses the LLM write path) — used by the eval
   *  cache so ranking/retrieval experiments don't re-spend tokens re-ingesting haystacks. */
  import(memories: Memory[]): void {
    for (const m of memories) {
      this.store.upsert(m);
      this.graph.link(m.id, m.entities);
    }
  }

  /**
   * High-recall raw indexing: store texts verbatim as memories (embed-only, NO extractor LLM
   * call). This guarantees the answer-bearing sentence is retrievable even when LLM extraction
   * would have dropped or compressed it. Embeds in batches to stay within API limits.
   * Extraction/consolidation can layer on top of this — it is not a replacement for memory.
   *
   * Returns { stored, dropped } so the caller can detect silent under-indexing: a transient embed
   * failure used to `continue` past a whole batch with no signal, baking a short index into the
   * eval cache and depressing (non-reproducibly) the reported score. We now retry each batch and
   * REPORT the shortfall so the caller can refuse to trust/cache a partial ingest.
   */
  async rememberRaw(
    texts: string[],
    meta: Record<string, unknown> = {}
  ): Promise<{ stored: number; dropped: number }> {
    const now = this.clock();
    const validFrom = parseDate(meta.sessionDate) ?? now; // world-time of this session
    const clean = texts.map((t) => t.trim()).filter((t) => t.length > 0);
    let stored = 0;
    let dropped = 0;
    const BATCH = 10; // DashScope embedding input-array cap
    const EMBED_TRIES = 3;
    for (let i = 0; i < clean.length; i += BATCH) {
      const chunk = clean.slice(i, i + BATCH);
      // Retry the batch on a transient embed error (linear backoff) instead of silently
      // dropping up to BATCH verbatim turns on the first blip.
      let embeddings: number[][] | null = null;
      for (let attempt = 0; attempt < EMBED_TRIES; attempt++) {
        try {
          embeddings = await this.provider.embed(chunk);
          break;
        } catch (e) {
          if (attempt === EMBED_TRIES - 1) {
            console.warn(
              `[rememberRaw] embed batch failed after ${EMBED_TRIES} tries, dropping ${chunk.length} turns: ${String((e as Error)?.message ?? e).slice(0, 120)}`
            );
          } else {
            await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          }
        }
      }
      if (!embeddings) {
        dropped += chunk.length;
        continue;
      }
      for (let j = 0; j < chunk.length; j++) {
        const embedding = embeddings[j];
        const text = chunk[j]!;
        if (!embedding) {
          dropped++;
          continue;
        }
        const entities = naiveEntities(text);
        const memory: Memory = {
          id: randomUUID(),
          text,
          embedding,
          entities,
          importance: 0.5,
          strength: 0,
          createdAt: now,
          lastAccessedAt: now,
          accessCount: 0,
          meta,
          validFrom,
          validTo: null,
          valid: true,
        };
        this.store.upsert(memory);
        this.graph.link(memory.id, entities);
        stored++;
      }
    }
    return { stored, dropped };
  }
}
