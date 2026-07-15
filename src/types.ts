/**
 * Core domain types for the memory agent.
 *
 * Design references (see MEMORY_AGENT_DESIGN.md):
 *  - Extraction memory with ADD/UPDATE/DELETE/NOOP ops (Mem0).
 *  - Generative-Agents scoring: relevance + recency-decay + importance + access-freq.
 *  - Ebbinghaus retention R = exp(-t/S), strength S reinforced on recall (MemoryBank).
 */

/** A single atomic memory: one fact, distilled from a conversation turn. */
export interface Memory {
  id: string;
  /** Natural-language statement of the fact. */
  text: string;
  /** Embedding vector for semantic retrieval. */
  embedding: number[];
  /** Salient entities mentioned (used later by the graph layer / routing). */
  entities: string[];
  /** Importance score in [0,1], assigned at extraction time. */
  importance: number;
  /** Ebbinghaus memory strength S; grows each time the memory is recalled. */
  strength: number;
  /** Wall-clock ms when created. */
  createdAt: number;
  /** Wall-clock ms of the most recent successful recall (drives recency decay). */
  lastAccessedAt: number;
  /** How many times this memory has been retrieved. */
  accessCount: number;
  /** Free-form provenance (session id, user id, source turn). */
  meta: Record<string, unknown>;

  // --- Bi-temporal valid window (Zep/Graphiti). All optional → legacy memories & the eval
  //     cache still load. WORLD/EVENT time the fact was true, distinct from createdAt (ingestion).
  /** When the fact became true in the world (ms). null => always-valid / unknown. */
  validFrom?: number | null;
  /** When the fact stopped being true (ms). null => still valid. */
  validTo?: number | null;
  /** false => superseded/tombstoned by a newer contradicting fact. Kept queryable for
   *  "what was true before X" — NOT deleted. Defaults to true. */
  valid?: boolean;
  /** Id of the memory that superseded this one (provenance for knowledge-update). */
  supersededBy?: string;

  // --- Cognitive constraints (Phase 1: associative activation)
  /** What kind of memory this is. Defaults to 'episodic' if not set. */
  kind?: "episodic" | "state" | "goal" | "value" | "preference";
  /** For constraints, the concepts/situations this constraint governs. */
  governs?: string[];
  /** Wave 2: embedding of the joined `governs` tags, computed at ingest, for concept-embedding
   *  activation — match the query embedding against this to bridge the cue-trigger disconnect that
   *  exact-string `governs` matching misses (F17). Constraints only. */
  governsEmbedding?: number[];
}

/** The operation the extractor decided to apply for a candidate fact. */
export type MemoryOp = "ADD" | "UPDATE" | "DELETE" | "NOOP";

/** One extraction decision emitted by the LLM extractor. */
export interface ExtractionResult {
  op: MemoryOp;
  /** The fact text (for ADD/UPDATE). */
  text?: string;
  /** Target memory id for UPDATE/DELETE. */
  targetId?: string;
  importance?: number;
  entities?: string[];
  /** Atomic (subject, relation, object) triples for the knowledge graph (HippoRAG). */
  triples?: { s: string; r: string; o: string }[];
  /** When the fact became true — ISO date, relative phrase, or null. Resolved to validFrom
   *  against the session date in the agent (only it knows the turn's date). */
  validAt?: string | null;
  /** The kind of memory extracted. */
  kind?: "episodic" | "state" | "goal" | "value" | "preference";
  /** For constraints, the concepts/situations this constraint governs. */
  governs?: string[];
}

/** Kinds of memory that act as constraints, not just episodic facts. */
export const CONSTRAINT_KINDS = ["state", "goal", "value", "preference"] as const;

/** Type guard to check if a memory is a constraint. */
export function isConstraint(m: Pick<Memory, "kind">): boolean {
  return !!m.kind && (CONSTRAINT_KINDS as readonly string[]).includes(m.kind);
}

/** A memory returned from retrieval, with its computed ranking score. */
export interface ScoredMemory {
  memory: Memory;
  score: number;
  /** Component breakdown, useful for eval/debugging. */
  components: {
    relevance: number;
    recency: number;
    importance: number;
    frequency: number;
    temporal: number;
  };
}

/** Weights for the linear ranking score. Tunable; this is what we will auto-tune later. */
export interface ScoringWeights {
  relevance: number;
  recency: number;
  importance: number;
  frequency: number;
  /** World-time temporal-fit weight: how much a memory's valid-time proximity to the query's
   *  time anchor boosts it. Only bites when the query resolves to a time (else fit is constant,
   *  so ordering is unchanged). Soft-rank, NOT a hard filter — see scorer.temporalFit. */
  temporal: number;
  /** Recency decay rate per hour (Generative Agents use ~0.995 => slow decay). */
  recencyDecayPerHour: number;
}

/**
 * Relevance-DOMINANT weights. For factual QA recall, relevance must drive ranking; recency,
 * importance and frequency are only tie-breakers. (Early equal-weight tuning let a near-constant
 * recency term — all memories ingested at ~the same time — drown out relevance, surfacing junk.)
 */
export const DEFAULT_WEIGHTS: ScoringWeights = {
  relevance: 6.0,
  recency: 0.5,
  importance: 1.0,
  frequency: 0.3,
  temporal: 2.0,
  recencyDecayPerHour: 0.995,
};
