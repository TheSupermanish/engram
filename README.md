# Engram — a fast, honestly-benchmarked persistent memory agent

**Global AI Hackathon with Qwen Cloud · Track 1: MemoryAgent**

A persistent memory agent that accumulates experience, remembers user preferences, and recalls
across sessions — built in **TypeScript with zero runtime dependencies** (native `fetch` +
pure-TS vector math) on **Qwen Cloud (DashScope)**. It does the three things the MemoryAgent brief
asks for, each one *measured* rather than asserted:

- **Efficient store & retrieve** — embed-only ingest (seconds/conversation), sub-second recall (p50 684 ms).
- **Timely forgetting** — an Ebbinghaus decay + archive sweep: critical memories persist, stale ones age out.
- **Recall in a limited window** — token-budget packing selects the right handful. *Long context is not memory.*

Every number in this repo is falsifiable and adversarially audited — including the ones that killed
our own favorite ideas. Full writeup: **[SUBMISSION.md](./SUBMISSION.md)**. The build story:
**[BLOG.md](./BLOG.md)**.

## Architecture

![Engram architecture — one engine, three paths](./docs/architecture.png)

```
remember(turn) ─▶ extractor (LLM: ADD/UPDATE/DELETE/NOOP) ─▶ embed ─▶ vector store + entity graph
               └▶ episodic raw layer (embed-only) — the recall safety net
recall(query)  ─▶ ROUTER (simple → fast vector-only | hard → widen + graph + rerank)
               ─▶ candidates ─▶ [graph expand · multi-hop] ─▶ relevance (cosine+BM25, or rerank)
               ─▶ score(relevance + recency + importance + frequency + temporal-fit)
               ─▶ token-budget pack ─▶ reinforce
forget()       ─▶ Ebbinghaus retention sweep ─▶ archive low-retention memories
```

## Proof of Alibaba Cloud (Qwen Cloud) use

All model calls go to **Alibaba Cloud's DashScope / Qwen Cloud** OpenAI-compatible endpoint. The
single file that talks to Alibaba Cloud is **[`src/providers/qwen.ts`](./src/providers/qwen.ts)**
(chat `/chat/completions` + `/embeddings` against `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`,
Qwen `qwen-plus`/`qwen3-max`/`qwen-max` chat, `text-embedding-v3/v4`, `qwen3-rerank`). Configure via
`.env` (see `.env.example`). Provider is a one-line swap (`MEMORY_PROVIDER`); nothing else changes.

## Quick start

```bash
npm install
npm run demo        # offline memory loop with the built-in MockProvider — no API key needed
npm run typecheck   # zero-dep TS, strict

# Web console (multi-agent demo: private memory per persona, live recall, forgetting curve):
npm run build       # compile the engine → dist/
cd web && npm install && npm run dev   # http://localhost:31415
```

Point it at Qwen Cloud by copying `.env.example` → `.env` (`QWEN_API_KEY`, `QWEN_BASE_URL`, model ids).

## Results (honest)

| | overall | single-hop | temporal | multi-hop | open-domain |
|---|---|---|---|---|---|
| Full LOCOMO, 1,540 QA (raw-episodic floor) | **60.6%** | 75.3% | 48.9% | 41.1% | 28.1% |
| conv-26, all-Qwen + `qwen3-rerank` | **64.5%** | 80.0% | 64.9% | 34.4% | 53.8% |

- **Recall p50 684 ms / p95 2.2 s**; embed-only ingest (no per-turn LLM extraction).
- **Forgetting works** (`npm run test:forget`, 6/6): critical memory 0.51 retention @ 7d vs trivial 0.03.
- **Measured honestly:** a clean 1,540-QA A/B shows the cross-encoder reranker adds ≈0 (−1.0pt, CI spans 0),
  so we drop it from the hot path. See **[FINDINGS.md](./FINDINGS.md)** and **[RUNS.md](./RUNS.md)**.

## Verify it yourself (deterministic, offline, no API key)

```bash
npm run test:forget      # Ebbinghaus decay + reinforcement
npm run test:graph       # multi-hop graph expansion
npm run test:temporal    # bi-temporal valid-time
npm run test:constraint  # associative constraint activation + falsifiable telemetry
npm run test:mem0        # Mem0 ADD/UPDATE/DELETE/NOOP replication
npm run test:amem        # A-Mem note/link/evolve replication
```

Live benchmarks (Qwen Cloud via `.env`): `npm run engram:locomo` (LOCOMO scorecard → RUNS.md) ·
`npm run rerank:ab` (clean reranker A/B) · `npm run cog:interference` (cognitive LoCoMo-Plus eval).

## Repo map

| Path | What |
|---|---|
| `src/engine/` | memoryAgent · extractor · router · retriever · reranker · graph · scorer · forgetting · temporal |
| `src/providers/` | Qwen Cloud (DashScope) + hybrid + offline mock + factory (one-line swap) |
| `src/eval/` | LOCOMO + LoCoMo-Plus harnesses, reranker A/B, deterministic tests |
| `web/` | Next.js console wired to the compiled engine (ingest / recall / graph / forget) |
| `SUBMISSION.md` | competition writeup · `BLOG.md` build story · `FINDINGS.md` every finding + retractions · `RUNS.md` run log |
| `papers/` | source papers (LOCOMO, LoCoMo-Plus, Mem0, A-Mem, …) |

MIT licensed.
