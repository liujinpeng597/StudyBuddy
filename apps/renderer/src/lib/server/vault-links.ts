import { extractNoteLinkTargets } from "@studybuddy/core";

export type VaultLinkNote = {
  id: string;
  relative_path: string;
  title: string;
  content?: string;
  link_targets?: string[] | null;
};

export function resolveVaultLinks<T extends VaultLinkNote>(notes: T[]) {
  const byPath = new Map(
    notes.map((note) => [note.relative_path.replace(/\.(md|markdown)$/i, ""), note])
  );
  const byTitle = new Map<string, T[]>();
  const bySuffix = new Map<string, T>();
  for (const note of notes) {
    const entries = byTitle.get(note.title) ?? [];
    entries.push(note);
    byTitle.set(note.title, entries);
    const path = note.relative_path.replace(/\.(md|markdown)$/i, "");
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
      const suffix = path.slice(slash + 1);
      if (!bySuffix.has(suffix)) bySuffix.set(suffix, note);
    }
  }
  const result = new Map<string, T[]>();
  for (const note of notes) {
    const targets = (note.link_targets ?? extractNoteLinkTargets(note.content ?? ""))
      .map((target) => {
        const exact = byPath.get(target);
        if (exact) return exact;
        const suffix = bySuffix.get(target);
        if (suffix) return suffix;
        const titleMatches = byTitle.get(target);
        return titleMatches?.length === 1 ? titleMatches[0] : undefined;
      })
      .filter((target): target is T => Boolean(target) && target?.id !== note.id);
    result.set(note.id, [...new Map(targets.map((target) => [target.id, target])).values()]);
  }
  return result;
}
