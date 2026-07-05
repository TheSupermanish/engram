/**
 * Server-only singleton bridge to the compiled engram engine (../dist).
 * Next route handlers import from here; NEVER import this from a client component.
 *
 * We import the *compiled* engine (plain ESM in ../../dist) rather than the TS source so the
 * Next bundler never has to transpile out-of-tree .ts files — the engine runs exactly as the
 * CLI evals run it. Rebuild the engine with `npm run build` at the repo root after editing src.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { loadEnv } from "../../dist/env.js";
import { makeProvider } from "../../dist/providers/factory.js";
import { MemoryAgent } from "../../dist/engine/memoryAgent.js";
import {
  retention,
  effectiveStrength,
  sweep,
  DEFAULT_FORGETTING,
} from "../../dist/engine/forgetting.js";
import { answer } from "../../dist/eval/answerer.js";
import type { Memory, ScoredMemory } from "../../dist/types.js";

const MS_PER_DAY = 1000 * 60 * 60 * 24;

/** Locate the repo root (where /dist and /.env live) regardless of the dev CWD. */
function repoRoot(): string {
  const cwd = process.cwd();
  if (existsSync(join(cwd, "dist"))) return cwd;
  const up = resolve(cwd, "..");
  if (existsSync(join(up, "dist"))) return up;
  return cwd;
}
const ROOT = repoRoot();

// Load the repo-root .env (Qwen key, Gemini project…) — Next only auto-loads web/.env*.
loadEnv(join(ROOT, ".env"));
// Default to the hybrid provider (Gemini chat + Qwen embeddings) that produced our numbers.
if (!process.env.MEMORY_PROVIDER) process.env.MEMORY_PROVIDER = "hybrid";

export interface EngineState {
  agent: InstanceType<typeof MemoryAgent>;
  provider: ReturnType<typeof makeProvider>["provider"];
  reranker: ReturnType<typeof makeProvider>["reranker"];
  providerName: string;
  source: string; // human label of what's loaded (empty | pasted | preset:conv-1)
  ingestedAt: number | null;
}

// Persist across hot-reloads in dev (module re-eval would otherwise wipe memory).
const g = globalThis as unknown as { __engram?: EngineState };

export function engine(): EngineState {
  if (!g.__engram) {
    const { provider, reranker, name } = makeProvider();
    g.__engram = {
      agent: new MemoryAgent(provider, { retrieve: { candidates: 20, tokenBudget: 2000 }, reranker }),
      provider,
      reranker,
      providerName: name,
      source: "",
      ingestedAt: null,
    };
  }
  return g.__engram;
}

/** Fresh agent (same provider) — used by /api/reset. */
export function resetAgent(): void {
  const e = engine();
  e.agent = new MemoryAgent(e.provider, { retrieve: { candidates: 20, tokenBudget: 2000 }, reranker: e.reranker });
  e.source = "";
  e.ingestedAt = null;
}

/** Strip the (large) embedding + add live retention so payloads are small and UI-ready. */
export function serializeMemory(m: Memory, now: number): Record<string, unknown> {
  const r = retention(m, now, DEFAULT_FORGETTING);
  return {
    id: m.id,
    text: m.text,
    entities: m.entities,
    importance: m.importance,
    strength: effectiveStrength(m, DEFAULT_FORGETTING),
    accessCount: m.accessCount,
    createdAt: m.createdAt,
    lastAccessedAt: m.lastAccessedAt,
    validFrom: m.validFrom ?? null,
    valid: m.valid !== false,
    retention: +r.toFixed(4),
    source: (m.meta && (m.meta as Record<string, unknown>).sessionDate) ?? null,
  };
}

export function serializeScored(s: ScoredMemory, now: number) {
  return {
    ...serializeMemory(s.memory, now),
    score: +s.score.toFixed(4),
    components: {
      relevance: +s.components.relevance.toFixed(4),
      recency: +s.components.recency.toFixed(4),
      importance: +s.components.importance.toFixed(4),
      frequency: +s.components.frequency.toFixed(4),
    },
  };
}

/** Ingest pasted conversation text. mode "raw" = verbatim episodic (ENGRAM, fast);
 *  mode "extract" = LLM fact extraction with ADD/UPDATE/DELETE + graph triples (slower). */
export async function ingestText(text: string, mode: "raw" | "extract"): Promise<number> {
  const e = engine();
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const today = new Date().toISOString().slice(0, 10);
  let count = 0;
  if (mode === "extract") {
    for (const line of lines) {
      const touched = await e.agent.remember(line, { sessionDate: today });
      count += touched.length;
    }
  } else {
    count = await e.agent.rememberRaw(lines, { sessionDate: today });
  }
  e.source = e.source ? `${e.source}+pasted` : "pasted";
  e.ingestedAt = Date.now();
  return count;
}

/** Load a cached, pre-embedded LOCOMO conversation into the agent (instant, no API calls). */
export function loadPreset(): { ok: boolean; count: number; detail: string } {
  const e = engine();
  const dir = join(ROOT, ".data", "engramcache");
  if (!existsSync(dir)) return { ok: false, count: 0, detail: "no engramcache dir" };
  // The conv-1 cache we produced (conv-26 = LOCOMO conversation 1).
  const file = join(dir, "conv-26__engram_hybrid_gemini-chat_qwen-embed_.json");
  if (!existsSync(file)) return { ok: false, count: 0, detail: "conv-1 cache not found" };
  const mems = JSON.parse(readFileSync(file, "utf8")) as Memory[];
  e.agent.import(mems);
  e.source = "preset:LOCOMO conv-1";
  e.ingestedAt = Date.now();
  return { ok: true, count: e.agent.stats().active, detail: "LOCOMO conversation 1 (real, pre-embedded)" };
}

export { retention, sweep, DEFAULT_FORGETTING, answer, MS_PER_DAY };
