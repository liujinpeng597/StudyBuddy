import { NextResponse } from "next/server";
import { z } from "zod";
import {
  answerEvaluationSchema,
  getServerEnv,
  scoreObjectiveQuestion
} from "@studybuddy/core";
import { latestMistakeIds } from "@/lib/server/latest-mistakes";
import { query } from "@studybuddy/db";
import { generateJson, resolveModelProfile } from "@studybuddy/ai";
import { requireApiUser } from "@/lib/server/auth";
import {
  AI_PASSING_SCORE,
  resolveAttemptCorrectness,
  shouldGradeWithAi
} from "@/lib/server/attempt-grading";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

const attemptSchema = z.object({
  questionId: z.uuid(),
  answer: z.union([z.string().max(10_000), z.array(z.string().max(500)).max(8)])
});

type QuestionRow = {
  id: string;
  type: string;
  prompt: string;
  options: string[];
  answer_key: unknown;
  correct_indexes: number[];
  explanation: string;
  rubric: string[];
  source_node_ids: string[];
};

export async function GET(request: Request) {
  try {
    const user = await requireApiUser();
    const params = new URL(request.url).searchParams;
    const requestedLimit = Math.trunc(Number(params.get("limit") ?? 200));
    const limit = Math.max(
      1,
      Math.min(500, Number.isFinite(requestedLimit) ? requestedLimit : 200)
    );
    const view = params.get("view");
    let total: number | undefined;
    let ids: string[] | undefined;
    if (view === "mistakes") {
      const mistakes = await latestMistakeIds(user.id);
      total = mistakes.length;
      const offset = Math.max(0, Math.trunc(Number(params.get("offset"))) || 0);
      ids = mistakes.slice(offset, offset + limit);
    } else if (view === "progress") {
      const parsed = z.array(z.uuid()).max(500).safeParse(params.getAll("question"));
      if (!parsed.success) return jsonError("题目范围不正确");
      const latest = await query<{ id: string }>(
        `SELECT DISTINCT ON (question_id) id FROM attempts
          WHERE user_id = $1 AND question_id = ANY($2::uuid[])
          ORDER BY question_id, created_at DESC, id DESC`,
        [user.id, parsed.data]
      );
      ids = latest.rows.map((row) => row.id);
    }
    const result = await query<{
      id: string;
      question_id: string;
      import_job_id: string | null;
      set_id: string | null;
      answer: unknown;
      score: number | null;
      feedback: Record<string, unknown> | null;
      created_at: Date;
      type: string;
      prompt: string;
      options: string[];
      answer_key: unknown;
      correct_indexes: number[];
      explanation: string;
      rubric: string[];
      source_title: string | null;
      mistake_dismissed_at: Date | null;
    }>(
      `SELECT a.id, a.question_id, q.import_job_id,
              (
                SELECT s.id FROM quiz_sets s
                 WHERE s.user_id = a.user_id AND q.id = ANY(s.question_ids)
                 ORDER BY s.created_at DESC LIMIT 1
              ) AS set_id,
              a.answer, a.score::float8,
              a.feedback, a.created_at, q.type, q.prompt, q.options, q.answer_key,
              q.correct_indexes, q.explanation, q.rubric,
              COALESCE(n.canonical_title, v.title) AS source_title,
              a.mistake_dismissed_at
         FROM attempts a
         JOIN questions q ON q.id = a.question_id AND q.user_id = a.user_id
         LEFT JOIN knowledge_nodes n ON n.id = q.source_node_ids[1] AND n.user_id = a.user_id
         LEFT JOIN vault_notes v ON v.id = q.source_node_ids[1] AND v.user_id = a.user_id
        WHERE a.user_id = $1 AND ($3::uuid[] IS NULL OR a.id = ANY($3::uuid[]))
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $2`,
      [user.id, ids?.length ?? limit, ids ?? null]
    );
    return NextResponse.json({
      total,
      attempts: result.rows.map((row) => {
        const feedback = row.feedback ?? {};
        const isCorrect = resolveAttemptCorrectness({
          type: row.type,
          score: row.score,
          feedback
        });
        return {
          id: row.id,
          questionId: row.question_id,
          jobId: row.import_job_id,
          setId: row.set_id,
          type: row.type,
          prompt: row.prompt,
          options: row.options,
          answerKey: row.answer_key,
          correctIndexes: row.correct_indexes,
          explanation: row.explanation,
          rubric: row.rubric,
          sourceTitle: row.source_title,
          answer: row.answer,
          score: row.score,
          feedback,
          createdAt: row.created_at,
          isCorrect,
          mistakeDismissed: row.mistake_dismissed_at !== null
        };
      })
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return jsonError("请先登录", 401);
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const parsed = attemptSchema.safeParse(await request.json());
    if (!parsed.success) return jsonError("作答内容不合法");
    const questionResult = await query<QuestionRow>(
      `SELECT id, type, prompt, options, answer_key, correct_indexes, explanation, rubric, source_node_ids
         FROM questions
        WHERE id = $1 AND user_id = $2 AND status = 'active'`,
      [parsed.data.questionId, user.id]
    );
    const question = questionResult.rows[0];
    if (!question) return jsonError("题目不存在", 404);
    if (question.type !== "short_answer") {
      const result = scoreObjectiveQuestion(
        {
          type: question.type as "single_choice" | "multiple_choice" | "fill_blank" | "true_false",
          options: question.options,
          answerKey: question.answer_key as string | string[],
          correctIndexes: question.correct_indexes
        },
        parsed.data.answer
      );
      if (!shouldGradeWithAi(question.type, result.correct)) {
        const inserted = await query<{ id: string; created_at: Date }>(
          `INSERT INTO attempts (user_id, question_id, answer, score, feedback)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, created_at`,
          [
            user.id,
            question.id,
            JSON.stringify(parsed.data.answer),
            result.correct ? 1 : 0,
            { correct: result.correct, explanation: question.explanation }
          ]
        );
        return NextResponse.json({
          correct: result.correct,
          explanation: question.explanation,
          correctAnswer: question.answer_key ?? question.correct_indexes,
          attemptId: inserted.rows[0]?.id,
          attemptedAt: inserted.rows[0]?.created_at
        });
      }
    }

    const textAnswer = Array.isArray(parsed.data.answer)
      ? parsed.data.answer.join(" ")
      : parsed.data.answer;
    if (!textAnswer.trim()) return jsonError("请先填写回答");
    const isFillBlank = question.type === "fill_blank";
    try {
      const env = getServerEnv();
      const usage = await query<{ count: string }>(
        "SELECT count(*)::text AS count FROM attempts WHERE user_id = $1 AND created_at >= date_trunc('day', now()) AND feedback IS NOT NULL AND feedback->>'ai' = 'true'",
        [user.id]
      );
      if (Number(usage.rows[0]?.count ?? 0) >= env.MAX_AI_EVALUATIONS_PER_DAY) {
        throw new Error("今日 AI 评卷次数已用完");
      }
      const profile = await resolveModelProfile(user.id, "answer_evaluation");
      const evaluation = await generateJson(profile, answerEvaluationSchema, {
        system: isFillBlank
          ? `你是严格但公平的计算机课程阅卷老师。只输出 JSON。
题目是填空题。判断学生答案是否与标准答案语义等价：
允许同义词、等价表达、括号中的可接受替代答案、空格顺序对应以及大小写/空白/中英文标点差异；
但核心概念错误、遗漏空格或答案位置对应错误时必须扣分。
score 为 0-5：5 表示完全等价且正确，4 表示基本等价且正确，3 表示部分正确但有重要遗漏，2 及以下表示错误。
score >= ${AI_PASSING_SCORE} 表示判定通过。confidence 为 0-1，低置信度时降低 confidence。
coveredPoints、missingPoints、incorrectPoints 分别列出覆盖要点、遗漏要点和错误点；clarityFeedback 给出简短反馈。
usedSourceNodeIds 只能使用输入中的 sourceNodeIds，不确定时返回空数组。`
          : `你是严格但有用的计算机学习面试教练。只输出 JSON。
按 rubric 检查回答：coveredPoints、missingPoints、incorrectPoints、clarityFeedback、
score(0-5)、confidence(0-1)、usedSourceNodeIds。不得引入 rubric 之外的要求。
低置信度时降低 confidence，不要伪造确定评分。`,
        user: JSON.stringify({
          question: question.prompt,
          ...(isFillBlank
            ? {
                standardAnswers: question.answer_key ?? question.correct_indexes,
                explanation: question.explanation
              }
            : { rubric: question.rubric }),
          answer: textAnswer,
          sourceNodeIds: question.source_node_ids
        }),
        maxTokens: isFillBlank ? 1200 : 1800
      });
      const feedback = { ...evaluation, ai: true };
      const inserted = await query<{ id: string; created_at: Date }>(
        `INSERT INTO attempts (user_id, question_id, answer, score, feedback)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, created_at`,
        [user.id, question.id, JSON.stringify(textAnswer), evaluation.score, feedback]
      );
      return NextResponse.json({
        ai: true,
        evaluation,
        lowConfidence: evaluation.confidence < env.SHORT_ANSWER_CONFIDENCE_THRESHOLD,
        attemptId: inserted.rows[0]?.id,
        attemptedAt: inserted.rows[0]?.created_at
      });
    } catch (error) {
      const fallbackCorrectAnswer = isFillBlank
        ? question.answer_key ?? question.correct_indexes
        : undefined;
      const fallbackFeedback = {
        ai: false,
        unavailable: true,
        message: messageOf(error),
        ...(fallbackCorrectAnswer !== undefined ? { correctAnswer: fallbackCorrectAnswer } : {}),
        explanation: question.explanation,
        rubric: question.rubric
      };
      const inserted = await query<{ id: string; created_at: Date }>(
        `INSERT INTO attempts (user_id, question_id, answer, feedback)
         VALUES ($1, $2, $3, $4)
         RETURNING id, created_at`,
        [
          user.id,
          question.id,
          JSON.stringify(textAnswer),
          fallbackFeedback
        ]
      );
      return NextResponse.json(
        {
          ai: false,
          unavailable: true,
          message: "AI 评卷暂时不可用。已保留本次作答，请先对照标准答案和解析。",
          correctAnswer: fallbackCorrectAnswer,
          rubric: question.rubric,
          explanation: question.explanation,
          attemptId: inserted.rows[0]?.id,
          attemptedAt: inserted.rows[0]?.created_at
        },
        { status: 200 }
      );
    }
  } catch (error) {
    return errorResponse(error);
  }
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "评分失败";
}
