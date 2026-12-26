"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FileText, Folder, RefreshCw, RotateCcw, Search, Trash2, X } from "lucide-react";
import { VaultDisplayPath } from "@/lib/client/vault-display-path";
import { useConfirm } from "../ui/action-dialog";

type Item = { key: string; relative: string; deleted: number; legacy: boolean; folder: boolean };
const date = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function TrashDialog({
  onClose,
  onRestore,
}: {
  onClose: () => void;
  onRestore: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const ask = useConfirm();
  const display = useContext(VaultDisplayPath);
  const [items, setItems] = useState<Item[]>([]);
  const [offline, setOffline] = useState(0);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const term = query.trim().toLowerCase();
  const visible = items.filter((item) => display(item.relative).toLowerCase().includes(term));

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function load(signal?: AbortSignal) {
    return fetch("/api/trash", { cache: "no-store", signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw Error(data.error);
        if (signal?.aborted) return;
        setItems(data.entries);
        setOffline(data.offline);
      })
      .catch(err => {
        if (!signal?.aborted) setError(err instanceof Error ? err.message : "回收站加载失败");
      })
      .finally(() => {
        if (!signal?.aborted) setBusy(false);
      });
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);

  async function change(action: "restore" | "purge", item?: Item) {
    const selected = item ? [item] : items;
    const name = item
      ? "「" + display(item.relative) + "」"
      : "当前回收站中的 " + selected.length + " 项内容";
    if (
      action === "purge" &&
      !(await ask({
        title: item ? "彻底删除？" : "清空回收站？",
        message: name + "将被永久删除，无法撤销。",
        action: item ? "彻底删除" : "清空",
      }))
    )
      return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch("/api/trash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, keys: selected.map((i) => i.key) }),
      });
      if (!response.ok) throw Error((await response.json()).error);
      setStatus(
        action === "restore"
          ? "已还原到 " + display(item!.relative)
          : item
            ? "已彻底删除"
            : "已彻底删除 " + selected.length + " 项",
      );
      if (action === "restore") await onRestore();
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    } finally {
      await load();
    }
  }

  return (
    <dialog
      className="action-dialog trash-dialog"
      ref={dialog}
      aria-labelledby="trash-title"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="trash-body">
        <header>
          <Trash2 size={18} />
          <h2 id="trash-title">回收站</h2>
          <span>{items.length}</span>
          <button className="icon-button" type="button" aria-label="关闭回收站" onClick={onClose}>
            <X size={17} />
          </button>
        </header>
        <div className="trash-tools">
          <label>
            <Search size={15} />
            <input
              type="search"
              aria-label="搜索回收站"
              placeholder="搜索名称或路径"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <button
            className="icon-button"
            aria-label="刷新回收站"
            title="刷新"
            disabled={busy}
            onClick={() => {
              setError("");
              setStatus("");
              setBusy(true);
              void load();
            }}
          >
            <RefreshCw size={15} />
          </button>
          <button
            className="button danger"
            disabled={busy || !items.length || !!term || !!offline}
            onClick={() => change("purge")}
          >
            清空回收站
          </button>
        </div>
        {offline > 0 && <small>{offline} 个知识库暂不可用，已暂停清空操作。</small>}
        {error && <div role="alert">{error}</div>}
        {status && <div role="status">{status}</div>}
        <div className="trash-list" aria-busy={busy}>
          {!visible.length && (
            <div className="trash-empty">
              {busy
                ? "加载中…"
                : term
                  ? "没有匹配的内容"
                  : offline || error
                    ? "暂无可显示的内容"
                    : "回收站是空的"}
            </div>
          )}
          {visible.map((item) => {
            const parts = display(item.relative).split("/");
            const name = parts.pop();
            const dir = parts.join(" / ") || "根目录";
            const Icon = item.folder ? Folder : FileText;
            return (
              <div className="trash-row" key={item.key}>
                <Icon size={18} />
                <div>
                  <strong title={name}>{name}</strong>
                  <small title={dir}>
                    {item.legacy ? "旧版 · 还原至 " : ""}
                    {dir}
                  </small>
                </div>
                <time>{date.format(item.deleted)}</time>
                <button className="button" disabled={busy} onClick={() => change("restore", item)}>
                  <RotateCcw size={14} />
                  还原
                </button>
                <button
                  className="icon-button"
                  disabled={busy}
                  title="彻底删除"
                  aria-label={"彻底删除 " + name}
                  onClick={() => change("purge", item)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </dialog>
  );
}
