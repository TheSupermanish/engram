# engram · live console (Next.js)

A real web UI wired **in-process** to the engram memory engine — no simulation, no canned data.
Every panel calls the actual engine (`../src`, compiled to `../dist`) through Node-runtime API routes.

## What it shows

- **Ingest & Ask** — paste a conversation (or load real LOCOMO conv-1), ingest it through the
  engine's write path (real embeddings), then ask questions answered from *only* what was recalled.
- **Memory internals** — the ranking glass box: every scored candidate with its
  relevance / recency / importance / frequency breakdown and the router decision.
- **Graph & Forgetting** — the entity co-occurrence graph, and an Ebbinghaus retention slider you
  can project into the future + a real archiving sweep.
- **LOCOMO result** — the benchmark table parsed live from `../RUNS.md`, ENGRAM vs the Mem0 paper,
  plus fire a real question at the loaded conversation.

## Run

```bash
# 1. from the repo root — compile the engine the web app imports
npm install
npm run build            # emits ../dist (gitignored)

# 2. the web app
cd web
npm install
npm run dev              # http://localhost:3005
```

Requires the repo-root `.env` (Qwen key + Gemini/Vertex project). The default provider is
`hybrid` (Gemini chat + Qwen embeddings); set `MEMORY_PROVIDER` to override. For the submission
this switches to Qwen-only on Qwen Cloud.

> After editing anything in `../src`, re-run `npm run build` at the repo root and restart `npm run dev`
> (the engine is imported from the compiled `../dist`, which Next does not hot-reload).

## API

| route | method | purpose |
|---|---|---|
| `/api/ingest` | POST | `{text,mode}` or `{preset:true}` — write path |
| `/api/recall` | POST | `{query}` — retrieve + answer, returns scores + router decision |
| `/api/memories` | GET | `?atDays=N` — memories with retention projected to now+N days |
| `/api/graph` | GET | entity/memory nodes + edges for the viz |
| `/api/forget` | POST | `{atDays}` — Ebbinghaus sweep, projectable into the future |
| `/api/locomo` | GET | parsed `RUNS.md` benchmark rows |
| `/api/reset` | POST | fresh agent |
