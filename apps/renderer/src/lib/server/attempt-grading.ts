export const AI_PASSING_SCORE = 3.5;

export function shouldGradeWithAi(type: string, deterministicCorrect: boolean): boolean {
  return type === "short_answer" || (type === "fill_blank" && !deterministicCorrect);
}

export function resolveAttemptCorrectness(input: {
  type: string;
  score: number | null;
  feedback: Record<string, unknown> | null;
}): boolean | null {
  const feedback = input.feedback ?? {};
  const score = input.score ?? 0;

  if (input.type === "short_answer") {
    return feedback.ai === true ? score >= AI_PASSING_SCORE : null;
  }

  if (input.type === "fill_blank") {
    if (feedback.ai === true) return score >= AI_PASSING_SCORE;
    if (feedback.unavailable === true) return null;
    if (typeof feedback.correct === "boolean") return feedback.correct;
    return score >= 1;
  }

  return feedback.correct === true || score >= 1;
}
