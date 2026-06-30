/**
 * A-MEM — faithful replication of "Agentic Memory for LLM Agents" (Xu et al., arXiv:2502.12110)
 * grounded in the paper's equations (1–10) and the authors' reference code (A-mem-sys).
 *
 * Pipeline:
 *   Note construction  — m = {content c, timestamp t, keywords K, tags G, context X, embedding e, links L}
 *                        K,G,X ← LLM(c)                                              (eq 2)
 *                        e = enc(concat(c, K, G, X))   ← "enhanced" embedding         (eq 3)
 *   Link generation    — top-k by cosine(e_n, e_j); L_n ← LLM(m_n ‖ neighbours)      (eq 4–6)
 *   Memory evolution   — each neighbour's context/tags updated by the LLM            (eq 7)
 *   Retrieval          — cosine(enc(q), e_i) → top-k, plus their linked neighbours   (eq 8–10)
 *
 * This is a clean replication (own module, not our hybrid engine) so we can reproduce the
 * paper's LoCoMo/LongMemEval numbers before improving on it. Uses the shared Provider
 * (chat + embed) so it runs on Qwen or Gemini/Vertex.
 */

import { randomUUID } from "node:crypto";
import type { Provider } from "../providers/provider.js";
import { cosine } from "../store/vectorStore.js";

export interface MemoryNote {
  id: string;
  content: string; // c_i — original interaction content
  timestamp: string; // t_i
  keywords: string[]; // K_i
  tags: string[]; // G_i
  context: string; // X_i — contextual description
  embedding: number[]; // e_i = enc(concat(c,K,G,X))
  links: string[]; // L_i — linked memory ids
}

export interface AMemConfig {
  topK: number; // k for link generation + retrieval (paper: 10)
  evolveEvery: number; // consolidation cadence (paper reference: 100)
}
export const DEFAULT_AMEM: AMemConfig = { topK: 10, evolveEvery: 100 };

const ANALYZE_SYSTEM = `Generate a structured analysis of the content. Return ONLY JSON:
{"keywords": [..], "context": "<one sentence: topic/intent>", "tags": [..]}
- keywords: specific, distinct key concepts/terminology (>=3), most-important first; exclude speaker names and times.
- context: one sentence summarizing the main topic and purpose.
- tags: broad classification categories (>=3).`;

const EVOLVE_SYSTEM = `You are an AI memory evolution agent managing a knowledge base.
Given a NEW memory note and its nearest-neighbour memories, decide its evolution.
Return ONLY JSON:
{"should_evolve": true|false, "actions": ["strengthen"|"update_neighbor"],
 "suggested_connections": ["<neighbor_id>", ..],
 "tags_to_update": ["<tag>", ..],
 "new_context_neighborhood": ["<new context per neighbour, in order>", ..],
 "new_tags_neighborhood": [["<tag>", ..], ..]}
- strengthen: connect the new note to the listed neighbour ids; give it updated tags.
- update_neighbor: refine each neighbour's context and tags (same length/order as the neighbours).`;

function parseJson(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    const m = s.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        /* fall through */
      }
    }
    return null;
  }
}

/** e = enc(concat(c, K, G, X)) — the paper's "enhanced" note embedding (eq 3). */
function enhanced(note: Pick<MemoryNote, "content" | "keywords" | "tags" | "context">): string {
  let s = note.content;
  if (note.context && note.context !== "General") s += `\ncontext: ${note.context}`;
  if (note.keywords.length) s += `\nkeywords: ${note.keywords.join(", ")}`;
  if (note.tags.length) s += `\ntags: ${note.tags.join(", ")}`;
  return s;
}

export class AMem {
  private notes = new Map<string, MemoryNote>();
  private cfg: AMemConfig;
  private adds = 0;

  constructor(private provider: Provider, cfg: Partial<AMemConfig> = {}) {
    this.cfg = { ...DEFAULT_AMEM, ...cfg };
  }

  /** Note construction (eq 2): K,G,X ← LLM(content). Degrades to empty on parse failure. */
  private async analyze(content: string): Promise<{ keywords: string[]; context: string; tags: string[] }> {
    let raw = "";
    try {
      raw = await this.provider.chat(
        [
          { role: "system", content: ANALYZE_SYSTEM },
          { role: "user", content },
        ],
        { temperature: 0.1, json: true }
      );
    } catch {
      /* provider failure → defaults */
    }
    const j = parseJson(raw) ?? {};
    return {
      keywords: Array.isArray(j.keywords) ? j.keywords.map(String) : [],
      context: typeof j.context === "string" ? j.context : "General",
      tags: Array.isArray(j.tags) ? j.tags.map(String) : [],
    };
  }

