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
import { existsSync } from "node:fs";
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
}

export const PERSONAS: Persona[] = [
  {
    id: "maya",
    name: "Maya",
    emoji: "🏃‍♀️",
    tagline: "marathoner · data scientist",
    convo: `Maya: I just signed up for the Tokyo marathon in March.
Friend: Nice! Are you following a plan?
Maya: Hal Higdon intermediate. My longest run so far is 18km.
Friend: What shoes are you running in?
Maya: I switched to Nike Vaporfly last month — my old Pegasus gave me knee pain.
Friend: How's work going?
Maya: I left the hospital in January, I'm a data scientist at a fintech now.
Friend: Big change! Congrats.
Maya: Thanks. Also my daughter Mia turned 3 last week, we threw a dinosaur party.`,
  },
  {
    id: "diego",
    name: "Diego",
    emoji: "🚴",
    tagline: "head chef · cyclist",
    convo: `Diego: I'm training for a 100km charity bike ride next month.
Friend: On the road bike?
Diego: Yeah, my Canyon. I ride out to the coast every Sunday now.
Friend: How's the restaurant?
Diego: We just opened a second location downtown — I'm head chef at both.
Friend: Congrats! Long hours?
Diego: Brutal, but I love it. My dog Basil keeps me sane on the commute.
Friend: What are you cooking these days?
Diego: A lot of Oaxacan mole — I went to Mexico in spring to learn it.`,
  },
  {
    id: "priya",
    name: "Priya",
    emoji: "🎸",
    tagline: "session guitarist · climber",
    convo: `Priya: I finally moved to Berlin last month.
Friend: How's it going?
Priya: Love it. I'm teaching guitar and doing session work at a studio in Kreuzberg.
Friend: Are you still climbing?
Priya: Every week — mostly bouldering at the gym near me. Working a V6 project.
Friend: Any shows coming up?
Priya: Recording an EP in the fall, all fingerstyle acoustic.
Friend: Can't wait. Miss anything from home?
Priya: My mom's cooking, honestly. And my old band.`,
  },
];

/* suggested prompts that make the divergence pop */
export const SUGGESTED = [
  "What do they do to stay active?",
  "What's their job?",
  "What changed recently in their life?",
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
    await s.agent.remember(persona.convo, { sessionDate: today });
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
