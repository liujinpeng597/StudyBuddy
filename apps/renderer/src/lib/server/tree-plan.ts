import { openChannel } from "@studybuddy/db";

type Plan = {
  paths: string[];
  folderCount: number;
  folders: { parent: number; name: string; id: string }[];
  parents: Uint32Array;
};

// One bounded snapshot. Titles, note IDs and import flags always come from the current query.
let last: Plan | undefined;

export async function treePlan(paths: string[], folderCount: number): Promise<Plan | undefined> {
  if (!process.env.KVALI_CORE_ID || paths.length > 100000) return;
  if (last && last.folderCount === folderCount && last.paths.length === paths.length &&
      paths.every((p, i) => p === last!.paths[i])) return last;
  let units = 0;
  for (const path of paths) {
    units += path.length + 1;
    if (units > 4 * 1024 * 1024 || path.includes("\0")) return;
  }
  if (!paths.length) return;
  let channel, timer;
  try {
    const frame = Buffer.allocUnsafe(12 + units * 2);
    frame.writeUInt32LE(units * 2);
    frame.writeUInt32LE(folderCount, 4);
    frame.writeUInt32LE(paths.length, 8);
    frame.write(paths.join("\0") + "\0", 12, "utf16le");
    channel = openChannel("tree");
    timer = setTimeout(channel.stop, 2000);
    channel.stdin.write(frame);
    // Pipe reads can split even the leading uint32. Read the exact frame before decoding.
    const chunks: Buffer[] = [];
    let bytes = 0, expected = 0;
    for await (const chunk of channel.stdout) {
      chunks.push(chunk);
      bytes += chunk.length;
      if (!expected && bytes >= 4) {
        const count = Buffer.concat(chunks, 4).readUInt32LE();
        if (count > 100000) return;
        expected = 4 * (1 + 4 * count + paths.length - folderCount);
      }
      if (expected && bytes >= expected) break;
    }
    if (!expected || bytes !== expected) return;
    const raw = Buffer.concat(chunks);
    const data = new Uint32Array(raw.buffer, raw.byteOffset, bytes / 4);
    const count = data[0]!;
    const folders: Plan["folders"] = [];
    let idUnits = 0;
    for (let i = 1; i <= 4 * count; i += 4) {
      const parent = data[i]!, path = paths[data[i + 1]!], start = data[i + 2]!, size = data[i + 3]!;
      if (parent > folders.length || !path || !size || start + size > path.length) return;
      const name = path.slice(start, start + size);
      const id = (parent ? folders[parent - 1]!.id + "/" : "folder:") + name;
      idUnits += id.length;
      if (idUnits > 8 * 1024 * 1024) return;
      folders.push({ parent, name, id });
    }
    const parents = data.slice(1 + 4 * count);
    if (parents.some(n => n > count)) return;
    last = { paths, folderCount, folders, parents };
    return last;
  } catch {
    return;
  } finally {
    clearTimeout(timer);
    channel?.stop();
  }
}
