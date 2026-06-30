/**
 * BM25 keyword scoring (pure TS, zero deps) — the second retrieval signal in Mem0-style
 * "multi-signal retrieval". Vector similarity alone ranks bland filler ("Thank you") near
 * real facts; BM25 rewards literal term overlap, so a query for "degree" surfaces the memory
 * containing "Business Administration degree" and drops content-free turns.
 */

// Function words carry no retrieval signal and, in a small corpus, IDF doesn't down-weight
// them enough — a query for "...based IN?" must not match every memory containing "in".
const STOPWORDS = new Set(
  ("a an the this that these those of in on at to for with by from as is are was were be been being " +
    "do does did have has had i you he she it we they my your his her its our their me him them " +
    "what when where who whom which why how and or but if then than so not no yes of off out up " +
    "about into over under again here there all any both each more most other some such only own same " +
    "can will just should now also based").split(/\s+/)
);

function tokenize(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

export interface BM25Doc {
  id: string;
  text: string;
}

/** BM25 score for every doc against the query. Recomputes corpus stats each call — fine for
 *  the in-memory store (hundreds–thousands of docs); swap for an incremental index at scale. */
export function bm25ScoreMap(
  docs: BM25Doc[],
  query: string,
  k1 = 1.5,
  b = 0.75
): Map<string, number> {
  const scores = new Map<string, number>();
  const N = docs.length;
  if (N === 0) return scores;

  const docTokens = docs.map((d) => tokenize(d.text));
  const docLen = docTokens.map((t) => t.length);
  const avgdl = docLen.reduce((a, x) => a + x, 0) / N || 1;

  const df = new Map<string, number>();
  for (const toks of docTokens) {
    for (const t of new Set(toks)) df.set(t, (df.get(t) ?? 0) + 1);
  }

  const qTerms = [...new Set(tokenize(query))];
  const idf = new Map<string, number>();
  for (const t of qTerms) {
    const n = df.get(t) ?? 0;
    idf.set(t, Math.log(1 + (N - n + 0.5) / (n + 0.5)));
  }

  for (let i = 0; i < docs.length; i++) {
    const tf = new Map<string, number>();
    for (const t of docTokens[i]!) tf.set(t, (tf.get(t) ?? 0) + 1);
    let s = 0;
    for (const t of qTerms) {
      const f = tf.get(t) ?? 0;
      if (!f) continue;
      const denom = f + k1 * (1 - b + (b * docLen[i]!) / avgdl);
      s += idf.get(t)! * ((f * (k1 + 1)) / denom);
    }
    if (s > 0) scores.set(docs[i]!.id, s);
  }
  return scores;
}
