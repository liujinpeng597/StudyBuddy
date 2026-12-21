"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { buildQuizScopeTree, type QuizScopeNote } from "@/lib/quiz-scope-tree";
import { NoteScopeTree } from "@/components/ui/note-scope-tree";

export type GraphScope = { type: "random" | "folder" | "note"; value: string; label: string };
export const entireVault: GraphScope = { type: "random", value: "", label: "整个知识库" };

export function displayPath(path: string, vaults: string[]) {
  const [first, ...parts] = path.split("/");
  return first && vaults.includes(first) ? parts.join("/") : path;
}

export function GraphScopePicker({
  vaults,
  scope,
  select,
}: {
  vaults: string[];
  scope: GraphScope;
  select: (scope: GraphScope) => void;
}) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<QuizScopeNote[]>();
  const [error, setError] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const tree = useMemo(() => buildQuizScopeTree(notes ?? []), [notes]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const close = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    fetch("/api/notes", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const result = await response.json();
        if (!controller.signal.aborted) setNotes(result.notes);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => {
      controller.abort();
      document.removeEventListener("pointerdown", close);
    };
  }, [open]);
  const choose = (next: GraphScope) => {
    setOpen(false);
    select(next);
  };
  return (
    <div
      ref={wrapper}
      className="obsidian-graph-folders"
      role="group"
      aria-label="图谱范围"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        className={`button compact ${scope.type === "random" ? "is-active" : ""}`}
        aria-pressed={scope.type === "random"}
        onClick={() => choose(entireVault)}
      >
        整个知识库
      </button>
      <button
        type="button"
        className={`button compact min-w-0 ${scope.type !== "random" ? "is-active" : ""}`}
        aria-label="按目录选择"
        aria-expanded={open}
        title={scope.label}
        onClick={() => {
          setError(false);
          setOpen(!open);
        }}
      >
        <span className="truncate">{scope.type === "random" ? "按目录选择" : scope.label}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="graph-scope-menu rounded-xl border border-slate-200 bg-slate-50 shadow-lg">
          {error ? (
            <p className="p-3 text-sm">目录读取失败，请重新打开</p>
          ) : !notes ? (
            <p className="p-3 text-sm">正在读取目录…</p>
          ) : (
            <NoteScopeTree
              label="图谱"
              scopeTree={tree}
              scope={scope.type}
              selectedFolderPath={scope.type === "folder" ? scope.value : ""}
              selectedNoteId={scope.type === "note" ? scope.value : ""}
              chooseFolder={(path) =>
                choose({ type: "folder", value: path, label: displayPath(path, vaults) })
              }
              chooseNote={(id) =>
                choose({
                  type: "note",
                  value: id,
                  label: displayPath(notes.find((n) => n.id === id)!.relativePath, vaults),
                })
              }
            />
          )}
        </div>
      )}
    </div>
  );
}
