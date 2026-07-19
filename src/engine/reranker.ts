/**
 * Reranker — a cross-encoder relevance scorer. The read-path over-fetches cheap vector
 * candidates, then reranks them for accurate relevance before packing to the token budget
 * (design doc §4.3: rerank-then-retrieve). Used SELECTIVELY by the router so we only pay the
 * ~0.5s rerank cost on queries that need it.
 */

export interface Reranker {
  /** Returns a relevance score in [0,1] per document, aligned to the INPUT order. */
  rerank(query: string, documents: string[]): Promise<number[]>;
}

/** No-op reranker (offline/mock): preserves order with neutral scores. */
export class NoopReranker implements Reranker {
  async rerank(_query: string, documents: string[]): Promise<number[]> {
    return documents.map(() => 0.5);
  }
}

/** Chat signature the LLM reranker needs (matches Provider.chat). */
type ChatFn = (
  messages: { role: "system" | "user" | "assistant"; content: string }[],
  opts?: { temperature?: number; json?: boolean }
) => Promise<string>;

/**
 * LLM-based pointwise reranker (used with Gemini while Qwen's cross-encoder quota is exhausted).
 * ONE batched chat call per query scores every candidate 0..1 for relevance. This is NOT a
 * cross-encoder — it's slower and pricier per call than qwen3-rerank — so it banks the ARCHITECTURAL
 * claim ("a rerank layer over cosine+BM25 helps accuracy"), and the specific fast cross-encoder
 * number is replicated on Qwen later. Same [0,1]-per-doc, input-aligned contract as QwenReranker,
 * so the retriever/router are unchanged.
 */
export class LLMReranker implements Reranker {
  constructor(private chat: ChatFn, private docChars = 500) {}

  async rerank(query: string, documents: string[]): Promise<number[]> {
    if (!documents.length) return [];
    const list = documents
      .map((d, i) => `[${i}] ${d.replace(/\s+/g, " ").slice(0, this.docChars)}`)
      .join("\n");
    const system = `You are a search relevance scorer. Given a QUERY and a numbered list of CANDIDATE
memories, score how relevant each candidate is to answering the query, from 0.0 (irrelevant) to 1.0
(directly answers it). Judge topical/semantic relevance, not surface word overlap. Reply with ONLY
JSON: {"scores": [{"i": <index>, "s": <0..1>}, ...]} covering EVERY index exactly once.`;
    const user = `QUERY: ${query}\n\nCANDIDATES:\n${list}`;

    const raw = await this.chat(
      [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      { temperature: 0, json: true }
    );

    const scores = new Array<number>(documents.length).fill(0);
    const json = raw.match(/\{[\s\S]*\}/);
    if (!json) throw new Error(`LLM rerank: unparseable output: ${raw.slice(0, 120)}`);
    const parsed = JSON.parse(json[0]) as { scores?: { i: number; s: number }[] };
    if (!Array.isArray(parsed.scores)) throw new Error("LLM rerank: missing scores array");
    for (const { i, s } of parsed.scores) {
      if (Number.isInteger(i) && i >= 0 && i < scores.length && Number.isFinite(s)) {
        scores[i] = Math.max(0, Math.min(1, s));
      }
    }
    return scores;
  }
}

export interface QwenRerankerConfig {
  apiKey: string;
  model: string; // qwen3-rerank
  /** Native DashScope rerank endpoint (NOT the compatible-mode base). */
  endpoint?: string;
}

const DEFAULT_ENDPOINT =
  "https://dashscope-intl.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank";

export class QwenReranker implements Reranker {
  private endpoint: string;

  constructor(private cfg: QwenRerankerConfig) {
    this.endpoint = cfg.endpoint ?? DEFAULT_ENDPOINT;
  }

  async rerank(query: string, documents: string[]): Promise<number[]> {
    if (!documents.length) return [];
    const res = await fetch(this.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: this.cfg.model,
        input: { query, documents },
        parameters: { return_documents: false, top_n: documents.length },
      }),
    });
    if (!res.ok) {
      throw new Error(`Qwen rerank failed: ${res.status} ${await res.text()}`);
    }
    const data = (await res.json()) as {
      output: { results: { index: number; relevance_score: number }[] };
    };
    // Results come back sorted by score; remap to input order.
    const scores = new Array<number>(documents.length).fill(0);
    for (const r of data.output.results) {
      if (r.index >= 0 && r.index < scores.length) scores[r.index] = r.relevance_score;
    }
    return scores;
  }
}
