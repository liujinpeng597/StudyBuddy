"use client";
import { useMemo, useState } from "react";
import { ChevronDown, FileText, Folder, FolderOpen, Search } from "lucide-react";
import {
  countFolderNotes,
  scopeNotePath,
  type QuizScopeNote,
  filterQuizScopeTree,
  type QuizScopeFolderNode,
  type QuizScopeTree,
} from "@/lib/quiz-scope-tree";

type Scope = "random" | "folder" | "note";
export function NoteScopeTree({
  scopeTree,
  scope,
  selectedFolderPath,
  selectedNoteId,
  chooseFolder,
  chooseNote,
  label,
}: {
  scopeTree: QuizScopeTree;
  scope: Scope;
  selectedFolderPath: string;
  selectedNoteId: string;
  chooseFolder: (path: string) => void;
  chooseNote: (id: string) => void;
  label: string;
}) {
  const [scopeQuery, setScopeQuery] = useState("");
  const forceExpanded = Boolean(scopeQuery.trim());
  const filteredTree = useMemo(
    () => filterQuizScopeTree(scopeTree, scopeQuery),
    [scopeTree, scopeQuery],
  );
  const compact = useMemo(() => scopeTree.folders.length > 4 ||
    scopeTree.folders.reduce((n, f) => n + countFolderNotes(f), 0) > 30, [scopeTree]);
  return (
    <div className="scope-browser">
      <div className="relative border-b border-slate-200 bg-white">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
          size={15}
        />
        <input
          aria-label={"搜索" + label + "目录"}
          type="search"
          className="h-10 w-full bg-transparent pl-9 pr-3 text-sm text-slate-700 outline-none placeholder:text-slate-400"
          placeholder="搜索文件夹或笔记"
          value={scopeQuery}
          onChange={(event) => setScopeQuery(event.target.value)}
        />
      </div>
      <div aria-label={label + "目录树"} className="scope-list" role="tree">
        {filteredTree.folders.length || filteredTree.notes.length ? (
          <>
            {filteredTree.folders.map((folder) => (
              <ScopeFolderItem
                key={folder.path}
                compact={compact}
                forceExpanded={forceExpanded}
                node={folder}
                onSelectFolder={chooseFolder}
                onSelectNote={chooseNote}
                scope={scope}
                selectedFolderPath={selectedFolderPath}
                selectedNoteId={selectedNoteId}
              />
            ))}
            {filteredTree.notes.map(note => (
              <ScopeNote key={note.id} note={note} selected={scope === "note" && selectedNoteId === note.id} choose={chooseNote} />
            ))}
          </>
        ) : (
          <p className="px-2 py-4 text-center text-xs text-slate-500">没有找到匹配的文件夹或笔记</p>
        )}
      </div>
    </div>
  );
}

function ScopeNote({note, selected, choose}: {
  note: QuizScopeNote;
  selected: boolean;
  choose: (id: string) => void;
}) {
  return (
    <button type="button" role="treeitem" aria-selected={selected} title={scopeNotePath(note)}
      aria-label={`选择文档 ${scopeNotePath(note)}`} className="scope-note" onClick={() => choose(note.id)}>
      <FileText size={14} />
      <span className="truncate">{note.title}</span>
    </button>
  );
}

function ScopeFolderItem({
  compact,
  forceExpanded,
  node,
  onSelectFolder,
  onSelectNote,
  scope,
  selectedFolderPath,
  selectedNoteId,
}: {
  compact: boolean;
  forceExpanded: boolean;
  node: QuizScopeFolderNode;
  onSelectFolder: (folderPath: string) => void;
  onSelectNote: (noteId: string) => void;
  scope: Scope;
  selectedFolderPath: string;
  selectedNoteId: string;
}) {
  const [expanded, setExpanded] = useState(() => !compact ||
    (scope === "folder" && (selectedFolderPath === node.path || selectedFolderPath.startsWith(node.path + "/"))) ||
    (scope === "note" && containsNote(node, selectedNoteId)));
  const open = forceExpanded || expanded;
  const selected = scope === "folder" && selectedFolderPath === node.path;


  return (
    <div aria-expanded={open} aria-selected={selected} role="treeitem">
      <div className="scope-folder">
        <button
          aria-label={open ? `折叠 ${node.name}` : `展开 ${node.name}`}
          className="scope-toggle" disabled={forceExpanded}
          type="button"
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronDown className={`transition-transform ${open ? "" : "-rotate-90"}`} size={14} />
        </button>
        <button
          aria-label={`选择文件夹 ${node.displayPath}`}
          title={node.displayPath}
          className="scope-pick"
          type="button"
          onClick={() => onSelectFolder(node.path)}
        >
          {open ? <FolderOpen size={15} /> : <Folder size={15} />}
          <span className="truncate">{node.name}</span>
          <span className="scope-count">
            {countFolderNotes(node)}
          </span>
        </button>
      </div>
      {open ? (
        <div role="group">
          {node.folders.map((folder) => (
            <ScopeFolderItem
              key={folder.path}
              compact={compact}
              forceExpanded={forceExpanded}
              node={folder}
              onSelectFolder={onSelectFolder}
              onSelectNote={onSelectNote}
              scope={scope}
              selectedFolderPath={selectedFolderPath}
              selectedNoteId={selectedNoteId}
            />
          ))}
          {node.notes.map(note => (
            <ScopeNote key={note.id} note={note} selected={scope === "note" && selectedNoteId === note.id} choose={onSelectNote} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function containsNote(folder: QuizScopeFolderNode, id: string): boolean {
  return folder.notes.some(note => note.id === id) || folder.folders.some(child => containsNote(child, id));
}
