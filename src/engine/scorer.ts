/**
 * Ranking score for retrieval (design doc §4.3 step 4).
 *
 *   score = α·relevance + β·recency_decay + γ·importance + δ·access_frequency
 *
 * This is the Generative-Agents linear combination, generalized with tunable weights.
 * Every weight is exposed so we can AUTO-TUNE them later against the eval harness —
 * "learned forgetting/ranking" is one of our differentiators (design doc §1, §7).
 */

import type { Memory, ScoredMemory, ScoringWeights } from "../types.js";

const MS_PER_HOUR = 1000 * 60 * 60;

/** Exponential recency decay in [0,1]: decayPerHour^(hours since last access). */
export function recencyDecay(memory: Memory, now: number, decayPerHour: number): number {
  const hours = Math.max(0, (now - memory.lastAccessedAt) / MS_PER_HOUR);
  return Math.pow(decayPerHour, hours);
}

/** Diminishing-returns transform of raw access count into [0,1). */
function frequencyScore(accessCount: number): number {
  return 1 - 1 / (1 + accessCount);
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;
/** Point-in-time proximity time constant (days): a memory dated ~this far from the query anchor
 *  keeps ~1/e of its temporal boost. */
const POINT_TAU_DAYS = 45;
/** "Latest" recency time constant (days): how fast world-time freshness decays for now-questions. */
const LATEST_TAU_DAYS = 180;

/**
 * Soft world-time temporal fit in [0,1]. Deliberately NOT a hard filter: on the raw-episodic
 * path every memory's validFrom is its session date, so a fact STATED in a later session ABOUT
 * an earlier time would be wrongly excluded by hard `activeAt`. A soft boost disambiguates
 * (e.g. "job in 2022" surfaces 2022-dated turns over 2024 ones) without ever hiding evidence.
 *   - tQuery a number  → proximity of validFrom to that anchor (point-in-time questions).
 *   - tQuery "latest"  → world-time freshness (knowledge-update / "now" questions).
 *   - tQuery undefined → constant 0.5 (no temporal signal → ranking unchanged).
 * Memories with no validFrom are neutral (0.5) so they neither win nor lose on time alone.
 */
export function temporalFit(
  memory: Memory,
  tQuery: number | "latest" | undefined,
  now: number
): number {
  if (tQuery === undefined) return 0.5;
  const from = memory.validFrom ?? null;
  if (from == null) return 0.5;
  if (tQuery === "latest") {
    const ageDays = Math.max(0, (now - from) / MS_PER_DAY);
    return Math.exp(-ageDays / LATEST_TAU_DAYS);
  }
  const gapDays = Math.abs(from - tQuery) / MS_PER_DAY;
  return Math.exp(-gapDays / POINT_TAU_DAYS);
}

/**
 * `relevance` is a pre-normalized [0,1] relevance signal — either cosine mapped to [0,1]
 * (fast path) or a qwen3-rerank cross-encoder score (accurate path). Decoupling it from the
 * raw similarity lets the retriever swap in reranking without touching the scorer.
 */
export function scoreMemory(
  memory: Memory,
  relevance: number,
  now: number,
  w: ScoringWeights,
  tQuery?: number | "latest"
): ScoredMemory {
  const components = {
    relevance,
    recency: recencyDecay(memory, now, w.recencyDecayPerHour),
    importance: memory.importance,
    frequency: frequencyScore(memory.accessCount),
    temporal: temporalFit(memory, tQuery, now),
  };
  const score =
    w.relevance * components.relevance +
    w.recency * components.recency +
    w.importance * components.importance +
    w.frequency * components.frequency +
    w.temporal * components.temporal;
  return { memory, score, components };
}
