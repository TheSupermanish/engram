/**
 * Connectivity + rate-limit probe for QwenCloud. Makes one chat call and one embeddings
 * call, prints latency, embedding dimension, token usage, and any rate-limit response
 * headers (x-ratelimit-*) so we can see the account's current limits and remaining quota.
 *
 *   npm run probe
 */

import { loadEnv } from "./env.js";
loadEnv();

const baseUrl = process.env.QWEN_BASE_URL!;
const apiKey = process.env.QWEN_API_KEY!;
const chatModel = process.env.QWEN_CHAT_MODEL ?? "qwen3.6-flash";
const embedModel = process.env.QWEN_EMBED_MODEL ?? "text-embedding-v4";

const RL_HEADERS = [
  "x-ratelimit-limit-requests",
  "x-ratelimit-remaining-requests",
  "x-ratelimit-limit-tokens",
  "x-ratelimit-remaining-tokens",
  "x-ratelimit-reset-requests",
  "x-ratelimit-reset-tokens",
  "retry-after",
];

function printRateLimits(res: Response) {
  const found = RL_HEADERS.filter((h) => res.headers.has(h));
  if (!found.length) {
    console.log("  (no x-ratelimit-* headers returned by this endpoint)");
    return;
  }
  for (const h of found) console.log(`  ${h}: ${res.headers.get(h)}`);
}

async function timed(label: string, fn: () => Promise<Response>) {
  const t0 = Date.now();
  const res = await fn();
  const ms = Date.now() - t0;
  console.log(`\n[${label}] HTTP ${res.status} in ${ms}ms`);
  printRateLimits(res);
  return res;
}

async function main() {
  if (!apiKey || !baseUrl) {
    console.error("Missing QWEN_API_KEY or QWEN_BASE_URL in .env");
    process.exit(1);
  }
  console.log(`Probing ${baseUrl}\n  chat=${chatModel}  embed=${embedModel}`);

  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  };

  // --- chat ---
  const chatRes = await timed("chat", () =>
    fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: chatModel,
        messages: [{ role: "user", content: "Reply with exactly: ok" }],
        temperature: 0,
      }),
    })
  );
  const chatBody: any = await chatRes.json().catch(() => ({}));
  if (chatRes.ok) {
    console.log(`  reply: ${JSON.stringify(chatBody?.choices?.[0]?.message?.content)}`);
    console.log(`  usage: ${JSON.stringify(chatBody?.usage)}`);
  } else {
    console.log(`  error: ${JSON.stringify(chatBody)}`);
  }

  // --- embeddings ---
  const embedRes = await timed("embeddings", () =>
    fetch(`${baseUrl}/embeddings`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: embedModel,
        input: ["hello memory agent"],
        dimensions: Number(process.env.QWEN_EMBED_DIM ?? 1024),
      }),
    })
  );
  const embedBody: any = await embedRes.json().catch(() => ({}));
  if (embedRes.ok) {
    const dim = embedBody?.data?.[0]?.embedding?.length;
    console.log(`  embedding dim: ${dim}`);
    console.log(`  usage: ${JSON.stringify(embedBody?.usage)}`);
  } else {
    console.log(`  error: ${JSON.stringify(embedBody)}`);
  }

  console.log("\nDone. If limits aren't in headers, check home.qwencloud.com/analytics.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
