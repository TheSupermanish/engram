# Building the Best & Fastest Memory Agent — Technical Design Document

**Track:** MemoryAgent — persistent, queryable memory that accumulates experience, remembers user preferences, and makes increasingly accurate decisions across multi-turn / cross-session interactions.

**Scope:** (1) efficient memory storage & retrieval, (2) timely forgetting of stale information, (3) recall of critical memories within a limited context window.

**Status:** Research-backed design recommendation. Every quantitative claim below is tagged with a verification verdict from an adversarial fact-check pass (`✓ confirmed`, `⚠ contested`, `✗ refuted — do not cite`).

> **Method note.** This document is the synthesis of a deep-research pass: 5 search angles → 22 sources fetched → 107 candidate claims → 25 adversarially verified (3-vote, needs 2/3 to kill). 20 claims confirmed, 5 killed. Vendor self-reported "we win on LOCOMO" numbers are explicitly marked contested. Sources are listed at the end with quality grades.

---

## 1. Executive summary — what to build

The evidence converges on a **hybrid, tiered architecture**, not a single index:

1. **Tiered memory hierarchy** (working / short-term → mid-term → long-term), OS-style, with promotion between tiers. This is the single most consistent design across winning systems (MemoryOS, Generative Agents, MemGPT, FadeMem). `✓`
2. **Extraction-based long-term memory as the default retrieval path** (Mem0-style: an LLM distills each turn into compact fact "memories" with ADD/UPDATE/DELETE/NOOP operations) — this is the **latency/cost sweet spot**: ~91% lower p95 latency and >90% fewer tokens than stuffing full context, at competitive accuracy. `✓ (latency 3-0)` `⚠ (accuracy contested)`
3. **A graph layer used *selectively*** (only for temporal / multi-hop / relational queries), not by default — it buys ~2–3 accuracy points but costs ~3× search latency and ~2× tokens. `✓`
4. **Principled forgetting**: importance-weighted Ebbinghaus-style exponential decay (recency + access-frequency + relevance), implemented as a dual-layer fast/slow-decay store. `✓`
5. **Token-budget recall**: rerank-then-retrieve + extractive (not abstractive) compression to fit a hard token budget without accuracy loss. `✓`

**The single most important principle, verified:**

> **"Long context is not memory."** Simply expanding the context window is *not* a substitute for a memory architecture. Models that score near-perfect on simple recall drop to 40–60% on tasks requiring selective retrieval and active management. A **retrieval-augmented moderate context window often beats both pure long-context and pure retrieval.** `✓ (2-1)`
> — Du et al. 2026 survey (arXiv:2603.07670); Xu et al. (arXiv:2310.03025)

So: don't win by buying a 1M-token window. Win by retrieving the *right* handful of memories into a moderate window.

---

## 2. Landscape — how the leading systems work

| System | Storage model | Retrieval | Forgetting | Notable result |
|---|---|---|---|---|
| **Mem0** | LLM-extracted fact memories + vector store; two-phase extract→update (ADD/UPDATE/DELETE/NOOP) | Vector / semantic | Dedup on update | LOCOMO LLM-judge ~66.9%; **p50 0.71s / p95 1.44s vs full-context p50 9.87s / p95 17.1s** `✓` |
| **Mem0g** (graph variant) | Above + entity/relationship graph | Graph traversal + vector | — | Temporal reasoning +~2–3 pts but ~3× latency, ~2× tokens `✓` |
| **Zep / Graphiti** | Temporal knowledge graph (bi-temporal: event time + ingestion time) | Graph + semantic, concurrent | Edge invalidation over time | Claims ~75.1% J-score on LOCOMO at p95 search ~0.63s in its rebuttal `⚠ vendor-contested` |
| **MemoryOS** | Three tiers: short-term dialogue chains → mid-term topic segments (heat-scored) → long-term personal memory | Tiered + heat | FIFO STM→MTM; page-organization MTM→LTM | LOCOMO +49.1% F1, +46.2% BLEU-1 over baselines (author-reported) `✓` |
| **MemGPT / Letta** | OS-inspired: main context (RAM) + external store (disk), self-paging | Function-call paging | Eviction by paging | LTI-Bench: 75.6% critical-fact retention at 85.3% storage `✓ (as a baseline in FadeMem)` |
| **MemoryBank** | Memory store + summaries | Semantic recall | **Ebbinghaus curve: R = e^(−t/S)**, strength S reinforced on recall | AAAI 2024; canonical Ebbinghaus-decay implementation `✓` |
| **Generative Agents** | Chronological "memory stream" of NL objects with timestamps | **score = recency + importance + relevance** (weights all 1) | Recency = exponential decay (factor 0.995) per hour since last access | UIST 2023; the foundational scoring formula `✓` |
| **FadeMem** | Dual-layer: slow-decay LML + fast-decay SML | Semantic + decay-weighted | Adaptive `v_i(t)=v_i(0)·exp(−λ_i·(t−τ_i)^β_i)`, λ modulated by importance | 82.1% critical-fact retention at **55% storage** on LTI-Bench (preprint, self-reported) `✓ (retention/storage); ✗ (its LOCOMO multi-hop F1 figure refuted)` |

