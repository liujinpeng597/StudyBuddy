import { createHash } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";

import { once } from "node:events";
import { createInterface } from "node:readline";
import { query, openChannel } from "@studybuddy/db";

type Revision = { id: string; checksum: string };
type Change = { id: string; checksum: string | null; bytes: number };
import { indexPlan } from "./index-manager";

export async function cacheDirectory(owner: string, kind: "search" | "vector" = "search") {
  const root = process.env.KVALI_SEARCH_CACHE_ROOT;
  if (!root || process.platform !== "win32") return;
  const dir = path.join(root, kind + "-v1-" + createHash("sha256").update(owner).digest("hex").slice(0, 24));
  try {
    await mkdir(dir, { recursive: true });
    if (await realpath(dir) === dir) return dir;
  } catch {
    // Read-only data directories still support the memory-only index.
  }
}

async function start(owner: string) {
  const cache = await cacheDirectory(owner);
  const { stdin, stdout, closed, stop } = openChannel("search", cache);
  const lines = createInterface({ input: stdout });
  let cursor = -1;

  function revision(row: Revision) {
    // Keep a note in the same shard when its checksum changes.
    return row.id[0]!.toLowerCase() + createHash("sha256")
      .update(owner + "\0" + row.id + "\0" + row.checksum).digest("hex");
  }

  async function search(text: string, head: number, rows: Change[]) {
    const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(10000)]);
    async function write(data: string) {
      signal.throwIfAborted();
      if (!stdin.write(data)) await once(stdin, "drain", { signal });
    }
    if (head !== cursor) {
      if (rows.reduce((sum, row) => sum + row.bytes, 0) > 128 * 1024 * 1024)
        throw Error("Index budget exceeded");
      const manifest = rows.map(({ id, checksum }) =>
        id + " " + (checksum === null ? "-" : revision({ id, checksum })) + "\n");
      const reply = once(lines, "line", { signal });
      stdin.write("M " + cursor + " " + head + " " + rows.length + "\n" + manifest.join(""));
      const [mask] = await reply as [string];
      if (!/^M [01]*$/.test(mask) || mask.length !== rows.length + 2)
        throw Error("Invalid search manifest response");
      const changes = rows.filter((_, i) => mask[i + 2] === "1");
      for (let i = 0; i < changes.length;) {
        signal.throwIfAborted();
        const batch: Change[] = [];
        let bytes = 0;
        while (i < changes.length && batch.length < 64 && bytes < 2 * 1024 * 1024) {
          const row = changes[i++]!;
          batch.push(row);
          bytes += row.bytes;
        }
        const result = await query<Revision & { body: string }>(
          "SELECT id, checksum, lower(content) AS body FROM vault_notes WHERE user_id=$1 AND id=ANY($2::uuid[])",
          [owner, batch.map(row => row.id)]
        );
        const records = new Map(result.rows.map(row => [row.id, row]));
        for (const change of batch) {
          const row = records.get(change.id);
          if (!row || row.checksum !== change.checksum) throw Error("Note changed during indexing");
          await write("A " + Buffer.byteLength(row.body) + "\n" + row.body);
        }
      }
    }
    signal.throwIfAborted();
    const reply = once(lines, "line", { signal });
    stdin.write("V " + head + " " + text + "\n");
    const [line] = await reply as [string];
    if (!/^OK(?: [0-9a-f-]{36}){0,12}$/.test(line)) throw Error("Invalid search response");
    cursor = head;
    return line.split(" ").slice(1);
  }
  return { owner, search, stop, closed: closed.signal, get cursor() { return cursor; } };
}

let engine: Awaited<ReturnType<typeof start>> | undefined;
export async function fuseRanks(ranks: [number, number, number][]) {
  if (process.env.KVALI_CORE_ID) {
    let channel: ReturnType<typeof openChannel> | undefined;
    try {
      channel = openChannel("rrf");
      const lines = createInterface({ input: channel.stdout });
      const signal = AbortSignal.any([channel.closed.signal, AbortSignal.timeout(2000)]);
      const reply = once(lines, "line", { signal });
      channel.stdin.write([ranks.length, ...ranks.flat()].join(" ") + "\n");
      const [line] = await reply as [string];
      const order = line.split(" ").slice(1).map(Number);
      if (/^R(?: \d+)+$/.test(line) && order.length === ranks.length &&
          new Set(order).size === ranks.length && order.every(i => i < ranks.length))
        return { order, native: true };
    } catch {
      // Keep ranking available if the core restarts between retrieval and fusion.
    } finally {
      channel?.stop();
    }
  }
  const score = (rank: number) => rank ? 1 / (60 + rank) : 0;
  const order = ranks.map(([lexical, semantic, exact], i) =>
    ({ i, exact, value: score(lexical) + score(semantic) }))
    .sort((a,b) => b.exact - a.exact || b.value - a.value)
    .map(hit => hit.i);
  return { order, native: false };
}

let busy = false;
let retryAt = 0;

export async function nativeMatches(owner: string, text: string) {
  const available = process.env.KVALI_CORE_ID || process.env.KVALI_SEARCH_EXE;
  // One local workspace. Overlapping searches use SQL instead of queuing keystrokes.
  if (!available || busy || Date.now() < retryAt) return null;
  busy = true;
  try {
    // A warm query needs only one indexed revision lookup, folded into normalization.
    const { rows: [state] } = await query<{ term: string; head: string }>(
      "SELECT lower($1::text) AS term, COALESCE((SELECT revision FROM vault_search_heads WHERE user_id=$2),0)::text AS head",
      [text, owner]
    );
    const term = state!.term.replace(/\s+/g, " ").trim();
    if (!term) return [];
    const head = Number(state!.head);
    if (!Number.isSafeInteger(head) || head < 0) throw Error("Invalid search revision");
    let changes: Change[] | undefined;
    if (engine && !engine.closed.aborted && engine.owner === owner) {
      const plan = await indexPlan(owner,"search",engine.cursor,head);
      if (plan) changes = plan.ids.length ? (await query<Change>(
        `SELECT ids.id,n.checksum,COALESCE(octet_length(n.content),0) AS bytes
           FROM unnest($2::uuid[]) AS ids(id)
           LEFT JOIN vault_notes n ON n.user_id=$1 AND n.id=ids.id
          ORDER BY n.updated_at DESC,ids.id`,[owner,plan.ids])).rows : [];
    }
    if (!engine || !changes) {
      engine?.stop();
      engine = await start(owner);
      changes = (await query<Change>(
        "SELECT id, checksum, octet_length(content) AS bytes FROM vault_notes WHERE user_id=$1 ORDER BY updated_at DESC, id",
        [owner]
      )).rows;
    }
    return await engine.search(term, head, changes);
  } catch {
    engine?.stop();
    engine = undefined;
    retryAt = Date.now() + (process.env.KVALI_CORE_ID ? 2000 : 60000);
    return null;
  } finally {
    busy = false;
  }
}
