"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronsUpDown,
  FolderOpen,
  FolderPlus,
  Library,
  FolderSearch,
  X,
} from "lucide-react";
import styles from "./workspace-menu.module.css";

type Item = { id: string; name: string; root: string; active: boolean };

export function WorkspaceMenu({ current, name }: { current: string; name: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const active = items.find((item) => item.active);

  async function show() {
    setCreating(false);
    setTitle("");
    setError("");
    dialog.current?.showModal();
    try {
      const result = await fetch("/api/workspaces", { cache: "no-store" });
      if (!result.ok) throw Error();
      setItems(await result.json());
    } catch {
      setError("无法读取知识库列表");
    }
  }

  const run = useCallback(
    async function run(action: "open" | "switch" | "hide", id?: string, newName?: string) {
      setBusy(true);
      setError("");
      try {
        const grant = action === "open" ? await window.kvali?.openFolder(current, !!newName) : {};
        if (!grant) return;
        if (action !== "hide") {
          const legacy = "kvali:note-tabs:v1";
          const saved = localStorage.getItem(legacy);
          if (saved) {
            if (!localStorage.getItem(legacy + ":" + current))
              localStorage.setItem(legacy + ":" + current, saved);
            localStorage.removeItem(legacy);
          }
          const pending: Promise<boolean>[] = [];
          window.dispatchEvent(new CustomEvent("kvali:before-workspace", { detail: pending }));
          if (!(await Promise.all(pending)).every(Boolean)) throw Error("笔记未保存，已取消切换");
        }
        const response = await fetch("/api/workspaces", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, current, id, name: newName, ...grant }),
        });
        const data = await response.json();
        if (!response.ok) throw Error(data.error);
        if (action === "hide") setItems((list) => list.filter((item) => item.id !== id));
        else {
          dialog.current?.close();
          window.location.replace("/today");
          return;
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "操作失败");
      } finally {
        setBusy(false);
      }
    },
    [current],
  );

  useEffect(() => {
    function open() {
      void show();
      void run("open");
    }
    window.addEventListener("kvali:open-workspace", open);
    return () => window.removeEventListener("kvali:open-workspace", open);
  }, [run]);

  return (
    <div className={styles.footer}>
      <button
        className={styles.trigger}
        onClick={() => void show()}
        title="管理知识库"
        aria-haspopup="dialog"
      >
        <Library size={17} />
        <span>{name || active?.name || "本地工作区"}</span>
        <ChevronsUpDown size={15} />
      </button>
      <dialog
        ref={dialog}
        className={styles.panel}
        aria-label="管理知识库"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget && !busy) dialog.current?.close();
        }}
      >
        <div>
          <header>
            <strong>{creating ? "新建知识库" : "知识库"}</strong>
            <button disabled={busy} aria-label="关闭" onClick={() => dialog.current?.close()}>
              <X size={16} />
            </button>
          </header>
          {creating ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run("open", undefined, title.trim());
              }}
            >
              <input
                aria-label="知识库名称"
                placeholder="知识库名称"
                value={title}
                maxLength={120}
                autoFocus
                disabled={busy}
                onChange={(event) => setTitle(event.target.value)}
              />
              <footer>
                <button type="button" disabled={busy} onClick={() => setCreating(false)}>
                  返回
                </button>
                <button className={styles.confirm} disabled={busy || !title.trim()}>
                  选择位置并创建
                </button>
              </footer>
            </form>
          ) : (
            <>
              <section>
                {items.map((item) => (
                  <div key={item.id} className={item.active ? styles.active : undefined}>
                    <button
                      disabled={busy || item.active}
                      title={item.root || item.name}
                      onClick={() => void run("switch", item.id)}
                    >
                      <span>
                        {item.name}
                        {item.root && <small>{item.root}</small>}
                      </span>
                      {item.active && <Check aria-label="当前知识库" size={16} />}
                    </button>
                    {!item.active && item.root && (
                      <button
                        disabled={busy}
                        title="从列表移除，保留文件和记录"
                        aria-label={"从列表移除 " + item.name}
                        onClick={() => void run("hide", item.id)}
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </section>
              <hr />
              <button disabled={busy} onClick={() => setCreating(true)}>
                <FolderPlus size={16} />
                新建知识库
              </button>
              <button disabled={busy} onClick={() => void run("open")}>
                <FolderOpen size={16} />
                打开本地知识库
              </button>
              {active?.root && (
                <button
                  disabled={busy}
                  onClick={async () => {
                    try {
                      if (await window.kvali?.revealWorkspace()) return dialog.current?.close();
                    } catch {}
                    setError("当前文件夹不可用");
                  }}
                >
                  <FolderSearch size={16} />
                  在资源管理器中打开
                </button>
              )}
            </>
          )}
          {busy && <small role="status">正在处理…</small>}
          {error && <p role="alert">{error}</p>}
        </div>
      </dialog>
    </div>
  );
}
