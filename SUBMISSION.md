# Engram — a fast, honestly-benchmarked persistent memory agent

**MemoryAgent track (QwenCloud).** A persistent memory agent that accumulates experience,
remembers user preferences, and recalls across sessions. Built in **TypeScript with zero runtime
dependencies** (native `fetch` + pure-TS vector math) and evaluated on **LOCOMO** (factual recall)
and **LoCoMo-Plus** (beyond-factual *cognitive* memory).

The thing we are most proud of is not a single accuracy number — it is that **every number in this
submission is falsifiable and was adversarially checked**, including the ones that killed our own
favorite ideas.

---

## TL;DR

- **Competitive factual accuracy, cheaply.** **60.6% LLM-as-judge on the full LOCOMO benchmark**
  (all 10 conversations, 1,540 QA), vs Mem0's cited ~66.9% (itself contested / judge-dependent) —
  reached with an **embed-only** ingest path (seconds per conversation) instead of Mem0's per-turn
  LLM extraction (~hundreds of LLM calls per conversation).
- **Fast recall.** p50 **684 ms** / p95 **2.2 s** end-to-end recall over the full benchmark.
- **We proved the expensive layer isn't worth it.** A clean, single-variable A/B shows the
  cross-encoder rerank layer adds **≈ 0 accuracy** (ON−OFF −1.0pt, 95% CI [−2.5, +0.5], n.s.). So the fast
  path *is* the product — we don't pay rerank latency for a non-effect. (Full numbers below.)
- **Honest on the hard problem.** On *cognitive* memory (state/goal/value/causal constraints, where
  specialized memory systems score **below a bare LLM**), we built a novel mechanism, made it fire,
  and **reported it as a negative when the data said so** — with the methodology that caught our own
  earlier overstatement.

---

## 1. What it is

`remember(turn)` distills conversation turns into memories; `recall(query)` retrieves the right
handful into a token budget; `forget()` decays stale memories. The design follows the verified
consensus of the field (Mem0, Generative Agents, MemoryBank, Zep) rather than one vendor's pitch —
see `MEMORY_AGENT_DESIGN.md` for the research pass (22 sources, claims adversarially fact-checked).

```
remember(turn) ─▶ extractor (LLM: ADD/UPDATE/DELETE/NOOP) ─▶ embed ─▶ vector store + entity graph
               └▶ episodic raw layer (embed-only) — the recall safety net
recall(query)  ─▶ ROUTER (simple → fast vector-only | hard → widen + graph + rerank)
               ─▶ candidates ─▶ [graph expand · multi-hop] ─▶ relevance (cosine+BM25, or rerank)
               ─▶ score(relevance + recency + importance + frequency + temporal-fit)
               ─▶ token-budget pack ─▶ reinforce
forget()       ─▶ Ebbinghaus retention sweep ─▶ archive low-retention memories
```

**Design principles (all verified in the design pass):** tiered memory; extraction-based long-term
memory as the default (the latency/cost sweet spot); a **graph layer used only selectively** (temporal/
multi-hop); importance-weighted **Ebbinghaus forgetting**; **token-budget recall**. Guiding rule:
*"long context is not memory"* — win by retrieving the right handful into a moderate window, not by
buying a 1M-token window.

**Stack:** TypeScript, zero runtime deps. Provider is one env var (`MEMORY_PROVIDER`): QwenCloud
(DashScope, submission target) with automatic model failover, a hybrid dev stack, and an offline mock
so the demo and all deterministic tests run with no API key.

---

## 2. Results

### 2.1 Factual recall — LOCOMO (LLM-as-judge)

**Full benchmark, all 10 conversations, 1,540 QA** (adversarial category excluded per the paper):

| | overall | single-hop | temporal | multi-hop | open-domain |
|---|---|---|---|---|---|
| **Engram (raw-episodic, embed-only)** | **60.6%** | 75.3% | 48.9% | 41.1% | 28.1% |
| Mem0 (cited, contested) | ~66.9% | — | — | — | — |

- **0 QA skipped** across the full run (per-QA fault isolation + retry hardening).
- **Recall latency p50 684 ms / p95 2.2 s.** Ingest is **embed-only** (~56–81 s/conversation, cached),
  not per-turn LLM extraction — a large ingest-cost saving vs extract-on-write systems.
- **Read:** verbatim-episodic storage nails single-hop factual recall (75%); temporal / multi-hop /
  open-domain are the open categories (they need semantic/graph/temporal layers, which exist in the
  engine and are the roadmap, not the raw floor reported here). 60.6% is a **floor**, not a ceiling.

### 2.2 The reranker, measured honestly (a clean single-variable A/B)

The design bet on a selective cross-encoder reranker. An early result attributed **+5.3pt** to it — but
a self-audit found that number **confounded four simultaneous changes** (chat + embed + judge + rerank),
so we **retracted the attribution** and ran the clean test: reranker ON vs OFF as the **only** variable,
same chat/embed/judge/index, both arms per-question in one process (paired), with the rerank actually
asserted to have fired.

> **Result (full benchmark, 1,540 QA, paired, 0 integrity violations):** rerank adds **no accuracy** —
> OFF 61.7% vs ON 60.7%, **ON−OFF = −1.0pt, 95% CI [−2.5, +0.5], n.s.** (if anything a slight drag on
> every category except temporal). _This measures the rerank layer via an LLM reranker on the dev
> stack — the Qwen `qwen3-rerank` cross-encoder number + its speed profile is a pending same-harness
> replication._

