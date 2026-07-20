/**
 * Server-only bridge to the compiled engram engine (../dist), now MULTI-AGENT.
 *
 * Each agent is a fully isolated MemoryAgent (its own store, graph, archive) that shares one
 * embedding/LLM provider. This is what powers the "private memory per agent" demo: ask the same
 * question of different agents and get different, grounded answers from their separate pasts.
 *
 * Next route handlers import from here; NEVER import from a client component.
 */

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
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MS_PER_DAY = 1000 * 60 * 60 * 24;

function repoRoot(): string {
  const cwd = process.cwd();
  if (existsSync(join(cwd, "dist"))) return cwd;
  const up = resolve(cwd, "..");
  if (existsSync(join(up, "dist"))) return up;
  return cwd;
}
const ROOT = repoRoot();

loadEnv(join(ROOT, ".env"));
if (!process.env.MEMORY_PROVIDER) process.env.MEMORY_PROVIDER = "hybrid";

/* ── personas ──────────────────────────────────────────────────────────────
   Three agents with DIFFERENT pasts that overlap on the same topics (how they
   stay active, their work, a recent life change) — so a single question yields
   three distinct, correct answers. That divergence is the whole demo. */
export interface Persona {
  id: string;
  name: string;
  emoji: string;
  tagline: string;
  convo: string;
  /** Optional pre-embedded LOCOMO index (in .data/engramcache) to import instead of extracting a
   *  short scripted convo — gives the agent a real, multi-session memory (hundreds of memories). */
  cache?: string;
}

export const PERSONAS: Persona[] = [
  {
    id: "caroline",
    name: "Caroline & Melanie",
    emoji: "💬",
    tagline: "LOCOMO · multi-session shared memory",
    convo: "",
    cache: "conv-26__engram_hybrid_gemini-chat_qwen-embed_.json",
  },
  {
    id: "jon",
    name: "Jon & Gina",
    emoji: "🗨️",
    tagline: "LOCOMO · multi-session shared memory",
    convo: "",
    cache: "conv-30__engram_hybrid_gemini-chat_qwen-embed_.json",
  },
  {
    id: "john",
    name: "John & Maria",
    emoji: "🧵",
    tagline: "LOCOMO · multi-session shared memory",
    convo: "",
    cache: "conv-41__engram_hybrid_gemini-chat_qwen-embed_.json",
  },
];

/* suggested prompts for the LOCOMO multi-session histories */
export const SUGGESTED = [
  "What have they talked about over time?",
  "What's changed in their life recently?",
  "What do they care about?",
];

interface AgentSlot {
  agent: InstanceType<typeof MemoryAgent>;
  seeded: boolean;
  seeding: Promise<void> | null;
}

interface MultiState {
  provider: ReturnType<typeof makeProvider>["provider"];
  reranker: ReturnType<typeof makeProvider>["reranker"];
  providerName: string;
  agents: Map<string, AgentSlot>;
}

const g = globalThis as unknown as { __engramMulti?: MultiState };

function newAgent(state: MultiState) {
  return new MemoryAgent(state.provider, {
    retrieve: { candidates: 20, tokenBudget: 2000 },
    reranker: state.reranker,
  });
}

function multi(): MultiState {
  if (!g.__engramMulti) {
    const { provider, reranker, name } = makeProvider();
    const state: MultiState = { provider, reranker, providerName: name, agents: new Map() };
    for (const p of PERSONAS) state.agents.set(p.id, { agent: newAgent(state), seeded: false, seeding: null });
    g.__engramMulti = state;
  }
  return g.__engramMulti;
}

function slot(id: string): AgentSlot {
  const s = multi().agents.get(id);
  if (!s) throw new Error(`unknown agent: ${id}`);
  return s;
}

export function getAgent(id: string) {
  return slot(id).agent;
}
export function getProvider() {
  return multi().provider;
}
export function providerName() {
  return multi().providerName;
}

/** Raw LOCOMO memories are imported embed-only, so importance is a flat default (0.5). Derive a
 *  meaningful importance from real signals: how many distinct non-filler entities the memory
 *  references, its length (substance), first-person self-disclosure (memorable), minus a penalty
 *  for questions/greetings. Gives real spread so "most impactful" ranking is meaningful. */
