import { createInterface } from "node:readline";
import path from "node:path";
import { openChannel } from "./core-channel.cjs";
import { validPart, type LocalVault } from "./local-vault";

export type ScanFile = { key: string; file: string; revision?: string };
type Known = { id: string; relative_path: string; checksum: string };

export async function nativeScan(vault: LocalVault, notes: Known[], observed: Map<string, string>) {
  if (process.platform !== "win32" || !process.env.KVALI_CORE_ID) return;
  let channel: ReturnType<typeof openChannel> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    channel = openChannel("scan", vault.root);
    timer = setTimeout(channel.stop, 60000);
    const lines = createInterface({ input: channel.stdout });
    const cache: string[] = [];
    for (const row of notes) {
      const revision = observed.get(row.id);
      if (revision?.startsWith("n:") && revision.endsWith(":" + row.checksum)) {
        const relative = row.relative_path.slice(vault.prefix.length + 1);
        if (relative.split("/").every(validPart)) cache.push(revision + "\t" + relative + "\n");
      }
    }
    channel.stdin.end(cache.join("") + "\n");

    const dirs = [vault.prefix];
    const folders = new Set([""]);
    const seen = new Set<string>();
    const files: ScanFile[] = [];
    const skippedPaths: string[] = [];
    for await (const line of lines) {
      if (line === "END\t" + seen.size) {
        // Preserve the original depth-first order for ambiguous rename candidates.
        const order = new Map(files.map(f => [f, Buffer.from(f.key.replaceAll("/", "\0"))]));
        files.sort((a, b) => Buffer.compare(order.get(a)!, order.get(b)!));
        return { dirs, files, skippedPaths };
      }
      const fields = line.split("\t");
      const [kind, relative, revision] = fields;
      if (fields.length !== 3 || !relative || relative.startsWith("/") || seen.has(relative)) return;
      seen.add(relative);
      const slash = relative.lastIndexOf("/");
      const name = relative.slice(slash + 1);
      if (!folders.has(relative.slice(0, Math.max(0, slash))) || !name || name.includes("\\") || name.includes(":") || name.includes("\0")) return;
      const key = vault.prefix + "/" + relative;
      if (kind === "S") {
        skippedPaths.push(key.toLowerCase());
        continue;
      }
      if (!validPart(name)) return;
      if (kind === "D") {
        folders.add(relative);
        dirs.push(key);
      } else {
        if (!/\.(md|markdown)$/i.test(name)) return;
        if (kind === "F" && !/^n:(?:\d+:){6}[a-f0-9]{64}$/.test(revision ?? "")) return;
        if (kind !== "F" && kind !== "L") return;
        files.push({ key, file: path.join(vault.root, relative), revision: kind === "L" ? "large" : revision });
      }
    }
  } catch {
    // An incomplete snapshot is never evidence of deletion. Fall back to a full local walk.
  } finally {
    clearTimeout(timer);
    channel?.stop();
  }
}
