/** Cheap, model-agnostic token estimate (~4 chars/token). Swap for a real tokenizer later. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export const MS_PER_DAY = 86400000;
