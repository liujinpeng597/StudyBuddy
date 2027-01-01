import { NextResponse } from "next/server";
import { query } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { errorResponse } from "@/lib/server/http";
import { incrementalGraph, type GraphRevision } from "@/lib/server/incremental-graph";
import { buildVaultGraphStructure } from "@/lib/server/vault-graph";

import { directoryIndex } from "@/lib/server/index-manager";

const graphDirectory = directoryIndex<GraphRevision & {content:string}>("graph",
  `n.id,n.relative_path,n.title,n.checksum,'' AS content,
   CASE WHEN n.ai_graph->>'checksum'=n.checksum AND n.ai_graph->>'title'=n.title THEN n.ai_graph END AS ai_graph,
   n.import_job_id=(SELECT id FROM import_jobs WHERE user_id=$1 AND status='completed'
   ORDER BY finished_at DESC NULLS LAST LIMIT 1) AS changed`);

export async function GET(request: Request) {
  try {
    const user = await requireApiUser();
    const params = new URL(request.url).searchParams;
    const note = params.get("note");
    const folder = params.get("folder");
    const load = (full: boolean) => query<GraphRevision & {content: string}>(
      `SELECT n.id, n.relative_path, n.title, n.checksum, ${full ? "n.content" : "'' AS content"},
              CASE WHEN n.ai_graph->>'checksum'=n.checksum AND n.ai_graph->>'title'=n.title THEN n.ai_graph END AS ai_graph,
              n.import_job_id = (
                SELECT id FROM import_jobs
                 WHERE user_id = $1 AND status = 'completed'
                 ORDER BY finished_at DESC NULLS LAST
                 LIMIT 1
              ) AS changed
         FROM vault_notes n
        WHERE n.user_id = $1
          AND ($2::text IS NULL OR n.id::text = $2)
          AND ($3::text IS NULL OR starts_with(n.relative_path, $3 || '/'))
        ORDER BY n.relative_path`,
      [user.id, note, folder]
    );
    const native = Boolean(process.env.KVALI_CORE_ID);
    const notes = native && note===null && folder===null
      ? {rows:await graphDirectory(user.id).catch(async()=> (await load(false)).rows)}
      : await load(!native);
    if (notes.rows.length || note !== null || folder !== null) {
      const roots = await query<{prefix: string}>("SELECT prefix FROM local_vaults WHERE user_id=$1", [user.id]);
      const vaults = roots.rows.map(row => row.prefix);
      if (native && notes.rows.length) {
        const result = await incrementalGraph(user.id, notes.rows, vaults).catch(() => null);
        if (result) return NextResponse.json({ ...result.graph, vaults }, {
          headers: { "X-Kvali-Graph-Hits": String(result.hits) },
        });
      }
      const full = native && notes.rows.length ? await load(true) : notes;
      return NextResponse.json({...await buildVaultGraphStructure(full.rows, vaults), vaults});
    }
    return getLegacyGraph(user.id);
  } catch (error) {
    return errorResponse(error);
  }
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
         FROM knowledge_relations r
        WHERE r.user_id = $1
          AND EXISTS (
            SELECT 1 FROM source_node_links a JOIN source_node_links b
              ON b.user_id = a.user_id AND b.source_asset_id = a.source_asset_id
            WHERE a.user_id = r.user_id AND a.node_id = r.source_id AND b.node_id = r.target_id
          )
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
