
import { Memory, isConstraint } from '../types.js';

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
