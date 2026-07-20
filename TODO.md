# Engram — Work Checklist

Living checklist for continuing on the MacBook. Grouped by priority. Each item has **what / why /
how (commands) / prereqs / status**. Newest state as of the reranker-A/B session.

Machine notes: Mac mini + MacBook are both on `main` (in sync), joined via Tailscale
(`beyond@100.85.53.118` = `manishs-macbook-pro`). Project on the MacBook is at
`~/Desktop/projects/engram`. `.env` is present on both (7 keys).

---

## P0 — Submission (due now) — essentially DONE

- [x] **Clean reranker A/B (F23)** — N=1,540 paired, ON−OFF −1.0pt, CI [−2.5,+0.5], n.s. On `main`.
- [x] **`SUBMISSION.md`** — competition writeup (competitive result + rigor). On `main`.
- [x] **All offline tests green** + typecheck + build (`test:mem0` fixed 0/7 → 7/7).
- [x] **Video rendered** — `video/out/engram.mp4` (99M), copied to the MacBook (checksum-verified).
- [ ] **Submit the deliverable** — repo link + `SUBMISSION.md` + `engram.mp4`. _(USER action)_
- [ ] **Final proofread of `SUBMISSION.md`** — 5-min pass for the judges; confirm every number still
      matches `FINDINGS.md`/`RUNS.md`.

## P1 — Strengthen the submission (if time before deadline)

- [ ] **Qwen `qwen3-rerank` replication of the A/B.**
      - *Why:* the A/B currently uses a **Gemini LLM reranker** (architectural proxy). Replicating on the
        real Qwen cross-encoder gives the specific number **and its speed profile** — removes the one
        caveat in `SUBMISSION.md` §2.2 / F23.
      - *How:* `MEMORY_PROVIDER=hybrid LOCOMO_LIMIT=10 npm run rerank:ab` (leave `RERANKER` unset → Qwen).
        Checkpoints to `.data/rerankAB/…`, resumable. ~a few hours.
      - *Prereq:* **paid Qwen rerank quota** — `qwen3-rerank` currently 403 `FreeTierOnly`. Complete
        payment / disable "use free tier only" in the DashScope console. (You have $40 credit.)
      - *Expectation:* should reproduce ≈0 delta; if it does, delete the "proxy" caveat and cite Qwen directly.
- [ ] **(Optional, still-novel) ACA "constraint reservation" experiment.**
      - *Why:* F22 showed ACA's mechanism *fires* (65%) but activated constraints get **displaced under
        the 30% context budget**. Reserving them a guaranteed slot is the one failure mode F22 did NOT rule
        out — the only honest positive angle left on cognitive memory.
      - *How:* in `retriever.ts` packing, reserve a fixed share of the budget for activated constraints
        (don't let episodic facts crowd them out); re-run `npm run cog:interference` (additive mode).
      - *Risk:* low, but it's a new experiment — only if P0/P1-rerank are settled first.

## P2 — Housekeeping / security

- [ ] **Rotate the Qwen API key.** It was pasted in chat once and now lives in `.env` on two machines.
      Generate a new key, update `.env` on **both** Macs (`scp` over Tailscale like before), revoke the old.
- [ ] **Disable Tailscale key expiry** so the tunnel never silently drops. `login.tailscale.com` →
      Machines → `manishs-mac-mini` and `manishs-macbook-pro` → **Disable key expiry**. _(web action)_
- [ ] **`web/` demo app vulns** (deferred on purpose). 2 transitive advisories (`postcss` moderate,
      `next` high); only fix is a **breaking `next 14 → 16`** upgrade. `cd web && npm audit fix --force`
      then re-verify the demo (`npm run dev` / build) — **do this on a calm day, not before submission.**
      Not a product risk: the shipped agent is zero-runtime-deps.

## P3 — Research roadmap (post-submission — real accuracy gains)

- [ ] **Engage the semantic + graph + temporal layers in the LOCOMO eval.** 60.6% (F13) is the
      **raw-episodic floor**; the weak categories are temporal 48.9 / multi-hop 41.1 / open-domain 28.1.
      Those layers exist in the engine but weren't all on in the headline run — turning them on is the
      path past the floor.
- [ ] **Full LongMemEval ablation** (`raw → +semantic → +graph → +temporal → +forgetting`). Gated on
      provider quota. This is what converts the component-level findings into a defensible headline number.
- [ ] **Confirm Qwen chat quota** for live runs (failover chain in `factory.ts`); top up if the
      free-tier chat models are exhausted.

---

## Quick reference (run on the MacBook)

```bash
cd ~/Desktop/projects/engram
npm run demo            # offline engine loop (no key) — sanity check
npm run typecheck
npm run test:mem0       # (+ test:graph / :forget / :temporal / :constraint / :amem)
npm run engram:locomo   # live LOCOMO factual scorecard  → RUNS.md   (needs .env)
npm run rerank:ab       # clean single-variable reranker A/B  → RUNS.md
npm run cog:interference# cognitive (LoCoMo-Plus) interference eval
```

Records: `FINDINGS.md` (every finding incl. retractions) · `RUNS.md` (every live run) ·
`SUBMISSION.md` (the writeup) · `git log` (provenance).
