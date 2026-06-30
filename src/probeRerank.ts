/**
 * Throwaway probe to discover the qwen3-rerank request/response format on DashScope intl.
 * Run: npx tsx src/probeRerank.ts
 */

import { loadEnv } from "./env.js";
loadEnv();

const apiKey = process.env.QWEN_API_KEY!;
const model = process.env.QWEN_RERANK_MODEL ?? "qwen3-rerank";

// Native DashScope rerank service endpoint (NOT the compatible-mode base).
const url =
  "https://dashscope-intl.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank";

async function main() {
  const body = {
    model,
    input: {
      query: "What language should I use for the backend?",
      documents: [
        "The user strongly prefers TypeScript over Python for product code.",
        "The weather in Tokyo has been rainy this week.",
        "The user's name is Manish.",
      ],
    },
    parameters: { return_documents: false, top_n: 3 },
  };

  const t0 = Date.now();
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  const ms = Date.now() - t0;
  const json = await res.json().catch(() => ({}));
  console.log(`HTTP ${res.status} in ${ms}ms`);
  console.log(JSON.stringify(json, null, 2));
}

main().catch((e) => console.error(e));
