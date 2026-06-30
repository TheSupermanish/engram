/**
 * LongMemEval data schema (official format).
 * See: https://xiaowu0162.github.io/long-mem-eval/
 *
 * Each instance is a question over a "haystack" of prior chat sessions. The agent must
 * ingest the sessions, then answer the question. Question ids ending in "_abs" are
 * ABSTENTION questions — the correct answer is to say the info isn't available.
 */

export type QuestionType =
  | "single-session-user"
  | "single-session-assistant"
  | "single-session-preference"
  | "multi-session"
  | "temporal-reasoning"
  | "knowledge-update";

export interface LongMemTurn {
  role: "user" | "assistant";
  content: string;
  /** Present on evidence turns in the official data. */
  has_answer?: boolean;
}

export interface LongMemInstance {
  question_id: string;
  question_type: QuestionType;
  question: string;
  answer: string;
  question_date?: string;
  haystack_dates?: string[];
  haystack_session_ids?: string[];
  /** Array of sessions; each session is an array of turns. */
  haystack_sessions: LongMemTurn[][];
  answer_session_ids?: string[];
}

export function isAbstention(instance: LongMemInstance): boolean {
  return instance.question_id.endsWith("_abs");
}
