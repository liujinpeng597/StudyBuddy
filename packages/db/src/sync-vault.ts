import { archiveNote } from "./history";
import { nativeScan, type ScanFile } from "./native-scan";
import { realpath, readdir, readFile, lstat } from "node:fs/promises";
import path from "node:path";
import type { PoolClient } from "pg";
import { digest, stat, target, validPart, vaultIdentity, type LocalVault } from "./local-vault";
import { insertNote } from "./insert-note";
import { removeNote } from "./remove-note";
import { noteTitleFromPath } from "@studybuddy/core";
import { withUserTransaction } from "./client";

// Cache metadata only. A changed database checksum always forces a disk read.
const observed = new Map<string, string>();

// Keep the logical prefix stable so note IDs and references survive a root rename.
async function relocate(client: PoolClient, user: string, vault: LocalVault, root: string) {
  await client.query("UPDATE local_vaults SET root=$3 WHERE user_id=$1 AND vault_id=$2",
    [user, vault.vault_id, root]);
  vault.root = root;
  return vault;
}

async function rootMissing(root: string) {
  try {
    await lstat(root);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

async function renamedRoot(vault: LocalVault) {
  const parent = path.dirname(vault.root);
  let match: string | undefined;
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !validPart(entry.name)) continue;
    const candidate = path.join(parent, entry.name);
    try {
      if ((await vaultIdentity(candidate)) !== vault.vault_id) continue;
    } catch {
      continue;
    }
    if (match) return; // Multiple copies: require explicit folder selection.
    match = candidate;
  }
  return match;
}

