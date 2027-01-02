"use client";
import { useTreeSelection } from "./tree-selection";
import { WorkspaceMenu } from "./workspace-menu";

import { ActionDialog, useConfirm } from "@/components/ui/action-dialog";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext, useContext, useMemo,
  useEffect,
  useCallback,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from "react";
import {
  BookOpen,
  CalendarDays,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ClipboardCheck,
  Archive,
  Activity,
  Cpu,
  Download,
  RotateCw,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  FolderOpen,
  RefreshCw,
  Menu,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Search,
  Settings,
  Trash2,
  Upload,
  X
} from "lucide-react";
import { useImportMonitor } from "@/lib/client/use-import-monitor";
import { VaultDisplayPath } from "@/lib/client/vault-display-path";
import { LatestJobContext, type LatestJob } from "@/lib/client/latest-job";
import { useContextMenu } from "../ui/context-menu";
import { BackupDialog } from "./backup-dialog";
import { PerformanceDialog } from "./performance-dialog";
import { TrashDialog } from "./trash-dialog";
import { InlineSearch } from "./inline-search";
import { useToast } from "@/components/ui/toast-provider";
import { importMarkdownFiles } from "@/lib/client/import-notes";
import type { SessionUser } from "@/lib/server/auth";
import type {
  KnowledgeTreeNode,
  KnowledgeTreePayload
} from "@studybuddy/core";

const SelectedNotes = createContext(new Set<string>());
type DraggedTreeNode = { kind: "note" | "folder"; id?: string; path: string };
type RenameTarget = {
  kind: "note" | "folder";
  id?: string;
  path?: string;
  currentName: string;
};
const TREE_DRAG_TYPE = "application/x-studybuddy-tree-node";

type UpdateState = {
  phase: "idle" | "checking" | "latest" | "unpublished" | "available" | "downloading" | "ready" | "check-error" | "download-error";
  current: string;
  version?: string;
  progress?: number;
};

declare global {
  interface Window {
    kvali?: {
      graph?: (input: string) => Promise<string | null>;
      revealWorkspace: () => Promise<boolean>;
      openFolder: (userId: string, create?: boolean) => Promise<null | { root: string; expires: number; signature: string }>;
      update?: (action: "status" | "check" | "install") => Promise<UpdateState>;
      onUpdate?: (callback: (state: UpdateState) => void) => () => void;
    };
  }
}

const navigationItems = [
  { href: "/today", label: "今日整合", icon: CalendarDays },
  { href: "/graph", label: "知识图", icon: Network },
  { href: "/review", label: "测试", icon: ClipboardCheck }
];

