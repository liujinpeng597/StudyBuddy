import { connectTopics, type Topic } from "./graph-relations";

export type VaultGraphSourceNote = {
  id: string;
  title: string;
  relative_path: string;
  content: string;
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
  kind: "note" | "section";
  changed: boolean;
  needsReview: boolean;
};

export type VaultGraphStructureEdge = {
  id: string;
  source: string;
  target: string;
  type: "section" | "reference" | "related" | "wikilink";
  evidence?: string;
  confidence: number;
  origin: "structure" | "knowledge";
  needsReview: boolean;
};

export function buildVaultGraphStructure(notes: VaultGraphSourceNote[]) {
  const nodes: VaultGraphNode[] = [];
  const edges: VaultGraphStructureEdge[] = [];

  const folders = new Map<string, Topic[]>();
  for (const note of notes) {
    const moduleName = note.relative_path.includes("/")
      ? note.relative_path.split("/")[0]!
      : "根目录";
    nodes.push({
      id: note.id,
      title: note.title,
      summary: plainExcerpt(note.content),
      module: moduleName,
      clusterId: note.id,
      clusterTitle: note.title,
      noteId: note.id,
      folderPath: note.relative_path.slice(0, Math.max(0, note.relative_path.lastIndexOf("/"))),
      kind: "note",
      changed: note.changed,
      needsReview: false,
    });

    const body: string[] = [];
    const sections = extractSections(note.content, note.title, body);
    const folder = note.relative_path.split("/").slice(0, -1).join("/");
    const peers = folders.get(folder) ?? [];
    peers.push({ id: note.id, title: note.title, path: note.relative_path, text: body.join("\n") });
    folders.set(folder, peers);
    const seen = new Set<string>();
    const targets = new Map<string, string>();
    const counts = new Map<string, number>();
    const stack: Array<{ level: number; id: string }> = [];
    for (let index = 0; index < sections.length; index += 1) {
      const section = sections[index]!;
      const sectionId = `${note.id}::section:${index}`;
      const key = section.title.toLowerCase();
      if (!targets.has(key)) targets.set(key, sectionId);
      const occurrence = counts.get(key) ?? 0;
      counts.set(key, occurrence + 1);
      nodes.push({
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
      });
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
        const target = targets.get(normalizeHeading(name).toLowerCase());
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
    connectTopics(
      sections.map((section, i) => ({
        id: note.id + "::section:" + i,
        title: section.title,
        text: section.summary,
      })),
      edges,
      seen,
    );
  }
  for (const group of folders.values()) connectTopics(group, edges, new Set());
  return { nodes, edges };
}

function extractSections(markdown: string, noteTitle: string, body: string[]) {
  const sections: Array<{ level: number; title: string; summary: string; references: string[] }> =
    [];
  let current: { level: number; title: string; references: string[]; lines: string[] } | null =
    null;
  let fence = "";
  const normalizedNoteTitle = normalizeHeading(noteTitle).toLowerCase();

  const finishCurrent = () => {
    if (!current) return;
    const title = normalizeHeading(current.title);
    if (
      title &&
      !(current.level === 1 && !sections.length && title.toLowerCase() === normalizedNoteTitle)
    ) {
      sections.push({
        references: current.references,
        level: current.level,
        title,
        summary: plainExcerpt(current.lines.join("\n")),
      });
    }
    current = null;
  };

  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = "";
      continue;
    }
    if (marker) {
      fence = marker[1]!;
      continue;
    }
    {
      const heading = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(line);
      if (heading?.[2]) {
        finishCurrent();
        current = {
          level: heading[1]!.length,
          title: heading[2],
          references: [],
          lines: [],
        };
        continue;
      }
    }
    body.push(line.replace(/(\x60+).*?\1/g, ""));
    if (current && line.trim()) {
      current.lines.push(line);
      const plain = line.replace(/(\x60+).*?\1/g, "");
      for (const m of plain.matchAll(
        /(?<![\\!])(?:\[\[#([^\]|]+)(?:\|[^\]]+)?\]\]|\[[^\]]*\]\(#([^)]+)\))/g,
      )) {
        const name = m[1] ?? m[2]!;
        try {
          current.references.push(decodeURIComponent(name));
        } catch {
          current.references.push(name);
        }
      }
    }
  }
  finishCurrent();
  return sections;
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
