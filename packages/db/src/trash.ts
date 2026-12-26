import type { PoolClient } from "pg";
import path from "node:path";
import { lstat, readdir, realpath, rename, rm, unlink } from "node:fs/promises";
import {
  digest,
  directory,
  type LocalVault,
  stat,
  target,
  validPart,
  vaultIdentity,
} from "./local-vault";
import { insertNote } from "./insert-note";

type RecordRow = {
  id: string;
  vault_id: string | null;
  relative_path: string;
  folder: boolean;
  deleted_at: Date;
};
type Entry = {
  key: string;
  id: string;
  relative: string;
  folder: boolean;
  deleted: number;
  legacy: boolean;
  disk?: { vault: LocalVault; name: string };
};

// Bound folders keep their original files (including attachments) in .kvali/trash.
// Only app-managed notes need a copy of the Markdown in the database.
export async function recordTrash(
  client: PoolClient,
  user: string,
  relative: string,
  folder: boolean,
) {
  const result = await client.query<{ id: string }>(
    `
    INSERT INTO vault_trash(user_id,vault_id,relative_path,folder,snapshot)
    SELECT $1::uuid, v.vault_id, $2::text, $3::boolean,
      CASE WHEN v.vault_id IS NULL THEN jsonb_build_object(
        'notes', (SELECT jsonb_agg(jsonb_build_object('path',relative_path,'content',content))
          FROM vault_notes WHERE user_id=$1 AND
          (CASE WHEN $3 THEN starts_with(relative_path,$2||'/') ELSE relative_path=$2 END)),
        'folders', (SELECT jsonb_agg(path) FROM vault_folders
          WHERE user_id=$1 AND $3 AND (path=$2 OR starts_with(path,$2||'/')))
      ) END
    FROM (SELECT 1) base LEFT JOIN local_vaults v
      ON v.user_id=$1 AND lower(v.prefix)=lower(split_part($2,'/',1))
    RETURNING id`,
    [user, relative, folder],
  );
  return result.rows[0]!.id;
}

async function trashDir(vault: LocalVault) {
  if ((await vaultIdentity(vault.root)) !== vault.vault_id) throw Error("知识库标识已变化");
  const meta = path.join(vault.root, ".kvali");
  if (!(await stat(path.join(meta, "trash")))) return;
  return directory(meta, "trash");
}

export async function listTrash(client: PoolClient, user: string) {
  const { rows } = await client.query<RecordRow>(
    "SELECT id,vault_id,relative_path,folder,deleted_at FROM vault_trash WHERE user_id=$1",
    [user],
  );
  const known = new Map(rows.map((r) => [r.id, r]));
  const entries: Entry[] = rows
    .filter((r) => !r.vault_id)
    .map((r) => ({
      id: r.id,
      key: digest(r.id),
      relative: r.relative_path,
      folder: r.folder,
      deleted: +r.deleted_at,
      legacy: false,
    }));
  const vaults = await client.query<LocalVault>("SELECT * FROM local_vaults WHERE user_id=$1", [
    user,
  ]);
  let offline = 0;
  for (const vault of vaults.rows) {
    try {
      const dir = await trashDir(vault);
      if (!dir) continue;
      // Vault paths are chosen at runtime and never belong in the installer.
      for (const name of await readdir(/* turbopackIgnore: true */ dir)) {
        const match = /^([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})-(.+)$/i.exec(name);
        if (!match || !validPart(match[2]!)) continue;
        const id = match[1]!,
          base = match[2]!;
        const info = await stat(path.join(/* turbopackIgnore: true */ dir, name));
        if (!info || info.isSymbolicLink()) continue;
        const folder = info.isDirectory();
        if (!folder && (!info.isFile() || !/\.(md|markdown)$/i.test(base))) continue;
        const record = known.get(id);
        if (
          record &&
          (record.vault_id !== vault.vault_id ||
            record.folder !== folder ||
            path.posix.basename(record.relative_path) !== base)
        )
          continue;
        entries.push({
          id,
          key: digest(vault.vault_id + "/" + name + "/" + info.ino),
          folder,
          relative: record?.relative_path ?? vault.prefix + "/" + base,
          deleted: record ? +record.deleted_at : info.ctimeMs,
          legacy: !record,
          disk: { vault, name },
        });
      }
    } catch {
      offline++;
    }
  }
  return { entries: entries.sort((a, b) => b.deleted - a.deleted), offline };
}

export async function changeTrash(
  client: PoolClient,
  user: string,
  entry: Entry,
  restore: boolean,
) {
  const { id, relative, folder, disk } = entry;
  const row = await client.query<{
    snapshot: {
      notes: { path: string; content: string }[] | null;
      folders: string[] | null;
    } | null;
  }>("DELETE FROM vault_trash WHERE id=$1 AND user_id=$2 RETURNING CASE WHEN $3 THEN snapshot END AS snapshot", [id, user, restore]);
  if (!entry.legacy && !row.rowCount) throw Error("条目已变化，请刷新回收站");
  if (restore) {
    const conflict = await client.query(
      `SELECT 1 FROM (
      SELECT relative_path AS p FROM vault_notes WHERE user_id=$1
      UNION ALL SELECT path FROM vault_folders WHERE user_id=$1
    ) items WHERE lower(p)=lower($2) OR starts_with(lower(p),lower($2)||'/') LIMIT 1`,
      [user, relative],
    );
    if (conflict.rowCount) throw Error("原位置已有同名内容，请先重命名后再还原");
  }
  if (!disk) {
    if (!restore) return;
    const snapshot = row.rows[0]?.snapshot;
    if (!snapshot) throw Error("回收站记录不完整");
    const bound = await client.query(
      "SELECT 1 FROM local_vaults WHERE user_id=$1 AND lower(prefix)=lower(split_part($2,'/',1))",
      [user, relative],
    );
    if (bound.rowCount) throw Error("原目录已被绑定的知识库占用");
    if (snapshot.folders?.length)
      await client.query("INSERT INTO vault_folders(user_id,path) SELECT $1,unnest($2::text[])", [
        user,
        snapshot.folders,
      ]);
    for (const note of snapshot.notes ?? [])
      await insertNote(client, user, note.path, note.content, digest(note.content));
    return;
  }
  const dir = await trashDir(disk.vault);
  if (!dir) throw Error("回收站已移动");
  const source = path.join(/* turbopackIgnore: true */ dir, disk.name);
  const info = await lstat(source);
  if (
    path.dirname(source) !== dir ||
    info.isSymbolicLink() ||
    (await realpath(/* turbopackIgnore: true */ source)) !== source ||
    (folder ? !info.isDirectory() : !info.isFile()) ||
    digest(disk.vault.vault_id + "/" + disk.name + "/" + info.ino) !== entry.key
  )
    throw Error("条目已变化，请刷新回收站");
  if (!restore) {
    if (folder) await rm(source, { recursive: true });
    else await unlink(source);
    return;
  }
  const dest = await target(disk.vault, relative, true);
  if (await stat(dest)) throw Error("磁盘已有同名文件，请先重命名后再还原");
  await rename(source, dest);
}
