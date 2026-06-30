/**
 * Probe which chat models are actually usable on this account/endpoint right now
 * (accessible AND not quota-exhausted). Prints OK / error per model so we can build a
 * known-good failover chain instead of guessing.
 *
 *   npx tsx src/modelProbe.ts
 */

import { loadEnv } from "./env.js";
loadEnv();

const baseUrl = process.env.QWEN_BASE_URL!;
const apiKey = process.env.QWEN_API_KEY!;

const CANDIDATES = [
  "qwen-flash-2025-07-28",
  "qwen-turbo-latest",
  "qwen-plus",
  "qwen-plus-latest",
  "qwen-plus-2025-07-28",
  "qwen-max-2025-01-25",
  "qwen3-max-2025-09-23",
  "qwen-flash",
  "qwen-turbo",
  "qwen-max",
];

async function tryModel(model: string): Promise<string> {
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "say ok" }],
        max_tokens: 5,
        enable_thinking: false,
      }),
    });
    if (res.ok) {
      const d: any = await res.json();
      return `OK — "${d?.choices?.[0]?.message?.content?.trim()}" (${d?.usage?.total_tokens} tok)`;
    }
    const body: any = await res.json().catch(() => ({}));
    return `HTTP ${res.status} — ${body?.error?.code ?? ""}: ${(body?.error?.message ?? "").slice(0, 80)}`;
  } catch (e: any) {
    return `EXC — ${e?.message ?? e}`;
  }
}

async function main() {
  console.log(`\nProbing chat models on ${baseUrl}\n`);
  for (const m of CANDIDATES) {
    console.log(`${m.padEnd(26)} ${await tryModel(m)}`);
  }
  console.log();
}

main().catch((e) => console.error(e));
