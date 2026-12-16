import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { noteTitleFromPath } from "@studybuddy/core";
export async function insertNote(
  client: PoolClient,
  userId: string,
  relativePath: string,
  content: string,
  checksum: string,
) {
  const assetId = randomUUID();
  const fileName = relativePath.split("/").pop()!;
  const title = noteTitleFromPath(relativePath);
  const job = await client.query<{ id: string }>(
    `INSERT INTO import_jobs
           (user_id, status, progress, summary, question_status, finished_at)
         VALUES ($1, 'completed', 100, '{}'::jsonb, 'completed', now())
         RETURNING id`,
    [userId],
  );
  const jobId = job.rows[0]!.id;
  await client.query(
    `INSERT INTO source_assets
           (id, user_id, import_job_id, type, file_name, relative_path, mime_type,
            storage_path, checksum, byte_size, extracted_text, status)
         VALUES ($1, $2, $3, 'markdown', $4, $5, 'text/markdown', $6, $7, $8, $9, 'processed')`,
    [
      assetId,
      userId,
      jobId,
      fileName,
      relativePath,
      `manual/${assetId}`,
      checksum,
      Buffer.byteLength(content),
      content,
    ],
  );
  const inserted = await client.query<{ id: string; title: string; relative_path: string }>(
    `INSERT INTO vault_notes
           (user_id, source_asset_id, import_job_id, relative_path, title, content, checksum)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, title, relative_path`,
    [userId, assetId, jobId, relativePath, title, content, checksum],
  );
  return inserted.rows[0]!;
}
