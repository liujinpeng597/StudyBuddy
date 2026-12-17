"use client";
import { useMemo, useState } from "react";
import { ChevronDown, FileText, Folder, FolderOpen, Search } from "lucide-react";
import {
  countFolderNotes,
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
  return (
    <>
      <div className="relative border-b border-slate-200 bg-white">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
          size={15}
        />
        <input
          aria-label={"搜索" + label + "目录"}
          className="h-10 w-full bg-transparent pl-9 pr-3 text-sm text-slate-700 outline-none placeholder:text-slate-400"
          placeholder="搜索文件夹或笔记"
          value={scopeQuery}
          onChange={(event) => setScopeQuery(event.target.value)}
        />
      </div>
      <div aria-label={label + "目录树"} className="max-h-64 overflow-y-auto p-2" role="tree">
        {filteredTree.folders.length || filteredTree.notes.length ? (
          <>
            {filteredTree.folders.map((folder) => (
              <ScopeFolderItem
                key={folder.path}
                depth={0}
                forceExpanded={forceExpanded}
                node={folder}
                onSelectFolder={chooseFolder}
                onSelectNote={chooseNote}
                scope={scope}
                selectedFolderPath={selectedFolderPath}
                selectedNoteId={selectedNoteId}
              />
            ))}
            {filteredTree.notes.map((note) => (
              <button
                aria-label={`选择文档 ${note.relativePath}`}
                aria-selected={scope === "note" && selectedNoteId === note.id}
                className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
                  scope === "note" && selectedNoteId === note.id
                    ? "bg-emerald-50 font-medium text-emerald-800"
                    : "text-slate-700 hover:bg-white"
                }`}
                key={note.id}
                role="treeitem"
                type="button"
                onClick={() => chooseNote(note.id)}
              >
                <FileText className="shrink-0 text-slate-400" size={14} />
                <span className="truncate">{note.title}</span>
              </button>
            ))}
          </>
        ) : (
          <p className="px-2 py-4 text-center text-xs text-slate-500">没有找到匹配的文件夹或笔记</p>
        )}
      </div>
    </>
  );
}

function ScopeFolderItem({
  depth,
  forceExpanded,
  node,
  onSelectFolder,
  onSelectNote,
  scope,
  selectedFolderPath,
  selectedNoteId,
}: {
  depth: number;
  forceExpanded: boolean;
  node: QuizScopeFolderNode;
  onSelectFolder: (folderPath: string) => void;
  onSelectNote: (noteId: string) => void;
  scope: Scope;
  selectedFolderPath: string;
  selectedNoteId: string;
}) {
  const [expanded, setExpanded] = useState(true);
  const open = forceExpanded || expanded;
  const selected = scope === "folder" && selectedFolderPath === node.path;
  const paddingLeft = depth * 14;

  return (
    <div aria-expanded={open} aria-selected={selected} role="treeitem">
      <div className="flex items-center gap-1 rounded-md pr-1" style={{ paddingLeft }}>
        <button
          aria-label={open ? `折叠 ${node.name}` : `展开 ${node.name}`}
          className="grid size-7 shrink-0 place-items-center rounded-md text-slate-400 transition-colors hover:bg-white hover:text-slate-700"
          type="button"
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronDown className={`transition-transform ${open ? "" : "-rotate-90"}`} size={14} />
        </button>
        <button
          aria-label={`选择文件夹 ${node.path}`}
          className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
            selected
              ? "bg-emerald-50 font-medium text-emerald-800"
              : "text-slate-700 hover:bg-white"
          }`}
          type="button"
          onClick={() => onSelectFolder(node.path)}
        >
          {open ? (
            <FolderOpen className="shrink-0 text-emerald-600" size={15} />
          ) : (
            <Folder className="shrink-0 text-slate-400" size={15} />
          )}
          <span className="truncate">{node.name}</span>
          <span className="ml-auto rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-500">
            {countFolderNotes(node)}
          </span>
        </button>
      </div>
      {open ? (
        <div role="group">
          {node.folders.map((folder) => (
            <ScopeFolderItem
              key={folder.path}
              depth={depth + 1}
              forceExpanded={forceExpanded}
              node={folder}
              onSelectFolder={onSelectFolder}
              onSelectNote={onSelectNote}
              scope={scope}
              selectedFolderPath={selectedFolderPath}
              selectedNoteId={selectedNoteId}
            />
          ))}
          {node.notes.map((note) => {
            const noteSelected = scope === "note" && selectedNoteId === note.id;
            return (
              <button
                aria-label={`选择文档 ${note.relativePath}`}
                aria-selected={noteSelected}
                className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
                  noteSelected
                    ? "bg-emerald-50 font-medium text-emerald-800"
                    : "text-slate-700 hover:bg-white"
                }`}
                key={note.id}
                role="treeitem"
                style={{ paddingLeft: paddingLeft + 36 }}
                type="button"
                onClick={() => onSelectNote(note.id)}
              >
                <FileText className="shrink-0 text-slate-400" size={14} />
                <span className="truncate">{note.title}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