  /** Cosine top-k neighbours of a note (eq 4–5). */
  private nearest(note: MemoryNote, k: number): MemoryNote[] {
    const others = [...this.notes.values()].filter((m) => m.id !== note.id);
    return others
      .map((m) => ({ m, s: cosine(note.embedding, m.embedding) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, k)
      .map((x) => x.m);
  }

  /** Link generation + memory evolution (eq 6–7): one LLM call decides links and neighbour updates. */
  private async processMemory(note: MemoryNote): Promise<void> {
    const neighbours = this.nearest(note, this.cfg.topK);
    if (!neighbours.length) return;
    const nbrText = neighbours
      .map((m) => `id:${m.id}\tcontent:${m.content}\tcontext:${m.context}\tkeywords:${JSON.stringify(m.keywords)}\ttags:${JSON.stringify(m.tags)}`)
      .join("\n");
    let raw = "";
    try {
      raw = await this.provider.chat(
        [
          { role: "system", content: EVOLVE_SYSTEM },
          {
            role: "user",
            content: `NEW note:\ncontent:${note.content}\ncontext:${note.context}\nkeywords:${JSON.stringify(note.keywords)}\n\nNearest neighbours (${neighbours.length}):\n${nbrText}`,
          },
        ],
        { temperature: 0.1, json: true }
      );
    } catch {
      return;
    }
    const j = parseJson(raw);
    if (!j || j.should_evolve !== true) return;
    const actions: string[] = Array.isArray(j.actions) ? j.actions : [];
    if (actions.includes("strengthen")) {
      const conns: string[] = Array.isArray(j.suggested_connections) ? j.suggested_connections : [];
      for (const id of conns) if (this.notes.has(id) && !note.links.includes(id)) note.links.push(id);
      if (Array.isArray(j.tags_to_update)) note.tags = j.tags_to_update.map(String);
    }
    if (actions.includes("update_neighbor")) {
      const ctxs: string[] = Array.isArray(j.new_context_neighborhood) ? j.new_context_neighborhood : [];
      const tagss: string[][] = Array.isArray(j.new_tags_neighborhood) ? j.new_tags_neighborhood : [];
      for (let i = 0; i < neighbours.length; i++) {
        const nb = neighbours[i]!;
        if (i < tagss.length && Array.isArray(tagss[i])) nb.tags = tagss[i]!.map(String);
        if (i < ctxs.length && typeof ctxs[i] === "string") nb.context = ctxs[i]!;
      }
    }
  }

  /** Add a memory: construct note → embed (enhanced) → link + evolve. Returns the note. */
  async addNote(content: string, timestamp = ""): Promise<MemoryNote> {
    const { keywords, context, tags } = await this.analyze(content);
    const [embedding] = await this.provider.embed([enhanced({ content, keywords, tags, context })]);
    const note: MemoryNote = {
      id: randomUUID(),
      content,
      timestamp,
      keywords,
      tags,
      context,
      embedding: embedding ?? [],
      links: [],
    };
    if (this.notes.size > 0) await this.processMemory(note);
    this.notes.set(note.id, note);
    this.adds++;
    return note;
  }

  /** Context-aware retrieval (eq 8–10): cosine top-k, then add linked neighbours of the hits. */
  async retrieve(query: string, k = this.cfg.topK): Promise<MemoryNote[]> {
    if (!this.notes.size) return [];
    const [eq] = await this.provider.embed([query]);
    if (!eq) return [];
    const ranked = [...this.notes.values()]
      .map((m) => ({ m, s: cosine(eq, m.embedding) }))
      .sort((a, b) => b.s - a.s);
    const out: MemoryNote[] = [];
    const seen = new Set<string>();
    for (const { m } of ranked.slice(0, k)) {
      out.push(m);
      seen.add(m.id);
    }
    // linked neighbours of the top hits (the paper's "same box" co-access)
    for (const m of [...out]) {
      for (const id of m.links) {
        if (out.length >= k * 2) break;
        if (!seen.has(id) && this.notes.has(id)) {
          out.push(this.notes.get(id)!);
          seen.add(id);
        }
      }
    }
    return out;
  }

  all(): MemoryNote[] {
    return [...this.notes.values()];
  }
  size(): number {
    return this.notes.size;
  }
}
