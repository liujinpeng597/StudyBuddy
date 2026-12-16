import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeVaultPath } from "@studybuddy/core";
import { query, withUserTransaction, writeLocal } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

const folderSchema = z.object({
  name: z.string().trim().min(1).max(100),
  parentPath: z.string().trim().max(500).default("")
});

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const parsed = folderSchema.safeParse(await request.json());
    if (!parsed.success) return jsonError("文件夹名称不正确");
    const name = parsed.data.name.replace(/[\\/:*?"<>|]/g, "-").trim();
    if (!name) return jsonError("文件夹名称不能为空");
    const parentPath = normalizeVaultPath(parsed.data.parentPath);
    const path = normalizeVaultPath(parentPath ? `${parentPath}/${name}` : name);
    const existingFolder = await query(
      "SELECT 1 FROM vault_folders WHERE user_id = $1 AND lower(path) = lower($2)",
      [user.id, path]
    );
    const existingNote = await query(
      "SELECT 1 FROM vault_notes WHERE user_id = $1 AND starts_with(lower(relative_path), lower($2)) LIMIT 1",
      [user.id, `${path}/`]
    );
    if (existingFolder.rowCount || existingNote.rowCount)
      return jsonError("同名文件夹已经存在", 409);
    const inserted = await withUserTransaction(user.id, async (client) => {
      const result = await client.query<{ id: string; path: string }>(
        "INSERT INTO vault_folders (user_id, path) VALUES ($1, $2) RETURNING id, path",
        [user.id, path]
      );
      await writeLocal(client, user.id, path, { kind: "folder" });
      return result;
    });
    return NextResponse.json({ folder: { id: inserted.rows[0]!.id, name, path } }, { status: 201 });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "23505"
    ) {
      return jsonError("同名文件夹已经存在", 409);
    }
    return errorResponse(error);
  }
}
