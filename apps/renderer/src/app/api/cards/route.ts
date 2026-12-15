import { NextResponse } from "next/server";
import { query } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { errorResponse, jsonError } from "@/lib/server/http";

export async function GET() {
  try {
    const user = await requireApiUser();
    const [modules, nodes, notes] = await Promise.all([
      query<{ id: string; parent_id: string | null; name: string }>(
        "SELECT id, parent_id, name FROM knowledge_modules WHERE user_id = $1 ORDER BY sort_order, name",
        [user.id]
      ),
      query<{ id: string; title: string; summary: string; module_id: string | null; updated_at: Date }>(
        `SELECT id, canonical_title AS title, summary, module_id, updated_at
           FROM knowledge_nodes
          WHERE user_id = $1
          ORDER BY study_order, canonical_title`,
        [user.id]
      ),
      query<{
        id: string;
        title: string;
        relative_path: string;
        updated_at: Date;
        card_count: number;
      }>(
        `SELECT n.id, n.title, n.relative_path, n.updated_at,
                count(DISTINCT l.node_id)::int AS card_count
           FROM vault_notes n
           LEFT JOIN source_node_links l
             ON l.source_asset_id = n.source_asset_id AND l.user_id = n.user_id
          WHERE n.user_id = $1
          GROUP BY n.id
          ORDER BY n.relative_path`,
        [user.id]
      )
    ]);
    const byId = new Map(modules.rows.map((item) => [item.id, item]));
    const rootName = (moduleId: string | null) => {
      let current = moduleId ? byId.get(moduleId) : undefined;
      if (!current) return "未分类";
      const visited = new Set<string>();
      while (current.parent_id && !visited.has(current.id)) {
        visited.add(current.id);
        const parent = byId.get(current.parent_id);
        if (!parent) break;
        current = parent;
      }
      return current.name;
    };
    const groups = new Map<string, Array<{ id: string; title: string; summary: string; updatedAt: Date }>>();
    for (const node of nodes.rows) {
      const group = rootName(node.module_id);
      groups.set(group, [
        ...(groups.get(group) ?? []),
        { id: node.id, title: node.title, summary: node.summary, updatedAt: node.updated_at }
      ]);
    }
    return NextResponse.json({
      groups: [...groups.entries()].map(([name, cards]) => ({ name, cards })),
      notes: notes.rows.map((note) => ({
        id: note.id,
        title: note.title,
        relativePath: note.relative_path,
        updatedAt: note.updated_at,
        cardCount: note.card_count,
        summarized: note.card_count > 0
      }))
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return jsonError("请先登录", 401);
    return errorResponse(error);
  }
}
