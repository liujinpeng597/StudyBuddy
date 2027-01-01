import { extractNoteLinkTargets } from "@studybuddy/core";
import { nativeKeywords } from "./native-keywords";
import { nativeRelations } from "./native-relations";
import { query, withTransaction } from "./client";

export type VaultRelationTerm = {
  term: string;
  weight: number;
};

const MAX_TERMS = 48;
const CANDIDATE_LIMIT = 32;
const AUTO_LINKS_PER_NOTE = 4;
const MIN_COSINE = 0.09;
const INDEX_VERSION = "v4";
const LEGACY_VERSION = "v3";
const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "this",
  "that",
  "into",
  "are",
  "was",
  "will",
  "can",
  "not",
  "but",
  "use",
  "used",
  "using",
  "the",
  "我们",
  "可以",
  "一个",
  "这个",
  "以及",
  "如果",
  "因为",
  "所以",
  "进行",
  "使用",
  "通过",
  "需要",
  "主要",
  "什么",
  "如何",
  "问题",
  "知识",
  "学习",
  "方法",
  "实现",
  "作用",
  "概念",
  "理解",
  "区别",
  "的区",
  "对象",
  "类型",
  "内存",
  "管理",
  "调用",
  "构造",
  "初始",
  "始化",
  "定义",
  "错误",
  "允许"
]);

export class VaultRelationIndex {
  private readonly weights = new Map<string, number>();

