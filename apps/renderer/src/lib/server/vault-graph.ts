import { extractNoteLinkTargets } from "@studybuddy/core";
import { parseDocuments } from "./markdown-structure";
import { aiGraphSchema } from "./ai-graph";
import { connectTopics, type Topic } from "./graph-relations";

export type VaultGraphSourceNote = {
  id: string;
  title: string;
  relative_path: string;
  content: string;
  ai_graph?: unknown;
  changed: boolean;
};

export type VaultGraphNode = {
  id: string;
  title: string;
  summary: string;
  module: string;
  clusterId: string;
  clusterTitle: string;
  noteId: string;
  folderPath?: string;
  occurrence?: number;
  ai?: boolean;
  hint?: { x: number; y: number };
  built?: boolean;
  kind: "note" | "section";
  changed: boolean;
  needsReview: boolean;
};

export type VaultGraphStructureEdge = {
  id: string;
  source: string;
  target: string;
  type: "section" | "reference" | "related" | "wikilink" | "ai";
  evidence?: string;
  confidence: number;
  origin: "structure" | "knowledge";
  needsReview: boolean;
};

export async function buildVaultGraphStructure(notes: VaultGraphSourceNote[], vaults: string[] = []) {
  const nodes: VaultGraphNode[] = [];
  const edges: VaultGraphStructureEdge[] = [];

  const folders = new Map<string, Topic[]>();
  for await (const part of buildNoteParts(notes, vaults)) {
    for (const node of part.nodes) nodes.push(node);
    for (const edge of part.edges) edges.push(edge);
    const folder = part.nodes[0]!.folderPath!;
    const peers = folders.get(folder) ?? [];
    peers.push(part.topic);
    folders.set(folder, peers);
  }
  for (const group of folders.values()) await connectTopics(group, edges, new Set());
  return { nodes, edges };
}

