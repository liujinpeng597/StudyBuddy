import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { query } from "@studybuddy/db";

type Revision = { id: string; checksum: string };
type Entry = { key: number; checksum: string };

function start(exe: string, owner: string) {
  const child = spawn(exe, [], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout });
  const closed = new AbortController();
  const stop = () => {
    closed.abort();
    if (child.exitCode === null && !child.killed) child.kill();
  };
  child.once("error", stop);
  child.once("exit", stop);
  child.stdin.on("error", stop);
  child.stdout.on("error", stop);
  const entries = new Map<string, Entry>();
  const ids = new Map<number, string>();
  let serial = 0;

  async function search(text: string) {
    // Only metadata crosses the DB boundary on warm searches. The DB remains authoritative.
    const { rows } = await query<Revision & { bytes: number }>(
      "SELECT id, checksum, octet_length(content) AS bytes FROM vault_notes WHERE user_id=$1 ORDER BY updated_at DESC, id", [owner]
    );
    if (rows.reduce((sum, row) => sum + row.bytes, 0) > 128 * 1024 * 1024) throw Error("Index budget exceeded");
    const current = new Map(rows.map(row => [row.id, row.checksum]));
    const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(10000)]);
    async function write(data: string) {
      signal.throwIfAborted();
      if (!child.stdin.write(data)) await once(child.stdin, "drain", {signal});
    }
    for (const [id, entry] of entries) {
      if (current.get(id) === entry.checksum) continue;
      await write("D " + entry.key + "\n");
      ids.delete(entry.key);
      entries.delete(id);
    }
    const changes = rows.filter(row => !entries.has(row.id));
    for (let i = 0; i < changes.length;) {
      signal.throwIfAborted();
      const batch: string[] = [];
      let bytes = 0;
      while (i < changes.length && batch.length < 64 && bytes < 2 * 1024 * 1024) {
        const row = changes[i++]!;
        batch.push(row.id);
        bytes += row.bytes;
      }
      const result = await query<Revision & {body: string}>(
        "SELECT id, checksum, lower(content) AS body FROM vault_notes WHERE user_id=$1 AND id=ANY($2::uuid[])",
        [owner, batch]
      );
      const records = new Map(result.rows.map(row => [row.id, row]));
      for (const id of batch) {
        const row = records.get(id);
        if (!row || row.checksum !== current.get(id)) throw Error("Note changed during indexing");
        const key = ++serial;
        await write("P " + key + " " + Buffer.byteLength(row.body) + "\n" + row.body);
        ids.set(key, id);
        entries.set(id, { key, checksum: row.checksum });
      }
    }
    signal.throwIfAborted();
    const reply = once(lines, "line", { signal });
    child.stdin.write("Q " + text + "\n");
    const [line] = await reply as [string];
    if (!/^OK(?: \d+){0,12}$/.test(line)) throw Error("Invalid search response");
    return line.split(" ").slice(1).map(key => {
      const id = ids.get(Number(key));
      if (!id) throw Error("Unknown result");
      return id;
    });
  }
  return { owner, search, stop, closed: closed.signal };
}

let engine: ReturnType<typeof start> | undefined;
let busy = false;
let retryAt = 0;

export async function nativeMatches(owner: string, text: string) {
  const exe = process.env.KVALI_SEARCH_EXE;
  // One local workspace. Overlapping searches use SQL instead of queuing keystrokes.
  if (!exe || busy || Date.now() < retryAt) return null;
  busy = true;
  try {
    if (!engine || engine.closed.aborted || engine.owner !== owner) {
      engine?.stop();
      engine = start(exe, owner);
    }
    const {rows} = await query<{term:string}>("SELECT lower($1::text) AS term", [text]);
    // The child process protocol is line based. Fold whitespace so a pasted
    // newline can never be parsed as the next protocol command.
    const term = rows[0]!.term.replace(/\s+/g, " ").trim();
    if (!term) return [];
    return await engine.search(term);
  } catch {
    engine?.stop();
    engine = undefined;
    retryAt = Date.now() + 60000;
    return null;
  } finally {
    busy = false;
  }
}
