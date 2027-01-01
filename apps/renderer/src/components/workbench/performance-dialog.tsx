"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, X } from "lucide-react";

const labels = {
  search: "全文搜索", vector: "向量检索", index: "单篇索引", markdown: "Markdown 解析",
  relations: "关联评分", graphCache: "图谱缓存读取", layout: "图谱布局", importBatch: "导入读取与校验",
};
type Sample = {
  started: string; timeMs: number; cpuUs: number; processors: number; rss: number; peak: number;
  cache: { bytes: number; budget: number; hits: number; misses: number; evictions: number };
  operations: Record<keyof typeof labels, { count: number; p50: number; p95: number }>;
};
const mib = (bytes: number) => (bytes / 1048576).toFixed(1);
const duration = (us: number) => us < 10 ? "<0.01" : (us / 1000).toFixed(2);

export function PerformanceDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [sample, setSample] = useState<Sample>();
  const [cpu, setCpu] = useState("—");
  const [offline, setOffline] = useState(false);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let previous: Sample | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch("/api/performance", { signal, cache: "no-store" });
        if (!response.ok) throw Error();
        const next: Sample = await response.json();
        if (signal.aborted) return;
        const elapsed = previous && next.timeMs - previous.timeMs;
        const percent = previous?.started === next.started && elapsed && elapsed > 0
          ? (next.cpuUs - previous.cpuUs) / (10 * elapsed * next.processors) : null;
        setCpu(percent == null ? "—" : Math.min(100, Math.max(0, percent)).toFixed(1) + "%");
        setSample(next);
        setOffline(false);
        previous = next;
      } catch {
        if (!signal.aborted) setOffline(true);
        previous = undefined;
      }
      if (!signal.aborted) timer = setTimeout(refresh, 2000);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  const cache = sample?.cache;
  const total = cache ? cache.hits + cache.misses : 0;
  return (
    <dialog className="action-dialog perf-dialog" ref={ref} aria-labelledby="perf-title"
      onKeyDown={e => e.stopPropagation()} onCancel={onClose}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <section>
        <header>
          <Activity size={18} /><h2 id="perf-title">后台性能</h2>
          <small>C++ 核心</small>
          <button type="button" className="icon-button" aria-label="关闭性能面板" onClick={onClose}><X size={17}/></button>
        </header>
        {offline ? <p>后台暂时不可用，正在重试…</p> : sample && cache ? <>
          <dl>
            <div><dt>CPU</dt><dd>{cpu}</dd></div>
            <div><dt>内存</dt><dd>{mib(sample.rss)} MiB</dd></div>
            <div><dt>峰值内存</dt><dd>{mib(sample.peak)} MiB</dd></div>
          </dl>
          <div className="perf-line"><span>快照缓存</span><span>{mib(cache.bytes)} / {mib(cache.budget)} MiB</span></div>
          <progress aria-label="缓存占用" value={cache.bytes} max={cache.budget}/>
          <div className="perf-line"><small>命中率 {total ? (100 * cache.hits / total).toFixed(1) + "%" : "—"}</small>
            <small>命中 {cache.hits}　未命中 {cache.misses}　淘汰 {cache.evictions}</small></div>
          <table>
            <thead><tr><th>任务</th><th>累计次数</th><th>中位数</th><th title="95% 的样本耗时不超过此值">P95</th></tr></thead>
            <tbody>{(Object.keys(labels) as (keyof typeof labels)[]).map(key => {
              const op = sample.operations[key];
              return <tr key={key}><td>{labels[key]}</td><td>{op.count}</td>
                <td>{op.count ? duration(op.p50) : "—"}</td><td>{op.count ? duration(op.p95) : "—"}</td></tr>;
            })}</tbody>
          </table>
          <small>耗时单位为毫秒 · 每项最近 256 次 · 每 2 秒刷新</small>
        </> : <p>正在读取…</p>}
      </section>
    </dialog>
  );
}