export async function* buildNoteParts(notes: VaultGraphSourceNote[], vaults: string[]) {
  for await (const { note, sections: outline, body } of parseDocuments(notes)) {
    const nodes: VaultGraphNode[] = [];
    const edges: VaultGraphStructureEdge[] = [];
    const parts = note.relative_path.split("/");
    if (vaults.includes(parts[0]!)) parts.shift();
    const moduleName = parts.length > 1 ? parts[0]! : "";
    const ai = note.ai_graph ? aiGraphSchema.safeParse(note.ai_graph).data : undefined;
    const folder = note.relative_path.slice(0, Math.max(0, note.relative_path.lastIndexOf("/")));
    nodes.push({
      built: Boolean(ai),
      id: note.id,
      title: note.title,
      summary: plainExcerpt(note.content),
      module: moduleName,
      clusterId: note.id,
      clusterTitle: note.title,
      noteId: note.id,
      folderPath: folder,
      kind: "note",
      changed: note.changed,
      needsReview: false,
    });

    const normalizedTitle = normalizeHeading(note.title).toLowerCase();
    const sections = [];
    for (const [level, rawTitle, anchors, excerpt] of outline) {
      const title = normalizeHeading(rawTitle.trim().replace(/\s+#+$/, ""));
      if (!title || (level === 1 && !sections.length && title.toLowerCase() === normalizedTitle)) continue;
      sections.push({ level, title, references: anchors.map(decodeAnchor), summary: plainExcerpt(excerpt) });
    }

    const seen = new Set<string>();
    const targets = new Map<string, VaultGraphNode>();
    const counts = new Map<string, number>();
    const stack: Array<{ level: number; id: string }> = [];
    for (let index = 0; index < sections.length; index += 1) {
      const section = sections[index]!;
      const sectionId = `${note.id}::section:${index}`;
      const key = section.title.toLowerCase();
      const occurrence = counts.get(key) ?? 0;
      counts.set(key, occurrence + 1);
      const node: VaultGraphNode = {
        occurrence,
        id: sectionId,
        title: section.title,
        summary: section.summary || `《${note.title}》中的知识章节`,
        module: moduleName,
        clusterId: note.id,
        clusterTitle: note.title,
        noteId: note.id,
        kind: "section",
        changed: false,
        needsReview: false,
      };
      nodes.push(node);
      if (!occurrence) targets.set(key, node);
      while (stack.length && stack.at(-1)!.level >= section.level) stack.pop();
      const parentId = stack.at(-1)?.id ?? note.id;
      seen.add([parentId, sectionId].sort().join("|"));
      edges.push({
        id: `structure:${note.id}:${parentId}:${sectionId}`,
        source: parentId,
        target: sectionId,
        type: "section",
        confidence: 1,
        origin: "structure",
        needsReview: false,
      });
      stack.push({ level: section.level, id: sectionId });
    }
    sections.forEach(({ references }, index) => {
      const source = `${note.id}::section:${index}`;
      for (const name of references) {
        const target = targets.get(normalizeHeading(name).toLowerCase())?.id;
        if (!target || source === target) continue;
        const pair = [source, target].sort().join("|");
        if (seen.has(pair)) continue;
        seen.add(pair);
        edges.push({
          id: "reference:" + pair,
          source,
          target,
          type: "reference",
          confidence: 1,
          origin: "structure",
          needsReview: false,
        });
      }
    });
    if (ai) {
      const ids = new Map<string, string>();
      const pending = new Map<string, string>();
      const components = new Map<string, string>();
      for (const [index, concept] of ai.concepts.slice(0, 4).entries()) {
        const key = concept.title.toLowerCase();
        const node = targets.get(key);
        const existing = node?.id ?? (key === note.title.toLowerCase() ? note.id : undefined);
        const id = existing ?? note.id + "::ai:" + index;
        ids.set(key, id);
        components.set(id, id);
        if (existing) {
          if (node) node.hint = concept.position;
          continue;
        }
        pending.set(id, concept.summary);
        nodes.push({
          id,
          title: concept.title,
          summary: concept.summary,
          module: moduleName,
          ai: true,
          hint: concept.position,
          clusterId: note.id,
          clusterTitle: note.title,
          noteId: note.id,
          kind: "section",
          changed: false,
          needsReview: false,
        });
      }
      const localEdges = new Map(
        edges.map((edge) => [[edge.source, edge.target].sort().join("|"), edge]),
      );
      for (const relation of ai.relations) {
        const source = ids.get(relation.from.toLowerCase())!;
        const target = ids.get(relation.to.toLowerCase())!;
        if (!source || !target) continue;
        const pair = [source, target].sort().join("|");
        if (seen.has(pair)) {
          const edge = localEdges.get(pair);
          if (edge && !edge.evidence) edge.evidence = relation.reason;
          continue;
        }
        const a = components.get(source)!,
          b = components.get(target)!;
        if (a === b) continue;
        for (const [key, value] of components)
          if (value === b) components.set(key, a);
        seen.add(pair);
        edges.push({
          id: "ai:" + pair,
          source,
          target,
          type: "ai",
          origin: "knowledge",
          evidence: relation.reason,
          confidence: 1,
          needsReview: false,
        });
      }
      // Attach each isolated component once, in model priority order.
      const attached = new Set(
        [...components].filter(([id]) => !pending.has(id)).map(([, key]) => key),
      );
      for (const [id, evidence] of pending) {
        const key = components.get(id)!;
        if (attached.has(key)) continue;
        attached.add(key);
        edges.push({
          id: "ai:" + id,
          source: note.id,
          target: id,
          type: "ai",
          origin: "knowledge",
          evidence,
          confidence: 1,
          needsReview: false,
        });
      }
    }
    if (!ai)
      await connectTopics(
        sections.map((section, i) => ({
          id: note.id + "::section:" + i,
          title: section.title,
          text: section.summary,
        })),
        edges,
        seen,
      );
    yield {
      nodes, edges,
      topic: { id: note.id, title: note.title, path: note.relative_path,
        text: body.slice(0, 6000), links: extractNoteLinkTargets(body) },
    };
  }
}

function decodeAnchor(name: string) {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function normalizeHeading(value: string) {
  return value
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function plainExcerpt(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, "$2$1")
    .replace(/[#>*_`-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 150);
}
