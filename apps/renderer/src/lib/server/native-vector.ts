import { cacheDirectory } from "./native-search";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { openChannel, query } from "@studybuddy/db";

type Row = { id: string; embedding: number[] };
type Node = Row & { canonical_title: string; summary: string; module_name: string | null };

function valid(value: unknown, dim: number): value is number[] {
  return Array.isArray(value) && value.length === dim &&
    value.every(x => Number.isFinite(x) && Number.isFinite(Math.fround(x))) &&
    value.some(x => Math.fround(x) !== 0);
}

async function revision(owner: string) {
  const result = await query<{ revision: string }>(
    "SELECT revision::text FROM knowledge_vector_heads WHERE user_id=$1", [owner],
  );
  return result.rows[0]?.revision ?? "0";
}

async function start(owner: string, dim: number) {
  const channel = openChannel("vector", await cacheDirectory(owner + "\0" + dim, "vector"));
  const lines = createInterface({ input: channel.stdout });
  let ids: string[] = [];
  let version = "";
  channel.stdin.write(dim + "\n");
  async function send(command: string, values?: Float32Array) {
    const signal = AbortSignal.any([channel.closed.signal, AbortSignal.timeout(30000)]);
    const response = once(lines, "line", { signal });
    channel.stdin.write(command + "\n");
    if (values?.length) channel.stdin.write(Buffer.from(values.buffer, values.byteOffset, values.byteLength));
    return (await response)[0] as string;
  }
  async function sync(next: string) {
    if (next === version) return;
    // ponytail: compare fingerprints on revision changes; use a journal if this scan dominates.
    const { rows } = await query<{ id: string; key: string }>(
      "SELECT id, encode(sha256(convert_to(id::text || ':' || embedding::text,'UTF8')),'hex') AS key " +
      "FROM knowledge_nodes WHERE user_id=$1 AND embedding IS NOT NULL ORDER BY id LIMIT 50001", [owner],
    );
    if (rows.length > 50000 || rows.length * dim > 16777216) throw Error("Vector index budget exceeded");
    const mask = await send(["M " + rows.length, ...rows.map(row => row.key)].join("\n"));
    if (!/^M [01]*$/.test(mask) || mask.length !== rows.length + 2) throw Error("Invalid vector manifest");
    const missing = rows.filter((_, i) => mask[i+2] === "1");
    for (let i = 0; i < missing.length; i += 128) {
      const batch = missing.slice(i, i + 128);
      const result = await query<Row>(
        "SELECT id, embedding FROM knowledge_nodes WHERE user_id=$1 AND id=ANY($2::uuid[])",
        [owner, batch.map(row => row.id)],
      );
      const byId = new Map(result.rows.map(row => [row.id, row.embedding]));
      const values = new Float32Array(batch.length * dim);
      let offset = 0;
      const flags = batch.map(({ id }) => {
        const vector = byId.get(id);
        if (!valid(vector, dim)) return "0";
        values.set(vector, offset);
        offset += dim;
        return "1";
      });
      if (await send(flags.join(""), values.subarray(0, offset)) !== "A") throw Error("Vector batch rejected");
    }
    if (await revision(owner) !== next || await send("C") !== "C") throw Error("Vector snapshot changed");
    ids = rows.map(row => row.id);
    version = next;
  }
  async function nearest(vector: number[]) {
    if (!ids.length) return [];
    const line = await send("Q", Float32Array.from(vector));
    if (!/^Q(?: \d+){0,64}$/.test(line)) throw Error("Invalid vector response");
    return line.split(" ").slice(1).map(key => {
      const id = ids[Number(key)];
      if (!id) throw Error("Unknown vector ID");
      return id;
    });
  }
  return { owner, dim, sync, nearest, stop: channel.stop, closed: channel.closed.signal };
}

let engine: Awaited<ReturnType<typeof start>> | undefined;
let busy = false;
let retryAt = 0;

async function candidates(owner: string, vector: number[]) {
  if (!process.env.KVALI_CORE_ID || busy || Date.now() < retryAt || vector.length > 8192) return null;
  busy = true;
  try {
    const version = await revision(owner);
    if (!engine || engine.closed.aborted || engine.owner !== owner ||
        engine.dim !== vector.length) {
      engine?.stop();
      engine = await start(owner, vector.length);
    }
    await engine.sync(version);
    const ids = await engine.nearest(vector);
    if (await revision(owner) !== version) {
      engine.stop();
      return null;
    }
    return ids;
  } catch {
    engine?.stop();
    engine = undefined;
    retryAt = Date.now() + 5000;
    return null;
  } finally {
    busy = false;
  }
}

function cosine(a: number[], b: number[]) {
  let dot = 0, left = 0, right = 0;
  for (let i = 0; i < a.length; ++i) {
    dot += a[i]! * b[i]!;
    left += a[i]! ** 2;
    right += b[i]! ** 2;
  }
  return dot / (Math.sqrt(left) * Math.sqrt(right) || 1);
}

// Rerank candidates with stored precision. A failed native session uses the full scan.
export async function semanticMatches(owner: string, vector: number[]) {
  if (!valid(vector, vector.length)) return [];
  const ids = await candidates(owner, vector);
  if (ids?.length === 0) return [];
  const { rows } = await query<Node>(
    "SELECT n.id, n.canonical_title, n.summary, n.embedding, m.name AS module_name " +
    "FROM knowledge_nodes n LEFT JOIN knowledge_modules m ON m.id = n.module_id " +
    "WHERE n.user_id=$1 AND n.embedding IS NOT NULL AND ($2::uuid[] IS NULL OR n.id=ANY($2))",
    [owner, ids],
  );
  return rows.filter(row => valid(row.embedding, vector.length))
    .map(node => ({ node, score: cosine(vector, node.embedding) }))
    .filter(hit => hit.score > 0.55)
    .sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id))
    .map(hit => hit.node);
}
