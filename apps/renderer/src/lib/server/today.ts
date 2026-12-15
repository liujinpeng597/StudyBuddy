import { query } from "@studybuddy/db";
import { resolveAttemptCorrectness } from "./attempt-grading";
import { latestMistakeIds } from "./latest-mistakes";

type Grade = Parameters<typeof resolveAttemptCorrectness>[0];
type PracticeDay = { date: string; answered: number; graded: number; correct: number };

export async function getTodayOverview(userId: string, timeZone: string, now = new Date()) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone }).format(now);
  const days: PracticeDay[] = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() + index - 6);
    return { date: date.toISOString().slice(0, 10), answered: 0, graded: 0, correct: 0 };
  });

  const [library, notes, practice, unfinished, mistakeIds] = await Promise.all([
    query<{ total: number; updated: number; summarized: number; cards: number }>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE (n.updated_at AT TIME ZONE $2)::date = $3::date)::int AS updated,
              count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM source_node_links l
                 WHERE l.user_id = n.user_id AND l.source_asset_id = n.source_asset_id
              ))::int AS summarized,
              (SELECT count(*)::int FROM knowledge_nodes WHERE user_id = $1) AS cards
         FROM vault_notes n WHERE n.user_id = $1`,
      [userId, timeZone, today]
    ),
    query<{ id: string; title: string; folder: string; updated: string; cards: number }>(
      `SELECT n.id, n.title, regexp_replace(n.relative_path, '(^|/)[^/]+$', '') AS folder,
              to_char(n.updated_at AT TIME ZONE $2, 'YYYY-MM-DD HH24:MI') AS updated,
              (SELECT count(DISTINCT node_id)::int FROM source_node_links
                WHERE user_id = n.user_id AND source_asset_id = n.source_asset_id) AS cards
         FROM vault_notes n WHERE n.user_id = $1 ORDER BY n.updated_at DESC, n.relative_path LIMIT 6`,
      [userId, timeZone]
    ),
    query<Grade & { day: string }>(
      `SELECT DISTINCT ON (day, a.question_id)
              to_char(a.created_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day,
              q.type, a.score::float8, json_build_object('ai', a.feedback->'ai',
                'correct', a.feedback->'correct', 'unavailable', a.feedback->'unavailable') AS feedback
         FROM attempts a JOIN questions q ON q.id = a.question_id AND q.user_id = a.user_id
        WHERE a.user_id = $1 AND a.created_at >= ($3::date::timestamp AT TIME ZONE $2)
          AND a.created_at <= $4
        ORDER BY day, a.question_id, a.created_at DESC, a.id DESC`,
      [userId, timeZone, days[0]!.date, now]
    ),
    query<{ id: string; title: string; answered: number; total: number; next: string }>(
      `SELECT s.id, s.title, count(a.last_answer)::int AS answered, count(*)::int AS total,
              (array_agg(q.id ORDER BY item.position) FILTER (WHERE a.last_answer IS NULL))[1] AS next
         FROM quiz_sets s
         CROSS JOIN LATERAL unnest(s.question_ids) WITH ORDINALITY AS item(id, position)
         JOIN questions q ON q.id = item.id AND q.user_id = s.user_id AND q.status = 'active'
         LEFT JOIN LATERAL (
           SELECT max(created_at) AS last_answer FROM attempts WHERE user_id = s.user_id AND question_id = q.id
         ) a ON true
        WHERE s.user_id = $1
        GROUP BY s.id HAVING count(a.last_answer) < count(*)
        ORDER BY coalesce(max(a.last_answer), s.created_at) DESC, s.id LIMIT 1`,
      [userId]
    ),
    latestMistakeIds(userId)
  ]);
  for (const row of practice.rows) {
    const day = days.find((item) => item.date === row.day);
    if (!day) continue;
    day.answered++;
    const correct = resolveAttemptCorrectness(row);
    if (correct !== null) day.graded++;
    if (correct) day.correct++;
  }
  const mistakes = mistakeIds.length
    ? (
        await query<{
          id: string;
          prompt: string;
          source: string | null;
          set_id: string | null;
        }>(
          `SELECT q.id, q.prompt, coalesce(n.title,k.canonical_title) AS source,
            (SELECT s.id FROM quiz_sets s WHERE s.user_id = a.user_id AND q.id = ANY(s.question_ids)
              ORDER BY s.created_at DESC LIMIT 1) AS set_id
       FROM attempts a JOIN questions q ON q.id = a.question_id AND q.user_id = a.user_id
       LEFT JOIN vault_notes n ON n.user_id = a.user_id AND n.id = q.source_node_ids[1]
       LEFT JOIN knowledge_nodes k ON k.user_id = a.user_id AND k.id = q.source_node_ids[1]
      WHERE a.user_id = $1 AND a.id = ANY($2::uuid[]) ORDER BY array_position($2::uuid[], a.id)`,
          [userId, mistakeIds.slice(0, 3)]
        )
      ).rows
    : [];
  return {
    today,
    days,
    library: library.rows[0]!,
    notes: notes.rows,
    quiz: unfinished.rows[0] ?? null,
    mistakes,
    mistakeCount: mistakeIds.length
  };
}

export type TodayOverview = Awaited<ReturnType<typeof getTodayOverview>>;
