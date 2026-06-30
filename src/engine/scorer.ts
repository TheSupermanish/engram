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

/**
 * `relevance` is a pre-normalized [0,1] relevance signal — either cosine mapped to [0,1]
 * (fast path) or a qwen3-rerank cross-encoder score (accurate path). Decoupling it from the
 * raw similarity lets the retriever swap in reranking without touching the scorer.
 */
export function scoreMemory(
  memory: Memory,
  relevance: number,
  now: number,
  w: ScoringWeights
): ScoredMemory {
  const components = {
    relevance,
    recency: recencyDecay(memory, now, w.recencyDecayPerHour),
    importance: memory.importance,
    frequency: frequencyScore(memory.accessCount),
  };
  const score =
    w.relevance * components.relevance +
    w.recency * components.recency +
    w.importance * components.importance +
    w.frequency * components.frequency;
  return { memory, score, components };
}
