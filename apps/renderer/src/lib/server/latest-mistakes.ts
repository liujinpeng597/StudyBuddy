import { query } from "@studybuddy/db";
import { resolveAttemptCorrectness } from "./attempt-grading";

export async function latestMistakeIds(userId: string) {
  const result = await query<{
    id: string;
    type: string;
    score: number | null;
    feedback: Record<string, unknown> | null;
  }>(
    `SELECT * FROM (
       SELECT DISTINCT ON (a.question_id)
              a.id, q.type, a.score::float8, a.created_at, a.mistake_dismissed_at,
              json_build_object('ai', a.feedback->'ai', 'correct', a.feedback->'correct',
                                'unavailable', a.feedback->'unavailable') AS feedback
         FROM attempts a JOIN questions q ON q.id = a.question_id AND q.user_id = a.user_id
        WHERE a.user_id = $1 AND q.status = 'active'
        ORDER BY a.question_id, a.created_at DESC, a.id DESC
     ) latest WHERE mistake_dismissed_at IS NULL
     ORDER BY created_at DESC, id DESC`,
    [userId]
  );
  return result.rows.filter((row) => resolveAttemptCorrectness(row) === false).map((row) => row.id);
}
