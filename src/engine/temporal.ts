/**
 * Bi-temporal valid-time logic (Zep/Graphiti). LongMemEval's `temporal-reasoning` questions
 * ask "what was true AT some time", and `knowledge-update` questions ask "what is true NOW"
 * after a fact changed. A single store of facts with valid windows answers both:
 *
 *   - point-in-time ("when I lived in Berlin"): keep facts whose window contains tQuery.
 *   - latest ("where do I live now"): keep facts not superseded (valid !== false).
 *
 * Crucially we NEVER delete a superseded fact — we close its window (validTo) and tombstone
 * it (valid=false), so the old truth is still retrievable for point-in-time questions. This is
 * the edge over append-only (HippoRAG/A-MEM, which pile up contradictions) and over naive
 * in-place UPDATE (which loses the history temporal questions need).
 */

import type { Memory } from "../types.js";

/** Is the fact's valid window active at world-time `t`? (null bounds = open-ended.) */
export function activeAt(m: Memory, t: number): boolean {
  const from = m.validFrom ?? null;
  const to = m.validTo ?? null;
  if (from != null && t < from) return false;
  if (to != null && t >= to) return false;
  return true;
}

/** Is this the current (non-superseded) truth? */
export function isCurrent(m: Memory): boolean {
  return m.valid !== false;
}

/**
 * Temporal retrieval filter.
 *   - tQuery a number → point-in-time: keep facts whose window contains it.
 *   - tQuery "latest"  → keep only current (non-superseded) facts.
 *   - tQuery undefined → no filtering.
 * Facts with no temporal info (validFrom/validTo both null and valid!==false) always pass —
 * the filter only ever removes facts it has positive evidence are out of scope.
 */
export function filterTemporal<T extends Memory>(
  memories: T[],
  tQuery: number | "latest" | undefined
): T[] {
  if (tQuery === undefined) return memories;
  if (tQuery === "latest") return memories.filter(isCurrent);
  return memories.filter((m) => activeAt(m, tQuery));
}

/**
 * Close the window of an existing fact that a newer fact supersedes (non-destructive).
 * `at` is the world-time the new fact became true (= the old fact's end). Returns the mutated
 * old memory (caller persists it). The new fact's id is recorded for provenance.
 */
export function invalidate(old: Memory, newId: string, at: number): Memory {
  old.valid = false;
  old.supersededBy = newId;
  if (old.validTo == null) old.validTo = at;
  return old;
}
