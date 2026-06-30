/**
 * Provider abstraction. The engine never talks to QwenCloud (or any model) directly —
 * it goes through these interfaces, so swapping providers (or running fully offline with
 * the MockProvider) is a one-line change and never touches engine code.
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMProvider {
  /** Single-shot chat completion. Returns the assistant message text. */
  chat(messages: ChatMessage[], opts?: { temperature?: number; json?: boolean }): Promise<string>;
}

export interface EmbeddingProvider {
  /** Embed a batch of texts. Returns one vector per input, in order. */
  embed(texts: string[]): Promise<number[][]>;
  /** Embedding dimensionality (used to size the store). */
  readonly dim: number;
}

export interface Provider extends LLMProvider, EmbeddingProvider {}

/**
 * Deterministic, dependency-free offline provider.
 * Lets the whole pipeline run and be tested before QwenCloud creds exist.
 *  - embed(): a hashed bag-of-words vector (stable, cosine-meaningful for demos/tests).
 *  - chat(): a tiny rule-based stub that still returns valid extraction JSON.
 */
export class MockProvider implements Provider {
  readonly dim = 256;

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.hashEmbed(t));
  }

  private hashEmbed(text: string): number[] {
    const v = new Array<number>(this.dim).fill(0);
    const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    for (const tok of tokens) {
      let h = 2166136261;
      for (let i = 0; i < tok.length; i++) {
        h ^= tok.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      const idx = Math.abs(h) % this.dim;
      v[idx] = (v[idx] ?? 0) + 1;
    }
    // L2 normalize so dot product == cosine similarity.
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  }

  async chat(messages: ChatMessage[]): Promise<string> {
    // The extractor wraps the raw turn as: New message:\n"""<turn>""".
    // Pull that out (not the surrounding template) and emit one ADD per sentence.
    const last = messages[messages.length - 1]?.content ?? "";
    const quoted = last.match(/"""([\s\S]*?)"""/);
    const turn = quoted?.[1]?.trim() ?? last;
    const facts = turn
      .split(/(?<=[.!?])\s+|\n/)
      .map((s) => s.trim().replace(/^(hi|hello|hey)[!,. ]*/i, ""))
      .filter((s) => s.length > 10)
      .slice(0, 3)
      .map((s) => ({ op: "ADD", text: s, importance: 0.5, entities: [] }));
    return JSON.stringify({ memories: facts.length ? facts : [{ op: "NOOP" }] });
  }
}
