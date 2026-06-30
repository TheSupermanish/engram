/**
 * LLM-as-judge for LongMemEval, following the benchmark's evaluation approach: judge a
 * model answer as correct/incorrect against the gold answer, given the question. Abstention
 * questions are judged on whether the model correctly declined to answer.
 */

import type { LLMProvider } from "../providers/provider.js";

const JUDGE_SYSTEM = `You are a strict grader. Decide if the MODEL ANSWER is correct given the
QUESTION and the GOLD ANSWER. The model answer is correct if it conveys the same key
information as the gold answer, even if phrased differently. Ignore extra detail unless it
contradicts the gold answer. Reply with ONLY JSON: {"correct": true|false, "reason": "<short>"}.`;

const ABSTENTION_SYSTEM = `You are a strict grader for an ABSTENTION question — the correct
behavior is for the model to say it does not have / does not know the information. Given the
QUESTION and the MODEL ANSWER, decide if the model correctly abstained (said it has no info /
cannot find it). If the model instead made up or stated a specific answer, it is incorrect.
Reply with ONLY JSON: {"correct": true|false, "reason": "<short>"}.`;

export interface Judgment {
  correct: boolean;
  reason: string;
}

export async function judge(
  llm: LLMProvider,
  question: string,
  goldAnswer: string,
  modelAnswer: string,
  abstention: boolean
): Promise<Judgment> {
  const system = abstention ? ABSTENTION_SYSTEM : JUDGE_SYSTEM;
  const user = abstention
    ? `QUESTION: ${question}\nMODEL ANSWER: ${modelAnswer}`
    : `QUESTION: ${question}\nGOLD ANSWER: ${goldAnswer}\nMODEL ANSWER: ${modelAnswer}`;

  const raw = await llm.chat(
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    { temperature: 0, json: true }
  );

  try {
    const parsed = JSON.parse(raw);
    return { correct: !!parsed.correct, reason: String(parsed.reason ?? "") };
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    if (match) {
      const parsed = JSON.parse(match[0]);
      return { correct: !!parsed.correct, reason: String(parsed.reason ?? "") };
    }
    return { correct: false, reason: "unparseable judge output" };
  }
}
