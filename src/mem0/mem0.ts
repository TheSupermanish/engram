/**
 * Mem0 — faithful replication of "Mem0: Building Production-Ready AI Agents with Scalable
 * Long-Term Memory" (Chhikara et al., arXiv:2504.19413), the base (non-graph) architecture.
 *
 * Two-phase incremental pipeline (paper §2.1, Fig 2):
 *   EXTRACTION  φ(P), P = (S, {m_{t-m}..m_{t-2}}, m_{t-1}, m_t)
 *               S = rolling conversation summary; last-m messages = recency window (m=10).
 *               → candidate salient facts Ω = {ω_1..ω_n}.
 *   UPDATE      for each ω_i: retrieve top-s similar memories (s=10) by vector search, then an
 *               LLM tool-call picks ADD / UPDATE / DELETE / NOOP and we execute it.
 *   RETRIEVAL   dense cosine top-k over the fact memories.
 *
 * Clean replication (own module) so we can reproduce the paper's LOCOMO numbers before
 * improving. Uses the shared Provider (chat+embed) → runs on Qwen or Gemini/Vertex.
 */

import { randomUUID } from "node:crypto";
import type { Provider } from "../providers/provider.js";
import { cosine } from "../store/vectorStore.js";

export interface Mem0Memory {
  id: string;
  text: string;
  embedding: number[];
  createdAt: number;
}

export interface Mem0Config {
  recentWindow: number; // m — recent messages used as context (paper: 10)
  topSimilar: number; // s — similar memories fetched in the update phase (paper: 10)
  summaryEvery: number; // refresh the rolling summary every N messages (0 = off)
}
export const DEFAULT_MEM0: Mem0Config = { recentWindow: 10, topSimilar: 10, summaryEvery: 0 };

const EXTRACT_SYSTEM = `Extract the SPECIFIC facts stated in the LATEST message (summary/recent
messages are context only). Return ONLY JSON: {"facts": ["<one self-contained fact>", ...]}
RULES:
- Capture the ACTUAL CONTENT, not a vague restatement. Name the specific object/activity/place.
  RIGHT: "Caroline researched adoption agencies."  WRONG: "Caroline is chasing her ambitions."
- RESOLVE relative time to an ABSOLUTE date using the message's date prefix. If the message is
  dated "8 May, 2023" and says "last Saturday", write the actual date (e.g. "on 6 May 2023").
  Never leave "last week / this summer / yesterday" unresolved.
- Keep every number, name, place, amount, and duration verbatim.
- One fact per distinct detail; each self-contained with the person's real name (resolve pronouns).
- Skip only pure pleasantries. Return {"facts": []} only if there is truly no content.`;

const UPDATE_SYSTEM = `You maintain a memory store. Given a CANDIDATE fact and the most similar
EXISTING memories, choose exactly one operation. Return ONLY JSON: {"op": "...", "id": "...", "text": "..."}.
- ADD: no existing memory expresses this — store it. (omit id; text = the fact)
- UPDATE: an existing memory should be augmented/corrected — give its id and the new merged text.
- DELETE: an existing memory is contradicted/obsoleted — give its id.
- NOOP: an existing memory already covers it — no change.`;

function parseJson(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    const m = s.match(/\{[\s\S]*\}/);
    if (m) try { return JSON.parse(m[0]); } catch { /* */ }
    return null;
  }
}

export class Mem0 {
  private memories = new Map<string, Mem0Memory>();
  private recent: string[] = [];
  private summary = "";
  private sinceSummary = 0;
  private cfg: Mem0Config;

  constructor(private provider: Provider, cfg: Partial<Mem0Config> = {}) {
    this.cfg = { ...DEFAULT_MEM0, ...cfg };
  }

  /** Ingest one message: extraction φ then per-candidate update. Candidate embeddings are
   *  BATCHED into one embed request (critical when the embedding endpoint is QPS-throttled). */
  async addMessage(role: string, content: string): Promise<void> {
    const candidates = await this.extract(role, content);
    if (candidates.length) {
      let embs: number[][] = [];
      try {
        embs = await this.provider.embed(candidates);
      } catch {
        embs = [];
      }
      for (let i = 0; i < candidates.length; i++) {
        const e = embs[i];
        if (e) await this.updateOne(candidates[i]!, e);
      }
    }
    this.recent.push(`${role}: ${content}`);
    if (this.recent.length > this.cfg.recentWindow) this.recent.shift();
    if (this.cfg.summaryEvery > 0 && ++this.sinceSummary >= this.cfg.summaryEvery) {
      this.sinceSummary = 0;
      await this.refreshSummary();
    }
  }

