import { semanticMatches } from "@/lib/server/native-vector";
import { fuseRanks, nativeMatches } from "@/lib/server/native-search";
import { NextResponse } from "next/server";
import { query } from "@studybuddy/db";
import { generateEmbedding, resolveModelProfile } from "@studybuddy/ai";
import { requireApiUser } from "@/lib/server/auth";
import { errorResponse } from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";

type SearchRow = {
  id: string;
  document_type: "knowledge" | "source" | "leetcode";
  title: string;
  body: string;
  node_id: string | null;
  source_id: string | null;
  resolved_node_id: string | null;
  module_name: string | null;
  updated_at: Date;
};

export async function GET(request: Request) {
  try {
    const user = await requireApiUser();
    enforceRateLimit(`search:${user.id}`, 90, 60_000);
    const url = new URL(request.url);
    const rawQuery = (url.searchParams.get("q") ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 120);
    if (!rawQuery) return NextResponse.json({ results: [] });
    const escaped = rawQuery.replace(/[\\%_]/g, "\\$&");
    const type = url.searchParams.get("type");
    const moduleId = url.searchParams.get("module");
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const matches = await nativeMatches(user.id, rawQuery);
    const headers = { "X-Kvali-Search": matches ? "native" : "sql" };
    const noteResult = await query<{
      id: string;
      title: string;
      relative_path: string;
      source_asset_id: string;
      content: string;
      updated_at: Date;
    }>(
      `SELECT id, title, relative_path, source_asset_id,
              substring(content FROM greatest(1, COALESCE(
                NULLIF(strpos(lower(content), lower($3)), 0),
                strpos(lower(content), lower(split_part($3, ' ', 1)))
              ) - 48) FOR 180) AS content,
              updated_at
         FROM vault_notes
        WHERE user_id = $1
          AND (
            title ILIKE '%' || $2 || '%' ESCAPE '\\'
            OR id = ANY($4::uuid[])
            OR ($4::uuid[] IS NULL AND content ILIKE '%' || $2 || '%' ESCAPE '\\')
            OR similarity(lower(title), lower($3)) >= 0.2
          )
        ORDER BY CASE WHEN lower(title) = lower($3) THEN 0
                      WHEN strpos(lower(title), lower($3)) > 0 THEN 1 ELSE 2 END,
                 array_position($4::uuid[], id), updated_at DESC, id
        LIMIT 12`,
      [user.id, escaped, rawQuery, matches]
    );
    const result = await query<SearchRow>(
      `SELECT d.id, d.document_type, d.title,
              substring(d.body FROM greatest(1, strpos(lower(d.body), lower($7)) - 48) FOR 180) AS body,
              d.node_id, d.source_id,
              COALESCE(d.node_id, (
                SELECT l.node_id FROM source_node_links l
                 WHERE l.source_asset_id = d.source_id AND l.user_id = d.user_id
                 ORDER BY l.created_at DESC LIMIT 1
              )) AS resolved_node_id,
              m.name AS module_name, d.updated_at
         FROM search_documents d
         LEFT JOIN knowledge_nodes n ON n.id = d.node_id
         LEFT JOIN knowledge_modules m ON m.id = n.module_id
        WHERE d.user_id = $1
          AND ($2::text IS NULL OR d.document_type = $2)
          AND ($3::uuid IS NULL OR n.module_id = $3)
          AND ($4::date IS NULL OR d.updated_at >= $4::date)
          AND ($5::date IS NULL OR d.updated_at < ($5::date + interval '1 day'))
          AND (
            d.title ILIKE '%' || $6 || '%' ESCAPE '\\'
            OR d.body ILIKE '%' || $6 || '%' ESCAPE '\\'
            OR similarity(lower(d.title), lower($7)) >= 0.2
          )
        ORDER BY
          CASE WHEN lower(d.title) = lower($7) THEN 0
               WHEN strpos(lower(d.title), lower($7)) > 0 THEN 1 ELSE 2 END,
          CASE WHEN d.document_type = 'knowledge' THEN 0 ELSE 1 END,
          d.updated_at DESC
        LIMIT $8`,
      [user.id, type, moduleId, from, to, escaped, rawQuery, 20 - noteResult.rows.length]
    );
    const results: Array<{
      id: string;
      nodeId: string | null;
      href?: string;
      title: string;
      snippet: string;
      path: string;
      type: "knowledge" | "source" | "leetcode" | "note";
      updatedAt: string | Date;
      semantic: boolean;
    }> = [
      ...noteResult.rows.map((row) => ({
        id: `note-${row.id}`,
        nodeId: null,
        href: `/notes/${row.id}`,
        title: row.title,
        snippet: makeSnippet(row.content, rawQuery),
        path: row.relative_path,
        type: "note" as const,
        updatedAt: row.updated_at,
        semantic: false
      })),
      ...result.rows.map((row) => ({
      id: row.id,
      nodeId: row.resolved_node_id,
      title: row.title,
      snippet: makeSnippet(row.body, rawQuery),
      path: `${row.module_name ?? "知识库"} / ${row.title}`,
      type: row.document_type,
      updatedAt: row.updated_at,
      semantic: false
      }))
    ];

    if (request.signal.aborted) return NextResponse.json({ results }, {headers});
    try {
      const profile = await resolveModelProfile(user.id, "embedding");
      const vector = await generateEmbedding(profile, rawQuery, results.length >= 20 ? 1500 : undefined);
      const nodes = (await semanticMatches(user.id, vector)).slice(0, 64);
      if (!nodes.length) return NextResponse.json({ results }, {headers});

      // BM25 indexes note bodies. Resolve vector hits via their actual sources, never by title.
      const sources = new Map(noteResult.rows.map((note, i) => [note.source_asset_id, i]));
      const linked = new Map<string, number[]>();
      if (sources.size) {
        const links = await query<{ source_asset_id: string; node_id: string }>(
          `SELECT DISTINCT source_asset_id, node_id FROM source_node_links
            WHERE user_id=$1 AND source_asset_id=ANY($2::uuid[]) AND node_id=ANY($3::uuid[])`,
          [user.id, [...sources.keys()], nodes.map(node => node.id)],
        );
        for (const link of links.rows) {
          const positions = linked.get(link.node_id) ?? [];
          positions.push(sources.get(link.source_asset_id)!);
          linked.set(link.node_id, positions);
        }
      }
      const ranks: [number, number, number][] = results.map((hit, i) =>
        [i + 1, 0, Number(hit.title.toLowerCase() === rawQuery.toLowerCase())]);
      for (const [i, node] of nodes.entries()) {
        const positions = linked.get(node.id) ?? [];
        const existing = results.findIndex(hit => hit.nodeId === node.id);
        if (existing >= 0) positions.push(existing);
        if (positions.length) {
          // Several related concepts can support a note. Count its best semantic rank once.
          for (const pos of positions) ranks[pos]![1] ||= i + 1;
          continue;
        }
        ranks.push([0, i + 1, 0]);
        results.push({
          id: `vector-${node.id}`,
          nodeId: node.id,
          title: node.canonical_title,
          snippet: node.summary,
          path: `${node.module_name ?? "知识库"} / ${node.canonical_title}`,
          type: "knowledge",
          updatedAt: new Date().toISOString(),
          semantic: true
        });
      }
      const { order, native } = await fuseRanks(ranks);
      return NextResponse.json({ results: order.slice(0, 20).map(i => results[i]!) }, {
        headers: { ...headers, "X-Kvali-Fusion": native ? "native-rrf" : "rrf" },
      });
    } catch {
      // Exact and fuzzy search remain available without an embedding model.
    }
    return NextResponse.json({ results: results.slice(0, 20) }, {headers});
  } catch (error) {
    return errorResponse(error);
  }
}

function makeSnippet(body: string, queryText: string) {
  const index = body.toLocaleLowerCase().indexOf(queryText.toLocaleLowerCase());
  const start = Math.max(0, index - 48);
  return body.slice(start, start + 180).replace(/\s+/g, " ");
}
