"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import {
  useImperativeHandle,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import ReactMarkdown from "react-markdown";
import { CardTemplateEditor } from "./card-template-editor";
import { NoteHistory } from "./note-history";
import { CardHighlights } from "./card-highlights";
import { sourceKey } from "./markdown-source";
import { noteHtml, noteSchema } from "./note-html";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  BookOpen,
  BookOpenCheck,
  Check,
  CodeXml,
  ChevronRight,
  History,
  FileText,
  Link2,
  LoaderCircle,
  Pencil,
  X,
} from "lucide-react";
import { useToast } from "@/components/ui/toast-provider";

const MarkdownWysiwygEditor = dynamic(
  () => import("./markdown-wysiwyg-editor").then((module) => module.MarkdownWysiwygEditor),
  { ssr: false },
);

export type VaultNoteMeta = {
  id: string;
  title: string;
  relativePath: string;
  studyDate: string;
  updatedAt: string;
};

type NoteData = {
  note: {
    checksum?: string;
    id: string;
    title: string;
    relativePath: string;
    content: string;
    studyDate: string;
    updatedAt: string;
    outgoing: Array<{ id: string; title: string; relativePath: string }>;
    backlinks: Array<{ id: string; title: string; relativePath: string }>;
    cards: Array<{
      id: string;
      title: string;
      summary: string;
      sections: Record<string, string>;
      review_status: string;
    }>;
    autoRelations: Array<{
      id: string;
      title: string;
      relativePath: string;
      relationType: string;
      score: number;
      direction: "in" | "out";
      reason: string;
    }>;
  };
};

type SaveState = "saved" | "unsaved" | "saving" | "error";

export type SaveBeforeClose = () => Promise<boolean>;

