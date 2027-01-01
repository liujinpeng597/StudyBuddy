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
import { nativeLinks, query } from "@studybuddy/db";
import { directoryIndex } from "./index-manager";

const columns="id,relative_path,title,link_targets";
const directory=directoryIndex<VaultLinkNote>("links",columns);
const prepare=(notes:VaultLinkNote[])=>({
  positions:new Map(notes.map((note,i)=>[note.id,i])),
  rows:notes.map(note=>({
    path:note.relative_path.replace(/\.(md|markdown)$/i,""),
    title:note.title,
    links:note.link_targets ?? extractNoteLinkTargets(note.content ?? "")
  }))
});
function localIndex(notes:VaultLinkNote[]) {
  const outgoing=resolveVaultLinks(notes);
  const incoming=new Map<string,VaultLinkNote[]>();
  for (const source of notes) {
    for (const target of outgoing.get(source.id) ?? []) {
      const list=incoming.get(target.id) ?? [];
      list.push(source);
      incoming.set(target.id,list);
    }
  }
  return {outgoing,incoming};
}
const local=new WeakMap<VaultLinkNote[],ReturnType<typeof localIndex>>();
const prepared=new WeakMap<VaultLinkNote[],ReturnType<typeof prepare>>();

export async function noteLinks(owner:string,id:string) {
  const read=async()=> (await query<VaultLinkNote>(
    "SELECT "+columns+" FROM vault_notes WHERE user_id=$1 ORDER BY relative_path",[owner])).rows;
  const notes=process.env.KVALI_CORE_ID ? await directory(owner).catch(read) : await read();
  if (notes.length<2048) {
    const index=local.get(notes) ?? localIndex(notes);
    local.set(notes,index);
    return {outgoing:index.outgoing.get(id) ?? [],backlinks:index.incoming.get(id) ?? []};
  }
  return focusedLinks(notes,id,true);
}

export async function focusedLinks<T extends VaultLinkNote>(notes:T[], id:string, immutable=false) {
  // Small directories cost less to resolve locally than to serialize for IPC.
  if (notes.length >= 2048 && process.env.KVALI_CORE_ID) {
    const snapshot=prepared.get(notes) ?? prepare(notes);
    if (immutable) prepared.set(notes,snapshot);
    const result=await nativeLinks(snapshot.rows,snapshot.positions.get(id) ?? -1,immutable ? snapshot : undefined);
    if (result) return {
      outgoing:result[0].map(i=>notes[i]!),
      backlinks:result[1].map(i=>notes[i]!)
    };
  }
  const map = resolveVaultLinks(notes);
  return {
    outgoing:map.get(id) ?? [],
    backlinks:notes.filter(note=>map.get(note.id)?.some(target=>target.id===id))
  };
}
