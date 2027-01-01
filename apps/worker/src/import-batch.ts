import { openChannel } from "@studybuddy/db";

type Source = { storage_path: string; checksum: string };
const limit = 5 * 1024 * 1024;

// One bounded response per channel. A failed or truncated batch never supplies
// partial data: the worker retries in order through the regular storage adapter.
export async function readImportBatch(files: Source[]): Promise<Buffer[] | undefined> {
  if (!process.env.KVALI_CORE_ID || process.env.STORAGE_DRIVER !== "local" ||
      !files.length || files.length > 4 || files.some(file =>
        !/^[a-f0-9]{64}$/.test(file.checksum) || /[\r\n\0]/.test(file.storage_path))) return;
  let channel;
  try {
    channel = openChannel("import");
    const timeout = setTimeout(channel.stop, 10000);
    try {
      channel.stdin.write([files.length, ...files.flatMap(f => [f.checksum, f.storage_path])].join("\n") + "\n");
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of channel.stdout) {
        length += chunk.length;
        if (length > files.length * limit + 64) return;
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks, length);
      const end = data.indexOf(10);
      if (end <= 0 || end > 64) return;
      const sizes = data.toString("ascii", 0, end).trim().split(" ").map(Number);
      if (sizes.length !== files.length || sizes.some(n => !Number.isInteger(n) || n < 1 || n > limit) ||
          sizes.reduce((sum,n) => sum+n, end+1) !== length) return;
      let offset = end+1;
      return sizes.map(size => {
        const bytes = data.subarray(offset, offset+size);
        offset += size;
        return bytes;
      });
    } finally { clearTimeout(timeout); }
  } catch { return; }
  finally { channel?.stop(); }
}
