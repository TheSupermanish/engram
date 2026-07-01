/**
 * Gemini-on-Vertex provider — TESTING provider while QwenCloud quota recovers.
 * (Per user: Gemini is the Vertex model; Qwen remains the real target.)
 *
 *   - chat:  Vertex OpenAI-compatible endpoint, model google/gemini-2.5-flash
 *   - embed: Vertex native :predict, model gemini-embedding-001 (dim reducible)
 *   - auth:  gcloud Application Default Credentials access token (auto-refreshed)
 */

import { execSync } from "node:child_process";
import type { ChatMessage, Provider } from "./provider.js";

export interface GeminiVertexConfig {
  project: string;
  location?: string; // "global"
  chatModel?: string; // gemini-2.5-flash
  embedModel?: string; // gemini-embedding-001
  embedDim?: number; // output_dimensionality (gemini-embedding-001 supports 768..3072)
}

export class GeminiVertexProvider implements Provider {
  readonly dim: number;
  private project: string;
  private location: string;
  private chatModel: string;
  private embedModel: string;
  private token = "";
  private tokenAt = 0;

  constructor(cfg: GeminiVertexConfig) {
    this.project = cfg.project;
    this.location = cfg.location ?? "global";
    this.chatModel = cfg.chatModel ?? "gemini-2.5-flash";
    this.embedModel = cfg.embedModel ?? "gemini-embedding-001";
    this.dim = cfg.embedDim ?? 768;
  }

  private host(): string {
    return this.location === "global"
      ? "aiplatform.googleapis.com"
      : `${this.location}-aiplatform.googleapis.com`;
  }

  /** ADC token, cached ~50min (tokens last ~1h). Shells out to gcloud. */
  private getToken(): string {
    const now = Date.now();
    if (this.token && now - this.tokenAt < 50 * 60 * 1000) return this.token;
    this.token = execSync("gcloud auth application-default print-access-token", {
      encoding: "utf8",
    }).trim();
    this.tokenAt = now;
    return this.token;
  }

  /** POST with exponential backoff on 429/503 — Vertex enforces a low per-minute QPS quota
   *  on embeddings, so we must slow down and retry rather than fail the whole run. */
  private async post(url: string, body: unknown, label: string): Promise<any> {
    let delay = 2000;
    for (let attempt = 0; attempt < 7; attempt++) {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.getToken()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      if (res.ok) return res.json();
      if ((res.status === 429 || res.status === 503) && attempt < 6) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const wait = retryAfter > 0 ? retryAfter * 1000 : delay;
        await new Promise((r) => setTimeout(r, wait));
        delay = Math.min(delay * 2, 32000);
        continue;
      }
      throw new Error(`Gemini ${label} failed: ${res.status} ${await res.text()}`);
    }
    throw new Error(`Gemini ${label}: exhausted retries (429/503)`);
  }

  async chat(
    messages: ChatMessage[],
    opts?: { temperature?: number; json?: boolean }
  ): Promise<string> {
    // Native generateContent so we can set thinkingConfig.thinkingBudget=0 — disables Gemini 2.5's
    // default "thinking" (big latency/token savings). The OpenAI-compat layer doesn't expose it.
    const url = `https://${this.host()}/v1/projects/${this.project}/locations/${this.location}/publishers/google/models/${this.chatModel}:generateContent`;
    const sys = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
    const data = (await this.post(
      url,
      {
        contents,
        ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}),
        generationConfig: {
          temperature: opts?.temperature ?? 0.1,
          thinkingConfig: { thinkingBudget: 0 },
          ...(opts?.json ? { responseMimeType: "application/json" } : {}),
        },
      },
      "chat"
    )) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
  }

  async embed(texts: string[]): Promise<number[][]> {
    const url = `https://${this.host()}/v1/projects/${this.project}/locations/${this.location}/publishers/google/models/${this.embedModel}:predict`;
    const data = (await this.post(
      url,
      {
        instances: texts.map((content) => ({ content })),
        parameters: { outputDimensionality: this.dim },
      },
      "embed"
    )) as { predictions: { embeddings: { values: number[] } }[] };
    return data.predictions.map((p) => p.embeddings.values);
  }
}
