import { NextResponse } from "next/server";
import { ensureVaultRelationsIndexed, query } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { errorResponse, jsonError } from "@/lib/server/http";
import { buildVaultGraphStructure } from "@/lib/server/vault-graph";
import { resolveVaultLinks } from "@/lib/server/vault-links";

export async function GET() {
  try {
    const user = await requireApiUser();
    const notes = await query<{
      id: string;
      relative_path: string;
      title: string;
      content: string;
      changed: boolean;
    }>(
      `SELECT n.id, n.relative_path, n.title, n.content,
              n.import_job_id = (
                SELECT id FROM import_jobs
                 WHERE user_id = $1 AND status = 'completed'
                 ORDER BY finished_at DESC NULLS LAST
                 LIMIT 1
              ) AS changed
         FROM vault_notes n
        WHERE n.user_id = $1
        ORDER BY n.relative_path`,
      [user.id]
    );
    if (notes.rows.length) {
      await ensureVaultRelationsIndexed(user.id);
      const linkMap = resolveVaultLinks(notes.rows);
      const [knowledgeEdges, autoRelations] = await Promise.all([
        query<{
          id: string;
          source_note_id: string;
          target_note_id: string;
          type: string;
          confidence: number;
          review_status: string;
        }>(
          `SELECT DISTINCT r.id, r.type, r.confidence::float8, r.review_status,
                  source_note.id AS source_note_id,
                  target_note.id AS target_note_id
             FROM knowledge_relations r
             JOIN source_node_links source_link
               ON source_link.node_id = r.source_id
              AND source_link.user_id = r.user_id
             JOIN vault_notes source_note
               ON source_note.source_asset_id = source_link.source_asset_id
              AND source_note.user_id = r.user_id
             JOIN source_node_links target_link
               ON target_link.node_id = r.target_id
              AND target_link.user_id = r.user_id
             JOIN vault_notes target_note
               ON target_note.source_asset_id = target_link.source_asset_id
              AND target_note.user_id = r.user_id
            WHERE r.user_id = $1
              AND source_note.id <> target_note.id`,
          [user.id]
        ),
        query<{
          id: string;
          source_note_id: string;
          target_note_id: string;
          relation_type: string;
          score: number;
        }>(
          `SELECT id, source_note_id, target_note_id, relation_type, score
             FROM vault_note_relations
            WHERE user_id = $1
            ORDER BY score DESC`,
          [user.id]
        )
      ]);
      const structure = buildVaultGraphStructure(notes.rows);
      const markdownEdges = notes.rows.flatMap((note) =>
        (linkMap.get(note.id) ?? []).map((target) => ({
          id: `link:${note.id}:${target.id}`,
          source: note.id,
          target: target.id,
          type: "wikilink",
          confidence: 1,
          origin: "markdown",
          needsReview: false
        }))
      );
      const relatedEdges = knowledgeEdges.rows.map((edge) => ({
        id: `knowledge:${edge.id}:${edge.source_note_id}:${edge.target_note_id}`,
        source: edge.source_note_id,
        target: edge.target_note_id,
        type: edge.type,
        confidence: edge.confidence,
        origin: "knowledge",
        needsReview: edge.review_status === "needs_review"
      }));
      const automaticEdges = autoRelations.rows.map((edge) => ({
        id: `auto:${edge.id}:${edge.source_note_id}:${edge.target_note_id}`,
        source: edge.source_note_id,
        target: edge.target_note_id,
        type: edge.relation_type,
        confidence: edge.score,
        origin: "relation-index",
        needsReview: false
      }));
      return NextResponse.json({
        nodes: structure.nodes,
        edges: uniqueGraphEdges([
          ...structure.edges,
          ...markdownEdges,
          ...relatedEdges,
          ...automaticEdges
        ])
      });
    }
    return getLegacyGraph(user.id);
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return jsonError("请先登录", 401);
    return errorResponse(error);
  }
}

function uniqueGraphEdges<
  T extends { source: string; target: string }
>(edges: T[]): T[] {
  const seen = new Set<string>();
  return edges.filter((edge) => {
    const pair = [edge.source, edge.target].sort().join(":");
    if (seen.has(pair)) return false;
    seen.add(pair);
    return true;
  });
}

async function getLegacyGraph(userId: string) {
  const [nodes, edges, modules] = await Promise.all([
    query<{
      id: string;
      canonical_title: string;
      summary: string;
      module_id: string | null;
      changed: boolean;
      review_status: string;
    }>(
      `SELECT n.id, n.canonical_title, n.summary, n.module_id, n.review_status,
              n.updated_at = (
                SELECT max(updated_at) FROM knowledge_nodes WHERE user_id = $1
              ) AS changed
         FROM knowledge_nodes n
        WHERE n.user_id = $1
        ORDER BY n.canonical_title`,
      [userId]
    ),
    query<{
      id: string;
      source_id: string;
      target_id: string;
      type: string;
      confidence: number;
      origin: string;
      review_status: string;
    }>(
      `SELECT id, source_id, target_id, type, confidence::float8, origin, review_status
         FROM knowledge_relations
        WHERE user_id = $1
        ORDER BY created_at`,
      [userId]
    ),
    query<{ id: string; parent_id: string | null; name: string }>(
      "SELECT id, parent_id, name FROM knowledge_modules WHERE user_id = $1",
      [userId]
    )
  ]);
  const moduleById = new Map(modules.rows.map((item) => [item.id, item]));
  const rootName = (moduleId: string | null) => {
    let current = moduleId ? moduleById.get(moduleId) : undefined;
    if (!current) return "未分类";
    while (current.parent_id) {
      current = moduleById.get(current.parent_id) ?? current;
    }
    return current.name;
  };
  return NextResponse.json({
    nodes: nodes.rows.map((node) => ({
      id: node.id,
      title: node.canonical_title,
      summary: node.summary,
      module: rootName(node.module_id),
      x: 0,
      y: 0,
      changed: node.changed,
      needsReview: node.review_status === "needs_review"
    })),
    edges: edges.rows.map((edge) => ({
      id: edge.id,
      source: edge.source_id,
      target: edge.target_id,
      type: edge.type,
      confidence: edge.confidence,
      origin: edge.origin,
      needsReview: edge.review_status === "needs_review"
    }))
  });
}
