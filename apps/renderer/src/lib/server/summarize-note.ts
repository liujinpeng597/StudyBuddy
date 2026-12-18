import { z } from "zod";
import { generateJson, resolveModelProfile } from "@studybuddy/ai";
import {
  compactCardPrompt, compactCardResponse,
  type KnowledgeSections
} from "@studybuddy/core";
import { findOrCreateModulePath, query, withUserTransaction } from "@studybuddy/db";

type NoteRow = {
  id: string;
  source_asset_id: string;
  import_job_id: string;
  title: string;
  relative_path: string;
  content: string;
};

export async function summarizeVaultNote(userId: string, noteId: string, force = false) {
  const noteResult = await query<NoteRow>(
    `SELECT id, source_asset_id, import_job_id, title, relative_path, content
       FROM vault_notes
      WHERE id = $1 AND user_id = $2`,
    [noteId, userId]
  );
  const note = noteResult.rows[0];
  if (!note) throw new Error("笔记不存在");
  const existing = await query<{ count: string }>(
    `SELECT count(DISTINCT l.node_id)::text AS count
       FROM source_node_links l
      WHERE l.user_id = $1 AND l.source_asset_id = $2`,
    [userId, note.source_asset_id]
  );
  if (Number(existing.rows[0]?.count ?? 0) > 0 && !force) {
    return { alreadySummarized: true, created: 0, cards: Number(existing.rows[0]?.count ?? 0) };
  }

  const profile = await resolveModelProfile(userId, "normalization");
  const raw = await generateJson(profile, z.unknown(), {
    system: compactCardPrompt,
    user: JSON.stringify({
      title: note.title,
      path: note.relative_path,
      markdown: note.content
    }),
    maxTokens: 900,
    thinking: "disabled"
  });
  const parsed = compactCardResponse.safeParse(coerceCandidateResponse(raw));
  if (!parsed.success || !parsed.data.candidates.length) {
    throw new Error("AI 没有返回可用的知识卡片，请重试");
  }
  const first = parsed.data.candidates[0]!;
  const candidates = [
    {
      ...first,
      title: note.title
    }
  ];
  await withUserTransaction(userId, async (client) => {
    if (force) {
      const oldCards = await client.query<{ node_id: string }>(
        "SELECT node_id FROM source_node_links WHERE user_id = $1 AND source_asset_id = $2",
        [userId, note.source_asset_id]
      );
      for (const oldCard of oldCards.rows) {
        const otherSources = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM source_node_links
            WHERE user_id = $1 AND node_id = $2 AND source_asset_id <> $3`,
          [userId, oldCard.node_id, note.source_asset_id]
        );
        if (Number(otherSources.rows[0]?.count ?? 0) === 0) {
          await client.query("DELETE FROM knowledge_nodes WHERE user_id = $1 AND id = $2", [
            userId,
            oldCard.node_id
          ]);
        }
      }
      await client.query(
        "DELETE FROM source_node_links WHERE user_id = $1 AND source_asset_id = $2",
        [userId, note.source_asset_id]
      );
    }
    const idsByTitle = new Map<string, string>();
    for (const candidate of candidates) {
      const moduleId = await findOrCreateModulePath(client, userId, [
        candidate.moduleHint,
        ...candidate.topicPath
      ]);
      const existingNode = await client.query<{
        id: string;
        sections: KnowledgeSections;
      }>(
        `SELECT id, sections FROM knowledge_nodes
          WHERE user_id = $1 AND lower(canonical_title) = lower($2)
          LIMIT 1`,
        [userId, candidate.title]
      );
      let nodeId: string;
      if (existingNode.rows[0]) {
        const old = existingNode.rows[0];
        nodeId = old.id;
        const sections = mergeSections(old.sections, candidate.sections);
        await client.query(
          `UPDATE knowledge_nodes
              SET module_id = $3, summary = $4, sections = $5, updated_at = now()
            WHERE user_id = $1 AND id = $2`,
          [userId, nodeId, moduleId, candidate.summary, sections]
        );
        await client.query(
          `INSERT INTO knowledge_revisions
             (user_id, job_id, node_id, action, before_value, after_value)
           VALUES ($1, $2, $3, 'update', $4, $5)`,
          [userId, note.import_job_id, nodeId, old, { ...old, sections }]
        );
      } else {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO knowledge_nodes
             (user_id, module_id, canonical_title, summary, sections, aliases)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [
            userId,
            moduleId,
            candidate.title,
            candidate.summary,
            candidate.sections,
            candidate.aliases
          ]
        );
        nodeId = inserted.rows[0]!.id;
        await client.query(
          `INSERT INTO knowledge_revisions
             (user_id, job_id, node_id, action, after_value)
           VALUES ($1, $2, $3, 'create', $4)`,
          [userId, note.import_job_id, nodeId, { ...candidate, id: nodeId }]
        );
      }
      idsByTitle.set(candidate.title.toLocaleLowerCase(), nodeId);
      await client.query(
        `INSERT INTO source_node_links
           (user_id, source_asset_id, node_id, source_excerpt, question_text)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (source_asset_id, node_id, source_excerpt) DO NOTHING`,
        [
          userId,
          note.source_asset_id,
          nodeId,
          candidate.sourceExcerpts[0] ?? candidate.summary,
          candidate.originalQuestions[0] ?? null
        ]
      );
      await client.query(
        `INSERT INTO knowledge_candidates
           (user_id, job_id, source_asset_id, kind, payload, status)
         VALUES ($1, $2, $3, 'knowledge', $4, 'validated')`,
        [userId, note.import_job_id, note.source_asset_id, candidate]
      );
      await client.query(
        `INSERT INTO search_documents
           (user_id, document_type, title, body, node_id)
         VALUES ($1, 'knowledge', $2, $3, $4)
         ON CONFLICT (user_id, document_type, node_id, source_id)
         DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, updated_at = now()`,
        [userId, candidate.title, Object.values(candidate.sections).join("\n"), nodeId]
      );
    }
    for (const candidate of candidates) {
      const sourceId = idsByTitle.get(candidate.title.toLocaleLowerCase());
      if (!sourceId) continue;
      for (const relatedTitle of candidate.relatedTitles) {
        let targetId = idsByTitle.get(relatedTitle.toLocaleLowerCase());
        if (!targetId) {
          const found = await client.query<{ id: string }>(
            "SELECT id FROM knowledge_nodes WHERE user_id = $1 AND lower(canonical_title) = lower($2)",
            [userId, relatedTitle]
          );
          targetId = found.rows[0]?.id;
        }
        if (!targetId || targetId === sourceId) continue;
        await client.query(
          `INSERT INTO knowledge_relations
             (user_id, source_id, target_id, type, confidence, origin)
           VALUES ($1, $2, $3, 'related', 0.75, 'ai')
           ON CONFLICT (user_id, source_id, target_id, type) DO NOTHING`,
          [userId, sourceId, targetId]
        );
      }
    }
  });
  return { alreadySummarized: false, created: candidates.length };
}

function coerceCandidateResponse(raw: unknown) {
  if (Array.isArray(raw)) return { candidates: raw };
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    const list =
      record.candidates ?? record.cards ?? record.knowledgeCards ?? record.items ?? record.data;
    if (Array.isArray(list)) return { candidates: list };
    if ("title" in record && "sections" in record) return { candidates: [record] };
  }
  return raw;
}

function mergeSections(existing: KnowledgeSections, incoming: KnowledgeSections): KnowledgeSections {
  const output = { ...existing };
  for (const key of Object.keys(incoming) as Array<keyof KnowledgeSections>) {
    const oldValue = existing[key]?.trim() ?? "";
    const nextValue = incoming[key]?.trim() ?? "";
    if (!nextValue) continue;
    if (!oldValue) output[key] = nextValue;
    else if (!oldValue.includes(nextValue) && nextValue.length > 20) {
      output[key] = `${oldValue}\n\n补充：${nextValue}`;
    }
  }
  return output;
}
