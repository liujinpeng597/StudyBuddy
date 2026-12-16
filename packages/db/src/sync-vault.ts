import { realpath, readdir, readFile, lstat } from "node:fs/promises";
import path from "node:path";
import type { PoolClient } from "pg";
import { digest, validPart, vaultIdentity, type LocalVault } from "./local-vault";
import { insertNote } from "./insert-note";
import { withUserTransaction } from "./client";

async function attach(client: PoolClient, user: string, selected: string, vaults: LocalVault[]) {
  const root = await realpath(selected);
  const name = path.basename(root);
  if (!validPart(name)) throw Error("请选择普通知识文件夹");
  const existing = vaults.find((v) => v.root === root);
  if (existing) return existing;
  if (vaults.some((v) => root.startsWith(v.root + path.sep) || v.root.startsWith(root + path.sep)))
    throw Error("请勿重复打开包含关系的知识文件夹");
  const vault_id = await vaultIdentity(root, true);
  if (vaults.some((v) => v.vault_id === vault_id)) throw Error("同一知识库已在其他路径打开");
  const used = await client.query<{ name: string }>(
    `SELECT lower(split_part(path,'/',1)) AS name FROM vault_folders WHERE user_id=$1
    UNION SELECT lower(split_part(relative_path,'/',1)) FROM vault_notes WHERE user_id=$1`,
    [user],
  );
  const names = new Set(used.rows.map((r) => r.name));
  let prefix = name;
  for (let i = 2; names.has(prefix.toLowerCase()); i++) prefix = name + " (" + i + ")";
  await client.query("INSERT INTO local_vaults(user_id,vault_id,root,prefix) VALUES($1,$2,$3,$4)", [
    user,
    vault_id,
    root,
    prefix,
  ]);
  return { root, prefix, vault_id };
}

export function syncVaults(user: string, selected?: string) {
  return withUserTransaction(user, async (client) => {
    const { rows } = await client.query<LocalVault>("SELECT * FROM local_vaults WHERE user_id=$1", [
      user,
    ]);
    const vaults = selected ? [await attach(client, user, selected, rows)] : rows;
    const summary = {
      count: vaults.length,
      prefix: selected ? vaults[0]?.prefix : undefined,
      added: 0,
      updated: 0,
      missing: 0,
      skipped: 0,
      folders: 0,
      offline: 0,
    };
    for (const vault of vaults) {
      try {
        if ((await vaultIdentity(vault.root)) !== vault.vault_id) throw Error("知识库标识不匹配");
      } catch (error) {
        if (selected) throw error;
        summary.offline++;
        continue;
      }
      const notes = await client.query<{
        id: string;
        relative_path: string;
        checksum: string;
        source_asset_id: string;
      }>(
        "SELECT id,relative_path,checksum,source_asset_id FROM vault_notes WHERE user_id=$1 AND starts_with(relative_path,$2) FOR UPDATE",
        [user, vault.prefix + "/"],
      );
      const known = new Map(notes.rows.map((row) => [row.relative_path, row]));
      const dirs: string[] = [];
      async function visit(dir: string, relative: string) {
        if ((await realpath(dir)) !== dir) throw Error("知识文件夹路径已变化");
        dirs.push(relative);
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          if (!validPart(entry.name) || entry.isSymbolicLink())
            continue;
          const file = path.join(dir, entry.name);
          const key = relative + "/" + entry.name;
          if (entry.isDirectory()) {
            await visit(file, key);
            continue;
          }
          if (!entry.isFile() || !/\.(md|markdown)$/i.test(entry.name)) continue;
          const old = known.get(key);
          known.delete(key);
          const info = await lstat(file);
          if (!info.isFile() || info.size > 5 * 1024 * 1024) {
            summary.skipped++;
            continue;
          }
          const bytes = await readFile(file);
          const checksum = digest(bytes);
          if (old?.checksum === checksum) continue;
          const content = bytes.toString("utf8");
          if (content.includes("\0") || !Buffer.from(content).equals(bytes)) {
            summary.skipped++;
            continue;
          }
          if (!old) {
            await insertNote(client, user, key, content, checksum);
            summary.added++;
          } else {
            await client.query(
              `UPDATE vault_notes SET content=$3, checksum=$4, relation_index_checksum=NULL,link_targets=NULL,updated_at=now()
              WHERE id=$1 AND user_id=$2`,
              [old.id, user, content, checksum],
            );
            await client.query(
              "UPDATE source_assets SET extracted_text=$3, byte_size=$4 WHERE id=$1 AND user_id=$2",
              [old.source_asset_id, user, content, bytes.length],
            );
            summary.updated++;
          }
        }
      }
      await visit(vault.root, vault.prefix);
      summary.missing += known.size;
      const inserted = await client.query(
        "INSERT INTO vault_folders(user_id,path) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING",
        [user, dirs],
      );
      summary.folders += inserted.rowCount ?? 0;
    }
    return summary;
  });
}
