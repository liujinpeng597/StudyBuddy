import { NextResponse } from "next/server";
import {
  ensureVaultRelationsIndexed,
  normalizeModulePathParts,
  query
} from "@studybuddy/db";
import { sourceReadUrl } from "@studybuddy/storage";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";
import { resolveVaultLinks } from "@/lib/server/vault-links";

type RelatedItem = {
  id: string;
  title: string;
  summary: string;
  href: string;
  kind: "knowledge" | "note";
  relationType: string;
  relationLabel: string;
  direction?: "in" | "out";
  confidence?: number;
  graphNodeId?: string;
};

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireApiUser();
    const { id } = await context.params;
    const node = await query<{
      id: string;
      canonical_title: string;
      summary: string;
      sections: Record<string, string>;
      aliases: string[];
      review_status: string;
      created_at: Date;
      updated_at: Date;
      module_name: string | null;
      module_id: string | null;
    }>(
      `SELECT n.id, n.canonical_title, n.summary, n.sections, n.aliases, n.review_status,
              n.created_at, n.updated_at, n.module_id, m.name AS module_name
         FROM knowledge_nodes n
         LEFT JOIN knowledge_modules m ON m.id = n.module_id
        WHERE n.id = $1 AND n.user_id = $2`,
      [id, user.id]
    );
    if (!node.rows[0]) return jsonError("知识点不存在", 404);
    await ensureVaultRelationsIndexed(user.id);
    const [
      relations,
      sources,
      problems,
      modules,
      sourceNotes,
      vaultNotes,
      otherCards,
      automaticRelations
    ] = await Promise.all([
      query<{
        type: string;
        confidence: number;
        review_status: string;
        node_id: string;
        title: string;
        summary: string;
        direction: "in" | "out";
      }>(
        `SELECT r.type, r.confidence::float8, r.review_status,
                CASE WHEN r.source_id = $1 THEN r.target_id ELSE r.source_id END AS node_id,
                CASE WHEN r.source_id = $1 THEN n2.canonical_title ELSE n1.canonical_title END AS title,
                CASE WHEN r.source_id = $1 THEN n2.summary ELSE n1.summary END AS summary,
                CASE WHEN r.source_id = $1 THEN 'out' ELSE 'in' END AS direction
           FROM knowledge_relations r
           JOIN knowledge_nodes n1 ON n1.id = r.source_id
           JOIN knowledge_nodes n2 ON n2.id = r.target_id
          WHERE r.user_id = $2 AND ($1 = r.source_id OR $1 = r.target_id)`,
        [id, user.id]
      ),
      query<{
        id: string;
        file_name: string;
        type: string;
        source_excerpt: string;
        question_text: string | null;
        storage_path: string;
        mime_type: string;
      }>(
        `SELECT s.id, s.file_name, s.type, l.source_excerpt, l.question_text,
                s.storage_path, s.mime_type
           FROM source_node_links l
           JOIN source_assets s ON s.id = l.source_asset_id
          WHERE l.node_id = $1 AND l.user_id = $2
          ORDER BY l.created_at DESC`,
        [id, user.id]
      ),
      query(
        `SELECT p.id, p.title, p.number, p.description, p.code, p.language,
                p.data_structures, p.algorithms, p.complexity, p.optimization_notes,
                p.inferred_fields, p.incomplete_fields
           FROM leetcode_problems p
           JOIN problem_node_links l ON l.problem_id = p.id
          WHERE l.node_id = $1 AND p.user_id = $2`,
        [id, user.id]
      ),
      query<{ id: string; parent_id: string | null; name: string }>(
        "SELECT id, parent_id, name FROM knowledge_modules WHERE user_id = $1",
        [user.id]
      ),
      query<{ id: string; title: string; relative_path: string }>(
        `SELECT v.id, v.title, v.relative_path
           FROM source_node_links l
           JOIN vault_notes v
             ON v.source_asset_id = l.source_asset_id
            AND v.user_id = l.user_id
          WHERE l.user_id = $1 AND l.node_id = $2
          ORDER BY v.updated_at DESC
          LIMIT 1`,
        [user.id, id]
      ),
      query<{ id: string; title: string; relative_path: string; content: string }>(
        `SELECT id, title, relative_path, content
           FROM vault_notes
          WHERE user_id = $1
          ORDER BY relative_path`,
        [user.id]
      ),
      query<{
        id: string;
        title: string;
        summary: string;
        module_id: string | null;
      }>(
        `SELECT id, canonical_title AS title, summary, module_id
           FROM knowledge_nodes
          WHERE user_id = $1 AND id <> $2
          ORDER BY updated_at DESC
          LIMIT 80`,
        [user.id, id]
      ),
      query<{
        id: string;
        title: string;
        relative_path: string;
        relation_type: string;
        score: number;
        evidence: Array<{ term: string; weight: number }>;
      }>(
        `SELECT DISTINCT v_other.id, v_other.title, v_other.relative_path,
                r.relation_type, r.score::float8, r.evidence
           FROM source_node_links source_link
           JOIN vault_notes current_note
             ON current_note.source_asset_id = source_link.source_asset_id
            AND current_note.user_id = source_link.user_id
           JOIN vault_note_relations r
             ON r.user_id = source_link.user_id
            AND (r.source_note_id = current_note.id OR r.target_note_id = current_note.id)
           JOIN vault_notes v_other
             ON v_other.id = CASE
               WHEN r.source_note_id = current_note.id THEN r.target_note_id
               ELSE r.source_note_id
             END
          WHERE source_link.user_id = $1
            AND source_link.node_id = $2
            AND v_other.id <> current_note.id
          ORDER BY r.score DESC`,
        [user.id, id]
      )
    ]);
    const modulePaths = buildModulePaths(modules.rows);
    const sourceNote = sourceNotes.rows[0] ?? null;
    const related = buildRelatedItems({
      node: node.rows[0],
      modulePath: modulePaths.get(node.rows[0].module_id ?? "") ?? [],
      modulePaths,
      relations: relations.rows,
      otherCards: otherCards.rows,
      automaticRelations: automaticRelations.rows,
      sourceNote,
      vaultNotes: vaultNotes.rows
    });
    const sourceRows = await Promise.all(
      sources.rows.map(async (source) => ({
        id: source.id,
        fileName: source.file_name,
        type: source.type,
        excerpt: source.source_excerpt,
        question: source.question_text,
        imageUrl:
          source.type === "image"
            ? (await sourceReadUrl(source.storage_path)) ?? `/api/source-assets/${source.id}`
            : null
      }))
    );
    await query(
      `UPDATE search_documents SET last_accessed_at = now()
        WHERE user_id = $1 AND node_id = $2`,
      [user.id, id]
    );
    return NextResponse.json({
      node: {
        ...node.rows[0],
        module_path: modulePaths.get(node.rows[0].module_id ?? "") ?? [
          node.rows[0].module_name ?? "未分类"
        ],
        source_note: sourceNote
          ? {
              id: sourceNote.id,
              title: sourceNote.title,
              relativePath: sourceNote.relative_path
            }
          : null
      },
      relations: relations.rows,
      related,
      sources: sourceRows,
      problems: problems.rows
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const { id } = await context.params;
    const deleted = await query<{ id: string }>(
      "DELETE FROM knowledge_nodes WHERE id = $1 AND user_id = $2 RETURNING id",
      [id, user.id]
    );
    if (!deleted.rows[0]) return jsonError("知识点不存在", 404);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}

function buildModulePaths(rows: Array<{ id: string; parent_id: string | null; name: string }>) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const paths = new Map<string, string[]>();
  function resolve(id: string | null): string[] {
    if (!id) return [];
    const cached = paths.get(id);
    if (cached) return cached;
    const row = byId.get(id);
    if (!row) return [];
    const path = normalizeModulePathParts([...resolve(row.parent_id), row.name]);
    paths.set(id, path);
    return path;
  }
  for (const row of rows) resolve(row.id);
  return paths;
}

