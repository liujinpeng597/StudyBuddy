"use client";
import { dragTab } from "./tab-drag";
import { useContextMenu } from "../ui/context-menu";

import { VaultDisplayPath } from "@/lib/client/vault-display-path";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from "react";
import {
  ArrowLeft,
  PanelLeftClose,
  PanelRightClose,
  CopyX,
  SquareX,
  ArrowRight,
  Columns2,
  FileText,
  FolderOpen,
  Network,
  Plus,
  Rows2,
  Search,
  SquarePen,
  X
} from "lucide-react";
import {
  VaultNoteView,
  type SaveBeforeClose,
  type VaultNoteMeta
} from "@/components/knowledge/vault-note-view";

type PaneId = "primary" | "secondary";
type SplitDirection = "vertical" | "horizontal";

type DocumentTab = {
  id: string;
  noteId: string | null;
};

type WorkspaceState = {
  hydrated: boolean;
  tabs: DocumentTab[];
  primaryTabId: string | null;
  secondaryTabId: string | null;
  splitDirection: SplitDirection;
  splitRatio: number;
  activePane: PaneId;
  meta: Record<string, VaultNoteMeta>;
};

type SavedWorkspace = {
  tabs?: unknown;
  primaryTabId?: unknown;
  secondaryTabId?: unknown;
  splitDirection?: unknown;
  splitRatio?: unknown;
  activePane?: unknown;
  meta?: unknown;
};

type WorkspaceAction =
  | {
      type: "hydrate";
      currentId: string | null;
      saved: SavedWorkspace | null;
      newTabId: string;
    }
  | { type: "open-note"; id: string; newTabId: string }
  | { type: "move-tab"; tabId: string; index: number }
  | { type: "new-tab"; tabId: string }
  | { type: "focus-pane"; pane: PaneId }
  | { type: "select-tab"; tabId: string }
  | { type: "toggle-split"; direction: SplitDirection; tabId: string }
  | { type: "set-split-ratio"; ratio: number }
  | { type: "close-tabs"; ids: Set<string> }
  | { type: "rename-note"; id: string; title: string; relativePath: string }
  | { type: "rename-folder"; oldPath: string; newPath: string }
  | { type: "note-meta"; meta: VaultNoteMeta };

const STORAGE_KEY = "kvali:note-tabs:v1";

