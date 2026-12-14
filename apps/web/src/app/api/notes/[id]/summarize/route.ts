import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { summarizeVaultNote } from "@/lib/server/summarize-note";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    enforceRateLimit(`note-summarize:${user.id}`, 20, 60 * 60_000);
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { force?: boolean };
    const result = await summarizeVaultNote(user.id, id, body.force === true);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === "笔记不存在") return jsonError(error.message, 404);
    return errorResponse(error);
  }
}
