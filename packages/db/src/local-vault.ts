import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import type { PoolClient } from "pg";

export type LocalVault = { prefix: string; root: string; vault_id: string };
export function digest(content: string | Buffer) {
  return createHash("sha256").update(content).digest("hex");
}

export function validPart(name: string) {
  return (
    !!name &&
    name === name.trim() &&
    !name.startsWith(".") &&
    !/[<>:"/\\|?*]|[. ]$/.test(name) &&
    !Array.from(name).some(char => char.charCodeAt(0) < 32) &&
    name.toLowerCase() !== "node_modules" &&
    !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
  );
}

export async function stat(file: string) {
  try {
    return await lstat(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

export async function directory(parent: string, name: string, create = false) {
  const dir = path.join(parent, name);
  if (create && !(await stat(dir))) await mkdir(dir);
  const info = await stat(dir);
  if (!info?.isDirectory() || info.isSymbolicLink() || (await realpath(dir)) !== dir)
    throw Error("目录不可用或包含链接，请检查知识文件夹");
  return dir;
}

export async function vaultIdentity(root: string, create = false) {
  if ((await realpath(root)) !== root) throw Error("知识文件夹位置已变更");
  const meta = await directory(root, ".kvali", create);
  const file = path.join(meta, "vault.json");
  const info = await stat(file);
  if (!info && create) {
    const id = randomUUID();
    await writeFile(file, JSON.stringify({ version: 1, id }, null, 2) + "\n", { flag: "wx" });
    return id;
  }
  if (!info?.isFile() || info.size > 4096) throw Error("知识库标识文件无效");
  const config = JSON.parse(await readFile(file, "utf8"));
  if (
    config.version !== 1 ||
    typeof config.id !== "string" ||
    !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(config.id)
  )
    throw Error("无法识别此版本的知识库");
  return config.id as string;
}

export async function target(vault: LocalVault, relative: string, createParents = false) {
  const [prefix, ...parts] = relative.split("/");
  if (prefix !== vault.prefix || !parts.length || !parts.every(validPart))
    throw Error("不能修改知识库根目录或隐藏文件");
  const name = parts.pop()!;
  let dir = vault.root;
  for (const part of parts) dir = await directory(dir, part, createParents);
  return path.join(dir, name);
}

type Change =
  | { kind: "create"; content: string }
  | { kind: "folder" }
  | { kind: "trashFolder"; id: string }
  | { kind: "save"; checksum: string; content: string }
  | { kind: "trash"; id: string; checksum: string }
  | { kind: "move"; to: string; folder: boolean };

export async function writeLocal(
  client: PoolClient,
  user: string,
  relative: string,
  change: Change,
) {
  const source = relative.split("/")[0]!;
  const dest = change.kind === "move" ? change.to.split("/")[0]! : source;
  const { rows } = await client.query<LocalVault>(
    "SELECT * FROM local_vaults WHERE user_id=$1 AND lower(prefix) IN (lower($2),lower($3))",
    [user, source, dest],
  );
  const vault = rows[0];
  if (!vault) return;
  if (source !== dest) throw Error("暂不支持跨知识库移动，请在知识文件夹内操作");
  if ((await vaultIdentity(vault.root)) !== vault.vault_id)
    throw Error("知识库标识已变更，已停止写入");
  const file = await target(vault, relative, change.kind === "create");
  const isFolder = change.kind === "trashFolder" || change.kind === "folder" || (change.kind === "move" && change.folder);
  if (!isFolder && !/\.(md|markdown)$/i.test(file)) throw Error("仅支持 Markdown 笔记");
  const current = await stat(file);
  if (change.kind === "create" || change.kind === "folder") {
    if (current) throw Error("磁盘中已有同名文件，请刷新知识库");
    if (change.kind === "folder") await mkdir(file);
    else await writeFile(file, change.content, { flag: "wx" });
    return;
  }
  if (
    !current ||
    current.isSymbolicLink() ||
    !(isFolder ? current.isDirectory() : current.isFile())
  )
    throw Error("原文件已移动或不可用，请刷新知识库");
  if (change.kind === "move") {
    const next = await target(vault, change.to);
    if (!isFolder && !/\.(md|markdown)$/i.test(next)) throw Error("仅支持 Markdown 笔记");
    const destination = await stat(next);
    // Windows/macOS file systems are case-insensitive: a case-only rename
    // resolves to the source file itself and must not be reported as a
    // duplicate. Compare file identity instead of path strings.
    if (
      destination &&
      (destination.dev !== current.dev || destination.ino !== current.ino)
    )
      throw Error("磁盘中已有同名文件");
    await rename(file, next);
    return;
  }
  if (change.kind === "trashFolder") {
    const trash = await directory(path.join(vault.root, ".kvali"), "trash", true);
    await rename(file, path.join(trash, change.id + "-" + path.basename(file)));
    return;
  }
  if (current.size > 5 * 1024 * 1024 || digest(await readFile(file)) !== change.checksum)
    throw Error("文件已被外部修改，已阻止覆盖。请复制草稿后刷新知识库");
  if (change.kind === "trash") {
    const trash = await directory(path.join(vault.root, ".kvali"), "trash", true);
    await rename(file, path.join(trash, change.id + "-" + path.basename(file)));
    return;
  }
  const temp = path.join(path.dirname(file), "." + randomUUID() + ".tmp");
  await writeFile(temp, change.content, { flag: "wx" });
  try {
    if (digest(await readFile(file)) !== change.checksum)
      throw Error("文件已被外部修改，已阻止覆盖");
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
}
