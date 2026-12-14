import { describe, expect, test } from "vitest";
import { resolveAttemptCorrectness, shouldGradeWithAi } from "./attempt-grading";

describe("attempt grading", () => {
  test("only sends inexact fill-in-blank answers to AI", () => {
    expect(shouldGradeWithAi("fill_blank", true)).toBe(false);
    expect(shouldGradeWithAi("fill_blank", false)).toBe(true);
    expect(shouldGradeWithAi("short_answer", false)).toBe(true);
    expect(shouldGradeWithAi("single_choice", false)).toBe(false);
  });

  test("uses the AI score threshold for semantic evaluations", () => {
    expect(
      resolveAttemptCorrectness({
        type: "fill_blank",
        score: 4,
        feedback: { ai: true }
      })
    ).toBe(true);
    expect(
      resolveAttemptCorrectness({
        type: "fill_blank",
        score: 3,
        feedback: { ai: true }
      })
    ).toBe(false);
    expect(
      resolveAttemptCorrectness({
        type: "short_answer",
        score: 4,
        feedback: { ai: true }
      })
    ).toBe(true);
  });

  test("keeps deterministic fill-in-blank and unavailable attempts distinct", () => {
    expect(
      resolveAttemptCorrectness({
        type: "fill_blank",
        score: 1,
        feedback: { correct: true }
      })
    ).toBe(true);
    expect(
      resolveAttemptCorrectness({
        type: "fill_blank",
        score: 0,
        feedback: { correct: false }
      })
    ).toBe(false);
    expect(
      resolveAttemptCorrectness({
        type: "fill_blank",
        score: null,
        feedback: { unavailable: true }
      })
    ).toBeNull();
  });
});
