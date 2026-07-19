/**
 * Picks a provider from env. Falls back to the offline MockProvider when QwenCloud creds
 * are absent (or MEMORY_PROVIDER=mock), so the demo and tests always run.
 */

import type { Provider } from "./provider.js";
import { MockProvider } from "./provider.js";
import { QwenProvider } from "./qwen.js";
import { GeminiVertexProvider } from "./gemini.js";
import { NoopReranker, QwenReranker, LLMReranker, type Reranker } from "../engine/reranker.js";

export function makeProvider(): { provider: Provider; reranker?: Reranker; name: string } {
  const forced = process.env.MEMORY_PROVIDER;

  // Hybrid — Gemini/Vertex for fast chat + Qwen text-embedding-v3 for fast, non-throttled
  // embeddings. Best of both while Qwen's cheap chat models are exhausted / awaiting coupon.
  if (forced === "hybrid") {
    const chat = new GeminiVertexProvider({
      project: process.env.GEMINI_PROJECT ?? "gemini-cli-manish-mac-mini",
      location: process.env.GEMINI_LOCATION ?? "global",
      chatModel: process.env.GEMINI_CHAT_MODEL ?? "gemini-2.5-flash",
      embedModel: process.env.GEMINI_EMBED_MODEL ?? "gemini-embedding-001",
      embedDim: Number(process.env.GEMINI_EMBED_DIM ?? 768),
    });
    const embed = new QwenProvider({
      apiKey: process.env.QWEN_API_KEY ?? "",
      baseUrl: process.env.QWEN_BASE_URL ?? "",
      chatModel: "unused",
      embedModel: process.env.QWEN_EMBED_MODEL ?? "text-embedding-v3",
      embedDim: Number(process.env.QWEN_EMBED_DIM ?? 1024),
    });
    const provider: Provider = {
      dim: embed.dim,
      chat: (m, o) => chat.chat(m, o),
      embed: (t) => embed.embed(t),
    };
    // Wire the Qwen cross-encoder reranker into the hybrid path (F15: the reranker is worth ~+5.3
    // on open-domain/overall and had never run in a full-10 headline — every prior hybrid run had
    // reranker=undefined). Name is unchanged so the cached 10-conv index is reused (no re-ingest).
    // NOTE: with routing on, the router hardcodes useRerank:true, so rerank is ALWAYS-ON (only graph
    // expansion / budget widening are selective). Rerank silently degrades to cosine on error, so a
    // rerank-ON benchmark MUST assert rec.reranked or it can log a cosine-only run as the reranker.
    // RERANKER=gemini uses an LLM pointwise reranker on Gemini (qwen3-rerank free quota is
    // exhausted — 403 FreeTierOnly). Banks the architectural rerank win now; replicate the Qwen
    // cross-encoder number later on paid credit. Default stays qwen3-rerank for back-compat.
    const useGeminiRerank = process.env.RERANKER === "gemini";
    const reranker = useGeminiRerank
      ? new LLMReranker((m, o) => chat.chat(m, o))
      : new QwenReranker({
          apiKey: process.env.QWEN_API_KEY ?? "",
          model: process.env.QWEN_RERANK_MODEL ?? "qwen3-rerank",
        });
    // NOTE: `name` is the cache-tag key and MUST stay stable across reranker choice — the reranker
    // does not affect the embed-only index, so both reranker variants reuse the same cached index.
    return { provider, reranker, name: "hybrid(gemini-chat+qwen-embed)" };
  }

  // Gemini-on-Vertex — testing provider while Qwen quota recovers. No rerank API, so the
  // retriever falls back to cosine relevance (reranker undefined).
  if (forced === "gemini") {
    return {
      provider: new GeminiVertexProvider({
        project: process.env.GEMINI_PROJECT ?? "gemini-cli-manish-mac-mini",
        location: process.env.GEMINI_LOCATION ?? "global",
        chatModel: process.env.GEMINI_CHAT_MODEL ?? "gemini-2.5-flash",
        embedModel: process.env.GEMINI_EMBED_MODEL ?? "gemini-embedding-001",
        embedDim: Number(process.env.GEMINI_EMBED_DIM ?? 768),
      }),
      reranker: undefined,
      name: "gemini",
    };
  }

  const apiKey = process.env.QWEN_API_KEY;
  const baseUrl = process.env.QWEN_BASE_URL;

  if (forced === "mock" || !apiKey || !baseUrl) {
    return { provider: new MockProvider(), reranker: new NoopReranker(), name: "mock" };
  }

  // Failover chain — each free-tier model has its own 1M-token quota. Override with
  // QWEN_CHAT_MODELS (comma-separated). Order = preferred → fallback.
  const chatModels = (
    process.env.QWEN_CHAT_MODELS ??
    "qwen-flash,qwen-turbo,qwen-plus,qwen-max,qwen3-max-2025-09-23"
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    provider: new QwenProvider({
      apiKey,
      baseUrl,
      chatModel: chatModels[0] ?? "qwen-flash-2025-07-28",
      chatModels,
      embedModel: process.env.QWEN_EMBED_MODEL ?? "text-embedding-v4",
      embedDim: Number(process.env.QWEN_EMBED_DIM ?? 1024),
    }),
    reranker: new QwenReranker({
      apiKey,
      model: process.env.QWEN_RERANK_MODEL ?? "qwen3-rerank",
    }),
    name: "qwen",
  };
}
