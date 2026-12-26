export function normalizeVaultPath(value: string): string {
  return value
    .replaceAll("\\", "/")
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
}

export function noteTitleFromPath(value: string): string {
  const normalized = normalizeVaultPath(value);
  const fileName = normalized.split("/").pop() ?? normalized;
  return fileName.replace(/\.(md|markdown)$/i, "");
}

export function extractNoteLinkTargets(markdown: string): string[] {
  const targets = new Set<string>();
  for (const match of markdown.matchAll(/!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g)) {
    const target = normalizeVaultPath(match[1] ?? "").replace(/\.(md|markdown)$/i, "");
    if (target) targets.add(target);
  }
  for (const match of markdown.matchAll(/\[[^\]]*\]\(([^)\s]+\.(?:md|markdown))(?:#[^)]+)?\)/gi)) {
    const raw = (match[1] ?? "").split(/[?#]/, 1)[0] ?? "";
    if (/^[a-z]+:/i.test(raw)) continue;
    let decoded = raw;
    try {
      decoded = decodeURI(raw);
    } catch {
      // A literal percent sign is valid in a local file name.
    }
    const target = normalizeVaultPath(decoded).replace(/\.(md|markdown)$/i, "");
    if (target) targets.add(target);
  }
  return [...targets];
}

export function extractNoteTags(markdown: string): string[] {
  const tags = new Set<string>();
  for (const match of markdown.matchAll(/(^|[^&\p{L}\p{N}_/-])#([\p{L}\p{N}_/-]+)/gu)) {
    if (match[2]) tags.add(match[2]);
  }
  return [...tags];
}
