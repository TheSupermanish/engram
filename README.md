# qwen-memory-agent

A best-and-fastest **persistent memory agent** (MemoryAgent track). Tiered, extraction-based
memory with Ebbinghaus forgetting and token-budgeted recall. TypeScript, **zero runtime
dependencies** (native `fetch` + pure-TS vector math), so there's nothing to break.

See **[MEMORY_AGENT_DESIGN.md](./MEMORY_AGENT_DESIGN.md)** for the research-backed design and citations.

## Quick start

```bash
npm install
npm run demo        # runs offline with the built-in MockProvider — no API key needed
npm run typecheck
```

Point it at QwenCloud by copying `.env.example` → `.env` and filling in `QWEN_API_KEY`,
`QWEN_BASE_URL`, and the model ids. (Provider assumes an OpenAI-compatible API — confirm
the exact paths from the QwenCloud docs; if they differ, only `src/providers/qwen.ts` changes.)

## Architecture (v1)

```
remember(turn) ──▶ extractor (LLM: ADD/UPDATE/DELETE/NOOP) ──▶ embed ──▶ vector store + graph
recall(query)  ──▶ ROUTER (simple → fast vector-only | hard → widen + graph + rerank)
                ──▶ vector candidates ──▶ [graph expand, multihop] ──▶ [qwen3-rerank, selective]
                ──▶ score (relevance+recency+importance+freq) ──▶ token-budget pack ──▶ reinforce
forget()       ──▶ Ebbinghaus retention sweep ──▶ archive low-retention memories
```

| File | Role |
|---|---|
| `src/engine/memoryAgent.ts` | Orchestrator: `remember` / `recall` / `forget` |
| `src/engine/extractor.ts` | Turn → atomic memory ops (Mem0 pattern) |
| `src/engine/router.ts` | Per-query strategy: fast vector-only vs widen+graph+rerank |
| `src/engine/reranker.ts` | `Reranker` interface + qwen3-rerank cross-encoder |
| `src/engine/graph.ts` | Selective entity graph: expand to connected facts on multi-hop |
| `src/engine/scorer.ts` | Linear ranking score (Generative Agents) |
| `src/engine/forgetting.ts` | Ebbinghaus decay + reinforcement (MemoryBank) |
| `src/engine/retriever.ts` | Candidate gen → selective rerank → token-budget packing |
| `src/store/vectorStore.ts` | `VectorStore` interface + brute-force impl (swap for HNSW/Qdrant) |
| `src/providers/*` | LLM/embedding providers: QwenCloud + offline Mock + factory |
| `src/eval/*` | LongMemEval harness (accuracy + p50/p95 latency + tokens) |

## Scripts

```bash
npm run demo        # memory loop (offline mock or QwenCloud via .env)
npm run probe       # QwenCloud connectivity + quota check
npm run eval        # LongMemEval scorecard
npm run test:graph  # deterministic test of multi-hop graph expansion
```

## Roadmap

- **v0 (done):** extraction + vector + Ebbinghaus decay + budgeted recall.
- **eval harness (done):** LongMemEval runner + per-type accuracy + p50/p95 + tokens.
- **v1 (done):** query router (vector-by-default) + selective qwen3-rerank reranking.
- **v2 (done):** selective entity-graph layer — on multi-hop queries, expand from top vector
  hits to entity-connected facts (GraphRAG-lite, in-process, zero-dep). Proven by `test:graph`:
  surfaces an orthogonal multi-hop fact that vector search alone misses. Sample harness: 100% (5q).
- **v3 (next):** AttnComp-style extractive compression; consolidation/summarization; auto-tuned
  decay (the differentiator on the unsolved selective-forgetting metric). Validate everything on
  the full `longmemeval_s.json` and rerun Mem0/Zep/long-context baselines for head-to-head.