export function DocumentTabsWorkspace({ noteId, workspace }: { noteId: string | null; workspace:string }) {
  const storageKey = STORAGE_KEY + ":" + workspace;
  const router = useRouter();
  const initialIdRef = useRef(noteId);
  const pathname = usePathname();
  const lastRouteRef = useRef(noteId);
  const tabsRef = useRef<HTMLDivElement>(null);
  const panesRef = useRef<HTMLDivElement>(null);
  const resizeRef = useRef<{ rect: DOMRect } | null>(null);
  const [resizing, setResizing] = useState(false);
  const [state, dispatch] = useReducer(workspaceReducer, noteId, createInitialState);

  useEffect(() => {
    let saved: SavedWorkspace | null = null;
    try {
      const raw = localStorage.getItem(storageKey) ?? localStorage.getItem(STORAGE_KEY);
      if (raw && !localStorage.getItem(storageKey)) {
        localStorage.setItem(storageKey,raw);
        localStorage.removeItem(STORAGE_KEY);
      }
      if (raw) saved = JSON.parse(raw) as SavedWorkspace;
    } catch {
      localStorage.removeItem(storageKey);
    }
    dispatch({
      type: "hydrate",
      currentId: initialIdRef.current,
      saved,
      newTabId: createTabId()
    });
  }, [storageKey]);

  useEffect(() => {
    if (!state.hydrated) return;
    const routeId = pathname.match(/^\/notes\/([^/]+)\/?$/)?.[1] ?? null;
    if (lastRouteRef.current === routeId) return;
    lastRouteRef.current = routeId;
    if (routeId) dispatch({ type: "open-note", id: routeId, newTabId: createTabId() });
  }, [pathname, state.hydrated]);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const editing = Boolean(
        target?.closest("input, textarea, select, [contenteditable='true']")
      );
      const key = event.key.toLowerCase();
      if (key === "n") {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent("kvali:create-note"));
      } else if (key === "o") {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent("kvali:open-file"));
      } else if (key === "k" && !editing) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent("kvali:open-search"));
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

  useEffect(() => {
    if (!state.hydrated) return;
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        tabs: state.tabs,
        primaryTabId: state.primaryTabId,
        secondaryTabId: state.secondaryTabId,
        splitDirection: state.splitDirection,
        splitRatio: state.splitRatio,
        activePane: state.activePane,
        meta: state.meta
      })
    );
  }, [state,storageKey]);

  useEffect(() => {
    const renameNote = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          id: string;
          title: string;
          relativePath: string;
        }>
      ).detail;
      if (detail?.id) {
        dispatch({
          type: "rename-note",
          id: detail.id,
          title: detail.title,
          relativePath: detail.relativePath
        });
      }
    };
    const renameFolder = (event: Event) => {
      const detail = (
        event as CustomEvent<{ oldPath: string; path: string }>
      ).detail;
      if (detail?.oldPath && detail.path) {
        dispatch({
          type: "rename-folder",
          oldPath: detail.oldPath,
          newPath: detail.path
        });
      }
    };
    window.addEventListener("kvali:note-renamed", renameNote);
    window.addEventListener("kvali:folder-renamed", renameFolder);
    return () => {
      window.removeEventListener("kvali:note-renamed", renameNote);
      window.removeEventListener("kvali:folder-renamed", renameFolder);
    };
  }, []);

  useEffect(() => {
    if (!resizing) return;
    const previousCursor = document.body.style.cursor;
    const previousSelection = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelection;
    };
  }, [resizing]);

  const handleMeta = useCallback((meta: VaultNoteMeta) => {
    dispatch({ type: "note-meta", meta });
  }, []);

  const syncPrimaryUrl = useCallback((nextNoteId: string | null) => {
    lastRouteRef.current = nextNoteId;
    window.history.replaceState(
      null,
      "",
      nextNoteId ? `/notes/${nextNoteId}` : "/notes"
    );
  }, []);

  useEffect(() => {
    const removed = (event: Event) => {
      const ids = new Set((event as CustomEvent<string[]>).detail);
      let next = state;
      for (const tab of state.tabs) {
        if (!tab.noteId || !ids.has(tab.noteId)) continue;
        const close = new CustomEvent("kvali:close-deleted", {
          detail: tab.noteId,
          cancelable: true
        });
        if (!window.dispatchEvent(close)) continue;
        const action = { type: "close-tabs", ids: new Set([tab.id]) } as const;
        next = workspaceReducer(next, action);
        dispatch(action);
      }
      if (next.primaryTabId !== state.primaryTabId)
        syncPrimaryUrl(next.tabs.find((t) => t.id === next.primaryTabId)?.noteId ?? null);
    };
    const renamed = (event: Event) => {
      for (const note of (event as CustomEvent<VaultNoteMeta[]>).detail)
        if (state.tabs.some((tab) => tab.noteId === note.id))
          dispatch({
            type: "rename-note",
            id: note.id,
            title: note.title,
            relativePath: note.relativePath
          });
    };
    window.addEventListener("kvali:files-removed", removed);
    window.addEventListener("kvali:files-renamed", renamed);
    return () => {
      window.removeEventListener("kvali:files-removed", removed);
      window.removeEventListener("kvali:files-renamed", renamed);
    };
  }, [state, syncPrimaryUrl]);

  const selectTab = useCallback(
    (tabId: string) => {
      const tab = state.tabs.find((item) => item.id === tabId);
      const secondaryActive =
        state.activePane === "secondary" && Boolean(state.secondaryTabId);
      dispatch({ type: "select-tab", tabId });
      if (!secondaryActive) syncPrimaryUrl(tab?.noteId ?? null);
    },
    [state.activePane, state.secondaryTabId, state.tabs, syncPrimaryUrl]
  );

  const openNoteInActivePane = useCallback(
    (targetId: string) => {
      const secondaryActive =
        state.activePane === "secondary" && Boolean(state.secondaryTabId);
      dispatch({ type: "open-note", id: targetId, newTabId: createTabId() });
      if (!secondaryActive) syncPrimaryUrl(targetId);
    },
    [state.activePane, state.secondaryTabId, syncPrimaryUrl]
  );

  const menu = useContextMenu();
  function addBlankTab() {
    const blankTab = { id: createTabId(), noteId: null } satisfies DocumentTab;
    const primaryActive =
      state.activePane === "primary" || !state.secondaryTabId;
    dispatch({ type: "new-tab", tabId: blankTab.id });
    if (primaryActive) syncPrimaryUrl(null);
  }

  const primarySave = useRef<SaveBeforeClose | null>(null);
  const secondarySave = useRef<SaveBeforeClose | null>(null);
  useEffect(() => {
    function save(event: Event) {
      const pending = (event as CustomEvent<Promise<boolean>[]>).detail;
      if (primarySave.current) pending.push(primarySave.current());
      if (secondarySave.current) pending.push(secondarySave.current());
    }
    window.addEventListener("kvali:before-workspace",save);
    return () => window.removeEventListener("kvali:before-workspace",save);
  }, []);

  async function closeTabs(targets: DocumentTab[]) {
    const action = {type: "close-tabs", ids: new Set(targets.map(t => t.id))} as const;
    const next = workspaceReducer(state, action);
    const saves = [];
    if (next.primaryTabId !== state.primaryTabId && primarySave.current)
      saves.push(primarySave.current());
    if (next.secondaryTabId !== state.secondaryTabId && secondarySave.current)
      saves.push(secondarySave.current());
    if (saves.length && !(await Promise.all(saves)).every(Boolean)) return;
    if (next.primaryTabId !== state.primaryTabId)
      syncPrimaryUrl(next.tabs.find(t => t.id === next.primaryTabId)?.noteId ?? null);
    dispatch(action);
  }

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    const container = panesRef.current;
    if (!container) return;
    event.preventDefault();
    resizeRef.current = { rect: container.getBoundingClientRect() };
    event.currentTarget.setPointerCapture(event.pointerId);
    setResizing(true);
  }

  function moveResize(event: ReactPointerEvent<HTMLDivElement>) {
    const resize = resizeRef.current;
    if (!resize) return;
    const ratio = (event.clientX - resize.rect.left) / resize.rect.width;
    dispatch({ type: "set-split-ratio", ratio });
  }

  function endResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resizeRef.current = null;
    setResizing(false);
  }

  function resizeWithKeyboard(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      dispatch({ type: "set-split-ratio", ratio: state.splitRatio - 0.03 });
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      dispatch({ type: "set-split-ratio", ratio: state.splitRatio + 0.03 });
    } else if (event.key === "Home") {
      event.preventDefault();
      dispatch({ type: "set-split-ratio", ratio: 0.25 });
    } else if (event.key === "End") {
      event.preventDefault();
      dispatch({ type: "set-split-ratio", ratio: 0.75 });
    }
  }

  const primaryTab = state.tabs.find((tab) => tab.id === state.primaryTabId) ?? null;
  const secondaryTab =
    state.tabs.find((tab) => tab.id === state.secondaryTabId) ?? null;
  const activeTabId =
    state.activePane === "secondary" && secondaryTab
      ? secondaryTab.id
      : (primaryTab?.id ?? null);
  const activeTab = state.tabs.find((tab) => tab.id === activeTabId) ?? null;
  useEffect(() => {
    tabsRef.current?.querySelector(".document-tab.active")?.scrollIntoView({
      block: "nearest", inline: "nearest"
    });
  }, [activeTabId]);

  const verticalSplit = Boolean(
    secondaryTab && state.splitDirection === "vertical"
  );

  return (
    <section
      className={`document-workspace ${activeTab?.noteId ? "has-note-tab" : ""}`}
    >
      {menu.popup}
      <div className="document-tabsbar">
        <div ref={tabsRef} className="document-tabs-scroll" role="tablist" aria-label="已打开的笔记">
          {state.tabs.length === 0 ? (
            <div className="document-tab document-tab-empty active">
              <button
                className="document-tab-main"
                type="button"
                role="tab"
                aria-selected="true"
              >
                <span>新标签页</span>
              </button>
              <button
                className="document-tab-close"
                type="button"
                aria-label="关闭新标签页"
                title="关闭标签"
                onClick={() => undefined}
              >
                <X aria-hidden="true" size={13} />
              </button>
            </div>
          ) : null}
          {state.tabs.map((tab, index) => {
            const title = tab.noteId
              ? (state.meta[tab.noteId]?.title ?? "正在加载…")
              : "新标签页";
            const active = tab.id === activeTabId;
            return (
              <div className={`document-tab ${active ? "active" : ""}`} key={tab.id}>
                <button
                  className="document-tab-main"
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title={title}
                  onPointerDown={event => dragTab(event, index => dispatch({ type:"move-tab", tabId:tab.id, index }))}
                  onContextMenu={event => menu.open(event, [
                    { label: "新建标签页", icon: <Plus size={15} />, run: addBlankTab },
                    { label: "关闭标签页", icon: <X size={15} />, run: () => closeTabs([tab]) },
                    { label: "关闭其他标签页", icon: <CopyX size={15} />, divider: true, disabled: state.tabs.length < 2,
                      run: () => closeTabs(state.tabs.filter(t => t.id !== tab.id)) },
                    { label: "关闭左侧标签页", icon: <PanelLeftClose size={15} />, disabled: index === 0,
                      run: () => closeTabs(state.tabs.slice(0,index)) },
                    { label: "关闭右侧标签页", icon: <PanelRightClose size={15} />, disabled: index === state.tabs.length-1,
                      run: () => closeTabs(state.tabs.slice(index+1)) },
                    { label: "关闭所有标签页", icon: <SquareX size={15} />, divider: true,
                      run: () => closeTabs(state.tabs) }
                  ])}
                  onClick={() => selectTab(tab.id)}
                >
                  {tab.noteId ? (
                    <FileText aria-hidden="true" size={14} strokeWidth={1.7} />
                  ) : null}
                  <span>{title}</span>
                </button>
                <button
                  className="document-tab-close"
                  type="button"
                  aria-label={`关闭 ${title}`}
                  title="关闭标签"
                  onClick={() => closeTabs([tab])}
                >
                  <X aria-hidden="true" size={13} />
                </button>
              </div>
            );
          })}
          <button
            className="document-tab-add"
            type="button"
            aria-label="新建标签页"
            title="新建标签页"
            onClick={addBlankTab}
          >
            <Plus aria-hidden="true" size={17} />
          </button>
        </div>
        <div className="document-layout-controls" aria-label="分屏控制">
          <button
            className={
              state.secondaryTabId && state.splitDirection === "vertical"
                ? "is-active"
                : ""
            }
            type="button"
            aria-label="左右分屏"
            aria-pressed={Boolean(
              state.secondaryTabId && state.splitDirection === "vertical"
            )}
            disabled={!primaryTab}
            title="左右分屏"
            onClick={() =>
              dispatch({
                type: "toggle-split",
                direction: "vertical",
                tabId: createTabId()
              })
            }
          >
            <Columns2 aria-hidden="true" size={17} />
          </button>
          <button
            className={
              state.secondaryTabId && state.splitDirection === "horizontal"
                ? "is-active"
                : ""
            }
            type="button"
            aria-label="上下分屏"
            aria-pressed={Boolean(
              state.secondaryTabId && state.splitDirection === "horizontal"
            )}
            disabled={!primaryTab}
            title="上下分屏"
            onClick={() =>
              dispatch({
                type: "toggle-split",
                direction: "horizontal",
                tabId: createTabId()
              })
            }
          >
            <Rows2 aria-hidden="true" size={17} />
          </button>
        </div>
      </div>

      <div
        ref={panesRef}
        className={`document-panes ${
          secondaryTab ? `is-split split-${state.splitDirection}` : "is-single"
        }`}
        style={
          verticalSplit
            ? {
                gridTemplateColumns: `${state.splitRatio}fr 6px ${1 - state.splitRatio}fr`
              }
            : undefined
        }
      >
        <DocumentPane
          saveRef={primarySave}
          active={state.activePane === "primary"}
          noteId={primaryTab?.noteId ?? null}
          meta={primaryTab?.noteId ? state.meta[primaryTab.noteId] : undefined}
          onFocus={() => dispatch({ type: "focus-pane", pane: "primary" })}
          onLoaded={handleMeta}
          onOpenNote={openNoteInActivePane}
          onBack={() => router.back()}
          onForward={() => router.forward()}
          onCreate={() =>
            window.dispatchEvent(new CustomEvent("kvali:create-note"))
          }
          onOpenFile={() =>
            window.dispatchEvent(new CustomEvent("kvali:open-file"))
          }
          onSearch={() =>
            window.dispatchEvent(new CustomEvent("kvali:open-search"))
          }
          onGraph={() => router.push("/graph")}
        />
        {verticalSplit ? (
          <div
            className={`document-splitter ${resizing ? "is-dragging" : ""}`}
            role="separator"
            aria-label="调整左右窗格比例"
            aria-orientation="vertical"
            aria-valuemin={25}
            aria-valuemax={75}
            aria-valuenow={Math.round(state.splitRatio * 100)}
            tabIndex={0}
            onDoubleClick={() => dispatch({ type: "set-split-ratio", ratio: 0.5 })}
            onKeyDown={resizeWithKeyboard}
            onPointerCancel={endResize}
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
          />
        ) : null}
        {secondaryTab ? (
          <DocumentPane
            saveRef={secondarySave}
            active={state.activePane === "secondary"}
            noteId={secondaryTab.noteId}
            meta={secondaryTab.noteId ? state.meta[secondaryTab.noteId] : undefined}
            onFocus={() => dispatch({ type: "focus-pane", pane: "secondary" })}
            onLoaded={handleMeta}
            onOpenNote={openNoteInActivePane}
            onBack={() => router.back()}
            onForward={() => router.forward()}
            onCreate={() =>
              window.dispatchEvent(new CustomEvent("kvali:create-note"))
            }
            onOpenFile={() =>
              window.dispatchEvent(new CustomEvent("kvali:open-file"))
            }
            onSearch={() =>
              window.dispatchEvent(new CustomEvent("kvali:open-search"))
            }
            onGraph={() => router.push("/graph")}
          />
        ) : null}
      </div>
    </section>
  );
}

