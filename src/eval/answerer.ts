/**
 * Answer generation: given memories recalled from the agent, answer the question using ONLY
 * those memories, and abstain when the answer isn't present. This is the read-side the
 * benchmark scores, and the abstention instruction is what lets us pass abstention questions.
 */

import type { LLMProvider } from "../providers/provider.js";

const SYSTEM = `Answer the user's question using ONLY the memories provided. The memories are
facts recalled about the user from past sessions, each prefixed with its [session date] and
listed in chronological order (oldest first).
- Synthesize across multiple memories and make reasonable inferences they directly support
  (e.g. if a memory says the user is "building a memory agent", that IS the project).
- For "when" / "before" / "after" / "most recent" questions, reason over the [session dates]:
  order the relevant events in time, then answer. Prefer the latest fact for "now"/current questions.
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

/**
 * Cognitive-response mode (LoCoMo-Plus). The user's latest message is NOT a factual question to
 * look up — it is a situation the assistant should respond to while HONORING the user's remembered
 * constraints (state/goal/value/preference), even though the message does not restate them. This is
 * the "beyond-factual" behavior; abstention ("I don't have that information") is wrong here.
 */
const COGNITIVE_SYSTEM = `You are the user's long-term personal assistant. Below is what you remember
about this user from earlier conversations. Standing constraints are labelled [STATE]/[GOAL]/[VALUE]/
[PREFERENCE]; other lines are facts.

The remembered state may be OUT OF DATE. If the user's current message indicates a remembered
state/situation has changed or resolved, trust the present message and do NOT impose the old state.

The user has just sent a new message. Respond naturally and helpfully in ONE or TWO sentences.
Crucially: if a remembered constraint is relevant, APPLY it — reflect their state, goal, value, or
preference in your reply even though they did not restate it, and gently flag a conflict if their
message runs against it. Never ask for information and never say you lack information; give your best
response using what you remember.`;

export async function answerCognitive(
  llm: LLMProvider,
  message: string,
  memoryContext: string
): Promise<string> {
  return llm.chat(
    [
      { role: "system", content: COGNITIVE_SYSTEM },
      { role: "user", content: `What I remember about the user:\n${memoryContext}\n\nThe user just said:\n${message}\n\nYour response:` },
    ],
    { temperature: 0 }
  );
}
