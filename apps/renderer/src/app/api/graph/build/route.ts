import { z } from "zod";
import { generateJson, resolveModelProfile } from "@studybuddy/ai";
import { query } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";
import { generatedGraphSchema, graphPrompt } from "@/lib/server/ai-graph";

const pending = new Set<string>();

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const { id: userId } = await requireApiUser();
    const parsed = z
      .object({ noteId: z.uuid(), force: z.boolean().default(false) })
      .safeParse(await request.json());
    if (!parsed.success) return jsonError("请选择笔记");
    const { noteId, force } = parsed.data;
    const key = userId + ":" + noteId;
    if (pending.has(key)) return jsonError("这篇笔记正在构建图谱", 409);
    pending.add(key);
    try {
      const { rows } = await query<{
        title: string;
        content: string;
        checksum: string;
        cached: boolean;
      }>(
        `SELECT title, content, checksum,
                ai_graph->>'checksum'=checksum AND ai_graph->>'title'=title AS cached
           FROM vault_notes WHERE user_id=$1 AND id=$2`,
        [userId, noteId],
      );
      const note = rows[0];
      if (!note) return jsonError("笔记不存在", 404);
      if ((!force && note.cached) || !note.content.trim()) return Response.json({ skipped: true });
      if (note.content.length > 48000) return jsonError("笔记超过 48000 字，请拆分后构建", 413);
      const profile = await resolveModelProfile(userId, "normalization");
      const graph = await generateJson(profile, generatedGraphSchema, {
        system: graphPrompt,
        user: JSON.stringify({ title: note.title, markdown: note.content }),
        maxTokens: 2400,
        thinking: "disabled",
      });
      if (request.signal.aborted) return new Response(null, { status: 499 });
      const saved = await query(
        `UPDATE vault_notes SET ai_graph=$3::jsonb
          WHERE user_id=$1 AND id=$2 AND checksum=$4 AND title=$5 RETURNING id`,
        [
          userId,
          noteId,
          JSON.stringify({ ...graph, checksum: note.checksum, title: note.title }),
          note.checksum,
          note.title,
        ],
      );
      if (!saved.rows.length) return jsonError("笔记已经变更，请重新构建", 409);
      return Response.json({ concepts: graph.concepts.length, relations: graph.relations.length });
    } finally {
      pending.delete(key);
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "MODEL_ROLE_NOT_CONFIGURED")
      return jsonError("请先在模型设置中配置并测试「笔记整理」模型", 422);
    return errorResponse(error, "图谱构建失败");
  }
}