> **HippoRAG / A-MEM / LangMem / Cognee** appear in the framework landscape but did not surface verified head-to-head numbers in this pass; treat their marketing benchmarks with the same skepticism applied below.

---

## 3. The verified evidence (what you can rely on)

### 3.1 Latency & cost — robust
- **Extraction memory crushes full-context on latency/cost.** Mem0: p50 0.708s / p95 1.440s vs full-context p50 9.870s / p95 17.117s → **~91% lower p95, >90% token savings.** `✓ 3-0` (mechanically expected, uncontested).
- **Vector/ANN retrieval is fast and scales well:** near-logarithmic latency growth with corpus size; **low tens of milliseconds per query** even over millions of items. `✓ (extracted, high importance)`
- **Graph adds real cost:** Mem0g p50 0.476s & ~14k tokens vs base Mem0 p50 0.148s & ~7k tokens. Base Mem0 actually *wins* single-hop (67.1 vs 65.7) and multi-hop (51.2 vs 47.2); graph wins only temporal (58.1 vs 55.5). `✓ 3-0`
- **Abstractive (LLM) compression is a latency trap:** CompAct inflates end-to-end latency to **41.3s** vs 2.18s uncompressed. Avoid LLM-rewrite compression on the hot path. `✓ 3-0`

### 3.2 Accuracy — directionally solid, rankings contested
- **Memory architectures beat raw long-context** on multi-session tasks. `✓`
- **Graph helps relational/multi-hop, vector wins simple lookups.** ORAN RAG benchmark: Hybrid GraphRAG 0.58 > GraphRAG 0.50 > Vector 0.48 factual correctness; but Vector RAG best on *easy* questions (0.61); retrieval effectiveness is **difficulty-dependent.** `✓ 2-1` (caveat: narrow telecom domain, small gaps, no significance testing).
- **Knowledge graphs can give large gains in entity-dense enterprise domains:** Diffbot KG-LM benchmark, LLM 16.7% → +KG 56.2% (3.4×) on 43 enterprise questions. `(extracted, narrow test set — treat as suggestive)`
- **⚠ The Mem0-vs-Zep "SOTA" ranking is actively disputed.** Mem0's own paper (vendor-authored) puts Mem0 66.9% ≈ Zep 66.0% > OpenAI memory 52.9%. Zep's rebuttal alleges misconfiguration and claims a correctly-configured Zep scores **~75.1%** at p95 search ~0.63s. **Both vendors concede LOCOMO is methodologically flawed.** Do not treat any single-vendor LOCOMO number as ground truth.
- **LongMemEval rankings (extracted, not independently re-verified):** Chronos 95.6%, Hindsight 94.6%, Mastra 92.8%, Honcho 90.4%, SuperMemory 81.6%, Zep 71.2%, Mem0 67.6%. Useful as a pointer to *which systems to study*, not as settled truth.

### 3.3 Forgetting & consolidation — works, but still an open problem
- **Importance-weighted exponential decay retains critical facts at far lower storage.** Three converging designs: FadeMem (dual-layer adaptive decay), MemoryBank (R = e^(−t/S), Ebbinghaus), Generative Agents (recency decay 0.995/hr + importance + relevance). `✓ 3-0`
- **⚠ But consolidation/selective forgetting is NOT solved.** Du 2026 survey: "current systems oscillate between hoarding (store everything, drown in noise) and amnesia (compress aggressively, lose rare but vital facts)." MemoryAgentBench: no system masters all four memory competencies; **multi-hop forgetting accuracy ≤7%.** `✓ 3-0` → **Treat forgetting as a tunable, *evaluated* component, not a default you set and forget.**

