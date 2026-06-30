# TARS-Lite: Implementation Spec for Temporal-Associative Memory Retrieval

> One definitive, buildable spec for `src/engine/*`. Merges HippoRAG 2 (single-pass PPR
> over a triple KG), Zep/Graphiti (bi-temporal valid-time edges + non-destructive
> invalidation), Generative Agents (reflection + recency/importance scoring), and
> MemoryBank (Ebbinghaus decay). Sits ON TOP of the existing Mem0 write path. Nothing in
> `src/store/vectorStore.ts`, `src/providers/*`, or the eval cache schema changes
> incompatibly — every new field is optional, so the `.memcache` still loads.

---

## 1. Chosen architecture

### 1.1 What we keep vs. add

The existing engine already implements three of the five papers' core ideas:

- **Mem0 write path** (`extractor.ts`, `memoryAgent.remember`): ADD/UPDATE/DELETE/NOOP
  against related memories. *Keep verbatim* — it is what makes us beat append-only
  HippoRAG/A-MEM on `knowledge-update`.
- **Generative-Agents linear scorer** (`scorer.ts`): relevance + recency + importance +
  frequency. *Keep*, used as the final tie-break after the graph ranker.
- **MemoryBank Ebbinghaus decay** (`forgetting.ts`): `R = exp(-Δt/S)`, S reinforced on
  recall. *Keep*, changed only to a soft gate (§5).

We **add four layers** behind the existing `MemoryAgent.remember/recall` surface:

