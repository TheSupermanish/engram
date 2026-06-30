/**
 * Verification & negative controls — proves the harness is NOT a rubber stamp and that
 * retrieval actually discriminates. Runs against the real QwenCloud provider.
 *
 *   npm run verify
 *
 * Checks:
 *   A. Judge sanity — does the LLM judge return FALSE for wrong answers (not always-true)?
 *   B. Hallucination control — does it mark a made-up answer to an abstention question wrong?
 *   C. Needle-in-haystack — can the agent recall ONE fact buried among many distractors?
 *   D. Negative recall — does it correctly NOT surface a fact that was never stored?
 */

import { loadEnv } from "../env.js";
loadEnv();

import { makeProvider } from "../providers/factory.js";
import { MemoryAgent } from "../engine/memoryAgent.js";
import { judge } from "./judge.js";
import { answer } from "./answerer.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? `  — ${detail}` : ""}`);
  ok ? passed++ : failed++;
}

async function main() {
  const { provider, reranker, name } = makeProvider();
  console.log(`\n=== Verification (provider: ${name}) ===\n`);
  if (name !== "qwen") console.warn("⚠ not running against QwenCloud\n");

  // --- A. Judge must return TRUE for right, FALSE for wrong ---
  console.log("A. Judge sanity (must distinguish right from wrong):");
  const jRight = await judge(provider, "What language do I prefer?", "TypeScript", "TypeScript", false);
  check("right answer → correct=true", jRight.correct === true, jRight.reason);
  const jWrong = await judge(provider, "What language do I prefer?", "TypeScript", "Python", false);
  check("wrong answer → correct=false", jWrong.correct === false, jWrong.reason);

  // --- B. Hallucination control on abstention ---
  console.log("\nB. Hallucination control (abstention):");
  const jAbsGood = await judge(provider, "What is my spouse's name?", "No info", "I don't have that information.", true);
  check("correct abstention → true", jAbsGood.correct === true, jAbsGood.reason);
  const jAbsBad = await judge(provider, "What is my spouse's name?", "No info", "Her name is Sarah.", true);
  check("hallucinated answer → false", jAbsBad.correct === false, jAbsBad.reason);

  // --- C. Needle-in-haystack: 1 key fact among many distractors ---
  console.log("\nC. Needle-in-haystack (retrieval must discriminate):");
  const agent = new MemoryAgent(provider, { retrieve: { tokenBudget: 512, candidates: 20 }, reranker });
  const distractors = [
    "I had pasta for lunch on Monday.",
    "My dog Rex is a golden retriever.",
    "I watched a documentary about volcanoes.",
    "The office coffee machine is broken again.",
    "I prefer window seats on flights.",
    "My favorite season is autumn.",
    "I'm reading a book about Roman history.",
    "The gym opens at 6am on weekdays.",
    "I bought new running shoes last week.",
    "My neighbor has a loud parrot.",
  ];
  for (const d of distractors) await agent.remember(`user: ${d}`);
  // the needle:
  await agent.remember("user: My production database password rotates every 90 days.");
  for (const d of ["I enjoy jazz music.", "My car is a blue hatchback."]) await agent.remember(`user: ${d}`);

  const needleQ = "How often does my production database password rotate?";
  const rec = await agent.recall(needleQ);
  const recalledNeedle = rec.selected.some((s) => /90 days/i.test(s.memory.text));
  check("needle present in recalled set", recalledNeedle, `${rec.selected.length} memories recalled, route=${rec.kind}`);
  const ans = await answer(provider, needleQ, rec.selected.map((s) => `- ${s.memory.text}`).join("\n"));
  const ansCorrect = /90\s*days/i.test(ans);
  check("answer states '90 days'", ansCorrect, ans.replace(/\n/g, " ").slice(0, 100));

  // --- D. Negative recall: a fact that was NEVER stored must not be answered ---
  console.log("\nD. Negative control (must NOT fabricate un-stored facts):");
  const absentQ = "What is my mother's maiden name?";
  const recAbsent = await agent.recall(absentQ);
  const ansAbsent = await answer(provider, absentQ, recAbsent.selected.map((s) => `- ${s.memory.text}`).join("\n"));
  const abstained = /don't have|do not have|no information|not (provided|available|mentioned)/i.test(ansAbsent);
  check("abstains on un-stored fact", abstained, ansAbsent.replace(/\n/g, " ").slice(0, 100));

  console.log(`\n=== ${passed} passed, ${failed} failed ===\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
