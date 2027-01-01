import { noteHistory, withUserTransaction } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { errorResponse, jsonError } from "@/lib/server/http";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireApiUser();
    const { id } = await context.params;
    const version = new URL(request.url).searchParams.get("version");
    const result = await withUserTransaction(user.id, client => noteHistory(client, user.id, id, version));
    if (!result) return jsonError("版本不存在或校验失败", 404);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