const IMP_STOP = new Set(
  ("hey hi hello wow thanks thank good how well haha lol nice cool great sure right now today yeah oh ok okay yes no the and for that this have has was were will can just really back thing about with from you your they them her his him she " +
    "january february march april may june july august september october november december").split(" ")
);
function scoreImportance(mems: Memory[]): void {
  for (const m of mems) {
    const ents = (m.entities || []).filter((e) => e.length > 2 && !IMP_STOP.has(e.toLowerCase()));
    const uniqEnt = new Set(ents.map((e) => e.toLowerCase())).size;
    const len = (m.text || "").length;
    const firstPerson = /\b(i|i'm|i've|my|me)\b/i.test(m.text || "");
    const question = /\?/.test(m.text || "");
    const imp = 0.32 + Math.min(0.4, uniqEnt * 0.07) + Math.min(0.16, len / 800) + (firstPerson ? 0.1 : 0) - (question ? 0.08 : 0);
    m.importance = Math.max(0.2, Math.min(0.97, Math.round(imp * 100) / 100));
  }
}

/** Seed a persona's memory once via the EXTRACT path — the LLM distills atomic facts, entities,
 *  and typed relation triples (the GraphRAG knowledge graph). One call over the whole convo keeps
 *  it fast. Idempotent + concurrency-safe. */
export async function ensureSeeded(id: string): Promise<void> {
  const s = slot(id);
  if (s.seeded) return;
  if (s.seeding) return s.seeding;
  const persona = PERSONAS.find((p) => p.id === id)!;
  const today = new Date().toISOString().slice(0, 10);
  s.seeding = (async () => {
    if (persona.cache) {
      // Import a pre-embedded LOCOMO conversation (real multi-session memory). Synchronous +
      // fast: embeddings are already in the cache, so no LLM/embed calls on seed.
      const file = join(ROOT, ".data", "engramcache", persona.cache);
      if (existsSync(file)) {
        const raw = JSON.parse(readFileSync(file, "utf8")) as Memory[] | Record<string, Memory>;
        const mems = Array.isArray(raw) ? raw : Object.values(raw);
        scoreImportance(mems); // raw import leaves importance flat at 0.5 — derive real spread
        s.agent.import(mems);
      }
    } else if (persona.convo) {
      await s.agent.remember(persona.convo, { sessionDate: today });
    }
    s.seeded = true;
    s.seeding = null;
  })();
  return s.seeding;
}

export async function seedAll(): Promise<void> {
  await Promise.all(PERSONAS.map((p) => ensureSeeded(p.id)));
}

export function agentSummaries() {
  const m = multi();
  return PERSONAS.map((p) => {
    const s = m.agents.get(p.id)!;
    return {
      id: p.id,
      name: p.name,
      emoji: p.emoji,
      tagline: p.tagline,
      convo: p.convo,
      seeded: s.seeded,
      memories: s.agent.stats().active,
    };
  });
}

/** Wipe every agent back to empty (fresh instances). */
export function resetAll(): void {
  const m = multi();
  for (const p of PERSONAS) m.agents.set(p.id, { agent: newAgent(m), seeded: false, seeding: null });
}

/* ── serializers ─────────────────────────────────────────────────────────── */
export function serializeMemory(mem: Memory, now: number): Record<string, unknown> {
  const r = retention(mem, now, DEFAULT_FORGETTING);
  return {
    id: mem.id,
    text: mem.text,
    entities: mem.entities,
    importance: mem.importance,
    strength: effectiveStrength(mem, DEFAULT_FORGETTING),
    accessCount: mem.accessCount,
    createdAt: mem.createdAt,
    lastAccessedAt: mem.lastAccessedAt,
    validFrom: mem.validFrom ?? null,
    valid: mem.valid !== false,
    retention: +r.toFixed(4),
    source: (mem.meta && (mem.meta as Record<string, unknown>).sessionDate) ?? null,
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
      temporal: +s.components.temporal.toFixed(4),
    },
  };
}

export { retention, sweep, DEFAULT_FORGETTING, answer, MS_PER_DAY };
