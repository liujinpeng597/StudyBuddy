import { once } from "node:events";
import { createInterface } from "node:readline";
import { openChannel } from "./core-channel.cjs";
import type { VaultRelationTerm } from "./vault-relations";

let retryAt = 0;

// One session per group. Fields are byte-framed so Markdown never becomes a command.
export async function nativeKeywords<T>(
  docs: T[], fields: (doc: T) => string[], stop: Set<string>,
): Promise<VaultRelationTerm[][] | undefined> {
  if (!process.env.KVALI_CORE_ID || Date.now() < retryAt || !docs.length) return;
  let channel: ReturnType<typeof openChannel> | undefined;
  try {
    channel = openChannel("keywords");
    const lines = createInterface({ input: channel.stdout });
    channel.stdin.write([...stop].join(" ") + "\n");
    const result: VaultRelationTerm[][] = [];
    for (let i = 0; i < docs.length; i += 32) {
      const batch = docs.slice(i, i + 32);
      const frames = [batch.length + "\n"];
      let bytes = 0;
      for (const doc of batch) {
        const parts = fields(doc);
        frames.push(parts.length + "\n");
        for (const part of parts) {
          const text = part.toLowerCase();
          const size = Buffer.byteLength(text);
          bytes += size;
          if (bytes > 8 * 1024 * 1024) return;
          frames.push(size + "\n", text);
        }
      }
      const signal = AbortSignal.any([channel.closed.signal, AbortSignal.timeout(5000)]);
      const reply = once(lines, "line", { signal });
      channel.stdin.write(frames.join(""));
      const rows: unknown = JSON.parse((await reply)[0]);
      if (!Array.isArray(rows) || rows.length !== batch.length) return;
      for (const row of rows) {
        if (!Array.isArray(row) || row.length > 48) return;
        const seen = new Set<string>();
        result.push(row.map(([term, weight]) => {
          if (typeof term !== "string" || !/^[\p{Script=Han}a-z0-9_+#]{2,40}$/u.test(term) ||
              seen.has(term) || !Number.isFinite(weight) || weight <= 0 || weight > 1)
            throw Error("Invalid keyword");
          seen.add(term);
          return { term, weight };
        }));
      }
    }
    return result;
  } catch {
    retryAt = Date.now() + 2000;
    return;
  } finally {
    channel?.stop();
  }
}
