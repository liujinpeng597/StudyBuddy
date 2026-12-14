import { NextResponse } from "next/server";
import { query } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { errorResponse, jsonError } from "@/lib/server/http";

export async function GET() {
  try {
    const user = await requireApiUser();
    const result = await query<{
      id: string;
      title: string;
      mode: string;
      source_note_id: string | null;
      question_types: string[];
      question_count: number;
      created_at: Date;
      answered: number;
      correct: number;
    }>(
      `SELECT s.id, s.title, s.mode, s.source_note_id, s.question_types,
              cardinality(s.question_ids)::int AS question_count, s.created_at,
              count(a.id)::int AS answered,
              count(a.id) FILTER (
                WHERE q.type <> 'short_answer' AND COALESCE(a.score, 0) >= 1
                   OR q.type = 'short_answer' AND COALESCE(a.score, 0) >= 3.5
              )::int AS correct
         FROM quiz_sets s
         LEFT JOIN LATERAL unnest(s.question_ids) AS item(question_id) ON true
         LEFT JOIN questions q ON q.id = item.question_id AND q.user_id = s.user_id
         LEFT JOIN LATERAL (
           SELECT a.id, a.score
             FROM attempts a
            WHERE a.user_id = s.user_id AND a.question_id = item.question_id
            ORDER BY a.created_at DESC
            LIMIT 1
         ) a ON true
        WHERE s.user_id = $1
        GROUP BY s.id
        ORDER BY s.created_at DESC
        LIMIT 100`,
      [user.id]
    );
    return NextResponse.json({
      sets: result.rows.map((row) => ({
        id: row.id,
        title: row.title,
        mode: row.mode,
        sourceNoteId: row.source_note_id,
        questionTypes: row.question_types,
        questionCount: row.question_count,
        createdAt: row.created_at,
        answered: row.answered,
        correct: row.correct,
        mistakes: Math.max(0, row.answered - row.correct)
      }))
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return jsonError("请先登录", 401);
    return errorResponse(error);
  }
}
