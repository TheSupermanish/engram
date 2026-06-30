/**
 * Answer generation: given memories recalled from the agent, answer the question using ONLY
 * those memories, and abstain when the answer isn't present. This is the read-side the
 * benchmark scores, and the abstention instruction is what lets us pass abstention questions.
 */

import type { LLMProvider } from "../providers/provider.js";

const SYSTEM = `Answer the user's question using ONLY the memories provided. The memories are
facts recalled about the user from past sessions.
- Synthesize across multiple memories and make reasonable inferences they directly support
  (e.g. if a memory says the user is "building a memory agent", that IS the project).
- Only if the memories genuinely contain nothing relevant, reply exactly:
  "I don't have that information."
Be concise.`;

export async function answer(
  llm: LLMProvider,
  question: string,
  memoryContext: string
): Promise<string> {
  return llm.chat(
    [
      { role: "system", content: SYSTEM },
      { role: "user", content: `Memories:\n${memoryContext}\n\nQuestion: ${question}` },
    ],
    { temperature: 0 }
  );
}
