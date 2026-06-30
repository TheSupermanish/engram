# Verification Report — Qwen MemoryAgent

**Date:** 2026-06-29
**Purpose:** Independently stress-test what we've built, run it multiple times, and state plainly
what is genuinely proven vs. what is not. This report is deliberately skeptical of our own claims.

---

## TL;DR

| Claim | Verdict | Strength of evidence |
|---|---|---|
| Code compiles & runs end-to-end on QwenCloud | ✅ Verified | Strong |
| Graph layer surfaces multi-hop facts vector search misses | ✅ Verified | Strong (deterministic unit test, 3/3) |
| LLM judge discriminates right/wrong (not always-true) | ✅ Verified | Strong (negative controls, 7/7) |
| Retrieval discriminates a needle among distractors | ✅ Verified | Moderate (13 memories, lexically easy) |
| System abstains instead of hallucinating | ✅ Verified | Moderate |
| **"100% accuracy"** | ⚠️ **Misleading** | **Weak — trivial self-authored 5-question sample** |
| **System is "best" / competitive on accuracy** | ❌ **NOT verified** | **No external benchmark has been run** |
| Latency is "fast" (sub-second recall) | ✅ Verified for recall step | Moderate (recall only, not full round-trip) |

**Bottom line:** the engineering is sound and the components are unit-verified, but **we have no
credible accuracy claim** because we have not run a single external/standard benchmark. The "100%"
is on five easy questions I wrote myself and must not be reported as a capability result.

---

## 1. What was run, and how many times

| Test | Command | Runs | Result |
|---|---|---|---|
| Type safety | `npm run typecheck` | 3+ | Clean every time (0 errors) |
| Graph mechanism | `npm run test:graph` | 3 | **3/3 PASS, deterministic** (`graphExpanded=1` each time) |
| LongMemEval sample | `npm run eval` | 5 (4 full + 1 partial) | **100% every run**, per-question results identical |
| Negative controls | `npm run verify` | 1 | **7/7 pass** |
| API connectivity/quota | `npm run probe` | multiple | HTTP 200, free-tier quota active |

### Eval latency across runs (recall step only)
| Run | p50 | p95 | Accuracy |
|---|---|---|---|
| 1 | 290ms | 526ms | 100% |
| 2 | 438ms | 523ms | 100% |
| 3 | 263ms | 536ms | 100% |
| 4 | 234ms | 620ms | 100% |

Latency varies run-to-run (network jitter to `dashscope-intl`), but stays in a tight band:
simple path ~220–500ms, reranked path ~440–620ms. Accuracy is perfectly stable — which, given
the triviality of the sample (see §3), is expected and not impressive.

---

## 2. What is genuinely verified ✅

1. **It works end-to-end on real infrastructure.** Extraction, embedding, vector storage,
   routing, reranking (qwen3-rerank), graph expansion, answer generation, and LLM-judging all
   execute against live QwenCloud with no crashes across dozens of invocations.

2. **The graph layer does what it claims.** `test:graph` is deterministic (hand-set embeddings):
   a fact orthogonal to the query embedding is *missed* by vector search (top-3) but *surfaced*
   by entity-graph expansion. 3/3 identical passes. This is a real, repeatable demonstration of
   the mechanism — independent of any LLM noise.

3. **The evaluation is not rigged to pass.** Negative controls (`verify`) prove:
   - the judge returns `false` for a wrong answer and `true` for a right one;
   - it flags a *hallucinated* answer to an abstention question as wrong;
   - retrieval finds a single needle fact buried among 13 distractors;
   - the system abstains ("I don't have that information") on a fact never stored, rather than
     fabricating one.
   A harness that can fail, and demonstrably does on bad input, is trustworthy as a measuring tool.

---

## 3. What is NOT verified, and why the headline number is misleading ⚠️❌

1. **The "100%" is on a self-authored, trivial sample.** The 5 questions in `eval/data/sample.json`
   were written by me, each backed by 1–2 memories whose text nearly contains the answer verbatim.
   Any working retrieval system scores ~100% on this. **It is a smoke test, not a benchmark.**

2. **No external/standard benchmark has been run.** We have *not* run the real `longmemeval_s.json`
   (500 questions, ~50-session haystacks) or LOCOMO or MemoryAgentBench. Therefore:
   - we have **no comparable accuracy number**;
   - we **cannot claim** to beat or match Mem0/Zep/long-context;
   - any "best memory agent" statement is currently **unsupported**.

3. **On the sample, the graph and reranker contributed nothing to accuracy.** `graphExpanded` was
   0 for every harness instance because each instance has so few memories that vector search
   already returns everything. The multi-session question was fixed by an **answerer prompt
   change**, not by v1/v2. The value of rerank+graph is real (see `test:graph`) but is **only
   exercised under load** — which the sample does not provide.

4. **Latency numbers cover the recall step only.** They do *not* include the write-path/ingest
   cost (one extractor LLM call per turn — the dominant cost on real data) or answer generation.
   A full per-query round-trip is larger and unmeasured at scale.

5. **The needle test is lexically easy.** The query shares words with the needle ("production
   database password rotate"), so it's a soft semantic match. We have not tested paraphrased or
   adversarial low-overlap retrieval.

6. **The judge is itself an LLM** (`qwen-flash`). Negative controls show it discriminates, but it
   may carry systematic biases on borderline answers. A real eval should spot-check judge verdicts
   against human labels.

---

## 4. Risks / limitations of the current build

- **In-memory only.** Vector store and graph are process-memory; no persistence to disk/DB yet.
  "Cross-session memory" is demonstrated logically but not across real process restarts.
- **Brute-force vector search.** O(n) cosine; fine for thousands of memories, not millions.
  Interface is ready for HNSW/Qdrant but that swap is unverified at scale.
- **Forgetting is untested under time.** The Ebbinghaus sweep has no test simulating elapsed days;
  `forget()` archived 0 in every run because nothing had decayed.
- **Router is a regex heuristic.** Tuned on a handful of examples; precision/recall of the
  simple-vs-multihop-vs-temporal classification is unmeasured.

---

## 5. To convert this into a real, defensible result

1. **Download `longmemeval_s.json`** and run `LONGMEMEVAL_PATH=... EVAL_LIMIT=20 npm run eval`.
   This is the single most important missing step — our first credible accuracy number.
2. **Run baselines in the same harness** (Mem0/Zep via their SDKs, plus a raw long-context
   answerer) so any "we win" claim is head-to-head, not vendor-self-report.
3. **A/B the components on real data** (rerank on/off, graph on/off) to quantify their actual
   contribution — on the sample they contribute nothing.
4. **Add a time-warp forgetting test** (inject `clock` offsets) to verify decay/archival behave.
5. **Persist the store** and prove recall across an actual restart.

---

## Appendix — reproduce this report

```bash
npm run typecheck      # 0 errors
npm run test:graph     # deterministic PASS
npm run verify         # 7/7 negative controls
for i in 1 2 3; do npm run eval; done   # 100% on the (trivial) sample, stable
```
