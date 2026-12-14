import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { resolveAttemptCorrectness } from "@/lib/server/attempt-grading";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

const dismissSchema = z.object({
  attemptIds: z.array(z.uuid()).min(1).max(500).optional()
});

export async function DELETE(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const body = await request.json().catch(() => ({}));
    const parsed = dismissSchema.safeParse(body);
    if (!parsed.success) return jsonError("参数不正确");

    let attemptIds = parsed.data.attemptIds;
    if (!attemptIds) {
      const rows = await query<{
        id: string;
        type: string;
        score: number | null;
        feedback: Record<string, unknown> | null;
      }>(
        `SELECT DISTINCT ON (a.question_id)
                a.id, q.type, a.score::float8, a.feedback
           FROM attempts a
           JOIN questions q ON q.id = a.question_id AND q.user_id = a.user_id
          WHERE a.user_id = $1 AND a.mistake_dismissed_at IS NULL
          ORDER BY a.question_id, a.created_at DESC, a.id DESC`,
        [user.id]
      );
      attemptIds = rows.rows
        .filter(
          (row) =>
            resolveAttemptCorrectness({
              type: row.type,
              score: row.score,
              feedback: row.feedback
            }) === false
        )
        .map((row) => row.id);
    }

    if (!attemptIds.length) return NextResponse.json({ dismissed: 0 });
    const result = await query(
      `UPDATE attempts
          SET mistake_dismissed_at = now()
        WHERE user_id = $1
          AND id = ANY($2::uuid[])
          AND mistake_dismissed_at IS NULL`,
      [user.id, attemptIds]
    );
    return NextResponse.json({ dismissed: result.rowCount ?? 0 });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return jsonError("请先登录", 401);
    return errorResponse(error);
  }
}