| Layer | Source paper | What it buys (LongMemEval category) |
|---|---|---|
| **L0 Episodic** (raw turns, already via `rememberRaw`) | recall safety net | guards `single-session-assistant` (the one category Zep *regressed* on, 94.6→80.4% — graph extraction drops assistant detail) |
| **L1 Atomic facts** (existing `Memory`, Mem0) | Mem0 (arXiv:2504.19413) | `knowledge-update`: contradictions overwrite instead of piling up |
| **L2 Bi-temporal triple KG** (new `graph.ts`) | HippoRAG 2 (arXiv:2502.14802) + Zep (arXiv:2501.13956) | `multi-session` (single-pass PPR multi-hop, +12.5% Recall@5 from query-to-triple) and `temporal-reasoning` (valid-time filter, Zep +17pts) |
| **L3 Reflection/insight nodes** (new `reflection.ts`) | Generative Agents (UIST'23) | `multi-session` (pre-aggregated cross-session synthesis) + `single-session-preference` |

### 1.2 Why this exact merge (justifications)

- **PPR over iterative LLM hops.** HippoRAG 2 shows a *single* Personalized PageRank pass
  over the KG does multi-hop pattern completion (A–B, B–C surfaces C from a query about A)
  with no iterative LLM calls. At our scale (thousands of nodes) power iteration is sub-ms,
  so we get multi-hop reasoning at near-zero latency. This is the single biggest win on the
  hardest category (`multi-session`).
- **Query-to-triple seeding, not NER-to-node.** HippoRAG 2's ablation attributes +12.5%
  Recall@5 to embedding the *full query* and matching against triple embeddings, vs. v1's
  entity linking. We adopt it; the existing `entities[]` co-occurrence becomes a fallback
  only.
- **Reranker as recognition-memory filter.** HippoRAG 2 uses an LLM to filter retrieved
  triples before seeding. We already have a cross-encoder (`reranker.ts`); reusing it as
  the filter is cheaper than an extra LLM call and loses ~nothing (their "w/o Filter"
  ablation is only −0.7 avg).
- **Bi-temporal valid time (Zep), not in-place UPDATE.** Our current `UPDATE`/`DELETE`
  mutates in place and *loses history*. Zep's insight: close the old edge's valid window
  (`tInvalid = newFact.tValid`), never hard-delete. This is what lets us answer "what was
  true *before* X" (temporal) while still returning the latest value (knowledge-update).
  Critical: **`tValid` is world/event time, distinct from `createdAt` (ingestion time)** —
  the load-bearing distinction LongMemEval's temporal questions require.
- **Reflection by dedup-synthesis, not destructive merge.** The 2026 human-inspired paper
  found agglomerative merging *destroys* the factual detail abstention/temporal need. So
  reflection only *synthesizes new insight nodes* citing evidence; consolidation only
  *dedups* (cosine > 0.56), never merges raw facts.
- **Router-gated PPR.** HippoRAG 2 finds simple QA gets *no* benefit from the graph.
  `router.ts` already gates the expensive path. We keep simple queries on pure
  vector+rerank — no PPR latency, no regression on `single-session-user`.

### 1.3 Config object (one place, harness-sweepable)

Add to `src/types.ts`, next to `DEFAULT_WEIGHTS`:

```ts
export interface TarsConfig {
  enabled: boolean;          // master flag for the whole L2/L3 stack (ablation A/B)
  tauSynonym: number;        // synonym edge cosine threshold      (HippoRAG: 0.8)
  pprDamping: number;        // PPR damping d                      (HippoRAG: 0.5)
  pprIters: number;          // power-iteration cap                (50)
  pprEpsilon: number;        // L1 convergence threshold           (1e-6)
  topkTriples: number;       // query-to-triple candidates         (5)
  phraseSeedCap: number;     // max phrase seeds into reset vector (5)
  passageWeight: number;     // passage-node reset weight w        (HippoRAG Table 5: 0.05)
  filterThreshold: number;   // recognition-memory rerank cutoff   (0.5)
  dedupCosine: number;       // consolidation dedup threshold      (0.56)
  tauAbstain: number;        // abstention score gate              (0.4, sweep on dev)
  reflectInsightCap: number; // max insights synthesized per session (3)
}

export const DEFAULT_TARS: TarsConfig = {
  enabled: true, tauSynonym: 0.8, pprDamping: 0.5, pprIters: 50, pprEpsilon: 1e-6,
  topkTriples: 5, phraseSeedCap: 5, passageWeight: 0.05, filterThreshold: 0.5,
  dedupCosine: 0.56, tauAbstain: 0.4, reflectInsightCap: 3,
};
```

---

## 2. Module-by-module changes

### 2.1 `src/types.ts` — extend `Memory`, add KG types

All new `Memory` fields are **optional** so the eval `.memcache` and `import()` still load.

```ts
export interface Memory {
  // ... existing fields unchanged ...

  /** Node kind. Defaults to 'fact' for legacy/extracted memories, 'episode' for raw turns. */
  type?: "episode" | "fact" | "insight";

  /** Triples extracted from this memory's text (HippoRAG 2 OpenIE). */
  triples?: { s: string; r: string; o: string }[];

  /** WORLD/EVENT time the content refers to (ms). DISTINCT from createdAt (ingestion time).
   *  Resolved from the turn's session date + any in-text date. null => treat as always-valid. */
  eventTime?: number | null;

  /** Bi-temporal VALID window (Zep). When this fact became / stopped being true in the world. */
  tValid?: number | null;
  tInvalid?: number | null;

  /** false => superseded/tombstoned. Kept queryable for "what was true before" questions. */
  valid?: boolean;
  supersededBy?: string;

  /** For type:'insight' — the raw memory ids it was synthesized from (auditable). */
  evidenceIds?: string[];
}
```

Add KG-internal types (used by `graph.ts`; not stored in the vector store):

```ts
export interface RelationEdge {
  id: string;
  src: string;            // normalized phrase node key
  dst: string;            // normalized phrase node key
  label: string;          // the relation r
  memoryId: string;       // provenance: the passage node this came from
  factEmbedding: number[];// embedding of "s r o" string (for query-to-triple)
  // bi-temporal stamps (Zep):
  tValid: number | null;  // world time (= source memory.eventTime)
  tInvalid: number | null;
  tCreated: number;       // ingestion time
  tExpired: number | null;// logical-deletion time
}
```

### 2.2 `src/engine/extractor.ts` — emit triples + validAt

Additive change to the prompt and `ExtractionResult`. Empty triples ⇒ falls back to today's
entity-only behavior (graceful degrade for chatty dialogue where OpenIE is weak).

Add to `ExtractionResult` in `types.ts`:
```ts
export interface ExtractionResult {
  // ... existing ...
  triples?: { s: string; r: string; o: string }[];
  validAt?: string | null;  // ISO date, relative ("last week"), or null
}
```

Append to the `SYSTEM` prompt:
```
- For each fact also emit "triples": atomic (subject, relation, object) statements that
  capture its relations, e.g. {"s":"user","r":"lives in","o":"Berlin"}. Use the resolved
  noun for pronouns (no "he"/"it"). Omit if none apply.
- If the fact refers to a time/date, emit "validAt" as an ISO date (YYYY-MM-DD) or a relative
  phrase ("last week"); else null. This is WHEN THE FACT BECAME TRUE, not now.
```

In the `.map()` that builds results, carry `triples` (array-guarded) and `validAt`.
**Date resolution** happens in `memoryAgent`, not here, because only the agent knows the
turn's session date (see §3.1).

### 2.3 `src/engine/graph.ts` — rebuild into the bi-temporal triple KG + PPR

Replace the two co-occurrence maps with a typed multi-node graph. **Keep the
`link`/`unlink`/`neighbors`/`stats` signatures** so nothing else breaks; add `pageRank` and
`addTriples`.

```ts
export class MemoryGraph {
  // phrase nodes: normalized phrase -> set of passage (memory) ids that contain it
  private phraseToMemories = new Map<string, Set<string>>();
  private memoryToPhrases  = new Map<string, string[]>();   // = old memoryToEntities, kept
  // relation edges, indexed for fast contradiction lookup by unordered entity pair
  private edges    = new Map<string, RelationEdge>();
  private byPair   = new Map<string, Set<string>>();         // "a|b" -> edge ids (a<b sorted)
  private bySrc    = new Map<string, Set<string>>();         // phrase -> outgoing edge ids
  // synonym edges: phrase -> [{phrase, weight=cosine}]
  private synonyms = new Map<string, { to: string; w: number }[]>();
  private phraseEmb = new Map<string, number[]>();           // cached phrase embeddings

  private norm(e: string) { return e.trim().toLowerCase(); }
  private pairKey(a: string, b: string) { return a < b ? `${a}|${b}` : `${b}|${a}`; }

  // ---- WRITE ----
  // entities = the phrase nodes for this passage (= memory.entities ∪ triple endpoints)
  link(memoryId: string, entities: string[]): void { /* same shape as today: build
      phraseToMemories + memoryToPhrases; idempotent unlink first */ }

  /** Add relation edges from a memory's triples. Caller supplies per-triple "s r o" embeddings
   *  and the bi-temporal stamps. Also lazily builds synonym edges for any NEW phrase. */
  addTriples(memoryId: string, edges: Omit<RelationEdge,"id">[], phraseEmbeds: Map<string,number[]>): void

  /** Build synonym edge phrase~other when cosine > tauSynonym, against existing phraseEmb. */
  private linkSynonyms(phrase: string, emb: number[], tau: number): void

  unlink(memoryId: string): void { /* drop passage node, its phrase memberships, AND any
      relation edge whose memoryId === this id; clean byPair/bySrc; drop now-orphan phrase
      embeddings. Keeps DELETE consistent so stale facts can't resurface in PPR. */ }

  /** IDF-like specificity s_i = 1/|passages containing phrase i|. */
  specificity(phrase: string): number {
    const n = this.phraseToMemories.get(phrase)?.size ?? 1;
    return 1 / n;
  }

  neighbors(seedIds: string[], limit?: number): string[] { /* UNCHANGED 1-hop fallback */ }
```

#### 2.3.1 `pageRank` — the retrieval-time graph algorithm

This is the core. In-memory power iteration over the **undirected** union of relation +
synonym + context edges. No dependencies.

```ts
/**
 * Personalized PageRank (HippoRAG 2). `reset` is the personalization vector over node ids
 * (phrase keys AND passage/memory ids), already normalized to sum 1. Returns stationary
 * scores for every node touched.
 *
 *   x_{t+1}[n] = d * reset[n] + (1-d) * Σ_{m ~ n}  x_t[m] * w(m,n) / outdeg(m)
 *
 *   d = damping (0.5 — HippoRAG keeps mass near seeds, vs web PageRank's 0.15)
 *   edges are undirected; weights: context & relation = 1, synonym = cosine.
 */
pageRank(reset: Map<string, number>, opts: { d: number; iters: number; eps: number }): Map<string, number> {
  // 1. Build adjacency over ALL three edge types as Map<node, {nbr, w}[]>.
  const adj = new Map<string, { nbr: string; w: number }[]>();
  const push = (a: string, b: string, w: number) => {
    (adj.get(a) ?? adj.set(a, []).get(a)!).push({ nbr: b, w });
  };
  // context edges: passage(memoryId) <-> each of its phrases  (weight 1, both directions)
  for (const [mid, phrases] of this.memoryToPhrases)
    for (const p of phrases) { push(mid, p, 1); push(p, mid, 1); }
  // relation edges: phrase(src) <-> phrase(dst)  (weight 1, both directions)
  for (const e of this.edges.values()) { push(e.src, e.dst, 1); push(e.dst, e.src, 1); }
  // synonym edges: phrase <-> phrase  (weight cosine, both directions)
  for (const [p, syns] of this.synonyms)
    for (const s of syns) { push(p, s.to, s.w); push(s.to, p, s.w); }

  // 2. Precompute out-weight (degree) per node for column normalization.
  const outW = new Map<string, number>();
  for (const [n, nbrs] of adj) outW.set(n, nbrs.reduce((s, e) => s + e.w, 0) || 1);

  // 3. Power iteration. Init x = reset (so dangling nodes start cold).
  let x = new Map(reset);
  const nodes = [...adj.keys()];
  for (let it = 0; it < opts.iters; it++) {
    const next = new Map<string, number>();
    // teleport term
    for (const [n, r] of reset) next.set(n, opts.d * r);
    // propagation term: each node pushes its mass to neighbors, normalized by its out-weight
    for (const n of nodes) {
      const xn = x.get(n) ?? 0;
      if (xn === 0) continue;
      const share = (1 - opts.d) * xn / outW.get(n)!;
      for (const { nbr, w } of adj.get(n)!)
        next.set(nbr, (next.get(nbr) ?? 0) + share * w);
    }
    // renormalize to sum 1 (guards numeric drift) and check L1 convergence
    let sum = 0; for (const v of next.values()) sum += v;
    if (sum > 0) for (const [k, v] of next) next.set(k, v / sum);
    let delta = 0;
    for (const k of new Set([...x.keys(), ...next.keys()]))
      delta += Math.abs((next.get(k) ?? 0) - (x.get(k) ?? 0));
    x = next;
    if (delta < opts.eps) break;
  }
  return x;  // read out passage-node (memory id) scores in the retriever
}
```

Complexity: O(iters · |edges|). At ~10³–10⁴ nodes and ~50 iters this is sub-millisecond,
so query latency stays dominated by the embed + rerank calls we already pay.

### 2.4 `src/engine/retriever.ts` — replace 1-hop expansion with the PPR pipeline

On `opts.useGraph`, replace the current `graph.neighbors()` block (lines 69–81) with the
six-step pipeline. Everything *after* candidate generation (scoreMemory + packing) is
unchanged, so PPR scores flow into the existing linear scorer as the `relevance` component.

The retriever needs three new inputs threaded through `RetrieveOptions`: the `TarsConfig`,
a triple index (array of `{memoryId, text, emb}` for query-to-triple), and the query's
**temporal anchor** `tQuery` (from the router, §2.6).

```ts
if (opts.useGraph && graph && opts.tars?.enabled) {
  const C = opts.tars;

  // A. Query-to-triple: cosine(queryVec, triple.emb) over the triple index -> top-k.
  const tripCand = tripleIndex
    .map((t) => ({ t, s: cosine(queryVec, t.emb) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, C.topkTriples);

  // B. Recognition-memory filter: rerank the triple strings, keep > filterThreshold.
  let kept = tripCand;
  if (reranker && tripCand.length) {
    try {
      const rel = await reranker.rerank(query, tripCand.map((c) => c.t.text));
      kept = tripCand.filter((_, i) => (rel[i] ?? 0) >= C.filterThreshold)
                     .map((c, i) => ({ ...c, s: rel[i] ?? c.s }));
    } catch { /* keep cosine-ranked tripCand on rerank failure */ }
  }

  // C. Dense passage seeds (already have `candidates` from store.search above).

  // D. Build reset vector over phrase + passage nodes.
  const reset = new Map<string, number>();
  //   phrase seeds: each phrase in a kept triple gets score * specificity, capped.
  const phraseScores = new Map<string, number>();
  for (const { t, s } of kept) {
    for (const ph of [norm(t.s), norm(t.o)]) {
      const cur = phraseScores.get(ph) ?? 0;
      phraseScores.set(ph, Math.max(cur, s * graph.specificity(ph)));
    }
  }
  for (const [ph, sc] of [...phraseScores].sort((a,b)=>b[1]-a[1]).slice(0, C.phraseSeedCap))
    reset.set(ph, (reset.get(ph) ?? 0) + sc);
  //   passage seeds: every dense hit, down-weighted by w=0.05 (HippoRAG Table 5).
  for (const c of candidates)
    reset.set(c.memory.id, (reset.get(c.memory.id) ?? 0) + C.passageWeight * (c.similarity + 1) / 2);
  //   normalize to sum 1
  let z = 0; for (const v of reset.values()) z += v;
  if (z > 0) for (const [k, v] of reset) reset.set(k, v / z);

  // E. Run PPR.
  const ppr = graph.pageRank(reset, { d: C.pprDamping, iters: C.pprIters, eps: C.pprEpsilon });

  // F. Temporal filter (Zep). Keep only memories whose supporting fact is active at tQuery.
  //    (memory.valid !== false) && activeAt(memory, tQuery). For knowledge-update/latest,
  //    tQuery = now; for point-in-time, tQuery = parsed date.
  const activeAt = (m: Memory, T: number) =>
    m.valid !== false &&
    (m.tValid == null || m.tValid <= T) &&
    (m.tInvalid == null || m.tInvalid > T);

  // G. Rank passage nodes (= memory ids) by PPR stationary score; rebuild candidate pool.
  const seen = new Set(candidates.map((c) => c.memory.id));
  const pprRanked: { memory: Memory; similarity: number; ppr: number }[] = [];
  for (const [nodeId, score] of ppr) {
    const m = store.get(nodeId);                 // only passage nodes resolve to a Memory
    if (!m) continue;
    if (tQuery != null && !activeAt(m, tQuery)) continue;
    pprRanked.push({ memory: m, similarity: cosine(queryVec, m.embedding), ppr: score });
    seen.add(m.id);
  }
  pprRanked.sort((a, b) => b.ppr - a.ppr);
  // candidates become the PPR-ranked set; PPR score is the relevance signal into scoreMemory.
  candidates = pprRanked.slice(0, opts.candidates).map((p) => ({ memory: p.memory, similarity: p.similarity }));
  // stash p.ppr keyed by id so the relevance array below uses it instead of cosine/rerank.
}
```

Then the existing relevance/rerank/`scoreMemory`/packing tail runs unchanged. For the PPR
path, feed the (min-max normalized) PPR score as `relevance` into `scoreMemory` so recency/
importance/frequency stay as tie-breaks.

**Abstention gate** (all paths, before packing): if the top relevance (PPR or rerank) <
`tars.tauAbstain`, set a `result.abstain = true` flag the answerer reads to emit "I don't
have that information." (§2.5 router decides whether to trust it per category.)

### 2.5 `src/engine/reranker.ts` — no code change

Reused unchanged in two roles: (a) recognition-memory triple filter (step B), (b) final
passage relevance. Both already go through `rerank(query, docs)`.

### 2.6 `src/engine/router.ts` — temporal sub-routing + abstention + assistant fallback

Extend `QueryKind` and `RouteDecision`; keep the zero-dependency heuristic.

```ts
export type QueryKind = "simple" | "multihop" | "temporal-point" | "temporal-latest" | "assistant";

export interface RouteDecision extends RouteBase {
  kind: QueryKind;
  useRerank: boolean;
  useGraph: boolean;
  /** Temporal anchor for the valid-time filter: a parsed date (point-in-time) or now (latest). */
  tQuery: number | null;
  /** Prefer L0 raw episodes (assistant-recall) — bypass the KG to guard the regression category. */
  preferEpisodes: boolean;
  /** Apply the abstention gate (off for assistant/simple where recall is near-ceiling). */
  abstainGate: boolean;
}
```

Routing logic:
- **assistant-recall** (`/what did you (say|tell|recommend|suggest)\b/i`, "your response",
  "you mentioned") ⇒ `preferEpisodes=true`, `useGraph=false`. Guards the Zep regression.
- **temporal** (existing `TEMPORAL` regex). Sub-split:
  - explicit date / "in <year>" / "at the time" ⇒ `temporal-point`, parse the date →
    `tQuery = parsed`.
  - "latest", "now", "currently", "still" ⇒ `temporal-latest`, `tQuery = now`.
  - `useGraph = true` (run PPR then temporal filter).
- **multihop** (existing): `useGraph=true`, `tQuery=now` (only filters out tombstoned).
- **simple**: unchanged fast path, `useGraph=false`, `tQuery=null`, `abstainGate=true`.

Date parsing is a small deterministic helper (`parseQueryDate(query, questionDate)`): match
`YYYY`, `Month YYYY`, `YYYY-MM-DD`; resolve relative ("last year") against `questionDate`
when the harness supplies it (it's in `LongMemInstance.question_date`). On failure return
null ⇒ filter degrades to "tombstoned only", never wrongly drops everything.

### 2.7 `src/engine/scorer.ts` — soft retention gate

One change: multiply the final score by a soft retention gate instead of letting recency
dominate. Pass `retention` in (computed in retriever via `forgetting.retention`):

```ts
const score = (w.relevance*rel + w.recency*rec + w.importance*imp + w.frequency*freq)
            * (0.5 + 0.5 * retention);   // faded memories down-weighted, never zeroed
```

This fixes the documented bug (near-constant ingestion-time recency drowning relevance) and
protects abstention evidence from being hard-zeroed. Insight nodes and tombstoned temporal
edges use `retention = 1` (exempt).

### 2.8 `src/engine/forgetting.ts` — soft gate + exemptions

Math unchanged. Two behavioral changes, both in `memoryAgent.forget()` / `sweep()` callers:
- `sweep()` never returns ids where `m.type === "insight"` or `m.valid === false`
  (tombstones stay queryable for "what was true before").
- Archiving stays reversible (already archives, doesn't destroy).

### 2.9 `src/engine/memoryAgent.ts` — wire write path, invalidation, reflection

`remember(turn, meta)` gains four additive steps. **`meta.sessionDate`** (ISO) is threaded
from the harness so `eventTime`/`tValid` are real session dates, not wall clock.

```ts
async remember(turn, meta = {}) {
  const now = this.clock();
  const sessionTime = parseDate(meta.sessionDate as string) ?? now;  // §3.1
  // ... existing related-lookup + extractMemories (now returns triples + validAt) ...

  for (...writeOps...) {
    // resolve event/valid time: explicit validAt (abs or relative-to-sessionTime) else sessionTime
    const eventTime = resolveValidAt(op.validAt, sessionTime);
    // ADD/UPDATE build the Memory with: type:'fact', eventTime, tValid:eventTime,
    //   tInvalid:null, valid:true, triples: op.triples
    // embed fact text AND each "s r o" string in the SAME batched embed call
    // graph.link(id, entities ∪ tripleEndpoints); graph.addTriples(id, edges, phraseEmbeds)
    // push triples to this.tripleIndex (for query-to-triple)

    // NON-DESTRUCTIVE invalidation on UPDATE/DELETE (replaces in-place mutate / store.delete):
    if (op.op === "UPDATE" || op.op === "DELETE")
      await resolveAndInvalidate(this, newMemory, op.targetId);  // §3.3
  }
}
```

Add a `reflect(sessionId)` method called at **session close** by the harness (§3.4), and an
`endSession()` that triggers reflect + consolidate. `recall()` signature is unchanged; it
now passes `this.tars`, `this.tripleIndex`, and the router's `tQuery`/`preferEpisodes` into
`retrieve()`.

`import()` (eval cache) must persist/rehydrate the new fields and rebuild the triple index +
KG triples from `m.triples` — so cached ablations don't re-spend tokens.

---

## 3. Write path, tiering, consolidation, reflection, forgetting

### 3.1 Session-date timestamps (load-bearing for temporal)

The harness has `instance.haystack_dates[]` (per session) and `question_date` but currently
**ignores them**. Thread them:

- In `runHarness.ingest*`, pass `meta: { sessionDate: instance.haystack_dates?.[sessionIdx] }`
  into `remember`/`rememberRaw`.
- `resolveValidAt(validAt, sessionTime)`:
  - `validAt` is null ⇒ `eventTime = sessionTime`.
  - `validAt` is an ISO/parseable absolute date ⇒ that date.
  - `validAt` is relative ("last week", "in 2019") ⇒ resolve against `sessionTime`.
  - parse failure ⇒ fall back to `sessionTime` (never null-out silently).
- `createdAt` stays wall-clock ingestion; `eventTime`/`tValid` are world time. The temporal
  filter (§2.4 F) keys on `tValid`, not `createdAt`.

### 3.2 Triple extraction & node-linking (write)

Per ADD/UPDATE fact: (1) extractor returns `triples`; (2) embed fact text + each `"s r o"`
string in one batched `provider.embed` call; (3) `graph.link(id, entities ∪ tripleEndpoints)`
builds context edges; (4) `graph.addTriples` builds relation edges (with bi-temporal stamps)
and lazily adds synonym edges for new phrases (`cosine > tauSynonym`); (5) push triples to
`tripleIndex`. Empty triples ⇒ only context edges (today's behavior) — safe degrade.

### 3.3 Non-destructive invalidation (`src/engine/invalidation.ts`, new)

Repurpose Mem0's UPDATE/DELETE signal into Zep's close-the-window:

```ts
async function resolveAndInvalidate(agent, newMem, targetId?) {
  // candidate edges sharing an entity pair with newMem's triples (byPair index)
  const candidates = collectEdgesByPair(agent.graph, newMem.triples);
  if (!candidates.length && targetId) candidates.push(...edgesOf(targetId));
  if (!candidates.length) return;
  // ONE batched LLM call: "Does NEW fact contradict any of these EXISTING facts? Return ids."
  const contradicted = await llmContradiction(agent.provider, newMem, candidates);
  for (const e of contradicted) {
    if (overlaps(e, newMem)) {            // valid windows overlap
      e.tInvalid = newMem.tValid ?? agent.clock();
      e.tExpired = agent.clock();
      const old = agent.store.get(e.memoryId);
      if (old) { old.valid = false; old.supersededBy = newMem.id; old.tInvalid = e.tInvalid;
                 agent.store.upsert(old); }  // TOMBSTONE, not delete
    }
  }
}
```

The old `store.delete` path is reserved only for true NOOP duplicates. This is the edge over
append-only HippoRAG/A-MEM (knowledge-update) *and* over our own old in-place UPDATE (which
lost the history temporal questions need). Batch related edges into one LLM call to keep
ingestion cheap; it fires only on UPDATE/DELETE candidates.

### 3.4 Reflection (`src/engine/reflection.ts`, new) — session close

```ts
async function reflect(agent, sessionId) {
  const sessionFacts = agent.allMemories().filter((m) => m.meta.sessionId === sessionId
                                                       && m.type === "fact");
  // cluster by KG connected component over relation edges (shared phrases)
  for (const cluster of connectedComponents(agent.graph, sessionFacts)) {
    // 1 LLM call: "Given these statements, what are the 2-3 most salient high-level questions?"
    const qs = await genQuestions(agent.provider, cluster);
    for (const q of qs) {
      const ev = await agent.recall(q, { reinforce: false });        // over the WHOLE store
      // 1 LLM call: synthesize insights formatted "insight (because of id1,id3)"
      const insights = await synthesize(agent.provider, q, ev.selected);
      for (const ins of insights.slice(0, agent.tars.reflectInsightCap)) {
        // dedup vs existing insights (cosine > dedupCosine); skip near-duplicates
        const m: Memory = { id, text: ins.text, type: "insight", evidenceIds: ins.evidenceIds,
                            importance: 0.7, valid: true, eventTime: null, /* exempt from filter */ ... };
        agent.store.upsert(m); agent.graph.link(m.id, entitiesOf(ins.text));
      }
    }
  }
}
```

Insights re-enter L1/L2 as first-class passage nodes ⇒ PPR can land directly on a
pre-aggregated cross-session answer. Capped + deduped to prevent insight explosion; every
insight cites `evidenceIds` (auditable, never invents content/timestamps).

### 3.5 Consolidation (`src/engine/consolidate.ts`, new) — session close

- **Dedup, never merge**: near-identical facts at `cosine > dedupCosine` (0.56) ⇒ keep the
  one with higher `importance × retention`, `unlink` the other. (2026 finding: merging
  destroys detail.)
- **Tombstones & insights exempt** from pruning.
- Prune only `type:'episode'` nodes where `importance × retention < floor && accessCount==0
  && age > grace`.

### 3.6 Ebbinghaus forgetting (kept, soft)

`retention = exp(-Δt/S)`, S reinforced on recall (unchanged). Now used as: (a) soft score
gate `(0.5 + 0.5·retention)` in `scorer.ts`, (b) eviction signal in `sweep`. Tombstones and
insights are exempt. This makes the system a *memory* (stale facts fade, latest wins) rather
than a static index — which HippoRAG/Zep lack.

---

## 4. Phased ablation plan on LongMemEval

Each phase is a single config/env flag so the harness A/Bs without code surgery. **Use the
`.memcache` (extend it to persist the new fields) so re-ranking experiments don't re-ingest.**
Run each phase on the same instance subset (`EVAL_LIMIT`), full `longmemeval_s.json` for the
final numbers.

| Phase | Flag | What's on | Hypothesis (which category moves) |
|---|---|---|---|
| **P0 raw** | `INGEST_MODE=raw`, `tars.enabled=false` | L0 only, vector+rerank | baseline; near-ceiling on single-session-* |
| **P1 +semantic** | `INGEST_MODE=hybrid`, `tars.enabled=false` | L0+L1 Mem0 facts | knowledge-update ↑ (UPDATE/DELETE), preference ↑ |
| **P2 +graph/PPR** | `tars.enabled=true`, reflection off, invalidation off | + L2 triple KG + PPR | **multi-session ↑↑** (single-pass multi-hop) |
| **P3 +temporal** | + invalidation + valid-time filter | bi-temporal edges | **temporal-reasoning ↑↑**, knowledge-update ↑ |
| **P4 +reflection** | + `reflect()` at session close | + L3 insights | multi-session ↑, preference ↑ |
| **P5 +forgetting** | + soft gate + consolidation | full stack | store size ↓, no accuracy regression; abstention ↑ via gate |

**Metrics to report every phase** (the harness already prints most):
1. **Accuracy overall + per question_type** (all 6 + abstention). This is the primary
   signal — each layer must move *its* target category without regressing others.
2. **Latency p50 / p95** of `recall()` (the harness prints this). P2 must show PPR adds
   negligible latency (sub-ms) vs P1; only the rerank/embed calls move it.
3. **Tokens injected/query** (avg, the harness prints this). Should *drop* P0→P1 (facts are
   denser than raw turns) and stay flat after.
4. **Stored-memory count** (`agent.stats().active`). P1 < P0 (extraction compresses); P5 <
   P4 (consolidation dedups). Report KG `{edges, phrases}` from `graph.stats()` at P2+.
5. **Per-phase decision rule**: a layer "earns its place" iff it improves its target
   category by a margin exceeding the noise on a held-out subset **and** regresses no other
   category by more than that margin. If P4 reflection regresses abstention (insight
   hallucination), gate it off for `abstention`-flagged routes and re-measure.

Also keep the harness's existing **gold-in-store diagnosis** (`goldInStore`) per failure —
it disambiguates extraction misses (ABSENT) from retrieval misses (EXACT/PARTIAL), telling
you whether the failing layer is write-path or read-path.

---

## 5. Adversarial section — how this could FAIL to beat plain retrieval, and early detection

1. **Triple extraction collapses on chatty, pronoun-heavy dialogue.** HippoRAG's home turf
   is Wikipedia; coref ("he", "it", "the puppy") is far worse in dialogue. Bad triples ⇒ bad
   edges ⇒ PPR mass flows to noise, *worse* than vector.
   - *Detect early*: at P2, log avg triples/fact and the fraction of triples whose endpoints
     match no other node (orphan rate). If multi-session doesn't beat P1, dump 20 KGs and
     eyeball edge quality. **Mitigation already in spec**: feed the extractor prior-turn
     context for coref; recognition-memory rerank filter drops bad triples before seeding;
     empty-triple fallback degrades to today's behavior; L0 raw floor means a missed triple
     never makes the answer unretrievable.

2. **PPR over-smooths — high-degree generic phrases ("user", "work", "like") become hubs**
   that every walk flows through, washing out the needle.
   - *Detect*: inspect top-PPR nodes on multi-session failures; if generic phrases dominate
     the reset/stationary vector, that's it. **Mitigation**: specificity weighting `s_i =
     1/|passages|` already down-weights hubs in the reset; if insufficient, add a degree cap
     (drop synonym/relation edges on phrases with degree > p99) — it's a one-liner in
     `pageRank`'s adjacency build, behind a config flag.

3. **The valid-time filter is only as good as the date normalizer.** A wrong `eventTime`
   silently filters out the correct fact ⇒ temporal *regresses* below vector.
   - *Detect*: at P3, compare temporal-reasoning accuracy with the filter ON vs OFF (it's a
     one-line guard). If OFF > ON, the normalizer is the culprit, not the KG. **Mitigation**:
     `validAt`/`tValid` are nullable (null ⇒ always-active, never filtered); unit-test
     `resolveValidAt` against the LongMemEval date formats; fall back to `sessionTime` on any
     parse doubt; never let reflection overwrite timestamps.

4. **Abstention gate trades hallucination for false-abstain.** Set `tauAbstain` too high and
   you abstain on answerable questions (every other category drops); too low and abstention
   itself doesn't improve.
   - *Detect*: sweep `tauAbstain ∈ {0.2,0.3,0.4,0.5}` on a dev subset and plot abstention
     accuracy vs. the *non-abstention* categories. There's a knee; pick it. **Mitigation**:
     gate only on `abstainGate` routes (off for assistant/simple where recall is
     near-ceiling), and use the soft retention gate (never hard-zero evidence).

5. **Reflection hallucinates insights that spuriously match unanswerable queries** ⇒
   abstention and precision drop.
   - *Detect*: P4 vs P3 abstention delta; if negative, reflection is polluting. Audit via
     `evidenceIds` — insights with no supporting evidence in their cited ids are the
     offenders. **Mitigation**: synthesize-only (never invent), cap `reflectInsightCap=3`,
     dedup at 0.56, and the abstention gate still fires on weak matches.

6. **Single-session-assistant regression (Zep's known failure).** If assistant-recall
   questions route through the KG, extraction-dropped assistant detail tanks the category.
   - *Detect*: P2 vs P0 on `single-session-assistant` specifically. Any drop ⇒ the
     `preferEpisodes` route isn't catching these questions. **Mitigation**: the router's
     assistant-recall branch (`preferEpisodes=true`) bypasses the KG and reads L0 verbatim;
     widen its regex if the category slips.

7. **It's all just a slower rerank.** The null hypothesis: PPR + filter add cost but the
   cross-encoder over a wider candidate set would've done as well. The merge only wins if
   *multi-hop chains the reranker can't see* are the bottleneck.
   - *Detect (the decisive experiment)*: P2 vs a control = **"wide vector + rerank, no
     graph"** (just bump `candidates` to the same pool size PPR explores). If P2 ≈ control on
     multi-session, the graph isn't earning its keep on this dataset — ship P1+temporal only
     and drop L2. This control belongs in the ablation table as the honest baseline for the
     graph layer.

8. **Scale ceiling masks the win.** Brute-force cosine in `InMemoryVectorStore` is O(N) per
   search; on `longmemeval_m` the read path is dominated by store search, not PPR, so latency
   regressions get misattributed.
   - *Detect*: log store-search ms separately from PPR ms in the retriever. **Mitigation**:
     the `VectorStore` interface is already swappable — drop in HNSW behind it when N > ~10⁵;
     unrelated to the graph layer's correctness.

**Bottom line for early kill-decision**: experiment (7) at P2 is the gate. If single-pass
PPR doesn't beat a width-matched rerank on `multi-session`, the L2 graph does not earn its
place on LongMemEval, and the buildable system is **P1 (Mem0 facts) + P3 (bi-temporal
filter) + P5 (forgetting)** — which still captures knowledge-update, temporal, and
abstention wins with far less moving machinery.