  addText(value: string, factor: number, repeatCap = 4) {
    const counts = new Map<string, number>();
    for (const token of tokenize(value)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    for (const [token, count] of counts) {
      const contribution = factor * (1 + Math.log(Math.min(repeatCap, count)));
      this.weights.set(token, (this.weights.get(token) ?? 0) + contribution);
    }
  }

  toArray(): VaultRelationTerm[] {
    const entries = [...this.weights.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, MAX_TERMS);
    const norm = Math.sqrt(entries.reduce((sum, [, weight]) => sum + weight * weight, 0));
    if (!norm) return [];
    return entries.map(([term, weight]) => ({
      term,
      weight: Number((weight / norm).toFixed(6))
    }));
  }
}

export function extractVaultRelationTerms(title: string, content: string): VaultRelationTerm[] {
  const index = new VaultRelationIndex();
  index.addText(title, 5, 2);
  for (const heading of extractHeadings(content)) index.addText(heading, 3, 2);
  index.addText(stripMarkdownCode(content).slice(0, 30_000), 1, 4);
  return index.toArray();
}

type KeywordSource = { title: string; content: string };

function nativeTerms(notes: KeywordSource[]) {
  return nativeKeywords(notes, ({ title, content }) => {
    const body = content.replace(/^ {0,3}(\x60{3,}|~{3,})[^\n]*(?:\n|$)[\s\S]*?(?:^ {0,3}\1[\x60~]*[ \t]*\r?$|(?![\s\S]))/gm, " ");
    return [title, ...extractHeadings(body), body.slice(0, 30000)];
  }, STOP_WORDS);
}

export async function extractTopicKeywords(notes: KeywordSource[]) {
  return await nativeTerms(notes) ??
    notes.map(({ title, content }) => extractVaultRelationTerms(title, content));
}

export async function indexVaultNoteRelations(userId: string, noteId: string) {
  return indexNote(userId, noteId, false);
}

type RelationSource = KeywordSource & { id: string; checksum: string };

// Tokenize bounded batches in the shared native pool. Preserve write order:
// each note can become a candidate for the next note.
export async function indexImportedNotes(userId: string, ids: string[]) {
  for (let start = 0; start < ids.length; start += 4) {
    const batch = ids.slice(start, start + 4);
    const { rows } = await query<RelationSource>(
      "SELECT id,title,content,checksum FROM vault_notes WHERE user_id=$1 AND id=ANY($2::uuid[]) ORDER BY array_position($2::uuid[],id)",
      [userId, batch]);
    const terms = await nativeTerms(rows);
    for (const [i, note] of rows.entries()) await writeIndex(userId, note, terms?.[i]);
  }
}

async function indexNote(userId: string, noteId: string, upgradeOnly: boolean) {
  const noteResult = await query<RelationSource>(
    "SELECT id, title, content, checksum FROM vault_notes WHERE id = $1 AND user_id = $2",
    [noteId, userId]
  );
  const note = noteResult.rows[0];
  if (!note) return { related: 0 };
  const nativeTermsForNote = await nativeTerms([note]);
  if (upgradeOnly && !nativeTermsForNote) return { related: 0, unavailable: true };
  return writeIndex(userId, note, nativeTermsForNote?.[0]);
}

async function writeIndex(userId: string, note: RelationSource, native?: VaultRelationTerm[]) {
  const noteId = note.id;
  const terms = native ?? extractVaultRelationTerms(note.title, note.content);
  const version = native ? INDEX_VERSION : LEGACY_VERSION;

  return withTransaction(async (client) => {
    const locked = await client.query(
      "SELECT id FROM vault_notes WHERE id = $1 AND user_id = $2 AND checksum = $3 AND title = $4 FOR UPDATE",
      [noteId, userId, note.checksum, note.title]
    );
    if (!locked.rowCount) return { related: 0 };
    await client.query(
      `DELETE FROM vault_note_relations
        WHERE user_id = $1 AND (source_note_id = $2 OR target_note_id = $2)`,
      [userId, noteId]
    );
    await client.query(
      "DELETE FROM vault_note_terms WHERE user_id = $1 AND note_id = $2",
      [userId, noteId]
    );

    let inserted = 0;
    if (terms.length) {
      await client.query(
        `INSERT INTO vault_note_terms (user_id, note_id, term, weight)
         SELECT $1, $2, term, weight
           FROM unnest($3::text[], $4::double precision[]) AS input(term, weight)
         ON CONFLICT (user_id, note_id, term)
         DO UPDATE SET weight = EXCLUDED.weight`,
        [
          userId,
          noteId,
          terms.map((item) => item.term),
          terms.map((item) => item.weight)
        ]
      );

      const candidates = await client.query<{ note_id: string; score: number }>(
        `WITH source_terms AS (
           SELECT term, weight
             FROM unnest($2::text[], $3::double precision[]) AS input(term, weight)
         )
         SELECT target.note_id, sum(source.weight * target.weight)::float8 AS score
           FROM source_terms source
           JOIN vault_note_terms target
             ON target.user_id = $1
            AND target.term = source.term
            AND target.note_id <> $4
          GROUP BY target.note_id
          ORDER BY score DESC
          LIMIT ${CANDIDATE_LIMIT}`,
        [
          userId,
          terms.map((item) => item.term),
          terms.map((item) => item.weight),
          noteId
        ]
      );

      if (candidates.rows.length) {
        const candidateIds = candidates.rows.map((item) => item.note_id);
        const candidateTerms = await client.query<{
          note_id: string;
          term: string;
          weight: number;
        }>(
          `SELECT note_id, term, weight
             FROM vault_note_terms
            WHERE user_id = $1 AND note_id = ANY($2::uuid[]) AND term = ANY($3::text[])`,
          [userId, candidateIds, terms.map(item => item.term)]
        );
        const termsByNote = new Map<string, Map<string, number>>();
        for (const row of candidateTerms.rows) {
          const map = termsByNote.get(row.note_id) ?? new Map<string, number>();
          map.set(row.term, row.weight);
          termsByNote.set(row.note_id, map);
        }

        const native = await nativeRelations("N", [
          { id: noteId, terms },
          ...candidateIds.map(id => ({
            id,
            terms: Array.from(termsByNote.get(id) ?? [], ([term, weight]) => ({ term, weight })),
          })),
        ]);
        const ranked = native?.map(({ target, score, shared }) => ({
          noteId: target,
          score,
          shared: shared.sort((a, b) => b.weight - a.weight),
        })) ?? candidates.rows
          .map((candidate) => {
            const other = termsByNote.get(candidate.note_id) ?? new Map<string, number>();
            const shared: Array<{ term: string; weight: number }> = [];
            let cosine = 0;
            for (const source of terms) {
              const targetWeight = other.get(source.term);
              if (!targetWeight) continue;
              const product = source.weight * targetWeight;
              cosine += product;
              shared.push({ term: source.term, weight: Number(product.toFixed(4)) });
            }
            shared.sort((left, right) => right.weight - left.weight);
            return {
              noteId: candidate.note_id,
              score: cosine,
              shared
            };
          })
          .filter((item) => item.score >= MIN_COSINE && item.shared.length >= 2)
          .sort((left, right) => right.score - left.score || left.noteId.localeCompare(right.noteId))
          .slice(0, AUTO_LINKS_PER_NOTE);

        for (const relation of ranked) {
          const relationType =
            relation.score >= 0.38 ? "strong-related" : relation.score >= 0.18 ? "related" : "weak-related";
          await client.query(
            `INSERT INTO vault_note_relations
               (user_id, source_note_id, target_note_id, relation_type, score, evidence)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (user_id, source_note_id, target_note_id, relation_type)
             DO UPDATE SET score = EXCLUDED.score, evidence = EXCLUDED.evidence,
                           updated_at = now()`,
            [
              userId,
              noteId,
              relation.noteId,
              relationType,
              Number(relation.score.toFixed(4)),
              JSON.stringify(relation.shared.slice(0, 6))
            ]
          );
          inserted += 1;
        }
      }
    }

    await client.query(
      "UPDATE vault_notes SET relation_index_checksum = $3, link_targets = $4 WHERE id = $1 AND user_id = $2",
      [noteId, userId, `${version}:${note.checksum}`, extractNoteLinkTargets(note.content)]
    );
    return { related: inserted };
  });
}

export async function ensureVaultRelationsIndexed(userId: string) {
  // Backfill previously indexed notes in bounded batches without recomputing semantic relations.
  for (;;) {
    const old = await query<{ id: string; content: string; checksum: string }>(
      `SELECT id, content, checksum FROM vault_notes
        WHERE user_id = $1 AND link_targets IS NULL
          AND relation_index_checksum IN ($2 || ':' || checksum, $3 || ':' || checksum)
        LIMIT 16`,
      [userId, INDEX_VERSION, LEGACY_VERSION]
    );
    if (!old.rows.length) break;
    const links = old.rows.map((row) => ({
      id: row.id,
      checksum: row.checksum,
      targets: extractNoteLinkTargets(row.content)
    }));
    await query(
      `UPDATE vault_notes v SET link_targets = batch.targets
         FROM jsonb_to_recordset($2::jsonb) AS batch(id uuid, checksum text, targets text[])
        WHERE v.user_id = $1 AND v.id = batch.id AND v.checksum = batch.checksum AND v.link_targets IS NULL`,
      [userId, JSON.stringify(links)]
    );
    if (old.rows.length < 16) break;
  }
  const missing = await query<{ id: string }>(
    `SELECT id
       FROM vault_notes
      WHERE user_id = $1
        AND relation_index_checksum IS DISTINCT FROM $2 || ':' || checksum
        AND relation_index_checksum IS DISTINCT FROM $3 || ':' || checksum
      ORDER BY updated_at`,
    [userId, INDEX_VERSION, LEGACY_VERSION]
  );
  for (const note of missing.rows) {
    await indexVaultNoteRelations(userId, note.id);
  }
  // Upgrade only a small batch on open. Never rebuild an entire library for a version change.
  let upgraded = 0;
  if (process.env.KVALI_CORE_ID) {
    const legacy = await query<{ id: string }>(
      "SELECT id FROM vault_notes WHERE user_id=$1 AND relation_index_checksum=$2 || ':' || checksum ORDER BY updated_at DESC, id LIMIT 8",
      [userId, LEGACY_VERSION]
    );
    for (const note of legacy.rows) {
      const result = await indexNote(userId, note.id, true);
      if ("unavailable" in result) break;
      upgraded++;
    }
  }
  return { indexed: missing.rows.length + upgraded };
}

function extractHeadings(content: string) {
  const headings: string[] = [];
  let inCodeBlock = false;
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;
    const match = /^\s{0,3}#{1,4}\s+(.+?)\s*#*\s*$/.exec(line);
    if (match?.[1]) headings.push(match[1].replace(/[*_`~]/g, "").trim());
  }
  return headings.slice(0, 20);
}

function stripMarkdownCode(value: string) {
  return value.replace(/```[\s\S]*?```/g, " ");
}

function tokenize(value: string) {
  const normalized = value.toLowerCase();
  const tokens: string[] = [];
  for (const word of normalized.match(/[a-z][a-z0-9_+#]{2,39}/g) ?? []) {
    if (!STOP_WORDS.has(word)) tokens.push(word);
  }
  for (const run of normalized.match(/[\p{Script=Han}]{2,}/gu) ?? []) {
    const limit = Math.min(run.length - 1, 900);
    for (let index = 0; index < limit; index += 1) {
      const bigram = run.slice(index, index + 2);
      if (!STOP_WORDS.has(bigram)) tokens.push(bigram);
    }
  }
  return tokens;
}
