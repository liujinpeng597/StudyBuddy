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
  kind: "note" | "section";
  changed: boolean;
  needsReview: boolean;
};

export type VaultGraphStructureEdge = {
  id: string;
  source: string;
  target: string;
  type: "section";
  confidence: number;
  origin: "structure";
  needsReview: boolean;
};

export function buildVaultGraphStructure(notes: VaultGraphSourceNote[]) {
  const nodes: VaultGraphNode[] = [];
  const edges: VaultGraphStructureEdge[] = [];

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
      kind: "note",
      changed: note.changed,
      needsReview: false
    });

    const sections = extractSections(note.content, note.title);
    const stack: Array<{ level: number; id: string }> = [];
    for (let index = 0; index < sections.length; index += 1) {
      const section = sections[index]!;
      const sectionId = `${note.id}::section:${index}`;
      nodes.push({
        id: sectionId,
        title: section.title,
        summary: section.summary || `《${note.title}》中的知识章节`,
        module: moduleName,
        clusterId: note.id,
        clusterTitle: note.title,
        noteId: note.id,
        kind: "section",
        changed: false,
        needsReview: false
      });
      while (stack.length && stack.at(-1)!.level >= section.level) stack.pop();
      const parentId = stack.at(-1)?.id ?? note.id;
      edges.push({
        id: `structure:${note.id}:${parentId}:${sectionId}`,
        source: parentId,
        target: sectionId,
        type: "section",
        confidence: 1,
        origin: "structure",
        needsReview: false
      });
      stack.push({ level: section.level, id: sectionId });
    }
  }

  return { nodes, edges };
}

function extractSections(markdown: string, noteTitle: string) {
  const sections: Array<{ level: number; title: string; summary: string }> = [];
  let current: { level: number; title: string; lines: string[] } | null = null;
  let inCodeBlock = false;
  const normalizedNoteTitle = normalizeHeading(noteTitle).toLowerCase();

  const finishCurrent = () => {
    if (!current) return;
    const title = normalizeHeading(current.title);
    if (
      title &&
      title.toLowerCase() !== normalizedNoteTitle &&
      sections.length < 8
    ) {
      sections.push({
        level: current.level,
        title,
        summary: plainExcerpt(current.lines.join("\n"))
      });
    }
    current = null;
  };

  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inCodeBlock = !inCodeBlock;
      if (current) current.lines.push(line);
      continue;
    }
    if (!inCodeBlock) {
      const heading = /^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
      if (heading?.[2]) {
        finishCurrent();
        current = {
          level: heading[1]!.length,
          title: heading[2],
          lines: []
        };
        continue;
      }
    }
    if (current && line.trim()) current.lines.push(line);
  }
  finishCurrent();
  return sections;
}

function normalizeHeading(value: string) {
  return value.replace(/[*_`~]/g, "").replace(/\s+/g, " ").trim();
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
