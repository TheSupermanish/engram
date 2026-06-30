/**
 * v0 demo — exercises the full loop: remember across "sessions", recall under a token
 * budget, then run a forgetting sweep. Runs offline with the MockProvider out of the box:
 *
 *   npm install && npm run demo
 *
 * Point it at QwenCloud by filling .env (QWEN_API_KEY, QWEN_BASE_URL, models).
 */

import { loadEnv } from "./env.js";
loadEnv();

import { makeProvider } from "./providers/factory.js";
import { MemoryAgent } from "./engine/memoryAgent.js";

async function main() {
  const { provider, reranker, name } = makeProvider();
  console.log(`\n=== MemoryAgent (provider: ${name}) ===\n`);

  const agent = new MemoryAgent(provider, {
    retrieve: { tokenBudget: 256, candidates: 20 },
    reranker,
  });

  // --- Session 1: the user tells us things ---
  const session1 = [
    "Hi! I'm Manish, I lead engineering at a startup in Tokyo.",
    "I strongly prefer TypeScript over Python for product code.",
    "Please always give me concise answers, I dislike long preambles.",
    "We're building a memory agent and want it to be the fastest one.",
  ];
  for (const turn of session1) {
    const made = await agent.remember(turn, { session: 1 });
    console.log(`remember: "${turn}"\n  -> stored ${made.length} memory(ies)`);
  }

  // --- Session 2 (later): recall without re-asking ---
  console.log(`\n--- recall (token-budgeted) ---`);
  for (const q of [
    "What language should I use for the new service?",
    "How should you format your replies to me?",
    "Where is the user based?",
  ]) {
    const r = await agent.recall(q);
    console.log(`\nQ: ${q}`);
    console.log(`  budget used: ${r.tokensUsed} tokens, ${r.selected.length} memories`);
    for (const s of r.selected.slice(0, 3)) {
      console.log(`   • (${s.score.toFixed(2)}) ${s.memory.text}`);
    }
  }

  console.log(`\n--- forgetting sweep ---`);
  const { archived } = agent.forget();
  console.log(`archived ${archived} low-retention memories; stats:`, agent.stats());
  console.log();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
