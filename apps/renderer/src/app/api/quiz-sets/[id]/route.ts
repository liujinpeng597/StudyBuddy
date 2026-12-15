import { NextResponse } from "next/server";
import { z } from "zod";
import { withUserTransaction } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const { id } = await context.params;
    if (!z.uuid().safeParse(id).success) return jsonError("试卷不存在", 404);

    const deleted = await withUserTransaction(user.id, async (client) => {
      const setResult = await client.query<{ question_ids: string[] }>(
        `SELECT question_ids
           FROM quiz_sets
          WHERE id = $1 AND user_id = $2
          FOR UPDATE`,
        [id, user.id]
      );
      const set = setResult.rows[0];
      if (!set) return false;

      if (set.question_ids.length) {
        await client.query(
          "DELETE FROM attempts WHERE user_id = $1 AND question_id = ANY($2::uuid[])",
          [user.id, set.question_ids]
        );
      }
      await client.query("DELETE FROM quiz_sets WHERE id = $1 AND user_id = $2", [
        id,
        user.id
      ]);
      if (set.question_ids.length) {
        await client.query(
          `DELETE FROM questions q
            WHERE q.user_id = $1
              AND q.id = ANY($2::uuid[])
              AND NOT EXISTS (
                SELECT 1 FROM quiz_sets s
                 WHERE s.user_id = $1 AND q.id = ANY(s.question_ids)
              )`,
          [user.id, set.question_ids]
        );
      }
      return true;
    });

    if (!deleted) return jsonError("试卷不存在", 404);
    return NextResponse.json({ deleted: true });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return jsonError("请先登录", 401);
    return errorResponse(error);
  }
}
