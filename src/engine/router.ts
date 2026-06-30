/**
 * Query router (design doc §4.3 step 1, §1) — the "best AND fastest" lever.
 *
 * All queries rerank (cosine alone ranks too weakly to find a needle in a large store).
 * Harder queries (multi-hop / relational / temporal) ALSO get more candidates, a bigger
 * budget, and graph expansion. This keeps the selective principle for the expensive graph
 * step while ensuring factual recall actually works.
 *
 * Heuristic + zero-dependency by design (a classifier call would add latency to every query).
 */

export type QueryKind = "simple" | "multihop" | "temporal";

export interface RouteBase {
  candidates: number;
  tokenBudget: number;
}

export interface RouteDecision extends RouteBase {
  kind: QueryKind;
  useRerank: boolean;
  /** Expand from top vector hits to graph neighbours (connected facts). */
  useGraph: boolean;
}

// Note: "first"/"last" deliberately excluded — they collide with "first name"/"last name"
// and other non-temporal uses, causing needless rerank latency.
const TEMPORAL =
  /\b(before|after|when|earlier|later|ago|since|until|date|year|month|week|recent|previous|prior)\b/i;

const RELATIONAL = /\b(and|both|compare|between|relationship|related|who\s+\w+\s+with|versus|vs)\b/i;

export function classify(query: string): QueryKind {
  if (TEMPORAL.test(query)) return "temporal";
  // Multiple question marks or a conjunction joining clauses => likely multi-hop.
  const questionMarks = (query.match(/\?/g) ?? []).length;
  if (questionMarks > 1 || RELATIONAL.test(query)) return "multihop";
  return "simple";
}

export function routeQuery(query: string, base: RouteBase): RouteDecision {
  const kind = classify(query);
  if (kind === "simple") {
    return {
      kind,
      candidates: base.candidates,
      tokenBudget: base.tokenBudget,
      // Rerank even simple lookups: on a large store, cosine alone ranks too weakly to
      // surface a single needle fact. The cross-encoder is what makes factual recall work.
      useRerank: true,
      useGraph: false,
    };
  }
  // Hard query: widen the net, expand via the graph, and rerank for accurate relevance.
  return {
    kind,
    candidates: Math.min(base.candidates * 2, 100),
    tokenBudget: Math.round(base.tokenBudget * 1.5),
    useRerank: true,
    // Graph expansion targets multi-hop/relational connections specifically.
    useGraph: kind === "multihop",
  };
}