function DocumentPane({
  saveRef,
  active,
  noteId,
  meta,
  onFocus,
  onLoaded,
  onOpenNote,
  onBack,
  onForward,
  onCreate,
  onOpenFile,
  onSearch,
  onGraph
}: {
  saveRef: React.Ref<SaveBeforeClose>;
  active: boolean;
  noteId: string | null;
  meta?: VaultNoteMeta;
  onFocus: () => void;
  onLoaded: (meta: VaultNoteMeta) => void;
  onOpenNote: (noteId: string) => void;
  onBack: () => void;
  onForward: () => void;
  onCreate: () => void;
  onOpenFile: () => void;
  onSearch: () => void;
  onGraph: () => void;
}) {
  const displayPath = useContext(VaultDisplayPath);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const folders = displayPath(meta?.relativePath ?? "").split("/").slice(0, -1).filter(Boolean);

  return (
    <section
      className={`document-pane ${active ? "is-active" : ""}`}
      onPointerDown={onFocus}
    >
      <div className="document-pane-nav">
        <button type="button" aria-label="后退" title="后退" onClick={onBack}>
          <ArrowLeft aria-hidden="true" size={17} />
        </button>
        <button type="button" aria-label="前进" title="前进" onClick={onForward}>
          <ArrowRight aria-hidden="true" size={17} />
        </button>
        <nav className="document-breadcrumb" aria-label="笔记路径">
          {noteId ? <Link href="/graph">Kvali</Link> : null}
          {noteId
            ? folders.map((folder, index) => (
                <span key={index}>
                  <span className="document-breadcrumb-separator">/</span>
                  {folder}
                </span>
              ))
            : null}
          <span className="document-breadcrumb-current">
            {noteId ? (
              <>
                <span className="document-breadcrumb-separator">/</span>
                {meta?.title ?? "正在加载…"}
              </>
            ) : (
              "新标签页"
            )}
          </span>
        </nav>
        <div className="document-pane-tools" ref={setToolbar} />
      </div>
      {noteId ? (
        <div className="document-pane-scroll">
          <VaultNoteView
            saveRef={saveRef}
            key={noteId}
            noteId={noteId}
            toolbar={toolbar}
            onLoaded={onLoaded}
            onOpenNote={onOpenNote}
          />
        </div>
      ) : (
        <NewTabActions
          onCreate={onCreate}
          onGraph={onGraph}
          onOpenFile={onOpenFile}
          onSearch={onSearch}
        />
      )}
    </section>
  );
}

