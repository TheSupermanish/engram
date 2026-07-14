# Associative Constraint Activation for Beyond-Factual Cognitive Memory in LLM Agents

**Working paper / research notes.** Status: experiments in progress. Every number here is either
(a) reproduced from a cited source, or (b) produced by our own runs and tagged REAL / SMOKE / PENDING.
Do not cite a PENDING cell until filled. Newest data wins; see `FINDINGS.md` and `RUNS.md` for the
raw log and `git log` for provenance.

---

## Abstract (draft)

Long-term memory for LLM agents is overwhelmingly evaluated as **factual recall** (LOCOMO), yet the
behavior users actually want — honoring their state, goals, values, and preferences across sessions —
is **cognitive** memory that current systems largely fail at. On LoCoMo-Plus (Li et al., ACL 2026),
retrieval-and-memory systems score ~15–17% while a bare strong LLM reaches ~26%, i.e. bolt-on memory
*hurts* cognitive behavior. The cause is structural: memory systems retrieve by query↔memory
similarity, but cognitively-relevant cues are, by construction, **not** similar to the trigger that
should activate them ("cue–trigger semantic disconnect"). We present **Associative Constraint
Activation (ACA)**: constraints are extracted as typed, first-class memories linked to the *concepts
they govern*, then activated associatively through a concept graph rather than by text similarity,
and injected into context ahead of episodic facts. We build ACA on a zero-dependency TypeScript
memory agent that already reaches a competitive factual baseline (64.5% single-conversation LOCOMO
with cross-encoder reranking). We report an isolated answer-side result and a first
interference-scale result on LoCoMo-Plus, and we document a concrete failure mode of naive
associative retrieval (lexical concept overlap) that motivates concept-level semantic activation.

---

## 1. Problem framing