async function attach(client: PoolClient, user: string, selected: string, vaults: LocalVault[]) {
  const root = await realpath(selected);
  const name = path.basename(root);
  if (!validPart(name)) throw Error("请选择普通知识文件夹");
  const existing = vaults.find((v) => v.root === root);
  if (existing) return existing;
  if (vaults.some((v) => root.startsWith(v.root + path.sep) || v.root.startsWith(root + path.sep)))
    throw Error("请勿重复打开包含关系的知识文件夹");
  const vault_id = await vaultIdentity(root, true);
  const linked = vaults.find(v => v.vault_id === vault_id);
  if (linked) {
    if (!(await rootMissing(linked.root))) throw Error("同一知识库已在其他路径打开");
    return relocate(client, user, linked, root);
  }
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

// Resolve only trusted watcher paths, with the same parent and symlink checks as saves.
// Ambiguous events must never turn a partial listing into a deletion snapshot.
async function changedFiles(vault: LocalVault, paths: Set<string>) {
  const files: { file: string; key: string }[] = [];
  const keys: string[] = [];
  for (const relative of paths) {
    if (!/\.(md|markdown)$/i.test(relative) || !relative.split("/").every(validPart)) return;
    const key = vault.prefix + "/" + relative;
    const file = await target(vault, key);
    const info = await stat(file);
    keys.push(key);
    if (!info) continue;
    if (!info.isFile() || info.isSymbolicLink() || (await realpath(file)) !== file) return;
    files.push({ file, key });
  }
  return { files, keys };
}

export function syncVaults(user: string, selected?: string, changes?: Map<string, Set<string>>) {
  return withUserTransaction(user, client => syncVaultsInTransaction(client, user, selected, changes));
}

export async function syncVaultsInTransaction(client: PoolClient, user: string, selected?: string, changes?: Map<string, Set<string>>) {
    const { rows } = await client.query<LocalVault>("SELECT * FROM local_vaults WHERE user_id=$1", [
      user,
    ]);
    const vaults = selected ? [await attach(client, user, selected, rows)] : rows;
    const summary = {
      count: vaults.length,
      prefix: selected ? vaults[0]?.prefix : undefined,
      added: 0,
      updated: 0,
      updatedIds: [] as string[],
      removed: [] as string[],
      renamed: [] as { id: string; title: string; relativePath: string }[],
      skipped: 0,
      folders: 0,
      staleFolders: [] as string[],
      offline: 0,
      relocated: false,
      incrementalFiles: 0,
      nativeScans: 0,
    };
    for (const vault of vaults) {
      const paths = changes?.get(vault.vault_id);
      if (changes && !paths) continue;
      let root: string | undefined;
      try {
        root = await realpath(vault.root).then(canonical =>
          canonical.toLowerCase() === vault.root.toLowerCase() ? canonical : undefined,
          async error => {
            if (selected || error.code !== "ENOENT") throw error;
            const candidate = await renamedRoot(vault);
            return candidate && await rootMissing(vault.root) ? candidate : undefined;
          },
        );
        if (!root || (await vaultIdentity(root)) !== vault.vault_id)
          throw Error("知识库标识不匹配");
      } catch (error) {
        if (selected) throw error;
        summary.offline++;
        continue;
      }
      const relocated = root !== vault.root;
      if (relocated) {
        await relocate(client, user, vault, root);
        summary.relocated = true;
      }
      let delta = paths && !relocated ? await changedFiles(vault, paths) : undefined;
      // A deleted folder may itself have a Markdown extension.
      if (delta && delta.keys.length !== delta.files.length) {
        const folders = await client.query(
          "SELECT 1 FROM vault_folders WHERE user_id=$1 AND lower(path)=ANY($2::text[]) LIMIT 1",
          [user, delta.keys.map(key => key.toLowerCase())],
        );
        if (folders.rowCount) delta = undefined;
      }
      if (delta) summary.incrementalFiles += delta.keys.length;
      const notes = await client.query<{
        id: string;
        relative_path: string;
        checksum: string;
        source_asset_id: string;
      }>(
        // Snapshot without row locks: the scan below does disk I/O and must
        // not block note saves. Every write is guarded by the snapshot checksum.
        "SELECT id,relative_path,checksum,source_asset_id FROM vault_notes WHERE user_id=$1 AND " +
          (delta ? "lower(relative_path)=ANY($2::text[])" : "starts_with(relative_path,$2)"),
        [user, delta ? delta.keys.map(key => key.toLowerCase()) : vault.prefix + "/"],
      );
      const known = new Map(notes.rows.map((row) => [row.relative_path.toLowerCase(), row]));
      const snapshot = delta ? undefined : await nativeScan(vault, notes.rows, observed);
      const dirs = snapshot?.dirs ?? [];
      const files: ScanFile[] = snapshot?.files ?? [];
      const skippedPaths = snapshot?.skippedPaths ?? [];
      async function visit(dir: string, relative: string) {
        if ((await realpath(dir)) !== dir) throw Error("知识文件夹路径已变化");
        dirs.push(relative);
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name);
          const key = relative + "/" + entry.name;
          if (!validPart(entry.name) || entry.isSymbolicLink()) {
            skippedPaths.push(key.toLowerCase());
            continue;
          }
          if (entry.isDirectory()) {
            await visit(file, key);
            continue;
          }
          if (!entry.isFile() || !/\.(md|markdown)$/i.test(entry.name)) continue;
          files.push({ file, key });
        }
      }
      if (delta) files.push(...delta.files);
      else if (snapshot) summary.nativeScans++;
      else await visit(vault.root, vault.prefix);
      const disk = new Set(files.map((f) => f.key.toLowerCase()));
      // Skipped paths are already lowercase. Walking parents keeps this O(depth)
      // instead of scanning every skipped path for every note and folder.
      const skippedSet = new Set(skippedPaths);
      const ignored = (key: string) => {
        const lower = key.toLowerCase();
        if (skippedSet.has(lower)) return true;
        for (let slash = lower.indexOf("/"); slash !== -1; slash = lower.indexOf("/", slash + 1)) {
          if (skippedSet.has(lower.slice(0, slash))) return true;
        }
        return false;
      };
      const missing = notes.rows.filter(
        (n) => !disk.has(n.relative_path.toLowerCase()) && !ignored(n.relative_path.toLowerCase()),
      );
      const byHash = new Map<string, (typeof notes.rows)[number] | null>();
      for (const row of missing) byHash.set(row.checksum, byHash.has(row.checksum) ? null : row);
      const moved = new Set<string>();
      for (const { file, key, revision } of files) {
        const existing = known.get(key.toLowerCase());
        let stamp: string;
        let checksum: string;
        let bytes: Buffer;
        if (revision) {
          if (revision === "large") {
            summary.skipped++;
            continue;
          }
          stamp = revision.slice(0, -65);
          checksum = revision.slice(-64);
          if (existing?.relative_path === key && existing.checksum === checksum) {
            if (observed.size >= 30000) observed.clear();
            observed.set(existing.id, revision);
            continue;
          }
          // Revalidate changed files before committing any content from the snapshot.
          const info = await lstat(file);
          if (!info.isFile() || info.size > 5 * 1024 * 1024 || (await realpath(file)) !== file)
            throw Error("知识文件路径已变化");
          bytes = await readFile(file);
          if (digest(bytes) !== checksum) throw Error("扫描期间笔记已变化，请刷新");
        } else {
          const info = await lstat(file);
          if (!info.isFile() || info.size > 5 * 1024 * 1024) {
            summary.skipped++;
            continue;
          }
          stamp = [info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":");
          if (existing?.relative_path === key &&
              observed.get(existing.id) === stamp + ":" + existing.checksum) continue;
          bytes = await readFile(file);
          checksum = digest(bytes);
        }
        const old = existing ?? byHash.get(checksum);
        if (observed.size >= 30000) observed.clear();
        if (old) observed.set(old.id, stamp + ":" + checksum);
        if (old && old.relative_path !== key) {
          const title = noteTitleFromPath(key);
          const renamed = await client.query(
            `UPDATE vault_notes SET relative_path=$3,title=$4,relation_index_checksum=NULL,updated_at=now()
              WHERE user_id=$1 AND id=$2 AND checksum=$5 AND relative_path=$6`,
            [user, old.id, key, title, old.checksum, old.relative_path],
          );
          // The note changed after the snapshot; let the next sync reconcile.
          if (!renamed.rowCount) continue;
          await client.query(
            "UPDATE source_assets SET relative_path=$3,file_name=$4 WHERE user_id=$1 AND id=$2",
            [user, old.source_asset_id, key, path.basename(file)],
          );
          moved.add(old.id);
          byHash.delete(old.checksum);
          summary.renamed.push({ id: old.id, title, relativePath: key });
        }
        if (old?.checksum === checksum) continue;
        const content = bytes.toString("utf8");
        if (content.includes("\0") || !Buffer.from(content).equals(bytes)) {
          summary.skipped++;
          continue;
        }
        if (!old) {
          const insertedNote = await insertNote(client, user, key, content, checksum);
          observed.set(insertedNote.id, stamp + ":" + checksum);
          summary.added++;
        } else {
          const previous = await client.query(
            "SELECT content FROM vault_notes WHERE id=$1 AND user_id=$2 AND checksum=$3 AND relative_path=$4 FOR UPDATE",
            [old.id,user,old.checksum,key]);
          if (!previous.rowCount) continue;
          await archiveNote(client,user,old.id,previous.rows[0].content,content,true);
          const updated = await client.query(
            `UPDATE vault_notes SET content=$3, checksum=$4, relation_index_checksum=NULL,link_targets=NULL,updated_at=now()
              WHERE id=$1 AND user_id=$2 AND checksum=$5 AND relative_path=$6`,
            [old.id, user, content, checksum, old.checksum, key],
          );
          if (!updated.rowCount) continue;
          await client.query(
            "UPDATE source_assets SET extracted_text=$3, byte_size=$4 WHERE id=$1 AND user_id=$2",
            [old.source_asset_id, user, content, bytes.length],
          );
          summary.updated++;
          summary.updatedIds.push(old.id);
        }
      }
      // Re-check the root after traversal. Never reconcile an incomplete or disconnected vault.
      if ((await vaultIdentity(vault.root)) !== vault.vault_id) throw Error("知识库标识已变化");
      for (const row of missing) {
        if (moved.has(row.id)) continue;
        // Re-check under a short row lock: a concurrent save may have edited
        // or recreated the file after the snapshot was taken.
        const current = await client.query<{ checksum: string }>(
          "SELECT checksum FROM vault_notes WHERE id=$1 AND user_id=$2 AND relative_path=$3 FOR UPDATE",
          [row.id, user, row.relative_path],
        );
        if (!current.rows[0] || current.rows[0].checksum !== row.checksum) continue;
        const parts = row.relative_path.split("/");
        if (parts.length < 2) continue;
        if (await stat(path.join(vault.root, ...parts.slice(1)))) continue;
        await removeNote(client, user, row.id, row.source_asset_id);
        observed.delete(row.id);
        summary.removed.push(row.id);
      }
      if (delta) continue; // folder reconciliation requires a complete directory listing
      const previous = await client.query<{ path: string }>(
        "SELECT path FROM vault_folders WHERE user_id=$1 AND (path=$2 OR starts_with(path,$3))",
        [user, vault.prefix, vault.prefix + "/"],
      );
      const added = new Set(dirs);
      const stale: string[] = [];
      for (const { path } of previous.rows) {
        if (!added.delete(path) && !ignored(path.toLowerCase())) stale.push(path);
      }
      if (stale.length) {
        summary.staleFolders.push(...stale);
        await client.query("DELETE FROM vault_folders WHERE user_id=$1 AND path=ANY($2::text[])", [
          user,
          stale,
        ]);
        summary.folders += stale.length;
      }
      if (!added.size) continue;
      const inserted = await client.query(
        "INSERT INTO vault_folders(user_id,path) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING",
        [user, [...added]],
      );
      summary.folders += inserted.rowCount ?? 0;
    }
    return summary;
}