function NewTabActions({
  onCreate,
  onOpenFile,
  onSearch,
  onGraph
}: {
  onCreate: () => void;
  onOpenFile: () => void;
  onSearch: () => void;
  onGraph: () => void;
}) {
  return (
    <div className="document-empty-state">
      <div className="document-empty-actions">
        <button className="document-empty-action" type="button" onClick={onCreate}>
          <SquarePen aria-hidden="true" size={18} />
          <span>新建笔记</span>
          <kbd>Ctrl + N</kbd>
        </button>
        <button className="document-empty-action" type="button" onClick={onOpenFile}>
          <FolderOpen aria-hidden="true" size={18} />
          <span>打开文件</span>
          <kbd>Ctrl + O</kbd>
        </button>
        <button className="document-empty-action" type="button" onClick={onSearch}>
          <Search aria-hidden="true" size={18} />
          <span>搜索知识</span>
          <kbd>Ctrl + K</kbd>
        </button>
        <button className="document-empty-action" type="button" onClick={onGraph}>
          <Network aria-hidden="true" size={18} />
          <span>打开知识图</span>
        </button>
      </div>
    </div>
  );
}

function createInitialState(noteId: string | null): WorkspaceState {
  const initialTab: DocumentTab | null = noteId
    ? { id: createTabId(), noteId }
    : null;
  return {
    hydrated: false,
    tabs: initialTab ? [initialTab] : [],
    primaryTabId: initialTab?.id ?? null,
    secondaryTabId: null,
    splitDirection: "vertical",
    splitRatio: 0.5,
    activePane: "primary",
    meta: {}
  };
}