export function WorkbenchShell({
  user,
  initialTree,
  initialJob,
  children
}: {
  user: SessionUser;
  initialTree: KnowledgeTreePayload;
  initialJob: LatestJob;
  children: React.ReactNode;
}) {
  const ask = useConfirm();
  const { showToast } = useToast();
  const [update, setUpdate] = useState<UpdateState>();
  useEffect(() => {
    const desktop = window.kvali;
    if (!desktop?.update || !desktop.onUpdate) return;
    const unsubscribe = desktop.onUpdate(setUpdate);
    void desktop.update("status").then(setUpdate);
    return unsubscribe;
  }, []);
  const downloading = update?.phase === "downloading";
  const ready = update?.phase === "ready";
  const updateLabel = downloading
    ? `正在下载 ${update.progress}%`
    : ready
      ? `重启并更新至 ${update.version}`
      : `下载更新 ${update?.version}`;
  async function requestUpdate(action: "check" | "install") {
    setSettingsOpen(false);
    try {
      const result = await window.kvali?.update?.(action);
      if (!result || result.phase === "idle") return showToast("请在安装版中检查更新", "info");
      if (result.phase === "latest") showToast(`当前已是最新版本 ${result.current}`);
      if (result.phase === "unpublished")
        showToast(`当前版本 ${result.current}，暂无公开发布的版本`, "info");
      if (result.phase === "available")
        showToast(`发现新版本 ${result.version}，点击左侧下载按钮更新`, "info");
      if (result.phase === "check-error") showToast("暂时无法检查更新，请稍后重试", "error");
      if (result.phase === "download-error") showToast("下载或校验失败，请重试", "error");
    } catch {
      showToast("更新服务不可用，请稍后重试", "error");
    }
  }
  const pathname = usePathname();
  const router = useRouter();
  const [tree, setTree] = useState<KnowledgeTreePayload>(initialTree);
  const rootPath = tree.rootPrefix ?? "";
  const vault = rootPath ? tree.tree.find(item => item.id === "folder:" + rootPath) : undefined;
  // Only flatten the sidebar. Keep original IDs and full paths for disk operations.
  const folders = vault
    ? tree.tree.flatMap(item => item === vault ? item.children?.filter(child => !child.href) ?? [] : [item])
    : tree.tree;
  const notes = vault
    ? [...(vault.children?.filter(child => child.href) ?? []), ...tree.uncategorized]
    : tree.uncategorized;
  const [treeState, setTreeState] = useState<"ready" | "error">("ready");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [backupOpen,setBackupOpen] = useState(false);
  const [perfOpen, setPerfOpen] = useState(false);
  const [trashOpen,setTrashOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [treeDefaultExpanded, setTreeDefaultExpanded] = useState(true);
  const [treeVersion, setTreeVersion] = useState(0);
  const [creatingQuickNote, setCreatingQuickNote] = useState(false);
  const [creatingQuickFolder, setCreatingQuickFolder] = useState(false);
  const [selectedFolderPath, setSelectedFolderPath] = useState("");
  const displayPath = useCallback((path: string) => {
    const prefix = path.split("/", 1)[0]!;
    const names = tree.vaultNames;
    return names && Object.hasOwn(names, prefix) ? names[prefix] + path.slice(prefix.length) : path;
  }, [tree.vaultNames]);
  const rootName = displayPath(rootPath);
  const selectedLocation = selectedFolderPath && selectedFolderPath !== rootPath
    ? displayPath(selectedFolderPath) : "根目录";
  const [syncing, setSyncing] = useState(false);
  const [linked, setLinked] = useState(false);
  const syncBusy = useRef(false);
  const rescan = useRef(false);
  const [watchVersion,setWatchVersion]=useState(0);
  const menu = useContextMenu();
  const selection = useTreeSelection();
  const [destination, setDestination] = useState<string | null>(null);
  const {picked, targets} = useMemo(() => {
    const ids = new Set(selection.ids);
    const picked = new Map<string, string>();
    const targets = [rootPath];
    function visit(nodes: KnowledgeTreeNode[]) {
      for (const node of nodes) {
        if (node.id.startsWith("folder:") && node.id.slice(7) !== rootPath)
          targets.push(node.id.slice(7));
        if (ids.has(node.id) && node.href?.startsWith("/notes/")) picked.set(node.id,node.name);
        if (node.children) visit(node.children);
      }
    }
    if (ids.size) {
      visit(tree.tree);
      for (const node of tree.uncategorized)
        if (ids.has(node.id) && node.href?.startsWith("/notes/")) picked.set(node.id,node.name);
    }
    return {picked,targets};
  },[tree,rootPath,selection.ids]);
  const pickedIds = useMemo(() => new Set(picked.keys()), [picked]);
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [fileImportActive, setFileImportActive] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [dropBusy, setDropBusy] = useState(false);
  const [sidebarSearchOpen, setSidebarSearchOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(280);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const topbarActionsRef = useRef<HTMLDivElement>(null);
  const sidebarResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const createQuickNoteRef = useRef<() => Promise<void>>(async () => undefined);
  const pendingImports = useRef(new Set<string>());
  const refreshTreeRef = useRef<(notify?: boolean) => Promise<void>>(async () => undefined);
  const quickCreateBusyRef = useRef(false);

  // The server layout already supplied this snapshot. Revalidate on return
  // from another window, not on every client-side route change.
  useEffect(() => {
    const sync = () => {
      void refreshTreeRef.current(false).catch(() => setTreeState("error"));
    };
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    const closeMenus = (event: PointerEvent) => {
      if (
        topbarActionsRef.current &&
        !topbarActionsRef.current.contains(event.target as Node)
      ) {
        setSettingsOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeMenus);
    return () => document.removeEventListener("pointerdown", closeMenus);
  }, [settingsOpen]);

  const latestJob = useImportMonitor(initialJob, pendingImports, refreshTreeRef);

  useEffect(() => {
    if (pathname !== "/") {
      localStorage.setItem("studybuddy:last-route", pathname);
    }
  }, [pathname]);

  useEffect(() => {
    const focusTreeNode = (event: Event) => {
      const nodeId = (event as CustomEvent<{ nodeId?: string }>).detail?.nodeId;
      if (nodeId) setFocusedNodeId(nodeId);
    };
    window.addEventListener("studybuddy:focus-tree-node", focusTreeNode);
    return () => window.removeEventListener("studybuddy:focus-tree-node", focusTreeNode);
  }, []);

  useEffect(() => {
    try {
      const collapsed = localStorage.getItem("kvali:sidebar-collapsed:v1") === "1";
      if (collapsed) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setSidebarCollapsed(true);
      }
    } catch {
      localStorage.removeItem("kvali:sidebar-collapsed:v1");
    }
  }, []);

  useEffect(() => {
    const createNote = () => {
      void createQuickNoteRef.current();
    };
    const openFile = () => fileInputRef.current?.click();
    const openSearch = () => {
      setDrawerOpen(true);
      setSidebarSearchOpen(true);
    };
    const refreshAfterRename = () => {
      void refreshTreeRef.current();
    };
    window.addEventListener("kvali:create-note", createNote);
    window.addEventListener("kvali:open-file", openFile);
    window.addEventListener("kvali:open-search", openSearch);
    window.addEventListener("kvali:note-renamed", refreshAfterRename);
    return () => {
      window.removeEventListener("kvali:create-note", createNote);
      window.removeEventListener("kvali:open-file", openFile);
      window.removeEventListener("kvali:open-search", openSearch);
      window.removeEventListener("kvali:note-renamed", refreshAfterRename);
    };
  }, []);

  useEffect(() => {
    createQuickNoteRef.current = createQuickNote;
    refreshTreeRef.current = refreshTree;
  });

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem("kvali:sidebar-width:v1"));
      if (Number.isFinite(saved) && saved >= 200 && saved <= 480) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setSidebarWidth(saved);
      }
    } catch {
      localStorage.removeItem("kvali:sidebar-width:v1");
    }
  }, []);

  useEffect(() => {
    if (!sidebarResizing) return;
    const previousCursor = document.body.style.cursor;
    const previousSelection = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelection;
    };
  }, [sidebarResizing]);

  useEffect(() => {
    if (!focusedNodeId) return;
    const timer = window.setTimeout(() => {
      const target = [...document.querySelectorAll<HTMLElement>("[data-node-id]")].find(
        (element) => element.dataset.nodeId === focusedNodeId
      );
      target?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [focusedNodeId, treeState]);


  async function deleteFolder(node: KnowledgeTreeNode, path: string) {
    const ids: string[] = [];
    function collect(item: KnowledgeTreeNode) {
      if (item.href?.startsWith("/notes/")) ids.push(item.id);
      item.children?.forEach(collect);
    }
    collect(node);
    if (!(await ask({
      title: "删除文件夹？", action: "移入回收站",
      message: "将「" + displayPath(path) + "」及全部内容移入回收站，包含 " + ids.length + " 篇笔记。生成的来源关联不会保留。"
    }))) return;
    try {
      const response = await fetch("/api/folders", {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, ids })
      });
      if (!response.ok) throw Error((await response.json()).error ?? "删除失败");
      if (selectedFolderPath === path || selectedFolderPath.startsWith(path + "/"))
        setSelectedFolderPath("");
      window.dispatchEvent(new CustomEvent("kvali:files-removed", { detail: ids }));
      await refreshTree();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "删除失败", "error");
    }
  }

  async function applySelection(to?: string) {
    if (dropBusy || !picked.size) return;
    if (to === undefined && !(await ask({
      title: "将 " + picked.size + " 篇笔记移入回收站？",
      message: [...picked.values()].slice(0,3).join("、") + (picked.size>3 ? " 等" : "") + "。生成的来源关联不会保留。",
      action: "移入回收站"
    }))) return;
    setDropBusy(true);
    const done: string[] = [];
    const failed: string[] = [];
    let reason = "";
    try {
      const pending: Promise<boolean>[] = [];
      window.dispatchEvent(new CustomEvent("kvali:before-workspace",{detail:pending}));
      if (!(await Promise.all(pending)).every(Boolean)) throw Error("笔记未保存，操作已取消");
      for (const [id,name] of picked) {
        try {
          const response = to === undefined
            ? await fetch("/api/notes/"+id,{method:"DELETE"})
            : await fetch("/api/vault/move",{
                method:"POST", headers:{"Content-Type":"application/json"},
                body:JSON.stringify({kind:"note",id,destinationPath:to})
              });
          if (!response.ok) throw Error((await response.json()).error || "操作失败");
          done.push(id);
        } catch (error) {
          failed.push(id);
          if (!reason) reason = name + "：" + (error instanceof Error ? error.message : "操作失败");
        }
      }
      selection.select(failed);
      setDestination(null);
      if (failed.length) showToast(failed.length + " 篇未完成，" + reason,"error");
      if (!done.length) return;
      if (to === undefined) {
        for (const nodeId of done)
          window.dispatchEvent(new CustomEvent("studybuddy:delete-node",{detail:{nodeId}}));
        window.dispatchEvent(new CustomEvent("kvali:files-removed",{detail:done}));
      } else {
        const response = await fetch("/api/notes");
        if (response.ok) {
          const moved = new Set(done);
          const details = (await response.json()).notes.filter((n:{id:string})=>moved.has(n.id));
          window.dispatchEvent(new CustomEvent("kvali:files-renamed",{detail:details}));
        }
      }
      await refreshTree();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "目录刷新失败","error");
    } finally {
      setDropTarget(null);
      setDropBusy(false);
    }
  }

  function openTreeMenu(event: React.MouseEvent, node?: KnowledgeTreeNode) {
    if (picked.size && (!node || picked.has(node.id))) {
      return menu.open(event, [
        {label:"移动到…（"+picked.size+"）", icon:<FolderOpen size={15}/>, disabled:dropBusy, run:()=>setDestination(rootPath)},
        {label:"移入回收站（"+picked.size+"）", danger:true, icon:<Trash2 size={15}/>, disabled:dropBusy, run:()=>applySelection()},
        {label:"取消选择",divider:true, icon:<X size={15}/>,run:()=>selection.select([])}
      ]);
    }
    selection.select([]);
    const path = node?.id.startsWith("folder:") ? node.id.slice(7) : "";
    const actions = [
      { label: "新建笔记", icon: <FilePlus2 size={15}/>, run: () => createQuickNote(path || rootPath) },
      { label: "新建文件夹", icon: <FolderPlus size={15}/>, run: () => createQuickFolder(path || rootPath) }
    ];
    if (!node) return menu.open(event, actions);
    if (!path && !node.href && node.kind !== "knowledge") return;
    menu.open(event, [
      ...(path ? actions : []),
      ...(path || node.href?.startsWith("/notes/") ? [{
        label: "重命名", icon: <Pencil size={15}/>,
        run: () => openRename(path ? { kind: "folder", path, currentName: node.name }
          : { kind: "note", id: node.id, currentName: node.name })
      }] : []),
      { label: "删除", danger: true, icon: <Trash2 size={15}/>,
        run: () => path ? deleteFolder(node, path) : deleteKnowledge(node) }
    ]);
  }

  async function deleteKnowledge(node: KnowledgeTreeNode) {
    const isNote = Boolean(node.href?.startsWith("/notes/"));
    if (!(await ask({
      title: isNote ? "删除笔记？" : "删除知识点？",
      action: isNote ? "移入回收站" : "删除",
      message: "「" + node.name + "」" + (isNote ? "将移入回收站，生成的来源关联不会保留。" : "及其关联将一并删除。")
    }))) return;
    try {
      const response = await fetch(
        isNote ? `/api/notes/${node.id}` : `/api/knowledge/${node.id}`,
        { method: "DELETE" }
      );
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "删除失败");
      setTree((current) => ({
        ...current,
        tree: removeTreeNode(current.tree, node.id),
        uncategorized: current.uncategorized.filter((item) => item.id !== node.id)
      }));
      window.dispatchEvent(
        new CustomEvent("studybuddy:delete-node", { detail: { nodeId: node.id } })
      );
      if(isNote) window.dispatchEvent(new CustomEvent("kvali:files-removed",{detail:[node.id]}));
      if (pathname === `/knowledge/${node.id}`) router.push("/graph");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "删除失败", "error");
    }
  }

  async function refreshTree(notify = true) {
    const response = await fetch("/api/tree", { cache: "no-store" });
    if (!response.ok) throw new Error("目录刷新失败");
    setTreeState("ready");
    setTree((await response.json()) as KnowledgeTreePayload);
    if (notify) window.dispatchEvent(new Event("kvali:tree-updated"));
  }

  const syncFolders = useCallback(
    async function sync(mode: "refresh" | "startup" | "background", changes = false) {
      if (!window.kvali) return;
      if (syncBusy.current) {
        rescan.current = true;
        return;
      }
      syncBusy.current = true;
      if (mode !== "background") setSyncing(true);
      try {
        const selection = { action: changes ? "changes" : "refresh" };
        const response = await fetch("/api/vault/local", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(selection)
        });
        const result = await response.json();
        if (!response.ok) throw Error(result.error || "同步失败");
        setLinked(result.count > 0);
        if (result.prefix) setSelectedFolderPath(result.prefix);
        if (result.prefix || result.relocated) {
          setWatchVersion((n) => n + 1);
        }
        if (result.staleFolders.length) {
          setSelectedFolderPath((current) =>
            result.staleFolders.includes(current) ? "" : current
          );
        }
        if (
          result.relocated ||
          result.added ||
          result.updated ||
          result.folders ||
          result.removed.length ||
          result.renamed.length ||
          mode === "refresh"
        ) {
          if (result.removed.length)
            window.dispatchEvent(
              new CustomEvent("kvali:files-removed", { detail: result.removed })
            );
          if (result.renamed.length)
            window.dispatchEvent(
              new CustomEvent("kvali:files-renamed", { detail: result.renamed })
            );
          await refreshTreeRef.current();
          if (result.updated)
            window.dispatchEvent(
              new CustomEvent("kvali:disk-updated", { detail: result.updatedIds })
            );
        }
        const issues = [
          result.offline && `${result.offline} 个知识文件夹不可用`,
          result.skipped && `跳过 ${result.skipped} 个文件`
        ].filter(Boolean);
        if (mode !== "background" && issues.length) showToast(issues.join("，"), "info");
      } catch (cause) {
        setLinked(true);
        showToast(cause instanceof Error ? cause.message : "知识文件夹同步失败", "error");
      } finally {
        syncBusy.current = false;
        setSyncing(false);
        if (rescan.current) {
          rescan.current = false;
          void sync("background");
        }
      }
    },
    [showToast]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void syncFolders("startup"), 0);
    return () => window.clearTimeout(timer);
  }, [syncFolders]);

  useEffect(() => {
    if (!linked) return;
    const stream = new EventSource("/api/vault/local");
    const refresh = () => void syncFolders("background");
    stream.onopen = refresh;
    stream.onmessage = () => void syncFolders("background", true);
    window.addEventListener("focus", refresh);
    return () => {
      stream.close();
      window.removeEventListener("focus", refresh);
    };
  }, [linked, watchVersion, syncFolders]);

  async function createQuickNote(parentPath = selectedFolderPath || rootPath) {
    if (quickCreateBusyRef.current) return;
    quickCreateBusyRef.current = true;
    setCreatingQuickNote(true);
    try {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const candidate = attempt === 0 ? "未命名" : `未命名 ${attempt + 1}`;
        const response = await fetch("/api/notes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: candidate,
            parentPath
          })
        });
        const data = (await response.json()) as {
          note?: { id: string; title: string };
          error?: string;
        };
        if (response.ok && data.note) {
          await refreshTree();
          setDrawerOpen(false);
          router.push(`/notes/${data.note.id}`);
          return;
        }
        if (response.status === 409 && data.error?.includes("同名")) continue;
        throw new Error(data.error ?? "创建文件失败");
      }
      throw new Error("当前目录中的未命名文件过多");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "创建文件失败", "error");
    } finally {
      quickCreateBusyRef.current = false;
      setCreatingQuickNote(false);
    }
  }

  async function createQuickFolder(parentPath = selectedFolderPath || rootPath) {
    if (quickCreateBusyRef.current) return;
    quickCreateBusyRef.current = true;
    setCreatingQuickFolder(true);
    try {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const candidate =
          attempt === 0 ? "未命名文件夹" : `未命名文件夹 ${attempt + 1}`;
        const response = await fetch("/api/folders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: candidate,
            parentPath
          })
        });
        const data = (await response.json()) as {
          folder?: { path: string };
          error?: string;
        };
        if (response.ok && data.folder) {
          await refreshTree();
          setSelectedFolderPath(data.folder.path);
          return;
        }
        if (response.status === 409 && data.error?.includes("同名")) continue;
        throw new Error(data.error ?? "创建文件夹失败");
      }
      throw new Error("当前目录中的未命名文件夹过多");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "创建文件夹失败", "error");
    } finally {
      quickCreateBusyRef.current = false;
      setCreatingQuickFolder(false);
    }
  }

  async function importDroppedFiles(files: File[], parentPath: string) {
    setFileImportActive(true);
    setDropBusy(true);
    try {
      const result = await importMarkdownFiles(files, {
        parentPath,
        onSubmitted: () => window.dispatchEvent(new Event("kvali:import-submitted"))
      });
      for (const id of result.pendingIds) pendingImports.current.add(id);
      if (result.pending) {
        showToast(`已导入 ${result.completed} 篇，另有 ${result.pending} 篇等待后台确认。`, "info");
      } else if (result.completed > 1) {
        showToast(`已导入 ${result.completed} 篇 Markdown 笔记。`);
      }
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "导入失败", "error");
    } finally {
      void refreshTree().catch(() => showToast("目录刷新失败，请刷新页面。", "error"));
      window.dispatchEvent(new Event("kvali:import-submitted"));
      setDropBusy(false);
      setFileImportActive(false);
      setDropTarget(null);
    }
  }

  async function moveTreeEntry(payload: DraggedTreeNode, destinationPath: string) {
    setDropBusy(true);
    try {
      const response = await fetch("/api/vault/move", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: payload.kind,
          id: payload.id,
          path: payload.path,
          destinationPath
        })
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "移动失败");
      await refreshTree();
      router.refresh();
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "移动失败", "error");
    } finally {
      setDropBusy(false);
      setDropTarget(null);
    }
  }

  function dropOnDestination(event: ReactDragEvent, destinationPath: string) {
    event.preventDefault();
    event.stopPropagation();
    setFileImportActive(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length) {
      void importDroppedFiles(files, destinationPath);
      return;
    }
    const raw = event.dataTransfer.getData(TREE_DRAG_TYPE);
    if (!raw) return;
    try {
      const entry = JSON.parse(raw) as DraggedTreeNode;
      if (entry.kind === "note" && entry.id && picked.has(entry.id))
        void applySelection(destinationPath);
      else void moveTreeEntry(entry, destinationPath);
    } catch {
      showToast("无法识别拖动的目录项。", "error");
    }
  }

  function openRename(target: RenameTarget) {
    setRenameTarget(target);
    setRenameValue(target.currentName);
  }

  async function renameItem() {
    if (!renameTarget || !renameValue.trim()) return;
    setRenameBusy(true);
    try {
      const response = await fetch("/api/vault/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: renameTarget.kind,
          id: renameTarget.id,
          path: renameTarget.path,
          newName: renameValue.trim()
        })
      });
      const data = (await response.json()) as {
        kind?: "note" | "folder";
        note?: { id: string; title: string };
        folder?: { path: string; name: string; oldPath: string };
        error?: string;
      };
      if (!response.ok) throw new Error(data.error ?? "重命名失败");
      await refreshTree();
      if (renameTarget.kind === "note" && data.note) {
        window.dispatchEvent(
          new CustomEvent("kvali:note-renamed", { detail: data.note })
        );
      } else if (data.folder) {
        setSelectedFolderPath((current) => {
          if (current === data.folder!.oldPath) return data.folder!.path;
          if (current.startsWith(`${data.folder!.oldPath}/`)) {
            return `${data.folder!.path}${current.slice(data.folder!.oldPath.length)}`;
          }
          return current;
        });
        window.dispatchEvent(
          new CustomEvent("kvali:folder-renamed", { detail: data.folder })
        );
      }
      setRenameTarget(null);
      router.refresh();
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "重命名失败", "error");
    } finally {
      setRenameBusy(false);
    }
  }

  function maxSidebarWidth() {
    return Math.min(480, Math.max(220, window.innerWidth - 56 - 420));
  }

  function toggleSidebarCollapsed() {
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      try {
        localStorage.setItem("kvali:sidebar-collapsed:v1", next ? "1" : "0");
      } catch {
        // The collapsed state still applies for the current session.
      }
      return next;
    });
  }

  function clampSidebarWidth(value: number) {
    return Math.round(Math.max(200, Math.min(maxSidebarWidth(), value)));
  }

  function persistSidebarWidth(value: number) {
    try {
      localStorage.setItem("kvali:sidebar-width:v1", String(clampSidebarWidth(value)));
    } catch {
      // Layout width still applies for the current session.
    }
  }

  function startSidebarResize(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    sidebarResizeRef.current = {
      startX: event.clientX,
      startWidth: sidebarWidth
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setSidebarResizing(true);
  }

  function moveSidebarResize(event: ReactPointerEvent<HTMLDivElement>) {
    const resize = sidebarResizeRef.current;
    if (!resize) return;
    setSidebarWidth(clampSidebarWidth(resize.startWidth + event.clientX - resize.startX));
  }

  function endSidebarResize(event: ReactPointerEvent<HTMLDivElement>) {
    const resize = sidebarResizeRef.current;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (resize) {
      persistSidebarWidth(resize.startWidth + event.clientX - resize.startX);
    }
    sidebarResizeRef.current = null;
    setSidebarResizing(false);
  }

  function resizeSidebarWithKeyboard(event: ReactKeyboardEvent<HTMLDivElement>) {
    let next = sidebarWidth;
    if (event.key === "ArrowLeft") next -= 12;
    else if (event.key === "ArrowRight") next += 12;
    else if (event.key === "Home") next = 200;
    else if (event.key === "End") next = maxSidebarWidth();
    else return;
    event.preventDefault();
    const clamped = clampSidebarWidth(next);
    setSidebarWidth(clamped);
    persistSidebarWidth(clamped);
  }

  return (
    <VaultDisplayPath.Provider value={displayPath}>
    <div
      className={`shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as React.CSSProperties}
    >
      <a className="skip-link" href="#main-content">
        跳到主要内容
      </a>
      <div
        className={`drawer-backdrop ${drawerOpen ? "visible" : ""}`}
        onClick={() => setDrawerOpen(false)}
      />
      <div className="rail-header">
        <button
          className="sidebar-collapse-toggle"
          type="button"
          aria-label={sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏"}
          aria-expanded={!sidebarCollapsed}
          onClick={toggleSidebarCollapsed}
        >
          {sidebarCollapsed ? (
            <PanelLeftOpen aria-hidden="true" size={19} />
          ) : (
            <PanelLeftClose aria-hidden="true" size={19} />
          )}
          <span className="sidebar-collapse-tooltip" role="tooltip">
            {sidebarCollapsed ? "展开" : "收起"}
          </span>
        </button>
      </div>
      <nav className="activity-rail" aria-label="工作区">
        <div className="rail-nav">
          {navigationItems.map((item) => {
            const Icon = item.icon;
            const active =
              pathname === item.href ||
              (item.href !== "/today" && pathname.startsWith(`${item.href}/`));
            return (
              <Link
                className={`rail-link ${active ? "active" : ""}`}
                href={item.href}
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                key={item.href}
              >
                <Icon aria-hidden="true" size={20} strokeWidth={1.65} />
                <span className="rail-tooltip" role="tooltip">
                  {item.label}
                </span>
              </Link>
            );
          })}
        </div>
        <div className="rail-bottom" ref={topbarActionsRef}>
          {update?.version && (
            <button type="button" className="rail-link rail-control update-button"
              aria-label={updateLabel} disabled={downloading}
              onClick={() => void requestUpdate("install")}>
              {downloading ? <span className="text-xs font-semibold">{update.progress}%</span>
                : ready ? <RotateCw size={19} /> : <Download size={19} />}
              <span className="rail-tooltip" role="tooltip">{updateLabel}</span>
            </button>
          )}
          {latestJob && !["completed", "failed", "undone"].includes(latestJob.status) ? (
            <Link
              className="rail-job"
              href="/today"
              aria-label={`${jobLabel(latestJob.status)} ${latestJob.progress}%`}
            >
              <span className="status-dot" />
              <span className="rail-tooltip" role="tooltip">
                {jobLabel(latestJob.status)} {latestJob.progress}%
              </span>
            </Link>
          ) : null}
          <button
            className="rail-link rail-control mobile-menu-button"
            type="button"
            aria-label="打开目录"
            title="打开目录"
            onClick={() => setDrawerOpen(true)}
          >
            <Menu aria-hidden="true" size={20} />
            <span className="rail-tooltip" role="tooltip">
              目录
            </span>
          </button>
          <button type="button" className="rail-link rail-control" aria-label="回收站"
            aria-haspopup="dialog" onClick={()=>{setSettingsOpen(false);setTrashOpen(true);}}>
            <Trash2 aria-hidden="true" size={18}/>
            <span className="rail-tooltip" role="tooltip">回收站</span>
          </button>
          <div className="rail-menu-wrap">
            <button
              className="rail-link rail-control"
              type="button"
              aria-label="总设置"
              aria-haspopup="menu"
              aria-expanded={settingsOpen}
              title="总设置"
              onClick={() => {
                setSettingsOpen((open) => !open);
              }}
            >
              <Settings aria-hidden="true" size={19} />
              <span className="rail-tooltip" role="tooltip">
                设置
              </span>
            </button>
            {settingsOpen ? (
              <div className="menu rail-menu" role="menu" aria-label="设置">
                <div className="menu-heading">设置</div>
                <Link
                  href="/settings/models"
                  role="menuitem"
                  onClick={() => setSettingsOpen(false)}
                >
                  <Cpu size={15} style={{ marginRight: 8 }} /> 模型设置
                </Link>
                <button type="button" role="menuitem" aria-haspopup="dialog"
                  onClick={() => { setSettingsOpen(false); setPerfOpen(true); }}>
                  <Activity size={15} style={{ marginRight: 8 }} /> 后台性能
                </button>
                <button type="button" role="menuitem" aria-haspopup="dialog"
                  onClick={() => { setSettingsOpen(false); setBackupOpen(true); }}>
                  <Archive size={15} style={{ marginRight: 8 }} /> 备份与恢复
                </button>
                  {update && (
                    <button type="button" role="menuitem" disabled={downloading || update.phase === "checking"}
                      onClick={() => void requestUpdate(update.version ? "install" : "check")}>
                      <Download size={15} style={{ marginRight: 8 }} />
                      {update.version ? updateLabel : update.phase === "checking" ? "正在检查更新…" : "检查更新"}
                    </button>
                  )}
              </div>
            ) : null}
          </div>
        </div>
      </nav>
      <aside
        className={`sidebar ${drawerOpen ? "open" : ""}`}
        aria-label="知识目录"
        onDragEnter={(event) => {
          if (hasExternalFiles(event)) setFileImportActive(true);
        }}
        onDragOver={(event) => {
          if (
            !hasExternalFiles(event) &&
            !Array.from(event.dataTransfer.types).includes(TREE_DRAG_TYPE)
          ) {
            return;
          }
          event.preventDefault();
          const external = hasExternalFiles(event);
          event.dataTransfer.dropEffect = external ? "copy" : "move";
          if (external) setFileImportActive(true);
          setDropTarget("");
        }}
        onDragLeave={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX >= bounds.left &&
            event.clientX <= bounds.right &&
            event.clientY >= bounds.top &&
            event.clientY <= bounds.bottom
          ) {
            return;
          }
          setFileImportActive(false);
          setDropTarget(null);
        }}
        onDragEnd={() => {
          setFileImportActive(false);
          setDropTarget(null);
        }}
        onDrop={(event) => dropOnDestination(event, rootPath)}
      >
        <div className="sidebar-toolbar">
          <button
            className={`sidebar-search-toggle ${sidebarSearchOpen ? "active" : ""}`}
            type="button"
            aria-label={sidebarSearchOpen ? "关闭搜索" : "搜索知识"}
            aria-expanded={sidebarSearchOpen}
            title={sidebarSearchOpen ? "关闭搜索" : "搜索知识"}
            onClick={() => setSidebarSearchOpen((open) => !open)}
          >
            <Search size={18} strokeWidth={1.6} />
          </button>
          <div className="sidebar-actions" aria-label="笔记操作">
            {linked && (
              <button className="sidebar-action" type="button" disabled={syncing}
                aria-label="刷新知识文件夹" title="刷新知识文件夹" onClick={() => void syncFolders("refresh")}>
                <RefreshCw size={16} className={syncing ? "animate-spin" : ""} />
              </button>
            )}
            <button className="sidebar-action" type="button" disabled={syncing}
              aria-label="打开知识文件夹" title="打开知识文件夹" onClick={() => window.dispatchEvent(new Event("kvali:open-workspace"))}>
              <FolderOpen size={17} strokeWidth={1.6} />
            </button>
            <button
              className="sidebar-action"
              type="button"
              disabled={creatingQuickNote}
              aria-label="新建 Markdown 文件"
              title={`在${selectedLocation}新建 Markdown 文件`}
              onClick={() => void createQuickNote()}
            >
              <FilePlus2 size={18} strokeWidth={1.5} />
            </button>
            <button
              className="sidebar-action"
              type="button"
              disabled={creatingQuickFolder}
              aria-label="新建文件夹"
              title={`在${selectedLocation}新建文件夹`}
              onClick={() => void createQuickFolder()}
            >
              <FolderPlus size={18} strokeWidth={1.5} />
            </button>
            <button
              className="sidebar-action"
              type="button"
              aria-label="导入 Markdown 文件"
              title="导入 Markdown 文件"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={18} strokeWidth={1.5} />
            </button>
            <input
              ref={fileInputRef}
              hidden
              multiple
              type="file"
              accept=".md,.markdown"
              onChange={(event) => {
                const input = event.currentTarget;
                const files = Array.from(input.files ?? []);
                input.value = "";
                if (files.length) void importDroppedFiles(files, rootPath);
              }}
            />
            <button
              className="sidebar-action"
              type="button"
              aria-label={treeDefaultExpanded ? "全部折叠" : "全部展开"}
              title={treeDefaultExpanded ? "全部折叠" : "全部展开"}
              onClick={() => {
                setTreeDefaultExpanded((current) => !current);
                setTreeVersion((current) => current + 1);
              }}
            >
              {treeDefaultExpanded ? (
                <ChevronsDownUp size={18} strokeWidth={1.5} />
              ) : (
                <ChevronsUpDown size={18} strokeWidth={1.5} />
              )}
            </button>
            <button
              className="sidebar-action mobile-menu-button"
              type="button"
              aria-label="关闭目录"
              onClick={() => setDrawerOpen(false)}
            >
              <X size={18} />
            </button>
          </div>
        </div>
        {sidebarSearchOpen ? (
          <div className="sidebar-search">
            <InlineSearch
              autoFocus
              variant="sidebar"
              onClose={() => {
                setSidebarSearchOpen(false);
                setDrawerOpen(false);
              }}
              onNavigate={() => {
                setDrawerOpen(false);
                setSidebarSearchOpen(false);
              }}
            />
          </div>
        ) : null}
        {menu.popup}
        {rootPath && <h2 className="vault-name" title={rootName}>{rootName}</h2>}
        <SelectedNotes.Provider value={pickedIds}>
        <nav ref={selection.ref} tabIndex={-1}
          onPointerDown={dropBusy ? undefined : selection.onPointerDown}
          onClickCapture={selection.onClickCapture}
          onKeyDown={e=>{
            if (e.key==="Escape") {selection.cancel.current?.();selection.select([]);}
            if (e.key==="Delete" && picked.size && !e.repeat) {
              e.preventDefault();
              void applySelection();
            }
          }}
          onContextMenu={e => openTreeMenu(e)} className="tree-wrap" aria-label="知识树">
          {treeState === "error" ? (
            <div className="tree-empty">
              知识树加载失败。
              <div style={{ marginTop: 10 }}>
                <button className="button" type="button" onClick={() => window.location.reload()}>
                  重新加载
                </button>
              </div>
            </div>
          ) : null}
          {treeState === "ready" && folders.length === 0 && notes.length === 0 ? (
            <div className="tree-empty">
              暂无笔记
              <div style={{ marginTop: 12 }}>
                <button
                  className="button"
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                >
                  导入笔记
                </button>
              </div>
            </div>
          ) : null}
          <ul className="tree-list">
            {folders.map((module) => (
              <TreeBranch
                key={`${module.id}-${treeDefaultExpanded}-${treeVersion}`}
                node={module.id === "folder:" + module.name ? { ...module, name: displayPath(module.name) } : module}
                pathname={pathname}
                onNavigate={() => setDrawerOpen(false)}
                defaultExpanded={treeDefaultExpanded}
                revealNodeId={focusedNodeId}
                focusedNodeId={focusedNodeId}
                dropTarget={dropTarget}
                setDropTarget={setDropTarget}
                onDropEntry={dropOnDestination}
                setFileImportActive={setFileImportActive}
                selectedFolderPath={selectedFolderPath}
                onSelectFolder={setSelectedFolderPath}
                onMenu={openTreeMenu}
              />
            ))}
            {notes.map((node) => (
              <li className="tree-row" key={node.id}>
                <Link
                  className={`tree-link ${
                    pathname === (node.href ?? `/knowledge/${node.id}`) ||
                    focusedNodeId === node.id
                      ? "active"
                      : ""
                  }`}
                  href={node.href ?? `/knowledge/${node.id}`}
                  onContextMenu={e => openTreeMenu(e, { ...node, kind: "knowledge" })}
                  data-node-id={node.id}
                  data-picked={picked.has(node.id) || undefined}
                  draggable={Boolean(node.href?.startsWith("/notes/"))}
                  onDragStart={(event) => {
                    if (!node.href?.startsWith("/notes/")) return;
                    event.dataTransfer.setData(
                      TREE_DRAG_TYPE,
                      JSON.stringify({ kind: "note", id: node.id, path: node.path ?? "" })
                    );
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onClick={() => {
                    setSelectedFolderPath("");
                    setDrawerOpen(false);
                  }}
                >
                  {node.href?.startsWith("/notes/") && <BookOpen aria-hidden="true" size={12} strokeWidth={1.5} />}
                  <span className="tree-node-name">{node.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        </SelectedNotes.Provider>
        <WorkspaceMenu current={user.id} name={rootName} />
        {fileImportActive ? (
          <div className="sidebar-drop-overlay" aria-hidden="true">
            <Upload size={30} strokeWidth={1.5} />
            <strong>{dropBusy ? "正在导入 Markdown…" : "松开即可导入"}</strong>
            <span>导入到：{dropTarget ? displayPath(dropTarget) : "根目录"}</span>
          </div>
        ) : null}
      </aside>

      <div
        className={`sidebar-resizer ${sidebarResizing ? "is-dragging" : ""}`}
        role="separator"
        aria-label="调整目录与正文宽度"
        aria-orientation="vertical"
        aria-valuemin={200}
        aria-valuemax={480}
        aria-valuenow={sidebarWidth}
        tabIndex={0}
        onDoubleClick={() => {
          setSidebarWidth(280);
          persistSidebarWidth(280);
        }}
        onKeyDown={resizeSidebarWithKeyboard}
        onPointerCancel={endSidebarResize}
        onPointerDown={startSidebarResize}
        onPointerMove={moveSidebarResize}
        onPointerUp={endSidebarResize}
      />

      <div className="main-area">
        <main id="main-content" className="workspace">
          <LatestJobContext.Provider value={latestJob}>{children}</LatestJobContext.Provider>
        </main>
      </div>
      {backupOpen && <BackupDialog onClose={()=>setBackupOpen(false)} />}
      {perfOpen && <PerformanceDialog onClose={() => setPerfOpen(false)} />}
      {destination !== null && <ActionDialog kind="move" title={"移动 "+picked.size+" 篇笔记"} busy={dropBusy}
        action={dropBusy ? "移动中…" : "移动"} onSubmit={()=>void applySelection(destination)}
        onCancel={()=>setDestination(null)}>
        <select className="input" aria-label="目标文件夹" value={destination} disabled={dropBusy}
          onChange={e=>setDestination(e.target.value)}>
          {targets.map(path=><option key={path} value={path}>{path===rootPath ? "根目录" : displayPath(path)}</option>)}
        </select>
      </ActionDialog>}
      {trashOpen && <TrashDialog onClose={()=>setTrashOpen(false)} onRestore={refreshTree}/>}
      {renameTarget ? (
        <ActionDialog
          kind="rename"
          title={renameTarget.kind === "note" ? "重命名笔记" : "重命名文件夹"}
          busy={renameBusy}
          disabled={!renameValue.trim()}
          action={renameBusy ? "保存中…" : "保存"}
          onCancel={() => setRenameTarget(null)}
          onSubmit={renameItem}
        >
          <div className="rename-field">
            <input
              aria-label={renameTarget.kind === "note" ? "文件名" : "文件夹名称"}
              className="input"
              value={renameValue}
              disabled={renameBusy}
              onChange={(event) => setRenameValue(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
            />
            {renameTarget.kind === "note" && !/\.(md|markdown)$/i.test(renameValue) && <span>.md</span>}
          </div>
        </ActionDialog>
      ) : null}
    </div>
    </VaultDisplayPath.Provider>
  );
}

function TreeBranch({
  node,
  pathname,
  onNavigate,
  defaultExpanded,
  revealNodeId,
  focusedNodeId,
  dropTarget,
  setDropTarget,
  onDropEntry,
  setFileImportActive,
  selectedFolderPath,
  onSelectFolder,
  onMenu
}: {
  node: KnowledgeTreeNode;
  pathname: string;
  onNavigate: () => void;
  defaultExpanded: boolean;
  revealNodeId: string | null;
  focusedNodeId: string | null;
  dropTarget: string | null;
  setDropTarget: (path: string | null) => void;
  onDropEntry: (event: ReactDragEvent, destinationPath: string) => void;
  setFileImportActive: (active: boolean) => void;
  selectedFolderPath: string;
  onSelectFolder: (path: string) => void;
  onMenu: (event: React.MouseEvent, node: KnowledgeTreeNode) => void;
}) {
  const picked = useContext(SelectedNotes);
  const [expandedState, setExpandedState] = useState<boolean | null>(null);
  const revealed = Boolean(revealNodeId && treeContainsNode(node, revealNodeId));
  const expanded = expandedState ?? (revealed || defaultExpanded);
  const folderPath = node.id.startsWith("folder:") ? node.id.slice("folder:".length) : null;
  const expandable = folderPath !== null || Boolean(node.children?.length);
  return (
    <li className={expandable ? "tree-folder" : undefined}>
      <button
        className={`tree-link tree-toggle ${
          focusedNodeId === node.id ? "active" : ""
        } ${dropTarget === folderPath ? "is-drop-target" : ""} ${
          folderPath !== null && selectedFolderPath === folderPath ? "is-selected" : ""
        }`}
        type="button"
        onContextMenu={e => onMenu(e, node)}
        data-node-id={node.id}
        draggable={Boolean(folderPath)}
        aria-expanded={expandable ? expanded : undefined}
        aria-controls={expandable ? `tree-children-${node.id}` : undefined}
        onDragStart={(event) => {
          if (!folderPath) return;
          event.stopPropagation();
          event.dataTransfer.setData(
            TREE_DRAG_TYPE,
            JSON.stringify({ kind: "folder", path: folderPath } satisfies DraggedTreeNode)
          );
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(event) => {
          if (!folderPath) return;
          const external = hasExternalFiles(event);
          if (!external && !hasTreeDrag(event)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = external ? "copy" : "move";
          if (external) setFileImportActive(true);
          setDropTarget(folderPath);
        }}
        onDrop={(event) => {
          if (!folderPath) return;
          onDropEntry(event, folderPath);
        }}
        onClick={() => {
          if (folderPath !== null) onSelectFolder(folderPath);
          if (expandable) setExpandedState(!expanded);
          if (pathname === "/graph") {
            window.dispatchEvent(
              new CustomEvent("studybuddy:focus-graph-node", {
                detail: { nodeId: node.id }
              })
            );
          }
        }}
      >
        <ChevronRight
          size={13}
          className={`tree-chevron ${expanded ? "expanded" : ""}`}
          aria-hidden="true"
        />
          <Folder aria-hidden="true" size={13} strokeWidth={1.5} />
        <span>{node.name}</span>
      </button>
      {expandable ? (
        <div
          className={`tree-children-collapse ${expanded ? "expanded" : ""}`}
          aria-hidden={!expanded}
        >
          <ul className="tree-children" id={`tree-children-${node.id}`}>
            {node.children?.map((child) =>
              child.kind !== "knowledge" && !child.href ? (
                <TreeBranch
                  key={`${child.id}-${defaultExpanded}`}
                  node={child}
                  pathname={pathname}
                  onNavigate={onNavigate}
                  defaultExpanded={defaultExpanded}
                  revealNodeId={revealNodeId}
                  focusedNodeId={focusedNodeId}
                  dropTarget={dropTarget}
                  setDropTarget={setDropTarget}
                  onDropEntry={onDropEntry}
                  setFileImportActive={setFileImportActive}
                  selectedFolderPath={selectedFolderPath}
                  onSelectFolder={onSelectFolder}
                  onMenu={onMenu}
                />
              ) : (
                <li className="tree-row" key={child.id}>
                  <Link
                    className={`tree-link ${
                      pathname === (child.href ?? `/knowledge/${child.id}`) ||
                      focusedNodeId === child.id
                        ? "active"
                        : ""
                    }`}
                    href={child.href ?? `/knowledge/${child.id}`}
                    onContextMenu={e => onMenu(e, child)}
                    data-node-id={child.id}
                    data-picked={picked.has(child.id) || undefined}
                    draggable={Boolean(child.href?.startsWith("/notes/"))}
                    onDragStart={(event) => {
                      if (!child.href?.startsWith("/notes/")) return;
                      event.stopPropagation();
                      event.dataTransfer.setData(
                        TREE_DRAG_TYPE,
                        JSON.stringify({
                          kind: "note",
                          id: child.id,
                          path: child.path ?? ""
                        } satisfies DraggedTreeNode)
                      );
                      event.dataTransfer.effectAllowed = "move";
                    }}
                    onClick={() => {
                      const parentFolder =
                        child.path?.split("/").slice(0, -1).join("/") ?? "";
                      onSelectFolder(parentFolder);
                      onNavigate();
                    }}
                  >
                    {child.href?.startsWith("/notes/") ? (
                      <FileText aria-hidden="true" size={12} strokeWidth={1.5} />
                    ) : (
                      <BookOpen aria-hidden="true" size={12} strokeWidth={1.5} />
                    )}
                    <span className="tree-node-name">{child.name}</span>
                  </Link>
                </li>
              )
            )}
          </ul>
        </div>
      ) : null}
    </li>
  );
}

function treeContainsNode(node: KnowledgeTreeNode, nodeId: string): boolean {
  if (node.id === nodeId) return true;
  return (node.children ?? []).some((child) => treeContainsNode(child, nodeId));
}

function removeTreeNode(nodes: KnowledgeTreeNode[], nodeId: string): KnowledgeTreeNode[] {
  return nodes.flatMap((node) => {
    if (node.id === nodeId) return [];
    if (!node.children) return [node];
    const children = removeTreeNode(node.children, nodeId);
    if (node.kind !== "knowledge" && children.length === 0) return [];
    return [{ ...node, children }];
  });
}

function hasExternalFiles(event: ReactDragEvent) {
  return Array.from(event.dataTransfer.types).includes("Files");
}

function hasTreeDrag(event: ReactDragEvent) {
  return Array.from(event.dataTransfer.types).includes(TREE_DRAG_TYPE);
}

function jobLabel(status: string) {
  const labels: Record<string, string> = {
    queued: "排队中",
    parsing: "解析中",
    extracting: "整理中",
    resolving: "建立关联",
    committing: "写入知识网络",
    completed: "已完成",
    failed: "失败"
  };
  return labels[status] ?? status;
}
