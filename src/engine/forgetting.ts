/**
 * Forgetting (design doc §3.3, §4.4) — Ebbinghaus retention, importance-weighted.
 *
 *   R(t) = exp(-Δt / S)      (MemoryBank)
 *
 * where Δt is DAYS since last access and S is the memory's strength. Strength grows
 * each time a memory is recalled (reinforcement) and is boosted by importance, so
 * critical/often-used facts decay slowly while trivia fades fast.
 *
 * NOTE: forgetting is an UNSOLVED problem in the literature (selective forgetting ≤7%
 * on MemoryAgentBench). We treat the threshold and strength model as TUNABLE knobs to be
 * measured by the eval harness — not a fire-and-forget default. Forgotten memories are
 * ARCHIVED, not destroyed, so "forgetting" is reversible.
 */

import type { Memory } from "../types.js";

const MS_PER_DAY = 1000 * 60 * 60 * 24;

export interface ForgettingConfig {
  /** Memories with retention below this are archived during a sweep. */
  retentionThreshold: number;
  /** Strength gained per recall. */
  reinforcePerRecall: number;
  /** Importance contribution to base strength. */
  importanceWeight: number;
}

export const DEFAULT_FORGETTING: ForgettingConfig = {
  retentionThreshold: 0.15,
  reinforcePerRecall: 1.5,
  importanceWeight: 10,
};

/** Effective strength S = base + importance boost + reinforcement from recalls. */
export function effectiveStrength(memory: Memory, cfg: ForgettingConfig): number {
  return (
    1 +
    cfg.importanceWeight * memory.importance +
    cfg.reinforcePerRecall * memory.accessCount +
    memory.strength
  );
}

/** Ebbinghaus retention in (0,1]. Time constant is in DAYS — a memory agent spans sessions
 *  over days/weeks, so an hour-scale decay (the original bug) archived everything within a day. */
export function retention(memory: Memory, now: number, cfg: ForgettingConfig): number {
  const dtDays = Math.max(0, (now - memory.lastAccessedAt) / MS_PER_DAY);
  const S = effectiveStrength(memory, cfg);
  return Math.exp(-dtDays / S);
}

/** Reinforce a memory on successful recall: reset the clock and bump strength. */
export function reinforce(memory: Memory, now: number): void {
  memory.lastAccessedAt = now;
  memory.accessCount += 1;
  memory.strength += 1;
}

/** Return the ids whose retention has fallen below the threshold (candidates to archive). */
export function sweep(memories: Memory[], now: number, cfg: ForgettingConfig): string[] {
  return memories.filter((m) => retention(m, now, cfg) < cfg.retentionThreshold).map((m) => m.id);
}
