import { extractTopicKeywords, openChannel, query } from "@studybuddy/db";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { connectTopics } from "./graph-relations";
import { buildNoteParts, buildVaultGraphStructure, type VaultGraphSourceNote, type VaultGraphStructureEdge } from "./vault-graph";

export type GraphRevision = Omit<VaultGraphSourceNote, "content"> & { checksum: string };

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function withContent(user: string, notes: GraphRevision[]) {
  if (!notes.length) return [];
  const { rows } = await query<{ id: string; content: string; checksum: string }>(
    "SELECT id, content, checksum FROM vault_notes WHERE user_id = $1 AND id = ANY($2::uuid[])",
    [user, notes.map(note => note.id)],
  );
  const byId = new Map(rows.map(row => [row.id, row]));
  return notes.map(note => {
    const row = byId.get(note.id);
    if (!row || row.checksum !== note.checksum) throw Error("Graph revision changed");
    return { ...note, content: row.content };
  });
}

export async function incrementalGraph(user: string, notes: GraphRevision[], vaults: string[]) {
  if (!process.env.KVALI_CORE_ID || !notes.length || notes.length > 50000) return null;
  const channel = openChannel("vault-graph");
  const lines = createInterface({ input: channel.stdout });
  const replies = lines[Symbol.asyncIterator]();
  async function read() {
    const timeout = setTimeout(channel.stop, 10000);
    try {
      const line = await replies.next();
      if (line.done) throw Error("Graph channel closed");
      return line.value;
    } finally { clearTimeout(timeout); }
  }
  try {
    const folders = new Map<string, { index: number; revisions: string[] }>();
    const manifest = notes.map(note => {
      const path = note.relative_path;
      const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
      const group = folders.get(folder) ?? { index: -1, revisions: [] };
      folders.set(folder, group);
      const id = hash([user, "note", note.id]);
      const revision = hash([id, note.checksum, path, note.title, note.changed, note.ai_graph,
        vaults.includes(path.split("/")[0]!)]);
      group.revisions.push(revision);
      return { id, revision, group };
    });
    // Membership and ordering are dependencies too, including when a note moves.
    const groups: string[] = [];
    for (const [folder, group] of folders) {
      if (group.revisions.length < 2) continue;
      group.index = groups.length;
      groups.push(hash([user, "folder", folder]) + " " + hash(group.revisions));
    }
    const entries = manifest.map(({ id, revision, group }) => [id, revision, group.index].join(" "));
    channel.stdin.write([notes.length, groups.length, ...entries, ...groups].join(" ") + "\n");
    const plan = (await read()).trim();
    const missing = plan ? plan.split(" ").map(Number) : [];
    const dirty = missing.filter(i => i < notes.length).map(i => notes[i]!);
    // Cache terms, not the Markdown body. A sibling edit only needs these terms and links.
    for (let start = 0; start < dirty.length; start += 128) {
      const batch = await withContent(user, dirty.slice(start, start + 128));
      const parts = [];
      for await (const part of buildNoteParts(batch, vaults)) parts.push(part);
      const terms = await extractTopicKeywords(parts.map(({ topic }) => ({
        title: topic.title, content: topic.text,
      })));
      for (const [index, part] of parts.entries()) {
        const topic = { ...part.topic, text: "", keywords: terms[index] };
        channel.stdin.write([part.nodes, part.edges, topic].map(item => JSON.stringify(item)).join("\t") + "\n");
      }
    }
    for (let i = dirty.length; i < missing.length; i++) {
      const edges: VaultGraphStructureEdge[] = [];
      await connectTopics(JSON.parse(await read()), edges, new Set());
      channel.stdin.write(JSON.stringify(edges) + "\n");
    }
    const graph: Awaited<ReturnType<typeof buildVaultGraphStructure>> = JSON.parse(await read());
    if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return null;
    return { graph, hits: notes.length - dirty.length };
  } finally {
    lines.close();
    channel.stop();
  }
}