  /** EXTRACTION phase: φ(P) over summary S + recent window + the new message. */
  private async extract(role: string, content: string): Promise<string[]> {
    const P =
      `Conversation summary:\n${this.summary || "(none)"}\n\n` +
      `Recent messages:\n${this.recent.slice(-this.cfg.recentWindow).join("\n") || "(none)"}\n\n` +
      `Latest message:\n${role}: ${content}`;
    let raw = "";
    try {
      raw = await this.provider.chat(
        [{ role: "system", content: EXTRACT_SYSTEM }, { role: "user", content: P }],
        { temperature: 0.1, json: true }
      );
    } catch {
      return [];
    }
    const j = parseJson(raw);
    const facts = j && Array.isArray(j.facts) ? j.facts : [];
    return facts.filter((f: unknown) => typeof f === "string" && f.trim().length > 0);
  }

  /** UPDATE phase for one candidate (embedding pre-computed/batched by the caller):
   *  top-s similar → LLM tool-call → execute ADD/UPDATE/DELETE/NOOP. */
  private async updateOne(fact: string, emb: number[]): Promise<void> {
    const similar = this.topSimilar(emb, this.cfg.topSimilar);

    // First memory ever → ADD directly (no similar context to reason over).
    if (!this.memories.size) {
      this.add(fact, emb);
      return;
    }

    const simText = similar.map((m) => `id:${m.id}\t${m.text}`).join("\n") || "(none)";
    let raw = "";
    try {
      raw = await this.provider.chat(
        [
          { role: "system", content: UPDATE_SYSTEM },
          { role: "user", content: `CANDIDATE fact:\n${fact}\n\nMost similar EXISTING memories:\n${simText}` },
        ],
        { temperature: 0, json: true }
      );
    } catch {
      this.add(fact, emb); // on failure, default to ADD (don't lose the fact)
      return;
    }
    const j = parseJson(raw) || {};
    const op = String(j.op || "ADD").toUpperCase();
    if (op === "NOOP") return;
    if (op === "DELETE" && j.id && this.memories.has(j.id)) {
      this.memories.delete(j.id);
      return;
    }
    if (op === "UPDATE" && j.id && this.memories.has(j.id)) {
      const text = typeof j.text === "string" && j.text.trim() ? j.text : fact;
      const [e2] = await this.provider.embed([text]);
      const ex = this.memories.get(j.id)!;
      ex.text = text;
      ex.embedding = e2 ?? ex.embedding;
      return;
    }
    // ADD (default)
    this.add(typeof j.text === "string" && j.text.trim() ? j.text : fact, emb);
  }

  private add(text: string, embedding: number[]): void {
    const id = randomUUID();
    this.memories.set(id, { id, text, embedding, createdAt: Date.now() });
  }

  private topSimilar(emb: number[], k: number): Mem0Memory[] {
    return [...this.memories.values()]
      .map((m) => ({ m, s: cosine(emb, m.embedding) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, k)
      .map((x) => x.m);
  }

  /** RETRIEVAL: dense cosine top-k over fact memories. */
  async search(query: string, k = 10): Promise<Mem0Memory[]> {
    if (!this.memories.size) return [];
    const [eq] = await this.provider.embed([query]);
    if (!eq) return [];
    return this.topSimilar(eq, k);
  }

  private async refreshSummary(): Promise<void> {
    try {
      this.summary = await this.provider.chat(
        [
          { role: "system", content: "Summarize the conversation so far in 3-4 sentences, preserving durable facts and preferences." },
          { role: "user", content: `${this.summary}\n\nRecent:\n${this.recent.join("\n")}` },
        ],
        { temperature: 0.2 }
      );
    } catch {
      /* keep old summary */
    }
  }

  all(): Mem0Memory[] {
    return [...this.memories.values()];
  }
  size(): number {
    return this.memories.size;
  }

  /** Serialize the memory store (for the eval ingest-cache — a full conversation ingest is
   *  expensive, so we persist it and re-run scoring for free). */
  export(): Mem0Memory[] {
    return [...this.memories.values()];
  }
  import(mems: Mem0Memory[]): void {
    for (const m of mems) this.memories.set(m.id, m);
  }
}
