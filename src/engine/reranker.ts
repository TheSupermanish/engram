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