function workspaceReducer(
  state: WorkspaceState,
  action: WorkspaceAction
): WorkspaceState {
  switch (action.type) {
    case "hydrate": {
      let tabs = parseSavedTabs(action.saved?.tabs);
      let primaryTabId =
        typeof action.saved?.primaryTabId === "string" &&
        tabs.some((tab) => tab.id === action.saved?.primaryTabId)
          ? action.saved.primaryTabId
          : (tabs[0]?.id ?? null);
      let secondaryTabId =
        typeof action.saved?.secondaryTabId === "string" &&
        action.saved.secondaryTabId !== primaryTabId &&
        tabs.some((tab) => tab.id === action.saved?.secondaryTabId)
          ? action.saved.secondaryTabId
          : null;
      const splitDirection: SplitDirection =
        action.saved?.splitDirection === "horizontal" ? "horizontal" : "vertical";
      const splitRatio = clampSplitRatio(
        typeof action.saved?.splitRatio === "number"
          ? action.saved.splitRatio
          : 0.5
      );
      const activePane: PaneId =
        secondaryTabId && action.saved?.activePane === "secondary"
          ? "secondary"
          : "primary";

      if (
        action.currentId &&
        !tabs.some((tab) => tab.noteId === action.currentId)
      ) {
        if (primaryTabId) {
          tabs = tabs.map((tab) =>
            tab.id === primaryTabId ? { ...tab, noteId: action.currentId } : tab
          );
        } else {
          tabs = [{ id: action.newTabId, noteId: action.currentId }];
          primaryTabId = action.newTabId;
          secondaryTabId = null;
        }
      }

      return {
        hydrated: true,
        tabs,
        primaryTabId,
        secondaryTabId,
        splitDirection,
        splitRatio,
        activePane,
        meta: isMetaMap(action.saved?.meta) ? action.saved.meta : {}
      };
    }

    case "open-note": {
      const targetTabId =
        state.activePane === "secondary" && state.secondaryTabId
          ? state.secondaryTabId
          : state.primaryTabId;
      if (targetTabId) {
        return {
          ...state,
          tabs: state.tabs.map((tab) =>
            tab.id === targetTabId ? { ...tab, noteId: action.id } : tab
          ),
          activePane:
            state.activePane === "secondary" && state.secondaryTabId
              ? "secondary"
              : "primary"
        };
      }
      const tab: DocumentTab = { id: action.newTabId, noteId: action.id };
      return {
        ...state,
        tabs: [...state.tabs, tab],
        primaryTabId: action.newTabId,
        activePane: "primary"
      };
    }

    case "move-tab": {
      const from = state.tabs.findIndex(tab => tab.id === action.tabId);
      if (from < 0 || from === action.index) return state;
      const tabs = [...state.tabs];
      tabs.splice(action.index, 0, ...tabs.splice(from, 1));
      return { ...state, tabs };
    }

    case "new-tab": {
      const tab: DocumentTab = { id: action.tabId, noteId: null };
      if (state.activePane === "secondary" && state.secondaryTabId) {
        return {
          ...state,
          tabs: [...state.tabs, tab],
          secondaryTabId: action.tabId
        };
      }
      return {
        ...state,
        tabs: [...state.tabs, tab],
        primaryTabId: action.tabId,
        activePane: "primary"
      };
    }

    case "focus-pane":
      if (action.pane === "secondary" && !state.secondaryTabId) return state;
      return { ...state, activePane: action.pane };

    case "select-tab": {
      if (!state.tabs.some((tab) => tab.id === action.tabId)) return state;
      if (state.activePane === "secondary" && state.secondaryTabId) {
        return { ...state, secondaryTabId: action.tabId };
      }
      return { ...state, primaryTabId: action.tabId };
    }

    case "toggle-split": {
      const primary = state.tabs.find((tab) => tab.id === state.primaryTabId);
      if (!primary) return state;
      if (state.secondaryTabId) {
        if (state.splitDirection === action.direction) {
          return { ...state, secondaryTabId: null, activePane: "primary" };
        }
        return { ...state, splitDirection: action.direction };
      }
      const duplicate: DocumentTab = {
        id: action.tabId,
        noteId: primary.noteId
      };
      return {
        ...state,
        tabs: [...state.tabs, duplicate],
        secondaryTabId: duplicate.id,
        splitDirection: action.direction,
        activePane: "secondary"
      };
    }

    case "set-split-ratio":
      return { ...state, splitRatio: clampSplitRatio(action.ratio) };

    case "close-tabs": {
      const tabs = state.tabs.filter(tab => !action.ids.has(tab.id));
      if (tabs.length === state.tabs.length) return state;
      const keep = (id: string | null) => id && !action.ids.has(id) ? id : null;
      let primaryTabId = keep(state.primaryTabId);
      let secondaryTabId = keep(state.secondaryTabId);
      if (!primaryTabId) {
        const index = state.tabs.findIndex(tab => tab.id === state.primaryTabId);
        const candidates = tabs.filter(tab => tab.id !== secondaryTabId);
        const right = new Set(state.tabs.slice(index + 1).map(tab => tab.id));
        primaryTabId = candidates.find(tab => right.has(tab.id))?.id ?? candidates.at(-1)?.id ?? secondaryTabId;
      }
      if (secondaryTabId === primaryTabId) secondaryTabId = null;
      const activePane = secondaryTabId ? state.activePane : "primary";
      return { ...state, tabs, primaryTabId, secondaryTabId, activePane };
    }

    case "note-meta": {
      const previous = state.meta[action.meta.id];
      if (
        previous &&
        previous.title === action.meta.title &&
        previous.relativePath === action.meta.relativePath &&
        previous.updatedAt === action.meta.updatedAt
      ) {
        return state;
      }
      return {
        ...state,
        meta: { ...state.meta, [action.meta.id]: action.meta }
      };
    }

    case "rename-note": {
      const previous = state.meta[action.id];
      return {
        ...state,
        meta: {
          ...state.meta,
          [action.id]: {
            id: action.id,
            title: action.title,
            relativePath: action.relativePath,
            studyDate: previous?.studyDate ?? "",
            updatedAt: previous?.updatedAt ?? ""
          }
        }
      };
    }

    case "rename-folder": {
      const meta = Object.fromEntries(
        Object.entries(state.meta).map(([id, item]) => {
          if (
            item.relativePath === action.oldPath ||
            item.relativePath.startsWith(`${action.oldPath}/`)
          ) {
            return [
              id,
              {
                ...item,
                relativePath: `${action.newPath}${item.relativePath.slice(action.oldPath.length)}`
              }
            ];
          }
          return [id, item];
        })
      );
      return { ...state, meta };
    }
  }
}

function clampSplitRatio(value: number) {
  return Math.max(0.25, Math.min(0.75, value));
}

function parseSavedTabs(value: unknown): DocumentTab[] {
  if (!Array.isArray(value)) return [];
  const tabs: DocumentTab[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    let tab: DocumentTab | null = null;
    if (typeof item === "string") {
      tab = {
        id: `legacy:${index}:${item}`,
        noteId: item.startsWith("blank:") ? null : item
      };
    } else if (
      item &&
      typeof item === "object" &&
      typeof (item as DocumentTab).id === "string" &&
      (typeof (item as DocumentTab).noteId === "string" ||
        (item as DocumentTab).noteId === null)
    ) {
      tab = {
        id: (item as DocumentTab).id,
        noteId: (item as DocumentTab).noteId
      };
    }
    if (tab && !seen.has(tab.id)) {
      seen.add(tab.id);
      tabs.push(tab);
    }
  }
  return tabs;
}

function createTabId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `tab-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isMetaMap(value: unknown): value is Record<string, VaultNoteMeta> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every(
    (item) =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as VaultNoteMeta).id === "string" &&
      typeof (item as VaultNoteMeta).title === "string" &&
      typeof (item as VaultNoteMeta).relativePath === "string"
  );
}
