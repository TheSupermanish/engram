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
  /** World-time anchor for temporal soft-ranking (scorer.temporalFit): a ms timestamp for
   *  point-in-time questions, "latest" for now/knowledge-update questions, or undefined when the
   *  query carries no resolvable time. Zero-dep heuristic — see resolveQueryTime. */
  tQuery?: number | "latest";
}

// "now"-ish language → the freshest world-time facts should win (knowledge-update questions).
const LATEST = /\b(now|nowadays|currently|current|these days|right now|latest|most recent|recently|today|anymore|still)\b/i;
// A bare 4-digit year (1900-2099) is the cheapest reliable point-in-time anchor.
const YEAR = /\b(19|20)\d{2}\b/;

/**
 * Resolve a query's world-time anchor with a zero-dependency heuristic (no per-query LLM call).
 * Conservative by design: returns undefined unless the query clearly names a time, so non-temporal
 * queries get a constant temporal fit and their ranking is untouched.
 *   - explicit year ("in 2022") → mid-year ms (minimises worst-case gap within the year).
 *   - "now"/"currently"/"these days" → "latest".
 * Relative phrases ("before I moved") need session context and an LLM rewrite — deferred; they
 * fall through to undefined here rather than being resolved wrongly.
 */
export function resolveQueryTime(query: string): number | "latest" | undefined {
  const ym = query.match(YEAR);
  if (ym) {
    const year = Number(ym[0]);
    if (year >= 1900 && year <= 2099) return Date.UTC(year, 6, 1);
  }
  if (LATEST.test(query)) return "latest";
  return undefined;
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
  const tQuery = resolveQueryTime(query);
  if (kind === "simple") {
    return {
      kind,
      candidates: base.candidates,
      tokenBudget: base.tokenBudget,
      // Rerank even simple lookups: on a large store, cosine alone ranks too weakly to
      // surface a single needle fact. The cross-encoder is what makes factual recall work.
      useRerank: true,
      useGraph: false,
      tQuery,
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
    tQuery,
  };
}
