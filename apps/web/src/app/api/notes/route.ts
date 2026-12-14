import { NextResponse } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { normalizeVaultPath, noteTitleFromPath } from "@studybuddy/core";
import { query, withUserTransaction } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

const createNoteSchema = z.object({
  name: z.string().trim().min(1).max(160),
  parentPath: z.string().trim().max(500).default("")
});

export async function GET() {
  try {
    const user = await requireApiUser();
    const result = await query<{ id: string; title: string; relative_path: string }>(
      `SELECT id, title, relative_path
         FROM vault_notes
        WHERE user_id = $1
        ORDER BY relative_path`,
      [user.id]
    );
    return NextResponse.json({
      notes: result.rows.map((row) => ({
        id: row.id,
        title: row.title,
        relativePath: row.relative_path
      }))
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return jsonError("请先登录", 401);
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const parsed = createNoteSchema.safeParse(await request.json());
    if (!parsed.success) return jsonError("文件名不正确");
    const rawName = parsed.data.name.replace(/[\\/:*?"<>|]/g, "-").trim();
    if (!rawName) return jsonError("文件名不能为空");
    const fileName = /\.(md|markdown)$/i.test(rawName) ? rawName : `${rawName}.md`;
    const parentPath = normalizeVaultPath(parsed.data.parentPath);
    const relativePath = normalizeVaultPath(parentPath ? `${parentPath}/${fileName}` : fileName);
    const title = noteTitleFromPath(relativePath);
    const content = `# ${title}\n\n`;
    const checksum = createHash("sha256").update(content).digest("hex");
    const assetId = randomUUID();

    const note = await withUserTransaction(user.id, async (client) => {
      const duplicate = await client.query(
        "SELECT 1 FROM vault_notes WHERE user_id = $1 AND lower(relative_path) = lower($2)",
        [user.id, relativePath]
      );
      if (duplicate.rowCount) throw new Error("同名文件已经存在");
      const job = await client.query<{ id: string }>(
        `INSERT INTO import_jobs
           (user_id, status, progress, summary, question_status, finished_at)
         VALUES ($1, 'completed', 100, '{}'::jsonb, 'completed', now())
         RETURNING id`,
        [user.id]
      );
      const jobId = job.rows[0]!.id;
      await client.query(
        `INSERT INTO source_assets
           (id, user_id, import_job_id, type, file_name, relative_path, mime_type,
            storage_path, checksum, byte_size, extracted_text, status)
         VALUES ($1, $2, $3, 'markdown', $4, $5, 'text/markdown', $6, $7, $8, $9, 'processed')`,
        [
          assetId,
          user.id,
          jobId,
          fileName,
          relativePath,
          `manual/${assetId}`,
          checksum,
          Buffer.byteLength(content),
          content
        ]
      );
      if (parentPath) {
        await client.query(
          `INSERT INTO vault_folders (user_id, path) VALUES ($1, $2)
           ON CONFLICT (user_id, path) DO NOTHING`,
          [user.id, parentPath]
        );
      }
      const inserted = await client.query<{ id: string; title: string; relative_path: string }>(
        `INSERT INTO vault_notes
           (user_id, source_asset_id, import_job_id, relative_path, title, content, checksum)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, title, relative_path`,
        [user.id, assetId, jobId, relativePath, title, content, checksum]
      );
      return inserted.rows[0]!;
    });
    return NextResponse.json({
      note: { id: note.id, title: note.title, relativePath: note.relative_path }
    }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && error.message === "同名文件已经存在") return jsonError(error.message, 409);
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "23505"
    ) {
      return jsonError("同名文件已经存在", 409);
    }
    return errorResponse(error);
  }
}
