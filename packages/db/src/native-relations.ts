import { openChannel } from "./core-channel.cjs";
import { once } from "node:events";
import { createInterface } from "node:readline";
import type { VaultRelationTerm } from "./vault-relations";

type Document = { id: string; terms: VaultRelationTerm[]; title?: string };
type Match = { source: string; target: string; score: number; shared: VaultRelationTerm[] };

// Stable IDs keep an insertion near the start from invalidating later topics.
// Resolve collisions within the request so distinct terms can never match.
function numericId(value: string) {
  let id = 2166136261;
  for (let i = 0; i < value.length; i++) id = Math.imul(id ^ value.charCodeAt(i), 16777619);
  return id >>> 1;
}

function start() {
  const channel = openChannel("relations");
  return { ...channel, lines: createInterface({ input: channel.stdout }) };
}

let engine: ReturnType<typeof start> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let busy = false;
let retryAt = 0;

// One request per pipe. On contention or failure the caller uses its original TS implementation.
export async function nativeRelations(mode: "G" | "N", docs: Document[], seen = new Set<string>()) {
  const available = process.env.KVALI_CORE_ID || process.env.KVALI_RELATIONS_EXE;
  if (!available || busy || Date.now() < retryAt || docs.length < 2 || docs.length > 20000) return null;
  busy = true;
  clearTimeout(idle);
  try {
    const ids = new Map(docs.map((doc, i) => [doc.id, i]));
    const order = new Map([...ids.keys()].sort(mode === "N" ? (a,b) => a.localeCompare(b) : undefined)
      .map((id, i) => [id, i]));
    const words = new Map<number, string>();
    const blocked: string[] = [];
    for (const pair of seen) {
      const [a, b] = pair.split("|");
      if (a && b && ids.has(a) && ids.has(b)) blocked.push(ids.get(a) + " " + ids.get(b));
    }
    const rows = docs.map(doc => {
      const tokens = doc.terms.map(({ term, weight }) => {
        let id = numericId(term);
        while (words.has(id) && words.get(id) !== term) id = (id + 1) & 0x7fffffff;
        words.set(id, term);
        return [id, weight, doc.title?.includes(term) ? 1 : 0].join(" ");
      });
      return [order.get(doc.id), tokens.length, ...tokens].join(" ");
    });
    const command = mode === "G" ? "I " + numericId(docs[0]!.id) : mode;
    if (!engine || engine.closed.signal.aborted) engine = start();
    const signal = AbortSignal.any([engine.closed.signal, AbortSignal.timeout(3000)]);
    const reply = once(engine.lines, "line", { signal });
    engine.stdin.write([command, docs.length, blocked.length, ...rows, ...blocked].join(" ") + "\n");
    const [line] = await reply;
    const results = JSON.parse(mode === "G" ? line.slice(line.indexOf(" ") + 1) : line);
    if (!Array.isArray(results) || results.length > (mode === "N" ? 4 : docs.length))
      throw Error("Invalid relation count");
    return results.map(([a, b, score, terms]): Match => {
      if (!docs[a] || !docs[b] || a === b || !Number.isFinite(score) || !terms.length)
        throw Error("Invalid relation");
      const shared = terms.map(([id, weight]: [number, number]) => {
        const term = words.get(id);
        if (!term || !Number.isFinite(weight)) throw Error("Invalid evidence");
        return { term, weight: Number(weight.toFixed(4)) };
      });
      return { source: docs[a].id, target: docs[b].id, score, shared };
    });
  } catch {
    engine?.stop();
    engine = undefined;
    retryAt = Date.now() + (process.env.KVALI_CORE_ID ? 2000 : 30000);
    return null;
  } finally {
    busy = false;
    if (engine) idle = setTimeout(engine.stop, process.env.KVALI_CORE_ID ? 120000 : 5000);
  }
}
