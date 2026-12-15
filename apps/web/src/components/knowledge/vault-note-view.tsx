"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  BookOpen,
  BookOpenCheck,
  Check,
  ChevronRight,
  FileText,
  GitCompareArrows,
  Lightbulb,
  Link2,
  LoaderCircle,
  Pencil,
  ShieldAlert,
  Target,
  Wrench,
  X
} from "lucide-react";
import { useToast } from "@/components/ui/toast-provider";

const MarkdownWysiwygEditor = dynamic(
  () =>
    import("./markdown-wysiwyg-editor").then(
      (module) => module.MarkdownWysiwygEditor
    ),
  {
    ssr: false,
    loading: () => (
      <div className="markdown-wysiwyg-loading">
        <LoaderCircle className="animate-spin" size={18} />
        正在准备编辑器…
      </div>
    )
  }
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
    id: string;
    title: string;
    relativePath: string;
    content: string;
    studyDate: string;
    updatedAt: string;
    tags: string[];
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

export function VaultNoteView({
  noteId,
  showBreadcrumb = true,
  onLoaded,
  onOpenNote
}: {
  noteId: string;
  showBreadcrumb?: boolean;
  onLoaded?: (note: VaultNoteMeta) => void;
  onOpenNote?: (noteId: string) => void;
}) {
  const { showToast } = useToast();
  const [data, setData] = useState<NoteData | null>(null);
  const [error, setError] = useState("");
  const [summarizing, setSummarizing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [cardPanelOpen, setCardPanelOpen] = useState(true);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [editorInitialContent, setEditorInitialContent] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const onLoadedRef = useRef(onLoaded);
  const layoutRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const narrowRef = useRef<boolean | null>(null);
  const draftRef = useRef("");
  const savedContentRef = useRef("");
  const saveTimerRef = useRef<number | null>(null);
  const saveAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    onLoadedRef.current = onLoaded;
  }, [onLoaded]);

  useEffect(() => {
    fetch(`/api/notes/${noteId}`, { cache: "no-store" })
      .then(async (response) => {
        const body = (await response.json()) as NoteData & { error?: string };
        if (!response.ok) throw new Error(body.error ?? "笔记加载失败");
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
          updatedAt: body.note.updatedAt
        });
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : "笔记加载失败"));
  }, [noteId]);

  const persistContent = useCallback(
    async (content: string) => {
      if (content === savedContentRef.current) return;
      saveAbortRef.current?.abort();
      const controller = new AbortController();
      saveAbortRef.current = controller;
      setSaveState("saving");
      try {
        const response = await fetch(`/api/notes/${noteId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content }),
          signal: controller.signal
        });
        const result = (await response.json()) as {
          note?: { updatedAt: string };
          error?: string;
        };
        if (!response.ok) throw new Error(result.error ?? "保存失败");
        savedContentRef.current = content;
        setData((current) =>
          current
            ? {
                note: {
                  ...current.note,
                  content,
                  updatedAt: result.note?.updatedAt ?? current.note.updatedAt,
                  tags: extractTagsClient(content)
                }
              }
            : current
        );
        setSaveState(draftRef.current === content ? "saved" : "unsaved");
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        setSaveState("error");
      }
    },
    [noteId]
  );

  const toggleEditing = useCallback(() => {
    if (editing) {
      void persistContent(draftRef.current);
      setEditing(false);
      return;
    }
    if (!data) return;
    const current = data.note.content;
    setDraft(current);
    setEditorInitialContent(current);
    draftRef.current = current;
    savedContentRef.current = current;
    setSaveState("saved");
    setEditing(true);
    setCardPanelOpen(false);
  }, [data, editing, persistContent]);

  useEffect(() => {
    if (!editing || draft === savedContentRef.current) return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void persistContent(draft);
    }, 600);
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [draft, editing, persistContent]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveAbortRef.current?.abort();
      if (draftRef.current !== savedContentRef.current) {
        void fetch(`/api/notes/${noteId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: draftRef.current }),
          keepalive: true
        });
      }
    };
  }, [noteId]);

  useEffect(() => {
    const renameNote = (event: Event) => {
      const detail = (
        event as CustomEvent<{ id: string; title: string; relativePath: string }>
      ).detail;
      if (!detail?.id) return;
      setData((current) =>
        current && current.note.id === detail.id
          ? {
              note: {
                ...current.note,
                title: detail.title,
                relativePath: detail.relativePath
              }
            }
          : current
      );
    };
    const renameFolder = (event: Event) => {
      const detail = (
        event as CustomEvent<{ oldPath: string; path: string }>
      ).detail;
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
            relativePath: `${detail.path}${current.note.relativePath.slice(detail.oldPath.length)}`
          }
        };
      });
    };
    window.addEventListener("kvali:note-renamed", renameNote);
    window.addEventListener("kvali:folder-renamed", renameFolder);
    return () => {
      window.removeEventListener("kvali:note-renamed", renameNote);
      window.removeEventListener("kvali:folder-renamed", renameFolder);
    };
  }, []);

  const layoutReady = Boolean(data);
  useEffect(() => {
    const element = layoutRef.current;
    if (!layoutReady || !element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (typeof width !== "number") return;
      const narrow = width < 720;
      if (narrowRef.current === narrow) return;
      narrowRef.current = narrow;
      setCardPanelOpen(!narrow);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [layoutReady]);

  async function summarizeNote(force = false) {
    setSummarizing(true);
    try {
      const response = await fetch(`/api/notes/${noteId}/summarize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force })
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "AI 总结失败");
      const refreshed = await fetch(`/api/notes/${noteId}`, { cache: "no-store" });
      if (refreshed.ok) {
        const refreshedBody = (await refreshed.json()) as NoteData;
        setData(refreshedBody);
        setDraft(refreshedBody.note.content);
        draftRef.current = refreshedBody.note.content;
        savedContentRef.current = refreshedBody.note.content;
        setSaveState("saved");
        onLoadedRef.current?.({
          id: refreshedBody.note.id,
          title: refreshedBody.note.title,
          relativePath: refreshedBody.note.relativePath,
          studyDate: refreshedBody.note.studyDate,
          updatedAt: refreshedBody.note.updatedAt
        });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "AI 总结失败");
    } finally {
      setSummarizing(false);
    }
  }

  if (error) return <p className="error-text">{error}</p>;
  if (!data) return <p className="muted">正在加载笔记…</p>;
  const { note } = data;
  const folders = note.relativePath.split("/").slice(0, -1);
  const markdown = expandWikiLinks(note.content, note.outgoing);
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
          newName: nextTitle
        })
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
                relativePath: result.note!.relativePath
              }
            }
          : current
      );
      window.dispatchEvent(
        new CustomEvent("kvali:note-renamed", { detail: result.note })
      );
      onLoadedRef.current?.({
        id: note.id,
        title: result.note.title,
        relativePath: result.note.relativePath,
        studyDate: note.studyDate,
        updatedAt: note.updatedAt
      });
      showToast("文件名已更新。");
    } catch (cause) {
      if (titleRef.current) titleRef.current.textContent = note.title;
      showToast(cause instanceof Error ? cause.message : "重命名失败", "error");
    } finally {
      setRenaming(false);
    }
  }

  return (
    <div className="vault-note-container" ref={layoutRef}>
      <div className={`vault-note-layout ${cardPanelOpen ? "" : "is-panel-closed"}`}>
      <article className="vault-note-article rounded-2xl bg-slate-50 px-4 py-5 text-slate-900 sm:px-6 sm:py-7">
        {showBreadcrumb ? (
          <nav className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500" aria-label="笔记路径">
            <Link className="rounded-md px-1.5 py-1 hover:bg-white hover:text-emerald-700" href="/graph">
              笔记库
            </Link>
            {folders.map((folder) => (
              <span className="flex items-center gap-1.5" key={folder}>
                <ChevronRight size={13} />
                {folder}
              </span>
            ))}
          </nav>
        ) : null}
        <header className="mt-5 flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-6">
          <div className="min-w-0">
            <p className="mb-1.5 text-xs font-medium text-emerald-700">Markdown 原始笔记</p>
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
            <p className="mt-2 font-mono text-xs text-slate-500">{note.relativePath}</p>
          </div>
          <div className="note-header-actions">
            <button
              aria-label={editing ? "切换到阅读视图" : "切换到编辑视图"}
              className="note-mode-toggle"
              data-tooltip={
                editing
                  ? "该标签页处于编辑视图中\n点击此处切换至阅读视图"
                  : "该标签页处于阅读视图中\n点击此处切换至编辑视图"
              }
              type="button"
              onClick={toggleEditing}
            >
              {editing ? (
                <BookOpen aria-hidden="true" size={16} />
              ) : (
                <Pencil aria-hidden="true" size={16} />
              )}
            </button>
            <button
              className={`note-card-toggle ${cardPanelOpen ? "active" : ""}`}
              type="button"
              aria-expanded={cardPanelOpen}
              onClick={() => setCardPanelOpen((open) => !open)}
            >
              <BookOpenCheck aria-hidden="true" size={16} />
              <span>AI 卡片</span>
              <span className={`note-card-status ${note.cards.length ? "ready" : ""}`}>
                {note.cards.length ? "已总结" : "未总结"}
              </span>
            </button>
          </div>
        </header>
        {note.tags.length ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {note.tags.map((tag) => (
              <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs text-emerald-700" key={tag}>
                #{tag}
              </span>
            ))}
          </div>
        ) : null}
        {editing ? (
          <section
            className="vault-markdown-editor"
            onBlur={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
              void persistContent(draftRef.current);
            }}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                void persistContent(draftRef.current);
              }
            }}
          >
            <div className="markdown-editor-toolbar">
              <span className="markdown-editor-title">
                <Pencil aria-hidden="true" size={15} />
                Markdown 编辑
              </span>
              <span className={`note-save-state is-${saveState}`} role="status">
                {saveState === "saving" ? <LoaderCircle className="animate-spin" size={14} /> : null}
                {saveState === "saved" ? <Check size={14} /> : null}
                {saveState === "error" ? <AlertTriangle size={14} /> : null}
                {saveState === "saving"
                  ? "保存中…"
                  : saveState === "unsaved"
                    ? "等待保存…"
                    : saveState === "error"
                      ? "保存失败"
                      : "已保存"}
              </span>
            </div>
            <div className="markdown-wysiwyg-surface">
              <MarkdownWysiwygEditor
                initialValue={editorInitialContent}
                onChange={(next) => {
                  setDraft(next);
                  draftRef.current = next;
                  setSaveState(
                    next === savedContentRef.current ? "saved" : "unsaved"
                  );
                }}
              />
            </div>
            <div className="markdown-editor-help">
              所见即所得编辑：直接输入 # 标题、**粗体**、*斜体*、~~删除线~~、- 列表、1. 有序列表、- [ ] 任务列表、&gt; 引用、`代码`、代码块、表格、链接、图片和 [[双链]]。
            </div>
          </section>
        ) : (
          <section className="mt-5 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
            <div className="vault-note-markdown">
              <NoteMarkdown markdown={markdown} onOpenNote={noteLinkClick} />
            </div>
          </section>
        )}
        <section className="mt-5 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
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
      </article>

      {cardPanelOpen ? (
        <aside className="note-card-panel" aria-label="AI 知识卡片">
          <header className="note-card-panel-header">
            <div>
              <p>AI 学习整理</p>
              <h2>
                <BookOpenCheck aria-hidden="true" size={17} />
                知识卡片
              </h2>
            </div>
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
                        <span>01 · 知识点名称</span>
                        <h3>{card.title}</h3>
                        {card.summary ? <p>{card.summary}</p> : null}
                      </div>
                      <div className="note-card-panel-sections">
                        <InlineCardBlock
                          icon={Target}
                          number="02"
                          text={card.sections.purpose}
                          title="干什么"
                        />
                        <InlineCardBlock
                          icon={BookOpenCheck}
                          number="03"
                          text={card.sections.definition}
                          title="概念理解"
                        />
                        <InlineCardBlock
                          icon={Wrench}
                          number="04"
                          text={combineCardSections(
                            card.sections.rationale,
                            card.sections.useCases,
                            card.sections.implementation
                          )}
                          title="实现什么功能（为什么用、怎么用）"
                        />
                        <InlineCardBlock
                          icon={GitCompareArrows}
                          number="05"
                          text={combineCardSections(
                            card.sections.advantages && `优点：${card.sections.advantages}`,
                            card.sections.disadvantages && `缺点与限制：${card.sections.disadvantages}`,
                            card.sections.differences && `与其他知识点的区别：${card.sections.differences}`
                          )}
                          title="优缺点 / 与其他知识点的区别"
                        />
                        <InlineCardBlock
                          icon={AlertTriangle}
                          number="06"
                          text={
                            card.sections.commonMistakes ||
                            card.sections.differences ||
                            "暂无明确记录"
                          }
                          title="使用常犯错误"
                          tone="warning"
                        />
                        <InlineCardBlock
                          icon={ShieldAlert}
                          number="07"
                          text={
                            card.sections.precautions ||
                            card.sections.relatedPoints ||
                            "暂无额外注意事项"
                          }
                          title="注意事项"
                        />
                        <InlineCardBlock
                          icon={Lightbulb}
                          number="08"
                          text={
                            card.sections.optimization ||
                            card.sections.implementation ||
                            "需要结合具体场景判断"
                          }
                          title="是否可优化"
                          tone="success"
                        />
                      </div>
                    </article>
                  ))}
                </div>
              </>
            ) : (
              <div className="note-card-panel-empty">
                <BookOpenCheck aria-hidden="true" size={26} strokeWidth={1.5} />
                <strong>当前没有知识卡片</strong>
                <p>只为当前这一篇笔记生成一张完整卡片。</p>
                <button
                  type="button"
                  disabled={summarizing}
                  onClick={() => void summarizeNote()}
                >
                  <BookOpen size={15} />
                  {summarizing ? "AI 总结中" : "AI 总结此笔记"}
                </button>
              </div>
            )}
          </div>
        </aside>
      ) : null}
      </div>
    </div>
  );
}

function NoteMarkdown({
  markdown,
  onOpenNote
}: {
  markdown: string;
  onOpenNote: (event: React.MouseEvent, targetId: string) => void;
}) {
  return (
    <ReactMarkdown
      components={{
        a: ({ children, href }) =>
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
            <a href={href}>{children}</a>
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
          )
      }}
      rehypePlugins={[rehypeSanitize]}
      remarkPlugins={[remarkGfm]}
    >
      {markdown}
    </ReactMarkdown>
  );
}

function InlineCardBlock({
  icon: Icon,
  number,
  title,
  text,
  tone,
  className = ""
}: {
  icon: typeof Target;
  number: string;
  title: string;
  text?: string;
  tone?: "warning" | "success";
  className?: string;
}) {
  return (
    <section
      className={`rounded-lg border p-4 ${
        tone === "warning"
          ? "border-amber-200 bg-amber-50"
          : tone === "success"
            ? "border-emerald-200 bg-emerald-50"
            : "border-slate-200 bg-white"
      } ${className}`}
    >
      <div className="flex items-center gap-2">
        <span className="font-mono text-[10px] font-semibold text-emerald-700">{number}</span>
        <Icon aria-hidden="true" className="text-slate-500" size={15} strokeWidth={1.6} />
        <h4 className="text-sm font-semibold text-slate-800">{title}</h4>
      </div>
      <p className="mt-2 whitespace-pre-line text-sm leading-6 text-slate-600">
        {text?.trim() || "暂无内容"}
      </p>
    </section>
  );
}

function combineCardSections(...parts: Array<string | undefined>) {
  return parts.map((part) => part?.trim()).filter(Boolean).join("\n\n");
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
        "'": "&#39;"
      })[character] ?? character
  );
}

function extractTagsClient(markdown: string) {
  const tags = new Set<string>();
  for (const match of markdown.matchAll(/(^|[^\p{L}\p{N}_/-])#([\p{L}\p{N}_/-]+)/gu)) {
    if (match[2]) tags.add(match[2]);
  }
  return [...tags];
}

function expandWikiLinks(
  content: string,
  links: Array<{ id: string; title: string }>
) {
  const byTitle = new Map(links.map((link) => [link.title, link]));
  return content.replace(
    /!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g,
    (match, rawTarget: string, alias?: string) => {
      const target = rawTarget.trim();
      const link = byTitle.get(target);
      if (link) return `[${alias?.trim() || link.title}](/notes/${link.id})`;
      return `\`${match}\``;
    }
  );
}
