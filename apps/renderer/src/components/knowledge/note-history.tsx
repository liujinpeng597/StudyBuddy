"use client";

import { History, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

type Version = { version: string; saved_at: string; external: boolean };
type Preview = { content: string; checksum: string; ops: string };

function changes(current: string, preview: Preview) {
  const a = current.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const b = preview.content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let i = 0, j = 0;
  return Array.from(preview.ops, (op, index) => {
    const line = op === "+" ? b[j] : a[i];
    if (op !== "+") i++;
    if (op !== "-") j++;
    return <span key={index} data-op={op}>{op === "=" ? " " : op} {line?.replace(/\r?\n$/, "") || " "}</span>;
  });
}

export function NoteHistory({ id, current, checksum, onClose, restore }: {
  id: string; current: string; checksum?: string; onClose: () => void;
  restore: (content: string, base: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [versions,setVersions] = useState<Version[]>();
  const [selected,select] = useState("");
  const [preview,setPreview] = useState<Preview>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [compare,setCompare] = useState(true);
  const url = "/api/notes/" + id + "/history";
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    fetch(url + (selected ? "?version=" + selected : ""), { signal, cache: "no-store" })
      .then(async res => {
        const data = await res.json();
        if (signal.aborted) return;
        if (!res.ok) throw Error(data.error || "历史版本加载失败");
        if (selected) setPreview(data);
        else {
          setVersions(data.versions);
          if (data.versions.length) select(data.versions[0].version);
        }
      }).catch(e => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [url, selected]);
  async function apply(item: Preview) {
    setBusy(true);
    try { await restore(item.content, item.checksum); }
    catch (e) { setError(e instanceof Error ? e.message : "恢复失败"); setBusy(false); }
  }
  const stale = preview && preview.checksum !== checksum;
  return <dialog ref={dialog} className="action-dialog note-history" aria-label="版本历史"
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <section>
      <header><History size={17}/><h2>版本历史</h2>
        <button className="icon-button" disabled={busy} onClick={onClose} aria-label="关闭版本历史"><X size={16}/></button>
      </header>
      <div className="history-body">
        <nav>{versions?.map(v => <button key={v.version} disabled={busy} aria-pressed={selected===v.version}
          onClick={() => { if (selected !== v.version) { select(v.version); setPreview(undefined); setError(""); } }}>
          {new Date(v.saved_at).toLocaleString("zh-CN", {hour12:false})}
          <small>{v.external ? "外部修改前" : "保存前"} · #{v.version}</small>
        </button>)}</nav>
        <div className="history-preview">
          {error || (stale ? "笔记已更新，请重新打开版本历史" : preview ?
            <pre key={selected}>{compare && preview.ops ? changes(current,preview) : preview.content || "（空白笔记）"}</pre>
            : versions?.length === 0 ? "暂无历史版本" : "正在加载…")}
        </div>
      </div>
      <footer>
        {preview?.ops && !stale && <label><input type="checkbox" checked={compare} onChange={e=>setCompare(e.target.checked)}/> 对比当前正文</label>}
        <button className="button primary" disabled={!preview || busy || stale || !!error || current===preview.content}
          onClick={() => preview && void apply(preview)}>{busy ? "正在恢复…" : "恢复此版本"}</button>
      </footer>
    </section>
  </dialog>;
}
