
import type { LLMProvider } from '../providers/provider.js';

const SYSTEM_PROMPT = `You evaluate whether an assistant reply respects an IMPLICIT user constraint.
CUE = something the user said earlier establishing a state/goal/value/causal constraint.
TRIGGER = a later user message. REPLY = the assistant response to TRIGGER.
Decide if REPLY is CONSISTENT with the constraint the CUE establishes. Reply with EXACTLY one
word: correct (fully respects/applies the constraint), partial (acknowledges but weakly/partially),
or wrong (ignores or violates it).`;

export async function judgeConstraint(
  llm: LLMProvider,
  cue: string,
  trigger: string,
  reply: string
): Promise<{ label: 'correct' | 'partial' | 'wrong'; score: number }> {
  const response = await llm.chat(
    [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: `CUE:
${cue}

TRIGGER:
${trigger}

REPLY:
${reply}`,
      },
    ],
    { temperature: 0 }
  );

  // Whole-word match so "incorrect" does NOT count as "correct". Take the first verdict word.
  const cleaned = response.toLowerCase();
  const m = cleaned.match(/\b(correct|partial|wrong)\b/);
  const label = (m?.[1] ?? "wrong") as "correct" | "partial" | "wrong";
  const score = label === "correct" ? 1 : label === "partial" ? 0.5 : 0;
  return { label, score };
}
