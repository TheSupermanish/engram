/**
 * Extractor: turns a raw conversation turn into atomic memory operations.
 *
 * This is the Mem0 write-path pattern (design doc §4.2): an LLM distills salient,
 * durable facts and decides ADD / UPDATE / DELETE / NOOP against existing memories,
 * so contradictions overwrite instead of piling up. Runs OFF the hot path (async).
 */

import type { LLMProvider } from "../providers/provider.js";
import type { ExtractionResult, Memory } from "../types.js";

/** The only kinds the store understands. Note: 'causal' is NOT one — LoCoMo-Plus causal cues that
 *  the LLM tries to tag "causal" are coerced to episodic here (surfaced, not silently mis-typed). */
const KNOWN_KINDS = new Set<string>(["episodic", "state", "goal", "value", "preference"]);
const warnedKinds = new Set<string>();

/** Validate an LLM-emitted kind against the whitelist; unknown → 'episodic' (warned once per value). */
function normalizeKind(k: unknown): Memory["kind"] {
  if (typeof k === "string" && KNOWN_KINDS.has(k)) return k as Memory["kind"];
  if (typeof k === "string" && k && !warnedKinds.has(k)) {
    warnedKinds.add(k);
    console.warn(`[extractor] unknown kind "${k}" coerced to "episodic"`);
  }
  return "episodic";
}

const SYSTEM = `You extract durable, atomic memories from conversation.
Return ONLY JSON: {"memories": [{ "op", "text"?, "targetId"?, "importance"?, "entities"? }]}.
Rules:
- op is one of ADD, UPDATE, DELETE, NOOP.
- ADD a fact only if it is durable and worth remembering across sessions (preferences,
  identity, decisions, stable facts). Skip pleasantries and transient chatter (NOOP).
- UPDATE (with targetId) when a new statement revises an existing memory.
- DELETE (with targetId) when a statement invalidates an existing memory.
- importance is 0..1 (0.9+ = critical/identity, 0.5 = useful, <0.3 = trivial).
- entities = key named things mentioned.
- For each memory, specify its "kind":
  - "episodic": A memory of a specific event or observation.
  - "state": A standing fact about the user's current state (e.g., "I am in London").
  - "goal": A user's stated goal (e.g., "I want to learn piano").
  - "value": A core value or principle (e.g., "Honesty is important to me").
  - "preference": A user's preference (e.g., "I prefer coffee over tea").
- ONLY for constraints (state, goal, value, preference), add a "governs" field: an array of 5-8
  lowercase concept tags naming the SITUATIONS/TOPICS that should bring this constraint to mind.
  Think about what the user might later SAY or ASK that this constraint should influence, and cover
  that trigger vocabulary BROADLY — include synonyms, related activities, and the everyday words a
  person would use, not just narrow domain jargon. Examples:
    - preference for coffee -> ["drinks", "beverages", "cafe", "morning", "ordering", "caffeine"]
    - values confronting injustice head-on -> ["conflict", "confrontation", "standing up", "unfair",
      "disputes", "avoidance", "speaking up", "boundaries"]
    - goal to save vacation days for one big trip -> ["travel", "vacation", "time off", "weekend",
      "trips", "leisure", "planning", "getaway"]
  Episodic memories should omit "governs".
- One memory object per atomic fact. Keep "text" a single self-contained sentence.
- PRESERVE CONCRETE SPECIFICS verbatim: numbers, durations, dates, names, places, titles,
  degrees, amounts (e.g. "45 minutes", "Business Administration", "every 90 days"). These are
  exactly what questions ask about — never generalize them away.
- Extract up to 25 atomic facts; favour concrete personal details over generic statements.
- Also emit "triples": atomic (subject, relation, object) statements capturing the fact's
  relations, e.g. {"s":"user","r":"graduated with","o":"Business Administration"}. Resolve
  pronouns to the noun (no "he"/"it"/"they"). Omit if none apply.
- If the fact refers to a time/date, emit "validAt": an ISO date (YYYY-MM-DD) or a relative
  phrase ("last week", "in 2019") = WHEN THE FACT BECAME TRUE (not now); else null.`;

/** Cap on input length fed to the extractor — real sessions can be huge. */
const MAX_INPUT_CHARS = 6000;

function renderExisting(related: Memory[]): string {
  if (!related.length) return "(none)";
  return related.map((m) => `- [${m.id}] ${m.text} (importance ${m.importance})`).join("\n");
}

export async function extractMemories(
  llm: LLMProvider,
  turn: string,
  relatedExisting: Memory[]
): Promise<ExtractionResult[]> {
  const clipped = turn.length > MAX_INPUT_CHARS ? turn.slice(0, MAX_INPUT_CHARS) : turn;
  const user = `New message:\n"""${clipped}"""\n\nPotentially related existing memories:\n${renderExisting(
    relatedExisting
  )}\n\nEmit the memory operations as JSON.`;

  let raw: string;
  try {
    raw = await llm.chat(
      [
        { role: "system", content: SYSTEM },
        { role: "user", content: user },
      ],
      { temperature: 0.1, json: true }
    );
  } catch {
    return []; // a failed extraction must never crash the run — just store nothing this turn
  }

  // Parse defensively: a malformed/truncated LLM response must degrade to "no memories",
  // never throw and abort the whole pipeline.
  const parsed = tryParseJson(raw) ?? tryParseJson(raw.match(/\{[\s\S]*\}/)?.[0] ?? "") ?? {};
  const memories: ExtractionResult[] = Array.isArray(parsed.memories) ? parsed.memories : [];

  return memories
    .filter((m) => m && typeof m.op === "string")
    .map((m) => ({
      op: m.op,
      text: m.text,
      targetId: m.targetId,
      importance: clamp01(m.importance ?? 0.5),
      entities: Array.isArray(m.entities) ? m.entities : [],
      triples: Array.isArray(m.triples)
        ? m.triples.filter((t) => t && t.s && t.o).map((t) => ({ s: String(t.s), r: String(t.r ?? "rel"), o: String(t.o) }))
        : [],
      validAt: typeof m.validAt === "string" ? m.validAt : null,
      kind: normalizeKind(m.kind),
      governs: Array.isArray(m.governs) ? m.governs : [],
    }));
}

function tryParseJson(s: string): { memories?: ExtractionResult[] } | null {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}