**Why this is a feature, not a loss:** it means the **cheap embed-only path is already competitive**,
and we don't spend rerank latency on a non-effect. We know this because we measured it, not because we
assumed it. (An instrument here earned its keep: the harness caught the reranker *silently degrading to
cosine* under quota exhaustion and flagged the run **contaminated** instead of banking a fake win.)

### 2.3 Cognitive memory — LoCoMo-Plus (the honest negative)

Most memory systems retrieve by query↔memory *similarity*. But cognitive cues (your state, goals,
values, preferences) are **by construction dissimilar** to the trigger that should activate them — the
benchmark filters out similar cue–trigger pairs. This is why, on LoCoMo-Plus, **specialized memory
systems (Mem0 15.8, A-Mem 17.2) score *below* a bare LLM (gemini-2.5-pro 26.1)** — bolt-on memory
*hurts* cognitive behavior.

We built **Associative Constraint Activation (ACA)**: extract constraints as typed, first-class
memories linked to the *concepts they govern*, then activate them through a concept graph rather than
by text similarity. We got the mechanism to fire (associative activation **0% → 65%** across iterations)
— and then a fair, adequately-powered test said it **does not improve cognitive answers**
(ON−OFF −4.1pt, 95% CI [−13.4, +5.8], n.s.), for reasons we can *mechanistically explain* (activated
constraints get displaced under the context budget; the ones that survive don't move the answer).

**We report it as a negative.** That is the honest state of a hard, open problem — and the discipline
that produced it is itself the contribution below.

---

## 3. Why trust these numbers (the methodology is the differentiator)

Most memory-system benchmarks are self-reported and unfalsifiable. Ours are built to be *falsifiable
and reproducible*:

- **Falsifiable metrics.** Our first cognitive metric couldn't tell a real associative hit from an
  always-on fallback — so a reported "+2.5pt win" was **unfalsifiable**. We rebuilt the metric to
  assert the *specific* memory id, and it immediately **falsified our own headline**. A metric that
  can't kill your claim isn't measuring anything.
- **Bootstrap confidence intervals** on every paired delta (seeded, deterministic). If the interval
  spans 0, we call it noise — we don't report the point estimate as a win.
- **Interference-scale evaluation** — a harness that stores many competing constraints so the
  associative path must *select*, not brute-force, the right one.
- **Adversarial self-audit.** A 30-agent audit (5 auditors → per-issue skeptic verification →
  synthesis) re-derived every headline from the raw JSONL and read the instrument code. Verdict:
  instruments sound; two of our own conclusions were overstated; both **corrected in the record**.
- **Integrity guards that fail loud.** Silent degradations (rerank → cosine on quota error) are
  detected and the affected run is marked **contaminated** rather than reported as a result.

Every deterministic test is offline and reproducible with no API key (`npm run test:*`). Every live
benchmark run is appended to `RUNS.md`; every finding, including retractions, is in `FINDINGS.md`.

---

## 4. Run it

```bash
npm install
npm run demo            # offline memory loop — no API key
npm run typecheck       # zero-dep TS, strict
npm run test:graph      # deterministic: multi-hop graph expansion
npm run test:forget     # deterministic: Ebbinghaus decay + reinforcement
npm run test:constraint # deterministic: associative constraint activation

# Live benchmarks (QwenCloud via .env):
npm run engram:locomo   # LOCOMO factual scorecard  → RUNS.md
npm run rerank:ab       # clean single-variable reranker A/B  → RUNS.md
npm run cog:interference# cognitive (LoCoMo-Plus) interference eval
```

Point at QwenCloud by copying `.env.example` → `.env` (`QWEN_API_KEY`, `QWEN_BASE_URL`, model ids).
Provider is a one-line swap; nothing else changes.

---

## 5. Honest limitations

- **Absolute LLM-judge numbers move ~2–3pt run-to-run** and depend on the judge model — which is
  exactly why we report **paired deltas with CIs**, not bare point comparisons.
- **60.6% is the raw-episodic floor** — the semantic-extraction, entity-graph, and bi-temporal layers
  exist in the engine but were not all engaged in that headline run; engaging them to push
  temporal/multi-hop is the roadmap.
- **The reranker A/B uses an LLM reranker on the dev stack** as an architectural proxy; the Qwen
  cross-encoder replication (number + latency) is queued on paid Qwen rerank credit.
- **Single benchmark, own judge** for the cognitive negative (N=86, one run); the CI cannot exclude a
  small (<6pt) positive. We state this rather than round it away.

---

## 6. Repo map

| Path | What |
|---|---|
| `src/engine/` | memoryAgent · extractor · router · retriever · reranker · graph · scorer · forgetting · temporal |
| `src/providers/` | QwenCloud + hybrid + offline mock + factory (one-line provider swap) |
| `src/eval/` | LOCOMO + LoCoMo-Plus harnesses, reranker A/B, deterministic tests |
| `MEMORY_AGENT_DESIGN.md` | research-backed design + adversarially-verified citations |
| `FINDINGS.md` | every finding, with evidence, status, caveats — including retractions |
| `RUNS.md` | append-only log of every real benchmark run |
| `web/` | Next.js app wired to the compiled engine (ingest / recall / graph / forget) |
