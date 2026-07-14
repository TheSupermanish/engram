
import { Memory, isConstraint } from '../types.js';

// Half-life (days) for how fast a constraint of each kind goes stale. Durable kinds = Infinity.
export const KIND_HALFLIFE_DAYS: Record<string, number> = {
  // state half-life 60d + threshold 0.25 => only states older than ~4 months are dropped, so
  // durable/chronic states (chronic pain, IBS) at short gaps survive while a months-old transient
  // (a sunburn) is dropped. Time alone cannot fully separate chronic from transient — the
  // defer-to-present answerer handles the rest semantically. See FINDINGS.
  state: 60,
  preference: 120,
  value: Infinity,
  goal: Infinity,
  causal: Infinity,
  episodic: 60,
};

/**
 * Calculates a weight for a memory based on its age and kind.
 * 1.0 = fresh/durable, ->0 = stale. ageDays = now - validFrom (in days).
 */
export function stalenessWeight(kind: string | undefined, ageDays: number): number {
  const hl = KIND_HALFLIFE_DAYS[kind ?? 'episodic'] ?? Infinity;
  if (!isFinite(hl)) return 1;
  return Math.pow(0.5, Math.max(0, ageDays) / hl);
}

export const STALE_SKIP_THRESHOLD = 0.25;

export interface ActivationResult {
  activated: Memory[];
  standing: Memory[];
}

/**
 * Associative Constraint Activation. Surfaces user constraints relevant to a query WITHOUT
 * relying on query<->constraint text similarity.
 *   - seeds: concept tokens taken from the query and from the top episodic hits' entities.
 *   - graph.neighbors(seeds) reaches constraint memories linked (via `governs`) to those concepts.
 *   - `standing`: a small always-on safety net of the highest-importance constraints, so durable
 *     goals/values are never starved out even if no concept edge fired.
 * Returns deduped constraint memories (never episodic).
 */
export function activateConstraints(
  store: { get(id: string): Memory | undefined; all(): Memory[] },
  graph: { memoriesForEntities(entities: string[]): string[] },
  seeds: string[],
  opts: { expandLimit?: number; standingLimit?: number } = {}
): ActivationResult {
  const { expandLimit = 20, standingLimit = 5 } = opts;

  const allConstraints = store.all().filter(isConstraint);

  const standing = allConstraints
    .sort((a, b) => {
      if (b.importance !== a.importance) {
        return b.importance - a.importance;
      }
      return b.lastAccessedAt - a.lastAccessedAt;
    })
    .slice(0, standingLimit);

  // Concept -> constraints that govern that concept (the associative path; no text similarity).
  const activatedIds = new Set(graph.memoriesForEntities(seeds));
  const activated = [...activatedIds]
    .map((id) => store.get(id))
    .filter((m): m is Memory => !!m && isConstraint(m))
    .slice(0, expandLimit);

  // Dedup activated against standing
  const standingIds = new Set(standing.map((m) => m.id));
  const uniqueActivated = activated.filter((m) => !standingIds.has(m.id));

  return { activated: uniqueActivated, standing };
}