### 3.4 Recall within a token budget — clear winner
- **Attention-guided extractive compression + rerank-then-retrieve.** AttnComp (EMNLP 2025 Findings): **17× compression while *improving* accuracy +1.9 pts** (the only method tested that improved accuracy; all others dropped ≥3 pts), end-to-end latency **49% of uncompressed** (compress 0.91s + gen 0.16s). `✓ 3-0`
- **Reranking must operate on a small candidate set** to stay within latency budget; sparse (BM25) filter first, then dense scoring on the reduced set. `(extracted, high importance)`

### 3.5 ✗ Refuted — DO NOT cite these
These failed adversarial verification (numbers did not check out against the source):
- ✗ "Mem0 reduces to ~7k tokens vs 26k raw vs 600k+ Zep, saving >90%" (0-3) — the specific token figures are wrong even though the directional savings hold.
- ✗ FadeMem LOCOMO multi-hop F1 29.43 / FCR 85.9% / SRR 0.45 (1-2).
- ✗ The entire arXiv:2603.29194 "three-layer decomposition" paper's headline numbers (retention 56.90%, context-usage 58.40%, false-memory 5.1%) — all three failed (0-3). Do not rely on that paper.

---

## 4. Recommended architecture

```
                         ┌─────────────────────────────────────────────┐
   user turn ──────────▶ │  WORKING MEMORY (in-context, this session)   │
                         │  raw recent turns, FIFO, bounded by tokens   │
                         └───────────────┬─────────────────────────────┘
                                         │  (async) extract salient facts
                                         ▼
                         ┌─────────────────────────────────────────────┐
   WRITE PATH            │  EXTRACTOR (LLM): turn → atomic memories     │
   (off the hot path)    │  ops: ADD / UPDATE / DELETE / NOOP           │
                         │  attach: importance, entities, timestamp     │
                         └───────┬───────────────────────┬─────────────┘
                                 ▼                        ▼
                   ┌──────────────────────┐   ┌─────────────────────────┐
                   │ VECTOR STORE (primary)│   │ GRAPH STORE (selective) │
                   │ embedding + metadata  │   │ entities, relations,    │
                   │ HNSW ANN, ~10-50ms    │   │ bi-temporal edges       │
                   └──────────┬───────────┘   └────────────┬────────────┘
                              │                            │
   READ PATH                  ▼                            ▼
   (hot path,         ┌─────────────────────────────────────────────┐
    token-budgeted)   │  ROUTER: classify query                     │
                      │   simple/lookup  → vector only              │
                      │   temporal/multi-hop/relational → +graph    │
                      └───────────────┬─────────────────────────────┘
                                      ▼
                      ┌─────────────────────────────────────────────┐
                      │  candidate gen → RERANK (cross-encoder)      │
                      │  → score = α·relevance + β·recency-decay     │
                      │            + γ·importance + δ·access-freq    │
                      │  → extractive compression to TOKEN BUDGET    │
                      └───────────────┬─────────────────────────────┘
                                      ▼
                              inject into context → LLM answer

   BACKGROUND JOBS:  decay sweep (Ebbinghaus) · consolidation/summarization · dedup
```

### 4.1 Storage tiers
- **Working memory:** raw turns of the current session, FIFO, hard token cap. Promote salient content out before eviction.
- **Short/mid-term:** recent extracted memories + topic summaries, fast-decay.
- **Long-term:** consolidated, important, slow-decay memories + user-preference profile.

This three-tier shape is the consistent winner (MemoryOS, MemGPT, FadeMem). `✓`

### 4.2 Write path (asynchronous — keep it off the hot path)
1. **Extract** atomic facts from each turn via a cheap LLM (the Mem0 pattern). Output op = ADD / UPDATE / DELETE / NOOP, so contradictions overwrite rather than accumulate.
2. **Score on ingest:** importance (LLM 1–10 or heuristic), entities, timestamp.
3. **Dedup** against nearest neighbors before insert.
4. **Index** into the vector store; if the memory is entity/relationship-rich, also write graph nodes/edges.

### 4.3 Read path (hot path — token-budgeted)
1. **Route the query.** Cheap classifier decides: simple lookup → vector only (fast, ~tens of ms); temporal / multi-hop / "who-knew-what-when" → also hit the graph. Only pay graph cost when it pays off. `✓`
2. **Candidate generation:** hybrid sparse+dense — BM25 filter then dense scoring on the reduced set (good for exact IDs/codes *and* semantic matches). YourMemory's `hybrid = 0.4·BM25 + 0.6·cosine` + BFS graph hop is a concrete reference. `(extracted)`
3. **Rerank** the small candidate set with a cross-encoder.
4. **Final memory score** (Generative-Agents-style linear combination, all weights tunable):

   `score = α·relevance + β·recency_decay + γ·importance + δ·access_frequency`