function buildRelatedItems({
  node,
  modulePath,
  modulePaths,
  relations,
  otherCards,
  automaticRelations,
  sourceNote,
  vaultNotes
}: {
  node: {
    id: string;
    canonical_title: string;
    summary: string;
    sections: Record<string, string>;
    module_id: string | null;
  };
  modulePath: string[];
  modulePaths: Map<string, string[]>;
  relations: Array<{
    type: string;
    confidence: number;
    review_status: string;
    node_id: string;
    title: string;
    summary: string;
    direction: "in" | "out";
  }>;
  otherCards: Array<{
    id: string;
    title: string;
    summary: string;
    module_id: string | null;
  }>;
  automaticRelations: Array<{
    id: string;
    title: string;
    relative_path: string;
    relation_type: string;
    score: number;
    evidence: Array<{ term: string; weight: number }>;
  }>;
  sourceNote: { id: string; title: string; relative_path: string } | null;
  vaultNotes: Array<{
    id: string;
    title: string;
    relative_path: string;
    content: string;
  }>;
}): RelatedItem[] {
  const related: RelatedItem[] = [];
  const seen = new Set<string>();
  const seenTitles = new Set<string>();
  function add(item: RelatedItem) {
    const key = `${item.kind}:${item.id}`;
    const titleKey = item.title.trim().toLocaleLowerCase();
    if (seen.has(key) || seenTitles.has(titleKey) || related.length >= 6) return;
    seen.add(key);
    seenTitles.add(titleKey);
    related.push(item);
  }

  for (const relation of relations) {
    add({
      id: relation.node_id,
      title: relation.title,
      summary: relation.summary,
      href: `/knowledge/${relation.node_id}`,
      kind: "knowledge",
      relationType: relation.type,
      relationLabel: relationLabel(relation.type),
      direction: relation.direction,
      confidence: relation.confidence
    });
  }

  for (const relation of automaticRelations) {
    const reason = relation.evidence
      .slice(0, 4)
      .map((item) => item.term)
      .join(" · ");
    add({
      id: relation.id,
      title: relation.title,
      summary: reason ? `根据共同关键词自动建立关系：${reason}` : "根据内容相似度自动建立关系",
      href: `/notes/${relation.id}`,
      kind: "note",
      relationType: relation.relation_type,
      relationLabel: "自动关联",
      graphNodeId: relation.id
    });
  }

  const currentText = [
    node.canonical_title,
    node.summary,
    ...Object.values(node.sections ?? {})
  ].join(" ");
  const currentRoot = modulePath[0]?.toLowerCase() ?? "";
  const suggestedCards = otherCards
    .map((card) => {
      const path = modulePaths.get(card.module_id ?? "") ?? [];
      const root = path[0]?.toLowerCase() ?? "";
      const exactModule = Boolean(node.module_id && card.module_id === node.module_id);
      const score =
        (exactModule ? 10 : root && root === currentRoot ? 4 : 0) +
        textSimilarity(currentText, `${card.title} ${card.summary}`) * 9;
      return { card, score, exactModule, sameRoot: Boolean(root && root === currentRoot) };
    })
    .filter((item) => item.score >= 2)
    .sort((left, right) => right.score - left.score || left.card.title.localeCompare(right.card.title, "zh-CN"))
    .slice(0, 4);

  for (const suggestion of suggestedCards) {
    add({
      id: suggestion.card.id,
      title: suggestion.card.title,
      summary: suggestion.card.summary,
      href: `/knowledge/${suggestion.card.id}`,
      kind: "knowledge",
      relationType: suggestion.exactModule ? "same-module" : suggestion.sameRoot ? "same-root" : "related",
      relationLabel: suggestion.exactModule
        ? "同一分组"
        : suggestion.sameRoot
          ? "同模块"
          : "内容相关"
    });
  }

  if (!sourceNote || !vaultNotes.length) return related;
  const linkMap = resolveVaultLinks(vaultNotes);
  const sourceExists = vaultNotes.some((note) => note.id === sourceNote.id);
  const outgoing = (linkMap.get(sourceNote.id) ?? []).filter((note) => note.id !== sourceNote.id);
  const backlinks = vaultNotes.filter(
    (note) =>
      note.id !== sourceNote.id &&
      (linkMap.get(note.id) ?? []).some((target) => target.id === sourceNote.id)
  );

  for (const note of [...outgoing, ...backlinks]) {
    add({
      id: note.id,
      title: note.title,
      summary: plainExcerpt(note.content),
      href: `/notes/${note.id}`,
      kind: "note",
      relationType: "wikilink",
      relationLabel: "双链关联",
      graphNodeId: note.id
    });
  }

  const sourceFolder = folderOf(sourceNote.relative_path);
  const sameFolderNotes = vaultNotes
    .filter(
      (note) =>
        note.id !== sourceNote.id &&
        folderOf(note.relative_path) === sourceFolder &&
        !seen.has(`note:${note.id}`)
    )
    .map((note) => ({
      note,
      score: textSimilarity(
        `${sourceNote.title} ${vaultNotes.find((item) => item.id === sourceNote.id)?.content.slice(0, 4000) ?? ""}`,
        `${note.title} ${note.content.slice(0, 4000)}`
      )
    }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.note.title.localeCompare(right.note.title, "zh-CN"));

  for (const { note } of sameFolderNotes.slice(0, sourceExists ? 3 : 0)) {
    add({
      id: note.id,
      title: note.title,
      summary: plainExcerpt(note.content),
      href: `/notes/${note.id}`,
      kind: "note",
      relationType: "same-folder",
      relationLabel: "同目录笔记",
      graphNodeId: note.id
    });
  }
  return related;
}

function relationLabel(type: string) {
  const labels: Record<string, string> = {
    prerequisite: "前置知识",
    related: "相关知识",
    contrast: "易混淆",
    contains: "包含关系"
  };
  return labels[type] ?? "知识关联";
}

function folderOf(relativePath: string) {
  const parts = relativePath.split("/");
  parts.pop();
  return parts.join("/");
}

function plainExcerpt(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, "$2$1")
    .replace(/[#>*_`-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

function textSimilarity(left: string, right: string) {
  const leftTokens = textTokens(left);
  const rightTokens = textTokens(right);
  if (!leftTokens.size || !rightTokens.size) return 0;
  let shared = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) shared += 1;
  }
  return shared / Math.sqrt(leftTokens.size * rightTokens.size);
}

function textTokens(value: string) {
  const normalized = value.toLowerCase().slice(0, 5000);
  const tokens = new Set<string>();
  for (const word of normalized.match(/[a-z0-9_+#]{2,}/g) ?? []) tokens.add(word);
  for (const run of normalized.match(/[\p{Script=Han}]{2,}/gu) ?? []) {
    const limit = Math.min(run.length - 1, 500);
    for (let index = 0; index < limit; index += 1) {
      tokens.add(run.slice(index, index + 2));
    }
  }
  return tokens;
}
