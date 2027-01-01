"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Archive, X } from "lucide-react";

type Backups = { ids: string[]; status: string; pending: string };
const date = (id: string) => new Date(Number(id)).toLocaleString("zh-CN",{hour12:false});

export function BackupDialog({onClose}: {onClose: () => void}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [data,setData] = useState<Backups>();
  const [selected,select] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  },[]);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/backups",{signal:controller.signal,cache:"no-store"}).then(async response => {
      if (!response.ok) throw Error();
      setData(await response.json());
    }).catch(()=>{ if (!controller.signal.aborted) setError("无法读取备份"); });
    return () => controller.abort();
  },[]);
  async function schedule(id: string | null) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/backups",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id})});
      if (!res.ok) throw Error();
      setData(old => old && {...old,pending:id ?? ""});
      select("");
    } catch { setError("操作失败，请重新打开备份列表"); }
    finally { setBusy(false); }
  }
  return <dialog ref={ref} className="action-dialog backup-dialog" aria-label="备份与恢复"
    onCancel={onClose} onKeyDown={e=>e.stopPropagation()}>
    <section>
      <header><Archive size={17}/><h2>备份与恢复</h2>
        <button className="icon-button" aria-label="关闭备份" onClick={onClose}><X size={16}/></button>
      </header>
      {error && <p role="alert">{error}</p>}
      {data?.pending ? <>
        <p>已选择 {date(data.pending)}。正常退出时会先备份当前数据，重新打开后使用恢复副本。</p>
        <footer><button className="button" disabled={busy} onClick={()=>schedule(null)}>取消恢复</button></footer>
      </> : selected ? <>
        <p>恢复到 {date(selected)}？</p>
        <p>退出时先备份当前数据，再切换到独立副本。原数据和外部文件不变。恢复后外部知识库需重新绑定。</p>
        <footer>
          <button className="button" disabled={busy} onClick={()=>select("")}>返回</button>
          <button className="button primary" disabled={busy} onClick={()=>schedule(selected)}>退出时恢复</button>
        </footer>
      </> : <>
        {data?.status==="backup-error" && <p role="alert">上次备份失败，请检查磁盘空间和权限。</p>}
        {data?.status==="restore-error" && <p role="alert">恢复校验失败，已保留当前数据。</p>}
        {data?.status==="restored" && <p>已切换到恢复副本，外部文件夹未绑定。</p>}
        <p>正常退出时自动备份到本机，保留最近 7 份。包含学习记录、已导入文件和已同步的笔记正文，不含外部文件夹中的其他附件。</p>
        <p>备份仅供本机当前 Windows 用户恢复。</p>
        {data && !data.ids.length && <p>首次正常退出后生成备份。</p>}
        {data?.ids.map(id=><div key={id} className="backup-row"><time>{date(id)}</time>
          <button type="button" onClick={()=>select(id)}>恢复</button></div>)}
      </>}
    </section>
  </dialog>;
}