5. **Compress to budget** with an *extractive* attention-guided compressor (AttnComp pattern), never an abstractive LLM rewrite on the hot path. `✓`

### 4.4 Forgetting (background)
- Each memory carries a retention value with **exponential decay**:
  - Simple/proven: MemoryBank `R = e^(−t/S)`, reset `t` and increment strength `S` on each recall (reinforcement). `✓`
  - Advanced: FadeMem adaptive `v_i(t) = v_i(0)·exp(−λ_i·(t−τ_i)^β_i)`, with λ modulated by importance = relevance + access-freq + recency, in a dual-layer fast/slow store. `✓`
- **Decay sweep** runs as a background job; memories below a threshold are archived (cold) rather than hard-deleted, so "forgotten" ≠ unrecoverable.
- **Consolidate/summarize** clusters of related memories periodically (reflection). Because consolidation is unsolved `✓`, expose decay rates and thresholds as **tunable, A/B-tested parameters** and measure them (Section 5).

---

## 5. How to evaluate (so we can prove we're best AND fastest)

- **Accuracy benchmarks:** LOCOMO (multi-session conversational QA — but know it's flawed and contested), **LongMemEval** (multi-session reasoning, the more discriminating benchmark), **MemoryAgentBench** (the four memory competencies, including *selective forgetting* where everyone fails — a real differentiator if we can move it above ~7%).
- **Latency/cost:** report **p50 and p95** for (a) write/ingest, (b) retrieval search, (c) end-to-end answer; plus **tokens injected per query**. Mem0's table (p50/p95 + token count) is the format to match.
- **Forgetting quality:** critical-fact retention % vs storage % over simulated time (LTI-Bench style: e.g., "X% retention at Y% storage after 30 days").
- **Run neutral, correctly-configured baselines yourself.** The Mem0/Zep dispute proves you cannot trust vendor self-reports — reproduce Mem0, Zep, and a long-context baseline in *your* harness before claiming a win.

---

## 6. Concrete build recommendation (fastest path to "best & fastest")

1. **v0 — extraction + vector + decay (ship this first).** Mem0-style extractor, single vector store (HNSW), Generative-Agents scoring with Ebbinghaus decay, extractive compression to a fixed token budget. This alone gets you the ~91% latency / >90% token win over long-context and is the proven sweet spot. `✓`
2. **v1 — add the query router + selective graph.** Bi-temporal graph (Graphiti-style) hit only for temporal/multi-hop queries. Measure the +2–3 pt vs 3× latency tradeoff on *your* data before defaulting it on. `✓`
3. **v2 — consolidation & adaptive forgetting.** Background reflection/summarization + FadeMem-style adaptive decay; tune against MemoryAgentBench's forgetting tasks — this is where the field is weakest and where we can lead.

**Default to vector/extraction for speed; reach for the graph only when the query demands it; treat forgetting as a measured, tunable subsystem, not a default.**

---

## 6b. Implementation findings (empirical, from running real LongMemEval)

Running the real `longmemeval_s` data (not our toy sample) corrected one assumption:

- **Pure extraction loses verbatim recall.** An extraction-only write path (Mem0-style) silently
  dropped answer facts ("45 minutes each way", a specific degree) — partly because we truncated
  long sessions, partly because LLM extraction compresses away "unimportant"-looking specifics
  that questions later target. On `single-session-user` questions this produced `gold-in-store:
  ABSENT` — the fact was never stored, so no retrieval/ranking could recover it.
- **Conclusion → tiered hybrid is not optional, it's required.** We need an **episodic layer**
  (raw turn/session chunks, indexed verbatim → guarantees recall) UNDER the **semantic layer**
  (LLM-extracted consolidated facts → preferences, knowledge-update, multi-session synthesis).
  This matches MemoryOS's tiered design and the doc's working/episodic/semantic hierarchy.
- **Ranking must be relevance-dominant.** Equal-weighting relevance with recency/importance let a
  near-constant recency term (all memories ingested at ~one time) drown out relevance and surface
  junk. Fixed: relevance weight 6 vs recency 0.5, and rerank (qwen3-rerank) on every query.
- **"Memory agent" ≠ RAG.** Raw indexing alone is just RAG and violates the track's storage-
  efficiency + forgetting criteria. The episodic layer must be paired with consolidation +
  Ebbinghaus forgetting so we don't simply hoard every turn.

### Ablation plan (how we prove each layer earns its place)
Run on `longmemeval_s` via `INGEST_MODE`: `raw` (episodic only) → `extract` (semantic only) →
`hybrid` (both) → hybrid + forgetting + graph. Report per-question-type accuracy + p50/p95 +
tokens + stored-memory count (storage efficiency). The deltas are the evidence that this is a
memory architecture, not a retrieval baseline.

## 7. Open questions (unresolved by the research)

1. Which system is *actually* SOTA on LOCOMO/LongMemEval under a neutral, correctly-configured, independently-reproduced eval? (Mem0-vs-Zep is unresolved; both admit LOCOMO is flawed.)
2. What's the right *query-time policy* for invoking the graph (classifying temporal/multi-hop before paying ~3× latency)?
3. Do importance-weighted decay parameters (λ, β, recency/freq/relevance weights) transfer across domains, and can they be *learned* rather than hand-set? (Selective forgetting is still ≤7% on multi-hop.)
4. What does the *fully integrated* stack (extraction + selective graph + decay + AttnComp + reranking) achieve end-to-end? All published results are per-component; no source measures the full hybrid together. **This is our opportunity — measure it.**

---

## 8. Sources

**Verification legend:** `primary` = paper/benchmark; `blog` = vendor/practitioner; `secondary` = aggregator.

Core architectures & retrieval:
- Mem0 — *Building Production-Ready AI Agents with Scalable Long-Term Memory* (ECAI 2025). arXiv:2504.19413 — `primary` ⚠ vendor-authored.
- Zep rebuttal — *Lies, Damn Lies & Statistics: Is Mem0 Really SOTA in Agent Memory?* blog.getzep.com — `blog` ⚠ vendor rebuttal.
- MemoryOS — *Memory OS of AI Agent* (EMNLP 2025 Oral). arXiv:2506.06326 / aclanthology 2025.emnlp-main.1318.
- ORAN hybrid GraphRAG vs vector benchmark. arXiv:2507.03608 — `primary` (narrow domain).
- Diffbot/FalkorDB KG-RAG accuracy. falkordb.com/blog/graphrag-accuracy-diffbot-falkordb.
- Comparing memory systems (vector/graph/event logs). marktechpost.com (2025-11-10).
- Retrieval latency optimization for production RAG. unstructured.io.
- YourMemory (hybrid BM25+cosine+BFS reference impl). github.com/sachitrafa/YourMemory.

Forgetting / decay / consolidation:
- FadeMem — *Biologically-Inspired Forgetting for Efficient Agent Memory*. arXiv:2601.18642 — `primary` ⚠ recent preprint, self-reported (its LOCOMO F1 figure refuted).
- MemoryBank — *Enhancing LLMs with Long-Term Memory* (AAAI 2024). ojs.aaai.org/.../29946 — Ebbinghaus R=e^(−t/S).
- Generative Agents (UIST 2023). dl.acm.org/10.1145/3586183.3606763 — recency+importance+relevance scoring.
- Memory consolidation overview. hindsight.vectorize.io (2026-05-21).

Long-context vs memory, recall under budget, benchmarks:
- Du et al. — *Memory survey* (2026). arXiv:2603.07670 — "Long context is not memory"; consolidation open problem.
- Xu et al. — *Retrieval meets long context*. arXiv:2310.03025.
- AttnComp — attention-guided context compression (EMNLP 2025 Findings). arXiv:2509.17486.
- MemoryAgentBench. arXiv:2507.05257 — four memory competencies; selective forgetting ≤7%.
- LongMemEval. xiaowu0162.github.io/long-mem-eval.
- LOCOMO. snap-research.github.io/locomo ⚠ methodologically contested.
- SOTA on LongMemEval with RAG. emergence.ai/blog.
- LongLLMLingua (prompt compression). llamaindex.ai blog.

**✗ Do NOT cite:** arXiv:2603.29194 ("three-layer decomposition") — all headline numbers failed verification.

---

*Generated from an adversarially-verified deep-research pass (5 angles, 22 sources, 25 claims verified, 20 confirmed / 5 refuted). Quantitative claims carry verification verdicts inline; rankings from vendor papers are marked contested by design.*
