import { NextResponse } from "next/server";
import { query } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { errorResponse, jsonError } from "@/lib/server/http";

type QuizSetRow = {
  id: string;
  title: string;
  mode: string;
  source_note_id: string | null;
  question_types: string[];
  question_ids: string[];
  created_at: Date;
};

export async function GET(request: Request) {
  try {
    const user = await requireApiUser();
    const requestedSetId = new URL(request.url).searchParams.get("setId");
    const setResult = requestedSetId
      ? await query<QuizSetRow>(
          `SELECT id, title, mode, source_note_id, question_types, question_ids, created_at
             FROM quiz_sets WHERE id = $1 AND user_id = $2`,
          [requestedSetId, user.id]
        )
      : await query<QuizSetRow>(
          `SELECT id, title, mode, source_note_id, question_types, question_ids, created_at
             FROM quiz_sets WHERE user_id = $1
            ORDER BY created_at DESC LIMIT 1`,
          [user.id]
        );
    const quizSet = setResult.rows[0];
    if (quizSet) {
      const questions = await query<{
        id: string;
        type: string;
        prompt: string;
        options: string[];
        answer_key: unknown;
        correct_indexes: number[];
        explanation: string;
        rubric: string[];
        source_node_ids: string[];
        source_title: string | null;
        source_route: string;
      }>(
        `SELECT q.id, q.type, q.prompt, q.options, q.answer_key, q.correct_indexes,
                q.explanation, q.rubric, q.source_node_ids,
                COALESCE(k.canonical_title, v.title) AS source_title,
                CASE WHEN v.id IS NOT NULL THEN '/notes/' || v.id
                     ELSE '/knowledge/' || q.source_node_ids[1] END AS source_route
           FROM questions q
           LEFT JOIN knowledge_nodes k ON k.id = q.source_node_ids[1]
           LEFT JOIN vault_notes v ON v.id = q.source_node_ids[1]
          WHERE q.user_id = $1 AND q.status = 'active' AND q.id = ANY($2::uuid[])
          ORDER BY array_position($2::uuid[], q.id)`,
        [user.id, quizSet.question_ids]
      );
      return NextResponse.json({
        jobId: null,
        setId: quizSet.id,
        set: mapSet(quizSet),
        questions: questions.rows.map(mapQuestion)
      });
    }
    if (requestedSetId) return jsonError("套题不存在", 404);

    const jobResult = await query<{ id: string }>(
      `SELECT j.id
         FROM import_jobs j
        WHERE j.user_id = $1
          AND j.status = 'completed'
          AND EXISTS (
            SELECT 1
              FROM questions q
             WHERE q.user_id = $1
               AND q.import_job_id = j.id
               AND q.status = 'active'
          )
        ORDER BY j.finished_at DESC NULLS LAST
        LIMIT 1`,
      [user.id]
    );
    const jobId = jobResult.rows[0]?.id;
    if (!jobId) return NextResponse.json({ jobId: null, questions: [] });
    const result = await query<{
      id: string;
      type: string;
      prompt: string;
      options: string[];
      answer_key: unknown;
      correct_indexes: number[];
      explanation: string;
      rubric: string[];
      source_node_ids: string[];
      source_title: string | null;
      source_route: string;
    }>(
      `SELECT q.id, q.type, q.prompt, q.options, q.answer_key, q.correct_indexes,
              q.explanation, q.rubric, q.source_node_ids,
              COALESCE(k.canonical_title, v.title) AS source_title,
              CASE WHEN v.id IS NOT NULL THEN '/notes/' || v.id
                   ELSE '/knowledge/' || q.source_node_ids[1] END AS source_route
         FROM questions q
         LEFT JOIN knowledge_nodes k ON k.id = q.source_node_ids[1]
         LEFT JOIN vault_notes v ON v.id = q.source_node_ids[1]
        WHERE q.user_id = $1 AND q.import_job_id = $2 AND q.status = 'active'
        ORDER BY CASE WHEN q.type = 'short_answer' THEN 1 ELSE 0 END, q.created_at, q.id`,
      [user.id, jobId]
    );
    return NextResponse.json({
      jobId,
      questions: result.rows.map(mapQuestion)
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return jsonError("请先登录", 401);
    return errorResponse(error);
  }
}

function mapSet(row: QuizSetRow) {
  return {
    id: row.id,
    title: row.title,
    mode: row.mode,
    sourceNoteId: row.source_note_id,
    questionTypes: row.question_types,
    questionCount: row.question_ids.length,
    createdAt: row.created_at
  };
}

function mapQuestion(row: {
  id: string;
  type: string;
  prompt: string;
  options: string[];
  answer_key: unknown;
  correct_indexes: number[];
  explanation: string;
  rubric: string[];
  source_node_ids: string[];
  source_title: string | null;
  source_route: string;
}) {
  return {
    id: row.id,
    type: row.type,
    prompt: row.prompt,
    options: row.options,
    answerKey: row.answer_key,
    correctIndexes: row.correct_indexes,
    explanation: row.explanation,
    rubric: row.rubric,
    sourceNodeIds: row.source_node_ids,
    sourceTitle: row.source_title,
    sourceRoute: row.source_route
  };
}