export function VaultNoteView({
  saveRef,
  noteId,
  toolbar,
  onLoaded,
  onOpenNote,
}: {
  noteId: string;
  saveRef?: Ref<SaveBeforeClose>;
  toolbar: HTMLDivElement | null;
  onLoaded?: (note: VaultNoteMeta) => void;
  onOpenNote?: (noteId: string) => void;
}) {
  const { showToast } = useToast();
  const [data, setData] = useState<NoteData | null>(null);
  const [error, setError] = useState("");
  const [summarizing, setSummarizing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [cardPanelOpen, setCardPanelOpen] = useState(false);
  const [sourceMode, setSourceMode] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [editorInitialContent, setEditorInitialContent] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveConflict, setSaveConflict] = useState("");
  const onLoadedRef = useRef(onLoaded);
  const layoutRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const flushRef = useRef<(() => void) | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  const [diskVersion, setDiskVersion] = useState(0);
  const [editorVersion, setEditorVersion] = useState(0);
  const handleReady = useCallback(() => setEditorReady(true), []);
  const draftRef = useRef("");
  const checksumRef = useRef<string | undefined>(undefined);
  const savedContentRef = useRef("");
  const saveTimerRef = useRef<number | null>(null);
  const savingRef = useRef<Promise<boolean> | null>(null);

  useEffect(() => {
    const refresh = (event: Event) => {
      if (!(event as CustomEvent<string[]>).detail.includes(noteId)) return;
      flushRef.current?.();
      if (!savingRef.current && draftRef.current === savedContentRef.current)
        setDiskVersion((version) => version + 1);
    };
    const beforeClose = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== noteId) return;
      flushRef.current?.();
      if (savingRef.current || draftRef.current !== savedContentRef.current) {
        event.preventDefault();
        showToast("原文件已删除，草稿暂时保留在当前标签页，请复制保存。", "error");
      }
    };
    window.addEventListener("kvali:disk-updated", refresh);
    window.addEventListener("kvali:close-deleted", beforeClose);
    return () => {
      window.removeEventListener("kvali:disk-updated", refresh);
      window.removeEventListener("kvali:close-deleted", beforeClose);
    };
  }, [noteId, showToast]);

  useEffect(() => {
    onLoadedRef.current = onLoaded;
  }, [onLoaded]);

  useEffect(() => {
    const controller = new AbortController();
    const baseChecksum = checksumRef.current;
    fetch(`/api/notes/${noteId}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as NoteData & { error?: string };
        if (controller.signal.aborted) return;
        if (diskVersion) {
          flushRef.current?.();
          if (
            savingRef.current ||
            draftRef.current !== savedContentRef.current ||
            baseChecksum !== checksumRef.current
          )
            return;
        }
        if (!response.ok) throw new Error(body.error ?? "笔记加载失败");
        // A disk notification can echo our own save. Keep the editor, selection and undo stack.
        if (!diskVersion || body.note.content !== savedContentRef.current) {
          setEditorVersion(diskVersion);
          setEditorInitialContent(body.note.content);
        }
        checksumRef.current = body.note.checksum;
        setData(body);
        setDraft(body.note.content);
        draftRef.current = body.note.content;
        savedContentRef.current = body.note.content;
        setSaveState("saved");
        onLoadedRef.current?.({
          id: body.note.id,
          title: body.note.title,
          relativePath: body.note.relativePath,
          studyDate: body.note.studyDate,
          updatedAt: body.note.updatedAt,
        });
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "笔记加载失败");
      });
    return () => controller.abort();
  }, [noteId, diskVersion]);

  const persistContent = useCallback((): Promise<boolean> => {
    flushRef.current?.();
    if (savingRef.current) return savingRef.current;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    // Serialize writes so a slow PATCH cannot overwrite a newer draft.
    const flush = async () => {
      try {
        while (draftRef.current !== savedContentRef.current) {
          const content = draftRef.current;
          setSaveState("saving");
          const response = await fetch(`/api/notes/${noteId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content, baseChecksum: checksumRef.current }),
          });
          const result = await response.json();
          if (!response.ok) {
            setSaveConflict(response.status === 409 ? result.error : "");
            throw Error("保存失败");
          }
          checksumRef.current = result.note?.checksum;
          setSaveConflict("");
          savedContentRef.current = content;
          setData(
            (current) =>
              current && {
                note: {
                  ...current.note,
                  content,
                  checksum: result.note?.checksum,
                  updatedAt: result.note?.updatedAt ?? current.note.updatedAt,
                },
              },
          );
        }
        setSaveState("saved");
        return true;
      } catch {
        setSaveState("error");
        return false;
      }
    };
    savingRef.current = flush().finally(() => {
      savingRef.current = null;
    });
    return savingRef.current;
  }, [noteId]);

  useImperativeHandle(saveRef, () => persistContent, [persistContent]);

  const toggleEditing = async () => {
    if (!editing) {
      setSourceMode(false);
      setEditing(true);
      return;
    }
    // Show the current draft immediately, even when the network is slow.
    // Keep an already failed draft visible until its retry succeeds.
    const retry = saveState === "error";
    if (!retry) setEditing(false);
    const saved = await persistContent();
    if (!saved) setEditing(true);
    else if (retry) setEditing(false);
  };

  useEffect(() => {
    if (!editing || draft === savedContentRef.current) return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void persistContent();
    }, 600);
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [draft, editing, persistContent]);

  useEffect(() => {
    function warnBeforeUnload(event: BeforeUnloadEvent) {
      flushRef.current?.();
      if (savingRef.current || draftRef.current !== savedContentRef.current) {
        event.preventDefault();
        event.returnValue = true;
      }
    }
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", warnBeforeUnload);
      if (draftRef.current !== savedContentRef.current) void persistContent();
    };
  }, [persistContent]);

  useEffect(() => {
    const renameNote = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; title: string; relativePath: string }>)
        .detail;
      if (!detail?.id) return;
      setData((current) =>
        current && current.note.id === detail.id
          ? {
              note: {
                ...current.note,
                title: detail.title,
                relativePath: detail.relativePath,
              },
            }
          : current,
      );
    };
    const renameFolder = (event: Event) => {
      const detail = (event as CustomEvent<{ oldPath: string; path: string }>).detail;
      if (!detail?.oldPath || !detail.path) return;
      setData((current) => {
        if (
          !current ||
          (current.note.relativePath !== detail.oldPath &&
            !current.note.relativePath.startsWith(`${detail.oldPath}/`))
        ) {
          return current;
        }
        return {
          note: {
            ...current.note,
            relativePath: `${detail.path}${current.note.relativePath.slice(detail.oldPath.length)}`,
          },
        };
      });
    };
    const diskRename = (event: Event) => {
      const change = (event as CustomEvent<VaultNoteMeta[]>).detail.find(
        (note) => note.id === noteId,
      );
      if (change) renameNote(new CustomEvent("kvali:note-renamed", { detail: change }));
    };
    window.addEventListener("kvali:files-renamed", diskRename);
    window.addEventListener("kvali:note-renamed", renameNote);
    window.addEventListener("kvali:folder-renamed", renameFolder);
    return () => {
      window.removeEventListener("kvali:note-renamed", renameNote);
      window.removeEventListener("kvali:files-renamed", diskRename);
      window.removeEventListener("kvali:folder-renamed", renameFolder);
    };
  }, [noteId]);

  const layoutReady = Boolean(data);
  useLayoutEffect(() => {
    if (!layoutReady || window.location.pathname !== `/notes/${noteId}`) return;
    const section = new URLSearchParams(window.location.hash.slice(1)).get("section");
    if (!section) return;
    const headings = layoutRef.current?.querySelectorAll(
      ".vault-note-markdown :is(h1,h2,h3,h4,h5,h6)",
    );
    const normalize = (text: string) =>
      text
        .replace(/[*_\x60~]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    const target = Array.from(headings ?? []).filter(
      (heading) => normalize(heading.textContent ?? "") === normalize(section),
    )[Number(new URLSearchParams(window.location.hash.slice(1)).get("occurrence"))];
    target?.scrollIntoView({ block: "start" });
  }, [layoutReady, noteId]);

  async function summarizeNote(force = false) {
    if (!(await persistContent())) return;
    setSummarizing(true);
    try {
      const response = await fetch(`/api/notes/${noteId}/summarize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "AI 总结失败");
      const refreshed = await fetch(`/api/notes/${noteId}`, { cache: "no-store" });
      if (refreshed.ok) {
        const refreshedBody = (await refreshed.json()) as NoteData;
        setData(
          (current) => current && { note: { ...current.note, cards: refreshedBody.note.cards } },
        );
        onLoadedRef.current?.({
          id: refreshedBody.note.id,
          title: refreshedBody.note.title,
          relativePath: refreshedBody.note.relativePath,
          studyDate: refreshedBody.note.studyDate,
          updatedAt: refreshedBody.note.updatedAt,
        });
      }
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "AI 总结失败", "error");
    } finally {
      setSummarizing(false);
    }
  }

  if (error) return <p className="error-text">{error}</p>;
  if (!data) return <p className="muted">正在加载笔记…</p>;
  const { note } = data;
  const links = note.outgoing.length + note.backlinks.length + note.autoRelations.length;
  const duplicateTitle = /^# +([^\r\n]+)/.exec(draft)?.[1]?.trim() === note.title;
  const showEditor = editing && (sourceMode || editorReady);
  const currentMode = !editing ? "阅读" : sourceMode ? "源码" : "编辑";
  const updateDraft = (next: string) => {
    setDraft(next);
    draftRef.current = next;
    setSaveState(!savingRef.current && next === savedContentRef.current ? "saved" : "unsaved");
  };
  const noteLinkClick = (event: React.MouseEvent, targetId: string) => {
    if (!onOpenNote) return;
    event.preventDefault();
    onOpenNote(targetId);
  };

  async function commitTitle(rawTitle: string) {
    if (renaming) return;
    const nextTitle = rawTitle.trim();
    if (!nextTitle || nextTitle === note.title) {
      if (!nextTitle && titleRef.current) titleRef.current.textContent = note.title;
      return;
    }
    setRenaming(true);
    try {
      const response = await fetch("/api/vault/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "note",
          id: note.id,
          path: note.relativePath,
          newName: nextTitle,
        }),
      });
      const result = (await response.json()) as {
        note?: { id: string; title: string; relativePath: string };
        error?: string;
      };
      if (!response.ok || !result.note) {
        throw new Error(result.error ?? "重命名失败");
      }
      setData((current) =>
        current
          ? {
              note: {
                ...current.note,
                title: result.note!.title,
                relativePath: result.note!.relativePath,
              },
            }
          : current,
      );
      window.dispatchEvent(new CustomEvent("kvali:note-renamed", { detail: result.note }));
      onLoadedRef.current?.({
        id: note.id,
        title: result.note.title,
        relativePath: result.note.relativePath,
        studyDate: note.studyDate,
        updatedAt: note.updatedAt,
      });
    } catch (cause) {
      if (titleRef.current) titleRef.current.textContent = note.title;
      showToast(cause instanceof Error ? cause.message : "重命名失败", "error");
    } finally {
      setRenaming(false);
    }
  }

  return (
    <div className="vault-note-container" ref={layoutRef}>
      {historyOpen && <NoteHistory id={noteId} current={draft} checksum={note.checksum}
        onClose={() => setHistoryOpen(false)}
        restore={async (content, baseChecksum) => {
          flushRef.current?.();
          if (savingRef.current || draftRef.current !== savedContentRef.current || checksumRef.current !== baseChecksum)
            throw Error("笔记已更新，请重新打开版本历史");
          const response = await fetch("/api/notes/" + noteId, {
            method: "PATCH", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content, baseChecksum }),
          });
          const body = await response.json();
          if (!response.ok) throw Error(body.error || "恢复失败");
          checksumRef.current = body.note.checksum;
          draftRef.current = savedContentRef.current = content;
          setDraft(content);
          setEditorInitialContent(content);
          setEditorVersion(v => v + 1);
          setDiskVersion(v => v + 1);
          setHistoryOpen(false);
        }}/>}
      {toolbar &&
        createPortal(
          <div className="note-header-actions">
            <button
              type="button"
              className="note-mode-toggle"
              aria-label="Markdown 源码"
              data-tooltip={editing && sourceMode ? "源码模式已开启" : "源码模式已关闭"}
              aria-pressed={editing && sourceMode}
              onClick={() => {
                flushRef.current?.();
                setSourceMode(!editing || !sourceMode);
                setEditing(true);
              }}
            >
              <CodeXml aria-hidden="true" size={16} />
            </button>
            <button
              aria-label={editing ? "切换到阅读视图" : "切换到编辑视图"}
              className="note-mode-toggle note-current-mode"
              data-tooltip={`当前为${currentMode}视图`}
              aria-pressed={editing}
              type="button"
              onClick={toggleEditing}
            >
              {editing ? (
                <Pencil aria-hidden="true" size={16} />
              ) : (
                <BookOpen aria-hidden="true" size={16} />
              )}
              <span className="sr-only">{currentMode}</span>
            </button>
            <button
              className="note-mode-toggle note-card-toggle"
              data-tooltip={note.cards.length ? "AI 卡片 · 已总结" : "AI 卡片 · 未总结"}
              type="button"
              aria-expanded={cardPanelOpen}
              onClick={() => setCardPanelOpen((open) => !open)}
            >
              <BookOpenCheck aria-hidden="true" size={16} />
              <span className="sr-only">AI 卡片</span>
            </button>
            <button type="button" className="note-mode-toggle" aria-label="版本历史" data-tooltip="版本历史"
              onClick={async () => {
                if (await persistContent()) setHistoryOpen(true);
                else showToast("草稿尚未保存，暂时无法打开历史版本", "error");
              }}>
              <History size={16}/>
            </button>
          </div>,
          toolbar,
        )}
      <article className="vault-note-article">
        <header>
          <h1
            aria-label="文件名"
            className="vault-note-title-editable text-3xl font-semibold tracking-tight text-slate-950"
            contentEditable={!renaming}
            dangerouslySetInnerHTML={{ __html: escapeHtml(note.title) }}
            onBlur={(event) => void commitTitle(event.currentTarget.textContent ?? "")}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.currentTarget.textContent = note.title;
                event.currentTarget.blur();
              }
            }}
            ref={titleRef}
            role="textbox"
            spellCheck={false}
            suppressContentEditableWarning
          />
        </header>
        <section className="vault-markdown-editor">
          <div
            hidden={!showEditor}
            onBlur={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
              if (editing) void persistContent();
            }}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                void persistContent();
              }
            }}
          >
            {sourceMode && (
              <textarea
                aria-label="Markdown 源码编辑器"
                className="note-source-text"
                autoFocus
                spellCheck={false}
                value={draft}
                onChange={(event) => updateDraft(event.target.value)}
                onKeyDown={(event) => sourceKey(event, updateDraft)}
              />
            )}
            <div className="markdown-wysiwyg-surface" hidden={sourceMode}>
              <MarkdownWysiwygEditor
                version={editorVersion}
                initialValue={editorInitialContent}
                active={showEditor && !sourceMode}
                source={sourceMode || !editorReady ? draft : null}
                flushRef={flushRef}
                onReady={handleReady}
                onChange={updateDraft}
              />
            </div>
          </div>
          {!showEditor && (
            <div className="vault-note-markdown" data-hide-title={duplicateTitle}>
              <NoteMarkdown
                markdown={expandWikiLinks(draft, note.outgoing)}
                onOpenNote={noteLinkClick}
              />
            </div>
          )}
        </section>
      </article>
      <footer className="note-footer">
        <div className="note-document-label">
          {editing && !sourceMode && !editorReady && <span role="status">正在准备编辑器…</span>}
          {showEditor && (
            <span className={`note-save-state is-${saveState}`} role="status">
              {saveState === "saving" ? <LoaderCircle className="animate-spin" size={14} /> : null}
              {saveState === "saved" ? <Check size={14} /> : null}
              {saveState === "error" ? <AlertTriangle size={14} /> : null}
              {saveState === "saving"
                ? "保存中…"
                : saveState === "unsaved"
                  ? "等待保存…"
                  : saveState === "error"
                    ? saveConflict || "保存失败，草稿已保留。按 Ctrl+S 重试"
                    : "已保存"}
            </span>
          )}
        </div>
        <details className="note-links">
          <summary>
            <Link2 size={14} />
            {links} 条关联
          </summary>
          <section className="note-links-popup">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
              <Link2 size={16} /> 双链与自动关联
            </h2>
            {note.outgoing.length || note.backlinks.length || note.autoRelations.length ? (
              <div className="mt-3 grid gap-2 text-sm">
                {note.outgoing.map((item) => (
                  <Link
                    className="flex items-center gap-2 text-blue-700 hover:text-blue-900"
                    href={`/notes/${item.id}`}
                    key={`out-${item.id}`}
                    onClick={(event) => noteLinkClick(event, item.id)}
                  >
                    <FileText size={14} /> {item.title}
                  </Link>
                ))}
                {note.backlinks.map((item) => (
                  <Link
                    className="flex items-center gap-2 text-slate-600 hover:text-emerald-700"
                    href={`/notes/${item.id}`}
                    key={`in-${item.id}`}
                    onClick={(event) => noteLinkClick(event, item.id)}
                  >
                    <ChevronRight size={14} /> 来自 {item.title}
                  </Link>
                ))}
                {note.autoRelations.map((item) => (
                  <Link
                    className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-slate-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50/50"
                    href={`/notes/${item.id}`}
                    key={`auto-${item.id}`}
                    onClick={(event) => noteLinkClick(event, item.id)}
                  >
                    <span className="flex items-center gap-2">
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-800">
                        自动关联
                      </span>
                      <strong className="font-medium text-slate-700">{item.title}</strong>
                    </span>
                    {item.reason ? (
                      <span className="mt-1 block truncate text-[11px] text-slate-400">
                        共同关键词：{item.reason}
                      </span>
                    ) : null}
                  </Link>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-sm text-slate-500">这篇笔记还没有可用的关联</p>
            )}
          </section>
        </details>
      </footer>

      {cardPanelOpen ? (
        <aside className="note-card-panel" aria-label="AI 知识卡片">
          <header className="note-card-panel-header">
            <div>
              <h2>
                <BookOpenCheck aria-hidden="true" size={17} />
                知识卡片
              </h2>
            </div>
            <CardTemplateEditor />
            <button
              type="button"
              aria-label="收起知识卡片"
              title="收起知识卡片"
              onClick={() => setCardPanelOpen(false)}
            >
              <X aria-hidden="true" size={16} />
            </button>
          </header>
          <div className="note-card-panel-body">
            {note.cards.length ? (
              <>
                <div className="note-card-panel-actions">
                  <span>{note.cards.length} 张卡片</span>
                  <button
                    type="button"
                    disabled={summarizing}
                    onClick={() => void summarizeNote(true)}
                  >
                    <BookOpen size={14} />
                    {summarizing ? "重新总结中" : "重新总结"}
                  </button>
                </div>
                <div className="grid gap-4">
                  {note.cards.map((card) => (
                    <article className="note-card-panel-card" key={card.id}>
                      <div className="note-card-panel-title">
                        <div className="text-sm font-semibold text-emerald-900">
                          1. 该知识点名称
                        </div>
                        <h3>{card.title}</h3>
                      </div>
                      <CardHighlights summary={card.summary} sections={card.sections} />
                    </article>
                  ))}
                </div>
              </>
            ) : (
              <div className="note-card-panel-empty">
                <BookOpenCheck aria-hidden="true" size={26} strokeWidth={1.5} />
                <strong>当前没有知识卡片</strong>
                <button type="button" disabled={summarizing} onClick={() => void summarizeNote()}>
                  <BookOpen size={15} />
                  {summarizing ? "AI 总结中" : "AI 总结此笔记"}
                </button>
              </div>
            )}
          </div>
        </aside>
      ) : null}
    </div>
  );
}

function NoteMarkdown({
  markdown,
  onOpenNote,
}: {
  markdown: string;
  onOpenNote: (event: React.MouseEvent, targetId: string) => void;
}) {
  return (
    <ReactMarkdown
      components={{
        a: ({ children, href, title }) =>
          href?.startsWith("/notes/") ? (
            <Link
              className="note-wikilink"
              href={href}
              onClick={(event) => {
                const targetId = href.slice("/notes/".length).split("/")[0];
                if (targetId) onOpenNote(event, targetId);
              }}
            >
              {children}
            </Link>
          ) : (
            <a href={href} title={title}>
              {children}
            </a>
          ),
        code: ({ children, className }) =>
          className ? (
            <code className="block overflow-x-auto rounded-lg bg-slate-900 p-4 font-mono text-xs leading-6 text-slate-100">
              {children}
            </code>
          ) : (
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-sm text-slate-700">
              {children}
            </code>
          ),
      }}
      rehypePlugins={[noteHtml, [rehypeSanitize, noteSchema]]}
      remarkPlugins={[remarkGfm]}
    >
      {markdown}
    </ReactMarkdown>
  );
}

function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character] ?? character,
  );
}

function expandWikiLinks(content: string, links: Array<{ id: string; title: string }>) {
  const byTitle = new Map(links.map((link) => [link.title, link]));
  return content.replace(
    /!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g,
    (match, rawTarget: string, alias?: string) => {
      const target = rawTarget.trim();
      const link = byTitle.get(target);
      if (link) return `[${alias?.trim() || link.title}](/notes/${link.id})`;
      return `\`${match}\``;
    },
  );
}
