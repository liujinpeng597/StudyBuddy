import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { extractNoteTags } from "@studybuddy/core";
import {
  ensureVaultRelationsIndexed,
  query,
  withUserTransaction,
  writeLocal
} from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";
import { resolveVaultLinks } from "@/lib/server/vault-links";

type NoteRow = {
  id: string;
  source_asset_id: string;
  relative_path: string;
  title: string;
  checksum: string;
  content: string;
  study_date: string;
  updated_at: Date;
};

const updateNoteSchema = z.object({
  content: z.string(),
  baseChecksum: z.string().optional()
});

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireApiUser();
    const { id } = await context.params;
    const notes = await query<NoteRow>(
      `SELECT id, source_asset_id, relative_path, title, content, checksum,
              study_date::text, updated_at
         FROM vault_notes
        WHERE user_id = $1 AND id = $2`,
      [user.id, id]
    );
    const note = notes.rows[0];
    if (!note) return jsonError("笔记不存在", 404);
    await ensureVaultRelationsIndexed(user.id);

    const directory = await query<{
      id: string;
      relative_path: string;
      title: string;
      link_targets: string[];
    }>(
      `SELECT id, relative_path, title, link_targets FROM vault_notes
        WHERE user_id = $1 ORDER BY relative_path`,
      [user.id]
    );
    const linkMap = resolveVaultLinks(directory.rows);
    const outgoing = (linkMap.get(note.id) ?? []).map((target) => ({
      id: target.id,
      title: target.title,
      relativePath: target.relative_path
    }));
    const backlinks = directory.rows
      .filter((item) => (linkMap.get(item.id) ?? []).some((target) => target.id === note.id))
      .map((item) => ({ id: item.id, title: item.title, relativePath: item.relative_path }));
    const [cards, automaticRelations] = await Promise.all([
      query<{
        id: string;
        title: string;
        summary: string;
        sections: Record<string, string>;
        review_status: string;
      }>(
        `SELECT DISTINCT k.id, k.canonical_title AS title, k.summary,
                k.sections, k.review_status
           FROM source_node_links l
           JOIN knowledge_nodes k ON k.id = l.node_id AND k.user_id = l.user_id
          WHERE l.user_id = $1 AND l.source_asset_id = $2
          ORDER BY k.canonical_title`,
        [user.id, note.source_asset_id]
      ),
      query<{
        id: string;
        title: string;
        relative_path: string;
        relation_type: string;
        score: number;
        direction: "in" | "out";
        evidence: Array<{ term: string; weight: number }>;
      }>(
        `SELECT v.id, v.title, v.relative_path, r.relation_type, r.score::float8,
                CASE WHEN r.source_note_id = $2 THEN 'out' ELSE 'in' END AS direction,
                r.evidence
           FROM vault_note_relations r
           JOIN vault_notes v
             ON v.id = CASE
               WHEN r.source_note_id = $2 THEN r.target_note_id
               ELSE r.source_note_id
             END
          WHERE r.user_id = $1
            AND (r.source_note_id = $2 OR r.target_note_id = $2)
          ORDER BY r.score DESC`,
        [user.id, note.id]
      )
    ]);
    const manualRelationIds = new Set([
      ...outgoing.map((item) => item.id),
      ...backlinks.map((item) => item.id)
    ]);
    return NextResponse.json({
      note: {
        id: note.id,
        title: note.title,
        relativePath: note.relative_path,
        content: note.content,
        checksum: note.checksum,
        studyDate: note.study_date,
        updatedAt: note.updated_at,
        tags: extractNoteTags(note.content),
        outgoing,
        backlinks,
        cards: cards.rows,
        autoRelations: automaticRelations.rows
          .filter((relation) => !manualRelationIds.has(relation.id))
          .map((relation) => ({
            id: relation.id,
            title: relation.title,
            relativePath: relation.relative_path,
            relationType: relation.relation_type,
            score: relation.score,
            direction: relation.direction,
            reason: relation.evidence
              .slice(0, 3)
              .map((item) => item.term)
              .join(" · ")
          }))
      }
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const { id } = await context.params;
    const parsed = updateNoteSchema.safeParse(await request.json());
    if (!parsed.success) return jsonError("笔记内容格式不正确");
    const content = parsed.data.content;
    const byteSize = Buffer.byteLength(content, "utf8");
    if (byteSize > 5 * 1024 * 1024) return jsonError("Markdown 文件不能超过 5 MiB", 413);
    const checksum = createHash("sha256").update(content).digest("hex");
    const result = await withUserTransaction(user.id, async (client) => {
      const note = await client.query<{
        id: string;
        source_asset_id: string;
        checksum: string;
        relative_path: string;
      }>(
        `SELECT id, source_asset_id, checksum, relative_path
           FROM vault_notes
          WHERE id = $1 AND user_id = $2
          FOR UPDATE`,
        [id, user.id]
      );
      const current = note.rows[0];
      if (!current) return null;
      if (parsed.data.baseChecksum && parsed.data.baseChecksum !== current.checksum)
        throw Error("笔记已更新，请复制草稿后重新打开");
      const updated = await client.query<{ updated_at: Date }>(
        `UPDATE vault_notes
            SET content = $3, checksum = $4, relation_index_checksum = NULL, link_targets = NULL, updated_at = now()
          WHERE id = $1 AND user_id = $2
          RETURNING updated_at`,
        [current.id, user.id, content, checksum]
      );
      await client.query(
        `UPDATE source_assets
            SET extracted_text = $3, byte_size = $4, status = 'processed'
          WHERE id = $1 AND user_id = $2`,
        [current.source_asset_id, user.id, content, byteSize]
      );
      await writeLocal(client, user.id, current.relative_path, {
        kind: "save",
        content,
        checksum: current.checksum
      });
      return { updatedAt: updated.rows[0]!.updated_at, checksum };
    });
    if (!result) return jsonError("笔记不存在", 404);
    await ensureVaultRelationsIndexed(user.id);
    return NextResponse.json({
      ok: true,
      note: {
        id,
        checksum: result.checksum,
        updatedAt: result.updatedAt
      }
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
    const deleted = await withUserTransaction(user.id, async (client) => {
      const note = await client.query<{
        source_asset_id: string;
        relative_path: string;
        checksum: string;
      }>(
        "SELECT source_asset_id,relative_path,checksum FROM vault_notes WHERE id = $1 AND user_id = $2 FOR UPDATE",
        [id, user.id]
      );
      if (!note.rows[0]) return false;
      const detached = await client.query<{ node_id: string }>(
        "DELETE FROM source_node_links WHERE user_id = $1 AND source_asset_id = $2 RETURNING node_id",
        [user.id, note.rows[0].source_asset_id]
      );
      if (detached.rows.length) {
        await client.query(
          `DELETE FROM knowledge_nodes k
            WHERE k.user_id = $1 AND k.id = ANY($2::uuid[])
              AND NOT EXISTS (SELECT 1 FROM source_node_links l WHERE l.node_id = k.id)
              AND NOT EXISTS (SELECT 1 FROM problem_node_links p WHERE p.node_id = k.id)
              AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.user_id = k.user_id
                                AND k.id = ANY(q.source_node_ids))`,
          [user.id, detached.rows.map((row) => row.node_id)]
        );
      }
      await client.query("DELETE FROM vault_notes WHERE id = $1 AND user_id = $2", [id, user.id]);
      await writeLocal(client, user.id, note.rows[0].relative_path, {
        kind: "trash",
        checksum: note.rows[0].checksum
      });
      return true;
    });
    if (!deleted) return jsonError("笔记不存在", 404);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