**Two levels of memory (from LoCoMo-Plus, arXiv:2602.10715, Xi'an Jiaotong Univ. + Tencent, ACL 2026):**
- **Level-1 Factual.** Explicitly-stated info, one well-defined ground-truth answer, graded by
  string/semantic match. This is all of LOCOMO (single-hop, multi-hop, temporal).
- **Level-2 Cognitive.** Implicit **constraints** — `state`, `goal`, `value`, `causal` — that must be
  retained and *applied* to behavior. No single ground-truth answer; graded by **constraint
  consistency** (correct / partial / wrong).

**The core difficulty — cue–trigger semantic disconnect.** LoCoMo-Plus is built by *filtering out*
cue–query pairs with high BM25/embedding similarity (their reported combined rank ≈ 20, similarity
≈ 0.51). So the memory needed ("I'm vegetarian") is deliberately dissimilar to the trigger ("where
should we eat?"). Similarity retrieval therefore cannot surface it.

**Published gap this creates (LoCoMo-Plus Table, reproduced):**

| System | LOCOMo factual (avg) | LoCoMo-Plus (cognitive) | Gap |
|---|---|---|---|
| Mem0 | 57.24 | **15.80** | 41.4 |
| SeCom | 57.53 | 14.90 | 42.6 |
| A-Mem | 59.64 | 17.20 | 42.4 |
| gpt-4o (bare) | 62.99 | 21.05 | 41.9 |
| **gemini-2.5-pro (bare)** | 71.78 | **26.06** (field ceiling) | 45.7 |
| Qwen3-14B (bare) | 59.65 | 19.09 | 40.6 |

Two facts drive this work: (1) cognitive memory is wide open (ceiling 26%); (2) specialized memory
systems (15–17%) do *worse* than bare LLMs, because similarity-based selection discards the
non-similar cue.

**Alignment with the target task.** The challenge motivating this project asks for an agent that
"accumulates experience, remembers user preferences, makes increasingly accurate decisions across
sessions." That is Level-2 cognitive memory, not LOCOMO factual recall.

---

## 2. Contributions

1. **ACA — Associative Constraint Activation.** Typed constraint memories (`kind` ∈
   {state, goal, value, preference}, plus `governs` concept tags) activated through a concept→memory
   graph, bypassing query↔memory text similarity; injected ahead of episodic facts under a separate
   budget; surfaced to the model as labelled standing rules.
2. **A cognitive answering mode** that *applies* constraints to behavior (vs factual-QA abstention).
3. **A negative/limitation result**: naive associative activation via *lexical* concept overlap is
   itself too brittle under the disconnect (it degrades to the standing-importance fallback),
   motivating concept-level *semantic* activation. This mirrors the benchmark's own thesis.
4. **Supporting factual-track work** on the same engine: a soft bi-temporal rank term and an
   audited integrity fix, plus the first measurement that cross-encoder reranking is worth ~+5 pts
   on LOCOMO for this system.
5. **A reproducible, zero-dependency TypeScript implementation** and an offline deterministic proof
   of the mechanism, plus a LoCoMo-Plus harness with an own-model constraint-consistency judge.

---

## 3. Method

### 3.1 Typed constraint memory
Each memory carries `kind` (default `episodic`) and, for constraints, `governs`: 3–6 lowercase
concept tags naming the situations the constraint applies to (e.g. *vegetarian* →
{food, dining, restaurant, cooking, groceries}). The LLM extractor emits both; `isConstraint()`
gates constraint-specific handling. (`src/types.ts`, `src/engine/extractor.ts`.)

### 3.2 Associative activation (the concept bridge)
At write time a constraint is linked in the memory graph to its `governs` concepts
(`graph.link(id, governs)`), giving a concept→memory index (`graph.memoriesForEntities`). At read
time we seed from the query's concepts (and top episodic hits' entities) and activate constraints
that *govern* those concepts — no text similarity involved. A small **standing** set (top-importance
constraints) is a safety net. (`src/engine/constraints.ts`, `src/engine/graph.ts`.)

### 3.3 Dual-path retrieval + cognitive answering
`retrieve()` runs the usual episodic path (vector + BM25 + optional cross-encoder rerank + soft
temporal term), then, when `useConstraints` is on, injects activated+standing constraints **first**
within a separate 30%-of-budget cap, labelled `[STATE]/[GOAL]/[VALUE]/[PREFERENCE]`. Constraints are
excluded from the episodic similarity ranking so they only ever enter via the associative path. A
cognitive answerer applies relevant constraints to its reply (no factual abstention).
(`src/engine/retriever.ts`, `src/eval/answerer.ts::answerCognitive`.)

### 3.4 Supporting: soft bi-temporal rank + integrity
- **Soft temporal fit** (`scorer.temporalFit`): a query time anchor ("in 2022" → ts; "now" →
  "latest") boosts memories by valid-time proximity, as a *soft* rank term (never a hard filter, so
  a fact stated later about an earlier time is not hidden). Grounded in TimeR4 + DyG-RAG.
- **Integrity fix (audited):** `rememberRaw` now retries embeds and reports `{stored, dropped}`; the
  eval refuses to cache a partial ingest (previously a transient blip could silently under-index and
  depress the score non-reproducibly).

---

## 4. Experimental setup

- **Engine:** zero-dependency TypeScript; in-memory vector store (brute-force cosine) + BM25 +
  entity/PPR graph; native `fetch`.
- **Providers:** factual runs = hybrid (Gemini chat + Qwen `text-embedding-v3`) or all-Qwen
  (with `qwen3-rerank`). Cognitive runs = **Vertex Gemini** (`gemini-2.5-flash` chat,
  `gemini-embedding-001` embed) via gcloud ADC, because the Qwen prepaid quota was exhausted
  mid-project (DashScope `insufficient quota`; free developer tier ended 2026-04-15).
- **Factual benchmark:** LOCOMO (`.data/locomo10.json`), 10 conversations, 1540 non-adversarial QA,
  LLM-as-judge.
- **Cognitive benchmark:** LoCoMo-Plus (`.data/locomo_plus.json`), 401 cases, balanced across
  causal/state/goal/value (~100 each), no gold answer. Judge: our own `judgeConstraint`
  (correct=1 / partial=0.5 / wrong=0), so results are an **internal** before/after, **not**
  paper-identical (their judge is gpt-4o-mini; that comparison is future work via their Python harness).
- **Ablation control:** `useConstraints` per-recall override lets ACA-ON and ACA-OFF run over the
  *identical* store.
- **Two eval modes:** *isolated* (one cue per case, no interference — isolates the answer-side value
  of applying a constraint) and *interference* (shared multi-constraint store — tests retrieval
  selectivity; requires the concept-semantic fix, see §6).

---

## 5. Results

### 5.1 Integrity audit (multi-agent, adversarially verified) — REAL
Of 27 audit findings, **3 confirmed** (all reproducibility/disclosure, none inflate the score),
**10 dismissed** as over-reads, **14 verified accurate**. Verdict: the headline factual numbers are
**trustworthy** — the LLM judge is a real call over real data, no gold-answer leakage into
generation, caches store only the ingest index, skips counted in the denominator.

### 5.2 Factual track (LOCOMO) — REAL
| Config | Overall | single | temporal | multi-hop | open-domain | p50 |
|---|---|---|---|---|---|---|
| Full 10-conv, hybrid, raw-episodic floor (F13) | 60.6% (933/1540) | 75.3% | 48.9% | 41.1% | 28.1% | 684ms |
| conv-26, hybrid, NO rerank (F14 baseline) | 59.2% | 75.7% | 62.2% | 31.3% | 30.8% | 192ms |
| **conv-26, qwen + rerank, temporal off (F15)** | **64.5%** (98/152) | 80.0% | 64.9% | 34.4% | **53.8%** | 466ms |

**Finding (F15):** the cross-encoder reranker had **never actually executed** in any prior logged run
(all were hybrid = reranker undefined); enabling it is worth **~+5.3 pts** overall and a large
open-domain jump (30.8→53.8). The +5 is a reranker effect, NOT the temporal feature (which was off).
Note: 60.6% (full 10-conv) and 64.5% (one conv) are not directly comparable.

### 5.3 Cognitive mechanism — offline deterministic proof — REAL
`test:constraint` (no API): under a constructed cue–trigger disconnect, similarity search misses the
`vegetarian` constraint; ACA surfaces it via the `food` concept — even with a *higher-importance
irrelevant* constraint occupying the standing fallback — and injects it into context labelled
`[VALUE]`. Proves the associative path fires independent of the safety net.

### 5.4 Cognitive, isolated mode — SMOKE (N=4, illustrative only)
ACA-ON **100%** vs ACA-OFF **75%** constraint-consistency (+25 pts); retrieval-hit 100%. The lift
comes entirely from the `value` case where the constraint should change the response (ON steers to
direct confrontation; OFF fabricates/misapplies). Non-conflicting triggers pass in both arms. N=4 is
not a result, only a pipeline check.

### 5.5 Cognitive, isolated mode — 40 cases (10/type) — REAL
Command: `MEMORY_PROVIDER=gemini LP_PER_TYPE=10 npx tsx src/eval/locomoPlus.ts` (Vertex Gemini,
`gemini-2.5-flash`; own `judgeConstraint`). Run 2026-07-14.

| relation_type | N | ACA-ON | ACA-OFF | Δ | retrieval-hit |
|---|---|---|---|---|---|
| causal | 10 | 100.0% | 100.0% | 0.0 | 90% |
| state  | 10 | 70.0%  | 80.0%  | **−10.0** | 50% |
| goal   | 10 | 85.0%  | 85.0%  | 0.0 | 100% |
| value  | 10 | 80.0%  | 60.0%  | **+20.0** | 100% |
| **overall** | 40 | **83.8%** | **81.3%** | **+2.5** | 85% |

**Read (honest, mixed):** the aggregate lift is small (+2.5). It is **category-dependent**: ACA
clearly helps where a constraint must *change* the response (**value +20**), is **neutral** where the
trigger does not conflict with the constraint (causal/goal flat — a generic reply is already
"consistent"), and **regresses on state (−10)**. State also has the lowest retrieval-hit (50%),
so the regression co-occurs with the constraint often not being surfaced at all (extraction
mis-typing state cues and/or `governs` mismatch) or, when surfaced, the model over-applying an
only-loosely-relevant state. **Bottleneck = extraction/activation quality, not the injection idea.**

**Critical caveat — absolute numbers are NOT paper-comparable and are optimistic.** 80%+ here vs the
paper's 15–26% is because the isolated setting is trivial: exactly one relevant constraint stored, no
long-context interference, and many triggers are non-conflicting so both arms pass. This measures the
*answer-side value of applying a surfaced constraint* (a lower bound concentrated on conflicting
cases), NOT selective retrieval under interference (that needs the concept-embedding fix, §6) and NOT
the paper's judge. Treat +2.5 overall / +20 value / −10 state as **directional** at N=10 per cell.

---

## 6. Key limitation / failure mode (honest, and central to future work)

**Naive associative activation via lexical concept overlap is too brittle under the disconnect.** In
the first interference-scale smoke, every case received the same top-importance constraints (the
`standing` fallback), and the retrieval-hit pattern tracked *importance rank*, not topical relevance
— i.e. the associative path did **not** fire. Root cause: `governs` concept tags and the trigger's
surface words are matched by *exact string*, but under the disconnect they rarely share tokens
(trigger "airline/flight" vs constraint governs "travel/vacation"). This is the benchmark's own
thesis re-emerging one level up. **Fix (future work):** activate by concept *embedding* similarity
(embed `governs` tags at ingest; embed trigger concepts at recall; match by cosine) or via an LLM
trigger-concept expansion, so both sides share a semantic vocabulary. The isolated results (§5.4–5.5)
deliberately sidestep this to measure the *answer-side* value first.

---

## 7. Threats to validity

- **Own judge.** Cognitive results use our Gemini `judgeConstraint`, not the paper's gpt-4o-mini;
  numbers are internal before/after, not podium-comparable. Paper-comparable numbers require their
  Python harness (planned).
- **Isolated ≠ paper setting.** The paper embeds cue+trigger in a long LoCoMo dialogue with
  interference; our isolated mode is easier and therefore optimistic. Interference mode needs §6.
- **Small N / judge variance.** Factual LLM-judge run-to-run variance ≈ 2.6 pts (F14); cognitive
  per-type N is small. Treat category deltas as directional.
- **Contested baselines.** Mem0's ~66.9% factual headline is contested/judge-config-dependent; the
  LoCoMo-Plus table re-scores it at 57.24 avg. "Within X of Mem0" is a soft comparison.
- **Non-conflicting triggers** inflate both arms (a generic reply is trivially "consistent"), so the
  measured lift is a *lower bound* concentrated on constraint-relevant cases.

---

## 8. Reproducibility

- **Commits (branch `main`):** `1a073c8` temporal+integrity · `27c704d` ACA Phase 1 ·
  `7475462` ACA Phase 2 · (harness commit pending).
- **Offline tests (no API):** `npm run test:constraint`, `test:temporalrank`, `test:graph`,
  `test:temporal`, `test:forget`; `npm run typecheck`.
- **Cognitive eval:** `MEMORY_PROVIDER=gemini LP_PER_TYPE=10 npx tsx src/eval/locomoPlus.ts`
  (Vertex via `GOOGLE_GENAI_USE_VERTEXAI=true GOOGLE_CLOUD_PROJECT=… GOOGLE_CLOUD_LOCATION=us-central1`).
- **Data provenance:** `locomo_plus.json` from `github.com/xjtuleeyf/Locomo-Plus` (401 cases).
- **Codegen note:** Phases 1–2 and the harness were drafted with Gemini CLI (Vertex,
  `gemini-2.5-pro`) and hardened by review (the review caught: associative path not firing, a judge
  substring bug scoring "incorrect" as correct, and two unterminated string literals).

## 9. Related work (to expand)
LoCoMo-Plus (Li et al., ACL 2026); Mem0 / Mem0g (arXiv:2504.19413); HippoRAG / HippoRAG 2
(arXiv:2502.14802); Zep/Graphiti bi-temporal; A-Mem; HeLa-Mem (Hebbian associative,
arXiv:2604.16839); DyG-RAG Time-CoT (arXiv:2507.13396); TimeR4; MemoryBank / Generative Agents;
survey arXiv:2602.06052.
