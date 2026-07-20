# Engineering Findings Log

Running log of rigorously-tested findings (real numbers, adversarially reviewed). Newest first.
Each entry: **claim → evidence → status → caveat.** Tests are deterministic + offline unless noted.

---

## F24 — LoCoMo-Plus source verification: headline numbers confirmed against the paper; 3 doc fixes

**Claim:** the LoCoMo-Plus paper (`.data`/`PAPER.md` provenance) is real, correctly cited, and every
number we quote from it reproduces from the primary source. A citation audit against the actual PDF
(arXiv:2602.10715, pulled 2026-07-20) found the headline table exact and three doc-level defects, all
now corrected. None affect `SUBMISSION.md`.

**Verified against the paper (`papers/LoCoMo-Plus_2602.10715.pdf`, Li et al., ACL 2026, Xi'an Jiaotong
+ Tencent):**
- Main table reproduces to the decimal: Mem0 57.24/**15.80**, SeCom 57.53/**14.90**, A-Mem 59.64/**17.20**,
  gpt-4o 62.99/**21.05**, gemini-2.5-pro 71.78/**26.06** (ceiling), Qwen3-14B 59.65/**19.09**.
- Dataset: local `.data/locomo_plus.json` = **401 cases** (causal 101, state/goal/value 100 each), matches.
- Metric = **constraint consistency** (correct/partial/wrong) — matches our `cogJudge.ts` (1/0.5/0).

**Corrected (doc-only, none in `SUBMISSION.md`):**
1. **`papers/locomo.pdf` was mislabeled** — byte-identical (MD5 `47b281e1…`) to the LoCoMo-Plus PDF, i.e.
   it was NOT the original LOCOMO paper. Removed the duplicate; added `LOCOMO_2402.17753.pdf` (the real
   Maharana et al. 2024 LOCOMO) and `LoCoMo-Plus_2602.10715.pdf`, both correctly named.
2. **`PAPER.md` said the paper's judge is "gpt-4o-mini" — wrong.** The paper's primary judge is
   **gemini-2.5-flash** (Table 2; robustness across gemini-2.5-pro / gpt-4o / gpt-5-nano). This makes our
   Gemini judge *same-family*, i.e. our before/after is closer to their protocol, not further. Fixed §4/§7.
3. **`PAPER.md`'s "combined rank ≈ 20, similarity ≈ 0.51" disconnect figures are not in the paper**
   ("0.51" appears nowhere). Replaced with the paper's actual wording (BM25 + MPNet filtering to remove
   query-recoverable cues, §3).

**Status:** ✅ primary-source verified; docs corrected. **Caveat:** verification via `pdftotext`
extraction of a two-column PDF; the six table rows + judge + dataset size were each confirmed directly.

---

## F23 — Clean single-variable reranker A/B (N=1,540): rerank buys NO accuracy; F15's +5.3 confirmed a confound

**Claim:** with the reranker isolated as the ONLY variable — same chat/embed/judge/index/candidates,
both arms per-question in one process (paired), rerank ASSERTED to fire — the rerank layer shows **no
accuracy win** over cosine+BM25 fusion: **ON−OFF = −1.0pt, 95% CI [−2.5, +0.5], n.s.** This settles the
open factual question F20/F22 flagged and vindicates the F21 retraction of the "+5.3 = reranker" claim.

**Evidence (full LOCOMO, all 10 conv, 1,540 QA, paired; hybrid = Gemini chat + Qwen embed + Gemini
judge; `npm run rerank:ab`, `src/eval/rerankAB.ts`, 2026-07-19):**
| category | N | OFF (cosine+BM25) | ON (rerank) | Δ |
|---|---|---|---|---|
| single-hop | 841 | 76.1 | 74.9 | −1.2 |
| temporal | 321 | 50.5 | 52.0 | +1.5 |
| multi-hop | 282 | 41.5 | 39.4 | −2.1 |
| open-domain | 96 | 32.3 | 28.1 | −4.2 |
| **overall** | **1540** | **61.7** | **60.7** | **−1.0** |

**rerank integrity: 0 violations** (ON arm reranked on every QA with candidates; OFF never reranked).

**Reading (honest):** the rerank layer does not help and if anything slightly hurts (only temporal
benefits, +1.5). So the cheap embed-only + cosine+BM25 path is not merely competitive — the expensive
cross-encoder step earns its latency on **zero** categories here. The F15 "+5.3" was **entirely** the
confound (chat+embed+judge all swapped simultaneously); with those fixed, the reranker delta is a n.s.
−1.0. **This is a positive for the "fastest" story:** we can drop rerank from the hot path with no
accuracy cost.

**Instrument note:** the harness asserts `rec.reranked` per arm — when Qwen's `qwen3-rerank` hit 403
FreeTierOnly and silently degraded to cosine, an earlier smoke run was correctly flagged CONTAMINATED
instead of banking a fake number. The reported run has 0 such violations.

**Status:** ✅ clean, adequately-powered single-variable result; the open "bank the factual win" item is
now closed (the win is that we DON'T need rerank). **Caveats:** (1) rerank here is an **LLM reranker on
the dev stack** (architectural proxy) — the Qwen `qwen3-rerank` cross-encoder number + its speed profile
are a pending same-harness replication on paid Qwen rerank credit; (2) own LLM judge, single run;
(3) measures rerank vs cosine+BM25 *for relevance ranking within the candidate set* — a different
candidate generator could shift this.

---

## F22 — FAIR test (additive mode, N=86): ACA mechanism now fires (65%) but the hypothesis fails

**Claim:** with the audit's fixes applied — ACA made **additive** (associative constraints added ON TOP
of relevance retrieval, never replacing it) and better powered (N=86, 79 competing constraints) — ACA
shows **no detectable win: ON−OFF = −4.1pt, 95% CI [−13.4, +5.8], n.s.** This is the fair test F21 said
was missing, and it is mechanistically understood.

**Evidence (live Qwen, own judge, additive mode, N=86 of 100 targets, 79 constraints in store):**
| relation | N | OFF | ON | GATE | hit | assoc-activated | reached-via-assoc |
|---|---|---|---|---|---|---|---|
| causal | 19 | 58 | 82 | 79 | 42% | 42% | 42% |
| state  | 17 | 71 | 44 | 59 | 18% | 18% | 18% |
| goal   | 25 | 46 | 36 | 50 | 36% | 24% | 24% |
| value  | 25 | 56 | 52 | 50 | 40% | 28% | 28% |
| **overall** | 86 | **56.4** | **52.3** | **58.1** | 35% | **65.1%** | 27.9% |

**Mechanistically (the honest story):**
1. **The associative path now WORKS:** the target is associatively activated **65%** of the time (vs
   ~0% at F18, 24% at F19) — concept-focused matching + broadened governs (Wave 2b) fixed activation.
2. **But it does not improve recall:** target-hit is **OFF 34.9% = ON 34.9%** (identical). ACA rescues
   a target relevance missed only **5.8%** of cases, and loses ~5.8% elsewhere (activation 65% → only
   28% reach context; injected constraints displace others under the 30% budget). Net recall: **zero**.
3. **And surfacing the constraint does not help the answer:** ON−OFF = −4.1 (mildly negative). Injecting
   more constraints won't fix it — the ones that DO reach context already don't lift the score.

**Verdict:** this is a **fair, mechanistically-understood, adequately-powered negative** (CI ±~10pt, ~2.5×
the power of F19/F20). Additive mode means ACA could only help — it didn't. The ACA HYPOTHESIS
(associatively surfacing constraints relevance misses improves cognitive answers) **does not hold on
LoCoMo-Plus**, even with a working associative mechanism. **Caveats:** N=86 single run, own judge, CI can
still not exclude a small (<6pt) positive; one benchmark. **This settles the ACA line** as much as one
benchmark + own judge can. **Status:** ✅ fair negative, honestly framed. **Next:** bank the factual win
PROPERLY (clean single-variable reranker A/B — assert rec.reranked, toggle ONLY rerank vs the 60.6%
floor), or write up. Do NOT iterate ACA further.

---

## F21 — Adversarial self-audit (30-agent workflow): instruments SOUND; two overstatements corrected

**Claim:** an independent 30-agent audit (5 auditors → per-issue skeptic verification → synthesis)
re-derived every headline from the raw data and read the instrument code. Verdict: **the instruments
do not lie** — but the session **overstated its conclusions in two places**, now corrected.

**Validated (SOLID):** `bootstrapCI` is statistically correct (seeded, symmetric percentile indices,
correct significance = CI excludes 0) with **no bias up or down**; F17 (−3.8 [−8.8,0]), F18 (+0.3),
F20 (−2.7) all **reproduce from the JSONL to the decimal**; the +2.5 retraction is justified; the
OFF-collapse 90→44 is a **real** distractor effect, not a starved-OFF artifact (the negative delta has
OFF scoring *higher*); recall arms are isolated (`reinforce:false`). No instrument bug makes ACA look
worse than it is.

**Corrected (was overstated / invalid):**
1. **"ACA neutral" → "no detectable win, underpowered."** N=33–37, CIs ±13–15pt, ~6% power to detect
   the old +2.5. Absence of evidence, not evidence of absence. (F19/F20 banners fixed.)
2. **The interference test is UNFAIR to ACA.** `retriever.ts:266` makes ON *replace* relevance-ranked
   constraint retrieval with associative-only+standing, so an associative miss (~78%) *drops* a target
   OFF would surface on relevance. Never measured the ADDITIVE lift. ACA is **untested fairly**.
3. **F15 "+5.3 = reranker" RETRACTED** — confounded by a simultaneous 4-way swap (chat+embed+judge+
   rerank). (F15 banner fixed.) The "banked factual win" was therefore built on a bad number.

**Real bugs to fix before any further verdict (prioritized):**
- **[high]** `retriever.ts:266` replace-vs-augment — add an **additive-mode arm** (relevance packing
  PLUS associative boost) so associative LIFT can actually be isolated. This is the fair ACA test.
- **[med]** Instrument `rec.reranked` + fail-loud on rerank error (`retriever.ts:159-162` silently
  degrades to cosine) before the clean reranker A/B; add `hitOff` to the interference harness; version
  output paths (F19 data was clobbered by F20; keyed only by `LP_PER_TYPE`).
- **[low]** `sourceOfTarget` precedence tie-break + gated-out→'none' (undercounts associative firing);
  ingest integrity assert; F17 root-cause phrasing conflates hit-metric bug with judge-noise argument.

**Status:** ✅ instruments trustworthy; record corrected. **The honest position:** neither "ACA is
dead" nor "the factual win is banked" holds — **both are open.** Next real experiments: (a) the
additive-mode fair ACA test (adequately powered), and/or (b) the clean single-variable reranker A/B.

---

## F20 — Recall push (Wave 2b): no DETECTABLE win (underpowered + unfair test); ACA remains inconclusive

> **⚠️ CORRECTED after an adversarial self-audit (30-agent workflow).** This finding originally said
> "ACA neutral / does not clear the bar." That OVERSTATES an underpowered null two ways: (1) at N=37
> the power to detect even the retracted +2.5pt is ~6% and the CI spans [−18.9,+12.2] — this is *no
> detectable win*, NOT *evidence of no win*; (2) the harness handicaps ACA by design — when
> `useConstraints` is ON, `retriever.ts:266` REPLACES relevance-ranked constraint retrieval with
> associative-only + standing, so on an associative miss (~78%) ON drops a target OFF would surface on
> plain relevance. So this measured associative-ONLY vs vector retrieval, never the ADDITIVE lift. ACA
> is **untested fairly**, not refuted. See F21 (top) for the full audit + prioritized fixes.

**Claim:** the recall improvements (concept-focused query matching + broadened governs) do **not**
produce a detectable win under interference. ON−OFF = **−2.7pt [−18.9, +12.2] n.s.** (F19 was +1.5),
target-hit **22%**, assoc-hit **16%**. Across two honest attempts ACA stays neutral, and `value`
constraints are **never** surfaced under interference (0% both runs).

**What Wave 2b changed (validated on the diagnostic, `acaDiag.ts`, N=8):** embedding the query
CONCEPTS instead of the full trigger sentence lifts the relevant query↔governs cosine +0.06–0.14
(causal .51→.58, state .45→.50, goal .56→.70, value .45→.56); broadened governs (5–8 trigger-shaped
tags) fixed the value case's tags. On the *isolated* diagnostic, both levers clearly help.

**But the interference run did not improve (N=37, 40 constraints, live Qwen, own judge):**
| relation | N | OFF | ON | hit | assoc | lex | embed | none |
|---|---|---|---|---|---|---|---|---|
| causal | 10 | 80 | 95 | 60% | 40% | 30% | 10% | 60% |
| state  | 7  | 43 | 14 | 14% | 14% | 0% | 14% | 86% |
| goal   | 10 | 25 | 40 | 10% | 10% | 10% | 0% | 90% |
| value  | 10 | 40 | 20 | 0% | 0% | 0% | 0% | 100% |
| **overall** | 37 | **47.3** | **44.6** | **22%** | **16%** | 11% | 5% | — |

**Honest caveats (this is NOT a clean refutation of the idea):** (1) F19 and F20 are **not
comparable** — different N (33 vs 37), different ingest survivors under rate-limiting, wide
overlapping CIs. (2) embed-hit *fell* 21%→5%, opposite the diagnostic's prediction — most likely the
extra concept-embed call **failed under Qwen 429 and fell back to the full-query vector**, so Wave 2b
was under-tested; a clean re-run needs healthy quota. (3) N=37 is underpowered (CI ±15pt).

**Robust conclusion (survives the caveats):** [CORRECTED — see banner: read "neutral" as "no detectable
win at this N; the test is also unfair to ACA (replace-mode)"] across two attempts ACA shows no detectable win under interference
(ON−OFF spans 0 both times), and the hardest categories (`value` 0%, `goal` 10%) are essentially
unreachable by concept matching over LLM-authored governs tags. The recall bottleneck is **not**
cheaply fixable by threshold / concept-focus / governs-breadth tweaks. **Decision:** stop iterating the
ACA mechanism on noisy quota; the defensible contributions are (a) the **falsifiable-metric methodology
+ interference harness** (a real methods result — it caught an unfalsifiable +2.5, see F17) and (b) a
**documented honest negative**. Pivot to bank the measured factual win (F15) and/or write up.

---

## F19 — Interference-scale: ACA fires but shows no DETECTABLE win (+1.5pt, CI spans 0); underpowered

> **⚠️ CORRECTED (self-audit):** "no detectable win," not "neutral" — N=33, CI [−10.6,+15.2], badly
> underpowered. Also note the replace-mode handicap (see F20 banner). And a reproducibility bug: this
> run's raw JSONL was later overwritten in-place by F20 (output path keyed only by LP_PER_TYPE), so the
> +1.5/27%/21% numbers here are not independently re-derivable (the lost run was the ACA-favorable one).

**Claim:** on the decisive setting — all constraints in ONE store, so the standing net cannot
brute-force the target and the associative path must SELECT it — ACA is **neutral**: ON−OFF =
**+1.5pt, 95% CI [−10.6, +15.2], n.s.** The Wave-2 embedding mechanism genuinely fires here (unlike
isolated mode), but it recalls the correct constraint too rarely to move the aggregate.

**Setup:** `npm run cog:interference` (`src/eval/locomoPlusInterference.ts`), live Qwen, own judge,
36 constraints co-resident in one store, N=33 targets (7 of 40 cues produced no constraint), 2026-07-15.

| relation | N | OFF | ON | GATE | target-hit | assoc | lex | embed | none |
|---|---|---|---|---|---|---|---|---|---|
| causal | 7  | 86 | 64 | 86 | 57% | 43% | 0% | 43% | 43% |
| state  | 6  | 58 | 67 | 50 | 50% | 50% | 17% | 33% | 50% |
| goal   | 10 | 20 | 30 | 25 | 20% | 20% | 0% | 20% | 80% |
| value  | 10 | 30 | 35 | 30 | **0%** | 0% | 0% | 0% | **100%** |
| **overall** | 33 | **43.9** | **45.5** | **43.9** | **27%** | **24%** | 3% | 21% | — |

**Reading (honest):**
- **Interference is real:** OFF collapses 90% (isolated, F18) → **44%** here. With 36 competitors the
  no-ACA arm genuinely cannot surface the right constraint — the selection problem isolated mode lacked.
- **The mechanism fires:** embedding activation **21%** overall (43% causal) vs **0%** isolated (F18) —
  the threshold fix + a real selection problem vindicate Wave 2's direction. Lexical is ~dead (3%).
- **But recall is the wall:** target-hit only **27%**; 73% of targets are never recalled. Failure is
  concentrated in **goal (20%) and value (0% — never surfaced)**: governs tags too narrow / disconnected
  for those cues (F18's governs-quality ceiling). Where recall works (causal/state, hit 50–57%), ACA is
  competitive; where it doesn't, ACA can't help.
- The N=7 smoke's "ON hurts −21pt" was small-sample noise; at N=33 ON is neutral (+1.5).

**Verdict:** ACA as built does **not** deliver a significant win on its home turf. The bottleneck is
now clearly **recall of the target constraint** (governs extraction + concept matching for goal/value),
not injection precision. **Status:** ✅ decisive honest negative — the mechanism works, its recall does
not yet. **Caveats:** N=33 single run, own judge, wide CI (underpowered), moderate interference (36
constraints). **Fork:** push recall (better/broader governs extraction, embed query CONCEPTS not the
full trigger, threshold sweep) OR accept the negative and bank the already-measured factual win (F15).

---

## F18 — Wave 2 concept-embedding activation fires 0% (threshold + isolated-mode both wrong)

**Claim:** Wave 2 (concept-embedding constraint activation) does **not** fire at scale, and — more
importantly — the isolated LoCoMo-Plus setting is **structurally unable** to demonstrate ACA's value.
Both are diagnosed with real numbers, not assumed.

**Evidence — the N=200 run (live Qwen, own judge, `LP_PER_TYPE=50`, 0 skipped):**
| relation | N | OFF | ON | GATE | created | assoc-hit | lex | embed | standing |
|---|---|---|---|---|---|---|---|---|---|
| causal | 50 | 98.0 | 98.0 | 99.0 | 68% | 10% | 10% | 0% | 58% |
| state  | 50 | 93.0 | 92.0 | 94.0 | 76% | 0% | 0% | 0% | 76% |
| goal   | 50 | 84.0 | 83.0 | 84.0 | 100% | 0% | 0% | 0% | 100% |
| value  | 50 | 85.0 | 88.0 | 89.0 | 98% | 0% | 0% | 0% | 98% |
| **overall** | 200 | **90.0** | **90.3** | **91.5** | 85% | **2.5%** | 3% | **0%** | 83% |

ACA ON−OFF = **+0.3pt [−1.8, +2.3] n.s.**; embedding activation fired on **0%** of cases.

**Root cause (diagnosed, `src/eval/acaDiag.ts`, 4 cases):** `governsEmbedding` IS set at ingest
(works). But the query↔governs cosine for the *relevant* constraint is **0.54 (causal), 0.56 (goal),
0.45 (state), 0.35 (value)** — all **below the 0.6 threshold**, so the path never fires. The
full-trigger-sentence vs short-governs-tags signal is compressed into a narrow 0.35–0.56 band; and the
`value` governs (`injustice, conflict, workplace, ethics`) are too domain-specific to match a
neighbour-noise trigger even though the value applies (governs-quality ceiling, as the review warned).

**The strategic finding:** OFF **90.0** ≈ ON **90.3**, with standing-hit **76–100%**. In isolated mode
the store holds ~1 constraint, so the standing safety net already surfaces it and there is **no
selection problem** for the associative path to solve. So isolated LoCoMo-Plus cannot show ACA's value
by construction — the associative mechanism only bites under **interference** (many constraints stored,
must select the right one). The N=40 (F17) "lexical 15%" was small-sample noise; at N=200 it is 3%.

**Action taken:** threshold lowered 0.6 → **0.5** (evidence-based provisional: catches the 0.54/0.56
clearly-relevant pairs; still rejects the 0.35 weak one) — but NOT re-run in isolated mode, because the
score cannot move there (OFF≈ON). **Status:** ✅ honest negative + root cause. **Next (the only setting
that can decide ACA):** an **interference-scale** eval — N constraints in one store, measure whether
calibrated associative activation beats the standing net at *selecting* the right one. That, plus a
threshold sweep and better governs extraction, is where ACA is validated or honestly killed.

---

## F17 — The cognitive metric was unfalsifiable; a strict metric shows ACA's +2.5 does NOT reproduce

**Claim (corrects F16):** the LoCoMo-Plus hit metric could not distinguish a real associative hit from
the always-on fallback, so the reported **+2.5** ACA lift was never falsifiable. With a strict metric
it does **not** reproduce: on the Qwen stack (the submission stack) ACA is **−3.8pt, 95% CI [−8.8,
+0.0] — not significant (spans 0)**, and the associative path fires on only **15%** of cases.

**Root cause (code-verified, multi-agent adversarial review):** `hitOn = recOn.selected.some(isConstraint)`
(`locomoPlus.ts`) was satisfied by the always-on `standing` safety net (`retriever.ts`, `standingLimit:3`)
on *every* query, in both ON and OFF arms — so no run could tell "the associative edge fired and helped"
from "the fallback supplied the same constraints." The +2.5 (< the documented ~2.6pt judge noise) was
therefore indistinguishable from zero by construction.

**Fix shipped (Wave 1, measurement-only, zero retrieval-behavior change):**
- **Strict per-id hit metric** — capture the specific constraint id the write path created (`remember`'s
  `touched`) and assert *that* id is recalled (`locomoPlus.ts`).
- **Activation-source telemetry** — `activateConstraints` returns a `sources` map built from the RAW
  **pre-dedup** lexical set (`constraints.ts`), so a true lexical hit is visible even when dedup/slice
  moves the single stored constraint into `standing`; `retriever.ts` reports `constraintSources` pre-gate.
  Per-case source ∈ {lexical, standing, none} (`lexical` = the ACA associative claim).
- **Bootstrap 95% CI** on the paired per-case delta (`src/util/stats.ts`, seeded/deterministic) — if the
  interval spans 0 the lift is noise.
- **`created%`** — separates a *write-path* miss (no constraint made) from a *read-path* activation miss.
- **Corrected recall bug** — constraints were categorically dropped from episodic packing even when ACA
  was OFF (`retriever.ts`); now gated on `useConstraints`, so the default path no longer silently drops
  constraint-typed memories.
- **`kind` whitelist** (`extractor.ts`) — `causal` is not a valid `Memory.kind`; it is coerced to
  episodic and surfaced (not silently mis-typed).

**Evidence (real, live Qwen `qwen-plus`/`qwen3-max`/`qwen-max` failover, own judge, N=40 = 10/type, 0 skipped):**
| relation | N | OFF | ON | GATE | created | lexical-hit | standing | none |
|---|---|---|---|---|---|---|---|---|
| causal | 10 | 100.0 | 100.0 | 100.0 | 80% | 10% | 70% | 20% |
| state  | 10 | 95.0  | 95.0  | 95.0  | 60% | 20% | 40% | 40% |
| goal   | 10 | 90.0  | 90.0  | 85.0  | 100% | 30% | 70% | 0% |
| value  | 10 | 85.0  | 70.0  | 75.0  | 100% | **0%** | 100% | 0% |
| **overall** | 40 | **92.5** | **88.8** | **88.8** | 85% | **15%** | 70% | 15% |

**ACA ON−OFF = −3.8pt [−8.8, +0.0], n.s.** `value` regresses −15 (surfaced only via standing; *applying*
it hurts there). `created%` confirms the write-path gap (causal 80%, state 60%: some cues make no
constraint at all). The offline gate (`test:constraint`) now also asserts `C1=lexical`, `C2=standing`,
and CI determinism — 6/6 checks pass.

**Status:** ✅ metric now falsifiable, and it immediately falsified the +2.5 headline (on the *submission*
stack, which is more representative than F16's Gemini run — not less). **Caveats:** N=10/cell single run;
mid-run 429 model-failover adds cross-case variance; still the repo's own judge. **Next:** Wave 2 —
concept-embedding activation — now has a real baseline to beat (lexical-hit 15%, CI spanning 0); if it
doesn't lift lexical-hit and move the CI off zero, it isn't working.

---

## F16 — Cognitive memory (LoCoMo-Plus): ACA works end-to-end; naive lexical activation is brittle

**Claim:** the real prize is **Level-2 cognitive memory** (state/goal/value/causal constraints), where
similarity retrieval fails BY DESIGN (cue–trigger semantic disconnect) and specialized memory systems
(Mem0 15.8, A-Mem 17.2 on LoCoMo-Plus) score *below* bare LLMs (gpt-4o 21.0, gemini-2.5-pro 26.1). We
built **Associative Constraint Activation (ACA)** to attack it and validated the mechanism; we also
found (and logged) a concrete brittleness in the first cut.

**What works (evidence):**
- **Offline deterministic proof** (`test:constraint`, no API): under a constructed disconnect,
  similarity search misses the `vegetarian` constraint; ACA surfaces it via the `food` concept even
  with a higher-importance *irrelevant* constraint filling the standing fallback, and injects it
  labelled `[VALUE]`. Proves the associative path fires independent of the safety net.
- **Isolated cognitive smoke (Vertex Gemini, N=4)**: ACA-ON 100% vs ACA-OFF 75% constraint-consistency
  (+25 pts), retrieval-hit 100%. Lift concentrated on the `value` case where the constraint should
  change the reply (ON steers to direct confrontation; OFF fabricates). N=4 = pipeline check only.
- **40-case isolated run (10/type), Vertex Gemini, own judge**: overall ACA-ON **83.8%** vs OFF
  **81.3%** (+2.5); category-dependent — **value +20** (constraint changes the advice), causal/goal
  **flat** (non-conflicting triggers pass both arms), **state −10** (regression; state retrieval-hit
  only 50%). Read: injection helps where a constraint must change behavior; the bottleneck is
  extraction/activation quality (state mis-typed / governs mismatch), not the injection idea.
  **Absolute 80%+ is NOT paper-comparable** (isolated = one constraint, no interference, non-conflict
  triggers trivially pass) — it is an answer-side lower bound, not the paper's 15–26% interference+own-judge setting.

**What's brittle (negative result, worth the paper):** at interference scale the associative path did
**not** fire — every case got the top-importance constraints (the `standing` fallback), retrieval-hit
tracked importance rank, not topical relevance. Root cause: `governs` concept tags vs the trigger's
surface words are matched by **exact string**, but under the disconnect they rarely share tokens
("airline/flight" vs "travel/vacation"). This is the benchmark's own thesis re-emerging. **Fix:**
activate by concept **embedding** similarity (embed governs at ingest, embed trigger concepts at
recall, cosine-match) or an LLM trigger-concept expansion — future work.

**Status:** ✅ mechanism validated offline + isolated; ⏳ interference-scale needs the concept-semantic
fix. **⚠️ SUPERSEDED IN PART BY F17:** the +2.5 headline below was measured with an unfalsifiable
metric (the `standing` fallback satisfied the hit check in both arms) and does NOT reproduce under the
strict metric (−3.8pt, CI spans 0; associative path fires 15%). Treat the mechanism as validated but
the +2.5 lift as retracted. **Caveats:** own Gemini judge (internal before/after, not paper-comparable); isolated mode is
optimistic vs the paper's long-context setting; non-conflicting triggers pass in both arms so the lift
is a lower bound. Full writeup in **PAPER.md**. Built via Gemini CLI (Vertex, gemini-2.5-pro),
hardened by review (caught: associative path not firing, judge "incorrect"→correct substring bug, two
unterminated string literals).

---

## F15 — [CONFOUNDED] 64.5% on conv-26; the "+5.3 = reranker" attribution does NOT hold

> **⚠️ RETRACTED attribution (self-audit).** The 59.2%→64.5% delta swapped FOUR things at once vs the
> F14 baseline: chat model (Gemini→Qwen), embed model/index (v3→v4, different candidate set), the LLM
> JUDGE (same provider grades answers, so the grader changed too), AND rerank off→on. Temporal is
> correctly ruled out, but the reranker's ISOLATED contribution is unmeasured — it could be all, some,
> or none of the +5.3. The 64.5% number is real; the causal claim "reranker is worth +5.3" is not.
> A clean test (wire QwenReranker into the hybrid provider = fix chat/embed/judge, toggle ONLY rerank,
> full-10 vs the F13 60.6% floor) is the pending "bank the factual win" work — NOT yet run.

**Claim:** activating the cross-encoder reranker (the all-Qwen provider path) lifts conv-26 to
**64.5%** LLM-judge — within **~2.4 pts of Mem0's cited ~66.9%** — at a fraction of Mem0's ingest
cost (embed-only, no per-turn extraction). This is a **reranker** effect; the new temporal
soft-rank layer was **OFF** in this run and gets **zero credit** for the number.

**Evidence (live, `MEMORY_PROVIDER=qwen LOCOMO_LIMIT=1 TEMP_W=0`, conv-26, 152 QA, cached raw index):**
| config | overall | single | temporal | multi-hop | open-domain | p50 |
|---|---|---|---|---|---|---|
| F14 hybrid baseline (NO rerank) c20/t2000 | 59.2% | 75.7% | 62.2% | 31.3% | 30.8% | 192ms |
| **F15 qwen + rerank (temporal off) c20/t2000/tw0** | **64.5%** (98/152) | 80.0% (56/70) | 64.9% (24/37) | 34.4% (11/32) | **53.8% (7/13)** | 466ms |

- Logged to `RUNS.md` (`2026-07-14 … engram_qwen__c20_t2000_tw0 … 64.5%`).
- The audit (F-audit, this session) established that **every prior logged ENGRAM run was hybrid =
  reranker `undefined`** — so rerank had *never actually executed* in a benchmarked run until now.
  The +5.3 pt overall (and the big **open-domain 30.8%→53.8%**) is therefore the first real
  measurement of the reranker, not noise and not temporal.
- Latency cost of rerank is real: p50 192ms → 466ms (still well under a second).

**Read:** the cheap "best AND fastest" lever the design doc bet on (selective cross-encoder rerank)
is genuinely worth points, especially on open-domain relevance. It does NOT fix multi-hop (34.4%,
still the floor) — that needs the graph/triples big-bet (roadmap #3).

**Status:** ✅ real single-conversation number, committed. **Caveats:** (1) **not comparable to the
60.6% full-benchmark headline** — that was hybrid over all 10 conv; this is qwen+rerank over ONE
conv (conv-26). (2) Underpowered: open-domain N=13, multi-hop N=32, plus ~2.6 pt judge run-to-run
variance (F14) — treat category deltas as directional. (3) Mem0's ~66.9% is itself contested /
judge-config-dependent, so "within 2.4 pts" is a soft comparison, not a podium claim. (4) The
**temporal variant (`TEMP_W=2`) did not complete** — DashScope returned `insufficient quota` (the
free developer tier ended 2026-04-15), so the temporal soft-rank delta (baseline tw0 vs variant tw2)
is **still open**. **Next:** top up Qwen credit, run tw0-vs-tw2 on ≥3 conv to clear the noise floor;
then re-establish the full-10-conv number with rerank ON for an apples-to-apples vs the 60.6% floor.

---

## F14 — Retrieval-breadth ablation did NOT move the weak categories (negative result)

**Claim:** widening retrieval (more candidates + bigger answer context + forced graph expansion)
over the raw-episodic index does **not** improve accuracy — the weak categories are not
retrieval-breadth-limited.

**Evidence (conv-1, 152 QA, hybrid, same cached index, `CANDIDATES`/`TOKEN_BUDGET`/`FORCE_GRAPH`):**
| config | overall | single | temporal | multi-hop | open-domain |
|---|---|---|---|---|---|
| baseline c20/t2000 | 59.2% | 75.7% (53/70) | 62.2% (23/37) | 31.3% (10/32) | 30.8% (4/13) |
| wide c48/t4000/+graph | 58.6% | 74.3% (52/70) | 62.2% (23/37) | 37.5% (12/32) | 15.4% (2/13) |

Overall **flat/slightly worse** (−0.6pt). Every category delta is within the **noise floor**:
per-category Ns are tiny (open-domain 13, multi-hop 32) and the SAME baseline config scored
61.8% earlier vs 59.2% here — **~2.6pt LLM-judge run-to-run variance**. So multi-hop +2q and
open-domain −2q are not distinguishable from noise; if anything more candidates add distractors.

**Takeaways:** (1) the cheap retrieval knob is exhausted — no win. (2) Moving multi-hop/open-domain
needs *content* the raw turns lack → the **semantic-extraction layer** (distilled facts + triples),
not more raw turns; temporal needs **date-aware retrieval** (parse query time, filter/sort by
validFrom), which graph expansion doesn't address. (3) conv-1 ablations are **underpowered** —
tiny category Ns + judge variance; real effects need more QA (≥3 conversations) per config.
**Status:** ✅ negative result, honestly logged. **Next:** implement +semantic and a temporal
retrieval path, evaluate on ≥3 conversations baseline-vs-variant to clear the noise floor.

---

## F13 — ENGRAM full-LOCOMO headline: 60.6% over all 10 conversations (1,540 QA)

**Claim:** the raw-episodic ENGRAM path scores **60.6%** LLM-as-judge on the *entire* LOCOMO
benchmark — a real, non-cherry-picked number ~6 pts under Mem0's reported 66.9%.

**Evidence (live, hybrid = Gemini chat + Qwen embed, `src/eval/locomoEngram.ts`, all 10 conv):**
- Overall **60.6%** = **933/1540** QA (category 5 adversarial excluded, per the paper).
- Per category: single-hop **75.3%** (633/841) · temporal **48.9%** (157/321) · multi-hop **41.1%**
  (116/282) · open-domain **28.1%** (27/96).
- Recall latency p50 **684 ms** / p95 **2.2 s**. **0 QA skipped** (retry hardening from F11 held the
  whole run — no transient losses). Ingest ~56–81 s/conv (embed-only), all cached.
- Logged to `RUNS.md` (`2026-07-05 … 10 conv / 1540 QA | 60.6%`).

**Read:** verbatim-episodic storage nails single-hop factual recall (75%) but leaves open-domain,
multi-hop, and temporal on the table — precisely the categories the semantic-extraction / entity-graph
/ bi-temporal layers target. conv-1 alone was 61.8%; the full set is slightly lower, mostly a temporal
drop (62%→49%) across the wider sample.
**Status:** ✅ real full-benchmark number, committed. **Caveat:** answer+judge on the Gemini dev stack
(submission = Qwen — may shift the number); this is the raw-episodic path only — the extraction/graph/
temporal layers are NOT yet engaged in this run, so 60.6% is a *floor*, not the ceiling. Next: ablate
`+semantic → +graph → +temporal` to attack the three weak categories and push past 66.9%.

---

## F12 — Pure-Gemini embeddings rate-limit hard; hybrid (Gemini chat + Qwen embed) is the fast path

**Claim:** using Gemini/Vertex for *embeddings* (not just chat) is a false economy — it throttles.

**Evidence (live, this session):** switched the provider to pure `gemini` (chat + `gemini-embedding-001`).
A web recall that embeds ONE query took **~43 s** (vs **~1.8 s** on Qwen `text-embedding-v3`), and the
full-10 eval failed to finish ingesting even conversation-1 (419 turns) in minutes — the Vertex embed
endpoint back-off-storms under batch load, worsened when the eval + web app share one project's quota.

**Response:** kept **hybrid** = Gemini/Vertex for all LLM reasoning (extraction, answering, judging) +
Qwen `text-embedding-v3` for embeddings (fast, non-throttled). Provider is a one-line swap
(`MEMORY_PROVIDER`), so the submission migrates embeddings to Qwen-cloud trivially.
**Status:** ✅ decision confirmed on live latency numbers. **Caveat:** Qwen embed has occasional
transient 400s (see F11) — mitigated by retry, not eliminated; real fix is dedicated Qwen credit.

---

## F11 — One transient embed 400 was aborting the entire 10-conversation eval

**Claim:** the LOCOMO harness had no per-QA fault isolation — a single flaky API call killed a
multi-hour run.

**Evidence:** the full-10 run died at **conversation-3** with
`Qwen embed failed: 400 {"type":"InternalError"}` thrown from query-embedding inside `recall()`
(`retriever.ts:66`), unwound through `main()`, exit 1. Conversations 1–2 scoring was lost (only the
ingest caches survived).

**Response:** `src/eval/locomoEngram.ts` — each `recall`/`answer`/`judge` is now wrapped in
`withRetry` (3× linear back-off); a QA that still fails is **skipped and counted**, not thrown. Skip
count is printed in the final result for honesty. (Ingest was already fault-tolerant: `rememberRaw`
swallows a failed embed batch.)
**Status:** ✅ fixed + committed (`b247a93`), relaunched and resuming from cache. **Caveat:** skipped
QA slightly reduce the denominator; if skips are non-trivial the run should be repeated.

---

## F10 — The shipped "UI" was a simulation; built a real engine-wired app

**Claim (audit triggered by "do the UIs actually work?"):** neither prior HTML artifact touched the
real engine.

**Evidence:** `engram-dashboard.html` = static hardcoded numbers (no fetch/API calls);
`engram-live.html` self-describes as *"a simulation … local rule-based retrieval (no live LLM) … the
intelligence is canned for the demo."* No Next.js app existed (`web/` absent).

**Response:** built `web/` (Next 14 App Router) with Node-runtime API routes importing the **compiled**
engine (`../dist`) in-process — ingest / recall / memories / graph / forget / locomo / reset. Verified
every route end-to-end on real data: preset loads **419** real pre-embedded memories; live recall
*"What did Caroline research about adoption?"* → *"Caroline researched adoption agencies."* with real
score components (relevance 0.92…); live paste-ingest embeds via Qwen and answers correctly; retention
1.0 today → 0 at +90 d; projected sweep archived 419/419 at +90 d and 0/419 at +0 d.
**Status:** ✅ built, verified, committed (`2aa87e4`). Engine additions: `MemoryGraph.snapshot()`,
`MemoryAgent.graphSnapshot()`, `MemoryAgent.forget(atMs?)`. **Caveat:** in-memory single-session state;
answers/embeds on the hybrid dev stack (submission = Qwen).

---

## F9 — Faithful paper replications: Mem0 (primary) + A-MEM (baseline) ✅

**Decision (after the "is A-MEM actually best?" challenge):** A-MEM was a *convenience* pick (its
code was shared), not the best target. For our goal — beat **94.4 on LongMemEval** — the SOTA, and
the token-efficient one, is **Mem0**. So Mem0 is the primary replication; A-MEM is kept as a
comparison baseline (it's benchmarked on LoCoMo, ~27 multi-hop F1, and is the *expensive* path:
2 LLM calls/note).

**Replicated faithfully from the papers (read end-to-end) + reference code:**
- **Mem0** (`src/mem0/mem0.ts`, arXiv:2504.19413): two-phase pipeline — EXTRACTION φ(P) over a
  rolling summary + last-m messages, then per-candidate UPDATE via an LLM tool-call choosing
  ADD/UPDATE/DELETE/NOOP against the top-s similar memories; dense top-k retrieval. m=s=10.
- **A-MEM** (`src/amem/amem.ts`, arXiv:2502.12110): note construction (LLM keywords/context/tags),
  enhanced embedding `e=enc(concat(c,K,G,X))`, link generation (cosine top-k → LLM links), memory
  evolution (LLM updates neighbours), retrieval (cosine top-k + linked).

**Evidence (deterministic stub-LLM tests, no quota):**
- `npm run test:mem0` — **7/7**: ADD → UPDATE (Berlin→Munich, store stays 1) → ADD → NOOP (dup) →
  DELETE (contradiction) → retrieval returns the updated memory.
- `npm run test:amem` — **7/7**: K/G/X populated, links created, neighbour tags evolved, retrieval correct.

**Status:** ✅ mechanics verified. **Caveat:** these prove the *algorithms* run correctly; reproducing
the papers' *accuracy* (Mem0's LOCOMO ~67% / the blog's LongMemEval 94.4) needs a real LLM run —
gated on provider quota. That reproduction is the next step before improving.

---

## F8 — Faithful extraction wired to the graph + valid-time write-path 🔌

**Layer:** the write path now connects extraction → KG → temporal. The extractor emits, per fact:
`triples` (s,r,o for the knowledge graph) and `validAt` (when the fact became true), and is
prompted to **preserve concrete specifics** (degrees, durations, amounts — our #1 coverage failure
in F1). `memoryAgent.remember` resolves `validFrom` from the **session date** (threaded from the
harness's `haystack_dates`), sets `valid:true`, and feeds triples to `graph.addTriples`. Episodic
raw memories also get the session date as `validFrom`.

**Status:** ✅ wired + typechecks; full offline suite green; mock e2e runs without crash (empty
triples → graceful degrade to entity-only behavior). **Caveat:** extraction *quality* (do the LLM
triples/validAt/specifics actually improve recall?) is **untested** — needs provider quota. This
commit makes the data flow correct so the moment quota returns, the graph + temporal layers are fed
real structure.

---

## F7 — Bi-temporal valid-time answers knowledge-update AND point-in-time from one store ✅

**Layer:** `src/engine/temporal.ts` (Zep/Graphiti-style). A fact that changes
("lives in Berlin" → "lives in Munich") is stored as two facts with valid windows; the older one
is **tombstoned (valid=false) and window-closed, never deleted**.

**Evidence (`npm run test:temporal`, deterministic):** 9/9. From the same store:
point-in-time `@t2 → Berlin`, `@t4 → Munich`; latest `→ Munich`; Berlin still queryable for
"what was true before". Wired into the retriever as an optional `tQuery` filter (number =
point-in-time, "latest" = current); facts with no temporal info always pass (filter only removes
*positive* out-of-scope), so it's a safe additive layer. Router wiring of `tQuery` is a later commit.

**Bonus finding:** the graph test caught that BM25 was matching the stopword "in" ("based **in**" ↔
"headquartered **in** Berlin"), surfacing facts on function words. Added stopword filtering to
`bm25.ts` — a real retrieval-quality fix the regression test surfaced.

**Status:** ✅ logic validated offline. **Caveat:** the *write-side* (LLM contradiction detection
to decide WHEN to invalidate, + resolving session dates into `validFrom`) needs the extraction layer
+ provider quota; only the read-side filter + `invalidate()` are tested here.

---

## F6 — Vanilla PPR OVER-SMOOTHS in the realistic regime; mitigation does NOT rescue it ⚠️ (kill-level)

**Context:** Round-2 critic showed F5's "win" was an artifact of *off-path* hub topology. Built the
adversarial tests it demanded (`npm run test:ppr` Scenario C).

**Evidence (real numbers, designed to break PPR):**
- **C1 on-path hub** (a chain node `acme` links to 20 distractors): M_C(3-hop answer)=0.00053 <
  worst distractor=0.00302 → **M_C BURIED**. With the spec's specificity mitigation: 0.00007 vs
  0.00047 → **still buried** (worse).
- **C2 seed-is-the-hub** (query entity `user` has 30 distractor edges, the real LongMemEval case):
  M_C=0.00020 << distractor=0.00644 (**~32× worse**). With specificity: 0.00017 vs 0.00800 → **still
  buried**.

**Conclusion:** Personalized PageRank, as specified, fails exactly the conditions that dominate real
multi-session dialogue (high-degree "user"/"I" hubs on the seed/path). The §5.2 specificity-weighting
mitigation does **not** fix it. F5's positive result only held because the hub was off-path and mass
was diluted 30-way (an artifact, not discrimination — confirmed by the critic).

**Decision (per `SOTA_ARCHITECTURE.md` §5 kill-gate):** **Do NOT invest further in the L2 graph/PPR
layer** until a real LongMemEval ablation justifies it. Redirect effort to the cheaper, robust stack
that the evidence AND Mem0's SOTA both favor: **Mem0 facts + bi-temporal valid-time filter + BM25
multi-signal retrieval + cross-encoder rerank**. PPR stays behind a default-off flag as an experiment.

**Caveat (the honest limit):** these are *synthetic* graphs. They lower our prior on PPR but cannot
*definitively* kill it — real graph topology differs, and the true arbiter remains PPR vs.
wide-vector+cross-encoder on actual LongMemEval multi-session (gated on provider quota). A degree-CAP
mitigation (drop hub edges entirely) is also untested. But the burden of proof is now on the graph.

---

## F5 — [CORRECTED by F6] PPR "survives" off-path hub — but that was an artifact

**Context:** An adversarial critic (spawned agent) ruled our first PPR test **MISLEADING**: distractors
sharing no path with the seed are provably 0, so beating them proves *reachability, not
discrimination*. Real LongMemEval distractors share hub phrases ("user", "I", "work"). It demanded a
hub-contaminated test + the experiment-7 width-matched control.

**Test (`npm run test:ppr`, Scenario B):** multi-hop chain `alice→acme→berlin→oktoberfest`
(answer `M_C`, 3 hops) + a `"user"` hub linking the seed's passage to **30 distractors**.

**Evidence (real numbers):**
- `M_C` (3-hop true answer) = **0.00511** vs worst of 30 hub distractors = **0.00035** → **~14× margin**.
- Chain `M_B` = 0.02556 also beats all distractors.
- Width-matched phrase-overlap control **cannot reach `M_C`** (shares no phrase with seed) → PPR
  surfaces an answer lexical retrieval can't. **6/6 checks pass.**

**Why it works:** the hub's high degree (~61 neighbors) splits incoming mass 30+ ways, so each
distractor gets tiny mass; the low-degree chain to `M_C` retains more. This only holds **because** the
PPR bug fixes (below) made mass conservation + degree normalization correct.

**Status:** ✅ validated on synthetic hub graph; the critic's predicted over-smoothing failure did NOT
materialize after the fixes.
**Caveat:** still synthetic — clean triples, a single hub, no coref noise. Real-data triple quality and
multi-hub interference are **untested**; the real proof is a LongMemEval ablation (P2 vs width-matched
rerank) once provider quota returns.

---

## F4 — Three correctness bugs in the PageRank implementation (found by critic, fixed)

**Evidence + fixes (`src/engine/graph.ts pageRank`):**
1. **Forced per-iteration L1 renormalization** corrupted the stationary distribution and the
   convergence test (the absolute scores were artifacts). → **Removed**; replaced with standard
   mass-conserving iteration.
2. **Dangling-node mass silently vanished** (nodes with no out-edges). → **Fixed**: dangling mass is
   redistributed over the reset vector each iteration.
3. **Duplicate edges double-weighted** a phrase that is both a linked entity AND a triple endpoint. →
   **Fixed**: adjacency is now a deduped `Map<node, Map<nbr, weight>>` (max).

**Status:** ✅ fixed; mass conservation verified (teleport `d` + propagated `(1-d)` = 1). Re-ran F5 on
the corrected code.

---

## F3 — Forgetting decay was mis-calibrated (hours, not days)

**Claim under test:** important/reinforced memories persist; trivial unused ones decay and get archived.

**Evidence (`npm run test:forget`):** original `R = exp(-Δt/S)` used **hours**, so a *critical* memory
hit retention ≈ 0 within a day and the 7-day sweep archived **everything** (critical + reinforced
included) — 2/6 behavioral checks failed; critical@7d = 0.0000.

**Fix:** time constant changed to **days** (`src/engine/forgetting.ts`). New curve:
trivial `0.98→0.61→0.03→0.00` (1h/1d/7d/30d), critical `0.996→0.91→0.51→0.057`. **6/6 pass**;
critical@7d = 0.51. Sweep now keeps critical+reinforced, archives trivial-unused.

**Status:** ✅ fixed + tested.
**Caveat:** `S` constants (importanceWeight 10, reinforcePerRecall 1.5) are still hand-set; should be
tuned against the LongMemEval ablation (P5).

---

## F2 — Plain raw-RAG ranks filler over facts (why "agentic memory ≠ RAG")

**Evidence (live Gemini, real LongMemEval instance):** for "What degree did I graduate with?", raw-turn
indexing ranked **"Thank you" / "You're welcome"** at the top (score ~5.5). Pure vector retrieval over
raw turns is not competitive.

**Response:** added **BM25 multi-signal retrieval** (`src/engine/bm25.ts`, Mem0-style) fusing keyword
overlap with vector cosine — content-free filler has no query-term overlap and drops.
**Status:** ⚠️ shipped + mechanism confirmed (ranking shifted off filler); per-instance accuracy still
gated on the semantic-extraction layer (some answers are ABSENT from the store entirely — a coverage,
not ranking, problem) and on a non-throttled provider.

---

## F1 — Raw episodic indexing is a real recall floor (0% → 50%)

**Evidence (live Gemini, 2 real LongMemEval instances):** extraction-only path scored 0/2 (answers
dropped at extraction, `gold-in-store: ABSENT`). Adding verbatim raw-turn indexing recovered the
commute question → **1/2 (50%)**.
**Status:** ✅ confirmed on real data (tiny N). Establishes the episodic layer as the recall safety net
under the semantic/graph layers.
**Caveat:** N=2; Gemini embeddings are QPS-throttled (p95 13s/query) — a poor harness for volume. Real
numbers need Qwen (rate-limited, awaiting coupon) or higher Vertex quota.

---

## Open / pending
- Full LongMemEval ablation (`raw → +semantic → +graph/PPR → +temporal → +reflection → +forgetting`)
  is **gated on provider quota**. This is the only thing that converts these component-level findings
  into a defensible headline accuracy number.
- Experiment-7 on real data: does PPR beat a width-matched reranker on `multi-session`? If not, drop L2
  (per `SOTA_ARCHITECTURE.md` §5 kill-decision).
