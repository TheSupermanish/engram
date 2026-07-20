/**
 * QwenCloud provider — talks to Alibaba Cloud's DashScope (Qwen Cloud) OpenAI-compatible
 * endpoint using native fetch only (zero runtime dependencies). DashScope's compatible mode
 * exposes /chat/completions and /embeddings with the OpenAI schema, so this one file is the
 * only Alibaba-Cloud-specific code in the engine.
 *
 * Base URL: https://dashscope-intl.aliyuncs.com/compatible-mode/v1 (see .env.example).
 * Chat: qwen-plus / qwen3-max / qwen-max (failover). Embeddings: text-embedding-v3/v4.
 * Swapping providers is a one-line change (MEMORY_PROVIDER); nothing else in the engine moves.
 */

import type { ChatMessage, Provider } from "./provider.js";

export interface QwenConfig {
  apiKey: string;
  baseUrl: string; // e.g. https://.../v1
  chatModel: string;
  /** Ordered failover chain of chat models. Each free-tier model has its OWN 1M-token quota,
   *  so when one is exhausted (or rate-limited) we transparently advance to the next. */
  chatModels?: string[];
  embedModel: string;
  /** Failover chain of embedding models. STICKY: once we advance (e.g. v4 exhausted → v3) we
   *  stay there, because mixing embedding spaces within one store breaks cosine similarity. */
  embedModels?: string[];
  embedDim: number; // dimensionality forced via the `dimensions` param so models stay comparable
  /**
   * Qwen3 models "think" by default, which adds latency + reasoning tokens. The extractor
   * is a structured, non-reasoning task, so we disable thinking by default for speed.
   * Set true only if a future step genuinely needs chain-of-thought.
   */
  enableThinking?: boolean;
}

/**
 * Should we fail over to the next model? True for quota-exhausted (403 FreeTierOnly),
 * access-denied (403, model not usable here), rate limits (429), and server errors (5xx).
 * NOT for 400 (a malformed request would fail on every model).
 */
function shouldFailover(status: number, _body: string): boolean {
  return status === 403 || status === 429 || status >= 500;
}

export class QwenProvider implements Provider {
  readonly dim: number;
  private chatModels: string[];
  /** Index of the first non-exhausted chat model; advances on quota errors. */
  private chatIdx = 0;

  constructor(private cfg: QwenConfig) {
    this.dim = cfg.embedDim;
    this.chatModels = cfg.chatModels?.length ? cfg.chatModels : [cfg.chatModel];
  }

  async chat(
    messages: ChatMessage[],
    opts?: { temperature?: number; json?: boolean }
  ): Promise<string> {
    let lastError = "";
    for (let i = this.chatIdx; i < this.chatModels.length; i++) {
      const model = this.chatModels[i]!;
      const res = await fetch(`${this.cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.cfg.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: opts?.temperature ?? 0.1,
          enable_thinking: this.cfg.enableThinking ?? false,
          ...(opts?.json ? { response_format: { type: "json_object" } } : {}),
        }),
      });

      if (res.ok) {
        const data = (await res.json()) as { choices: { message: { content: string } }[] };
        return data.choices[0]?.message.content ?? "";
      }

      const body = await res.text();
      if (shouldFailover(res.status, body) && i + 1 < this.chatModels.length) {
        this.chatIdx = i + 1; // stop using the unavailable model for future calls too
        console.warn(`[qwen] ${model} unavailable (HTTP ${res.status}); failing over to ${this.chatModels[i + 1]}`);
        lastError = `${res.status} ${body}`;
        continue;
      }
      throw new Error(`Qwen chat failed on ${model}: ${res.status} ${body}`);
    }
    throw new Error(`All chat models exhausted. Last error: ${lastError}`);
  }

  /** DashScope's text-embedding endpoint caps a single request at 10 inputs
   *  (400 InvalidParameter above that), so we chunk and preserve order. */
  private static readonly EMBED_BATCH = 10;

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += QwenProvider.EMBED_BATCH) {
      const batch = texts.slice(i, i + QwenProvider.EMBED_BATCH);
      out.push(...(await this.embedBatch(batch)));
    }
    return out;
  }

  private async embedBatch(texts: string[]): Promise<number[][]> {
    const res = await fetch(`${this.cfg.baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.cfg.apiKey}`,
      },
      body: JSON.stringify({ model: this.cfg.embedModel, input: texts }),
    });
    if (!res.ok) {
      throw new Error(`Qwen embed failed: ${res.status} ${await res.text()}`);
    }
    const data = (await res.json()) as { data: { embedding: number[] }[] };
    return data.data.map((d) => d.embedding);
  }
}
