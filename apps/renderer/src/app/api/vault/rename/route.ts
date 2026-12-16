import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeVaultPath, noteTitleFromPath } from "@studybuddy/core";
import { withUserTransaction, writeLocal } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

const renameSchema = z.object({
  kind: z.enum(["note", "folder"]),
  id: z.uuid().optional(),
  path: z.string().max(500).optional(),
  newName: z.string().trim().min(1).max(160)
});

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const parsed = renameSchema.safeParse(await request.json());
    if (!parsed.success) return jsonError("重命名参数不正确");
    const cleanName = parsed.data.newName.replace(/[\\/:*?"<>|]/g, "-").trim();
    if (!cleanName || cleanName === "." || cleanName === "..") {
      return jsonError("名称不能为空");
    }

    const result = await withUserTransaction(user.id, async (client) => {
      if (parsed.data.kind === "note") {
        if (!parsed.data.id) throw new Error("缺少笔记 ID");
        const note = await client.query<{
          id: string;
          relative_path: string;
          source_asset_id: string;
        }>(
          `SELECT id, relative_path, source_asset_id
             FROM vault_notes
            WHERE id = $1 AND user_id = $2
            FOR UPDATE`,
          [parsed.data.id, user.id]
        );
        const current = note.rows[0];
        if (!current) throw new Error("笔记不存在");
        const parentPath = current.relative_path.split("/").slice(0, -1).join("/");
        const fileName = /\.(md|markdown)$/i.test(cleanName) ? cleanName : `${cleanName}.md`;
        const nextPath = normalizeVaultPath(parentPath ? `${parentPath}/${fileName}` : fileName);
        const title = noteTitleFromPath(nextPath);
        if (nextPath !== current.relative_path) {
          const duplicate = await client.query(
            "SELECT 1 FROM vault_notes WHERE user_id = $1 AND lower(relative_path) = lower($2) AND id <> $3",
            [user.id, nextPath, current.id]
          );
          if (duplicate.rowCount) throw new Error("同名文件已经存在");
          await client.query(
            `UPDATE vault_notes
                SET relative_path = $3, title = $4, relation_index_checksum = NULL,
                    updated_at = now()
              WHERE id = $1 AND user_id = $2`,
            [current.id, user.id, nextPath, title]
          );
          await client.query(
            `UPDATE source_assets
                SET relative_path = $3, file_name = $4
              WHERE id = $1 AND user_id = $2`,
            [current.source_asset_id, user.id, nextPath, fileName]
          );
          await writeLocal(client, user.id, current.relative_path, {
            kind: "move",
            to: nextPath,
            folder: false
          });
        }
        return {
          kind: "note" as const,
          note: {
            id: current.id,
            title,
            relativePath: nextPath
          }
        };
      }

      const oldPath = normalizeVaultPath(parsed.data.path ?? "");
      if (!oldPath) throw new Error("缺少文件夹路径");
      const parentPath = oldPath.split("/").slice(0, -1).join("/");
      const oldName = oldPath.split("/").pop()!;
      const nextBase = normalizeVaultPath(parentPath ? `${parentPath}/${cleanName}` : cleanName);
      if (nextBase === oldPath) {
        return {
          kind: "folder" as const,
          folder: {
            path: oldPath,
            oldPath,
            name: oldName
          }
        };
      }
      const duplicateNotes = await client.query(
        "SELECT 1 FROM vault_notes WHERE user_id = $1 AND starts_with(lower(relative_path), lower($2)) LIMIT 1",
        [user.id, `${nextBase}/`]
      );
      const duplicateFolders = await client.query(
        `SELECT 1
           FROM vault_folders
          WHERE user_id = $1
            AND (lower(path) = lower($2) OR starts_with(lower(path), lower($3)))
            AND NOT (path = $4 OR starts_with(path, $5))
          LIMIT 1`,
        [user.id, nextBase, `${nextBase}/`, oldPath, `${oldPath}/`]
      );
      if (duplicateNotes.rowCount || duplicateFolders.rowCount) {
        throw new Error("同名文件夹已经存在");
      }
      await client.query(
        `UPDATE vault_notes
            SET relative_path = $3 || substring(relative_path from length($2) + 1),
                updated_at = now()
          WHERE user_id = $1 AND starts_with(relative_path, $2 || '/')`,
        [user.id, oldPath, nextBase]
      );
      await client.query(
        `UPDATE source_assets s
            SET relative_path = n.relative_path
           FROM vault_notes n
          WHERE n.source_asset_id = s.id
            AND s.user_id = $1
            AND n.user_id = $1
            AND starts_with(n.relative_path, $2 || '/')`,
        [user.id, nextBase]
      );
      await client.query(
        `UPDATE vault_folders
            SET path = $3 || substring(path from length($2) + 1)
          WHERE user_id = $1 AND (path = $2 OR starts_with(path, $2 || '/'))`,
        [user.id, oldPath, nextBase]
      );
      if (oldPath !== nextBase)
        await writeLocal(client, user.id, oldPath, { kind: "move", to: nextBase, folder: true });
      return {
        kind: "folder" as const,
        folder: {
          path: nextBase,
          oldPath,
          name: cleanName
        }
      };
    });

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof Error && /同名|不存在|缺少|不能为空/.test(error.message)) {
      return jsonError(error.message, 409);
    }
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "23505"
    ) {
      return jsonError("该名称已经被占用", 409);
    }
    return errorResponse(error);
  }
}
