import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeVaultPath } from "@studybuddy/core";
import { withUserTransaction, writeLocal } from "@studybuddy/db";
import { requireApiUser } from "@/lib/server/auth";
import { assertSameOrigin, errorResponse, jsonError } from "@/lib/server/http";

const moveSchema = z.object({
  kind: z.enum(["note", "folder"]),
  id: z.uuid().optional(),
  path: z.string().optional(),
  destinationPath: z.string().max(500).default("")
});

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiUser();
    const parsed = moveSchema.safeParse(await request.json());
    if (!parsed.success) return jsonError("移动参数不正确");
    const destination = normalizeVaultPath(parsed.data.destinationPath);

    await withUserTransaction(user.id, async (client) => {
      if (destination) {
        await client.query(
          `INSERT INTO vault_folders (user_id, path) VALUES ($1, $2)
           ON CONFLICT (user_id, path) DO NOTHING`,
          [user.id, destination]
        );
      }
      if (parsed.data.kind === "note") {
        if (!parsed.data.id) throw new Error("缺少笔记 ID");
        const note = await client.query<{
          id: string;
          relative_path: string;
          source_asset_id: string;
        }>(
          "SELECT id, relative_path, source_asset_id FROM vault_notes WHERE id = $1 AND user_id = $2",
          [parsed.data.id, user.id]
        );
        if (!note.rows[0]) throw new Error("笔记不存在");
        const fileName = note.rows[0].relative_path.split("/").pop()!;
        const nextPath = normalizeVaultPath(destination ? `${destination}/${fileName}` : fileName);
        if (nextPath === note.rows[0].relative_path) return;
        const duplicate = await client.query(
          "SELECT 1 FROM vault_notes WHERE user_id = $1 AND lower(relative_path) = lower($2) AND id <> $3",
          [user.id, nextPath, parsed.data.id]
        );
        if (duplicate.rowCount) throw new Error("目标文件夹中已有同名文件");
        await client.query(
          "UPDATE vault_notes SET relative_path = $3, updated_at = now() WHERE id = $1 AND user_id = $2",
          [parsed.data.id, user.id, nextPath]
        );
        await client.query(
          "UPDATE source_assets SET relative_path = $3 WHERE id = $1 AND user_id = $2",
          [note.rows[0].source_asset_id, user.id, nextPath]
        );
        await writeLocal(client, user.id, note.rows[0].relative_path, {
          kind: "move",
          to: nextPath,
          folder: false
        });
        return;
      }

      const oldPath = normalizeVaultPath(parsed.data.path ?? "");
      if (!oldPath) throw new Error("缺少文件夹路径");
      if (destination === oldPath || destination.startsWith(`${oldPath}/`)) {
        throw new Error("不能把文件夹移动到自身内部");
      }
      const folderName = oldPath.split("/").pop()!;
      const nextBase = normalizeVaultPath(
        destination ? `${destination}/${folderName}` : folderName
      );
      if (nextBase === oldPath) return;
      const duplicateNotes = await client.query(
        `SELECT 1 FROM vault_notes
          WHERE user_id = $1 AND starts_with(lower(relative_path), lower($2)) LIMIT 1`,
        [user.id, `${nextBase}/`]
      );
      const duplicateFolders = await client.query(
        `SELECT 1 FROM vault_folders
          WHERE user_id = $1
            AND (lower(path) = lower($2) OR starts_with(lower(path), lower($3)))
            AND NOT (path = $4 OR starts_with(path, $5))
          LIMIT 1`,
        [user.id, nextBase, `${nextBase}/`, oldPath, `${oldPath}/`]
      );
      if (duplicateNotes.rowCount || duplicateFolders.rowCount) {
        throw new Error("目标位置已有同名文件夹");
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
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof Error && /不能把文件夹|同名|不存在|缺少/.test(error.message)) {
      return jsonError(error.message, 409);
    }
    return errorResponse(error);
  }
}
