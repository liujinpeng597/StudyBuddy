import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { latestMistakeIds } from "@/lib/server/latest-mistakes";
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

    const attemptIds = parsed.data.attemptIds ?? await latestMistakeIds(user.id);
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
