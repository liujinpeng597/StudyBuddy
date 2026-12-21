import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizeVaultPath, noteTitleFromPath } from "@studybuddy/core";
import { query, withUserTransaction, insertNote, writeLocal } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

const createNoteSchema = z.object({
  name: z.string().trim().min(1).max(160),
  parentPath: z.string().trim().max(500).default("")
});

export async function GET() {
  try {
    const user = await requireApiUser();
    const result = await query<{ id: string; title: string; relative_path: string; prefix: string | null }>(
      `SELECT n.id, n.title, n.relative_path, v.prefix
         FROM vault_notes n
         LEFT JOIN local_vaults v ON v.user_id = n.user_id AND v.prefix = split_part(n.relative_path, '/', 1)
        WHERE n.user_id = $1
        ORDER BY relative_path`,
      [user.id]
    );
    return NextResponse.json({
      notes: result.rows.map((row) => ({
        id: row.id,
        title: row.title,
        relativePath: row.relative_path,
        vaultPrefix: row.prefix ?? undefined
      }))
    });
  } catch (error) {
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

    const note = await withUserTransaction(user.id, async (client) => {
      const duplicate = await client.query(
        "SELECT 1 FROM vault_notes WHERE user_id = $1 AND lower(relative_path) = lower($2)",
        [user.id, relativePath]
      );
      if (duplicate.rowCount) throw new Error("同名文件已经存在");
      if (parentPath)
        await client.query(
          "INSERT INTO vault_folders (user_id,path) VALUES ($1,$2) ON CONFLICT DO NOTHING",
          [user.id, parentPath]
        );
      const created = await insertNote(client, user.id, relativePath, content, checksum);
      await writeLocal(client, user.id, relativePath, { kind: "create", content });
      return created;
    });
    return NextResponse.json(
      {
        note: { id: note.id, title: note.title, relativePath: note.relative_path }
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof Error && error.message === "同名文件已经存在")
      return jsonError(error.message, 409);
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
