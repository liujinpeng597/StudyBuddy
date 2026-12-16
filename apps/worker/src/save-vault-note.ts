import { noteTitleFromPath } from "@studybuddy/core";
import { withUserTransaction, writeLocal } from "@studybuddy/db";

type SavedNote = { id: string; title: string; relative_path: string };

export async function saveVaultNote(
  job: { id: string; user_id: string; study_date: string },
  asset: { id: string; relative_path: string | null; file_name: string; checksum: string },
  content: string
) {
  const requested = asset.relative_path || asset.file_name;
  const extension = requested.match(/\.(md|markdown)$/i)?.[0] ?? "";
  const base = requested.slice(0, requested.length - extension.length);
  const row = await withUserTransaction(job.user_id, async (client) => {
    // The same asset may be processed again after a worker restart.
    for (let i = 1; ; i++) {
      const existing = await client.query<SavedNote>(
        "SELECT id, title, relative_path FROM vault_notes WHERE user_id = $1 AND source_asset_id = $2",
        [job.user_id, asset.id]
      );
      if (existing.rows[0]) return existing.rows[0];
      const path = i === 1 ? requested : `${base} (${i})${extension}`;
      const result = await client.query<SavedNote>(
        `INSERT INTO vault_notes
           (user_id, source_asset_id, import_job_id, relative_path, title, content, checksum, study_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date)
         ON CONFLICT DO NOTHING
         RETURNING id, title, relative_path`,
        [
          job.user_id,
          asset.id,
          job.id,
          path,
          noteTitleFromPath(path),
          content,
          asset.checksum,
          job.study_date
        ]
      );
      if (result.rows[0]) {
        if (path !== requested) {
          await client.query(
            "UPDATE source_assets SET relative_path = $3 WHERE user_id = $1 AND id = $2",
            [job.user_id, asset.id, path]
          );
        }
        await writeLocal(client, job.user_id, path, { kind: "create", content });
        return result.rows[0];
      }
    }
  });
  return { id: row.id, title: row.title, relativePath: row.relative_path };
}
