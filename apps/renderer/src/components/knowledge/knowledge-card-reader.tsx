"use client";

import { useConfirm } from "@/components/ui/action-dialog";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CardHighlights } from "./card-highlights";
import { dedupeAdjacentLabels } from "@/lib/module-path";
import { ArrowUpRight, ChevronRight, Network, Trash2 } from "lucide-react";

type CardData = {
  node: {
    id: string;
    canonical_title: string;
    summary: string;
    sections: Record<string, string>;
    review_status: string;
    module_name: string | null;
    module_path: string[];
    source_note: { id: string; title: string; relativePath: string } | null;
  };
  relations: Array<{ node_id: string; title: string; summary: string; type: string }>;
  related: Array<{
    id: string;
    title: string;
    summary: string;
    href: string;
    kind: "knowledge" | "note";
    relationType: string;
    relationLabel: string;
    direction?: "in" | "out";
    confidence?: number;
    graphNodeId?: string;
  }>;
  sources: Array<{ id: string; fileName: string; excerpt: string; imageUrl: string | null; type: string }>;
};

export function KnowledgeCardReader({ nodeId }: { nodeId: string }) {
  const ask = useConfirm();
  const router = useRouter();
  const [data, setData] = useState<CardData | null>(null);
  const [loadedNodeId, setLoadedNodeId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [errorNodeId, setErrorNodeId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/knowledge/${nodeId}`, { cache: "no-store" })
      .then(async (response) => {
        const body = (await response.json()) as CardData & { error?: string };
        if (!response.ok) throw new Error(body.error ?? "知识卡片加载失败");
        if (active) {
          setData(body);
          setLoadedNodeId(nodeId);
          setErrorNodeId(null);
        }
      })
      .catch((cause) => {
        if (active) {
          setError(cause instanceof Error ? cause.message : "知识卡片加载失败");
          setErrorNodeId(nodeId);
        }
      });
    return () => {
      active = false;
    };
  }, [nodeId]);

  async function removeCard() {
    if (!data || !(await ask({ title: "删除知识卡片？", message: "「" + data.node.canonical_title + "」及其关联将一并删除。" }))) return;
    const response = await fetch(`/api/knowledge/${nodeId}`, { method: "DELETE" });
    if (!response.ok) {
      setError("删除失败");
      return;
    }
    router.push(
      data.node.source_note ? `/notes/${data.node.source_note.id}` : "/graph"
    );
    router.refresh();
  }

  if (errorNodeId === nodeId) return <p className="error-text">{error}</p>;
  if (!data || loadedNodeId !== nodeId) return <p className="muted">正在加载知识卡片…</p>;
  const sections = data.node.sections;
  const modulePath = dedupeAdjacentLabels(data.node.module_path);
  const related = data.related ?? [];
  const sourceNote = data.node.source_note;

  return (
    <article className="mx-auto max-w-4xl rounded-2xl bg-slate-50 px-4 py-5 text-slate-900 sm:px-6 sm:py-7">
      <nav className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500" aria-label="面包屑">
        <Link
          className="rounded-md px-1.5 py-1 hover:bg-white hover:text-emerald-700"
          href={data.node.source_note ? `/notes/${data.node.source_note.id}` : "/graph"}
        >
          {data.node.source_note ? "返回笔记" : "知识图"}
        </Link>
        {modulePath.map((item, index) => (
          <span className="flex items-center gap-1.5" key={`${index}-${item}`}>
            <ChevronRight size={13} />
            {item}
          </span>
        ))}
      </nav>
      <header className="mt-5 flex flex-col gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="text-sm font-semibold text-emerald-900">1. 该知识点名称</div>
          <h1 className="text-3xl font-semibold tracking-tight text-slate-950 sm:text-[2.5rem]">
            {data.node.canonical_title}
          </h1>
        </div>
        <button
          className="inline-flex h-9 w-fit items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-xs text-red-700 hover:bg-red-50"
          type="button"
          onClick={() => void removeCard()}
        >
          <Trash2 size={14} /> 删除卡片
        </button>
      </header>

      <div className="mt-6 grid gap-5">
        <CardHighlights summary={data.node.summary} sections={sections} />
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-800">
                <Network size={18} strokeWidth={1.7} />
                相关知识点
              </h2>
            </div>
            <Link
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100"
              href={
                sourceNote
                  ? `/graph?focus=${encodeURIComponent(sourceNote.id)}`
                  : "/graph"
              }
            >
              <Network size={14} />
              {sourceNote ? "在图谱中定位" : "打开知识图谱"}
            </Link>
          </div>

          {related.length ? (
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              {related.map((item) => (
                <Link
                  className="group relative flex min-h-36 flex-col rounded-xl border border-slate-200 bg-slate-50/70 p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-300 hover:bg-white hover:shadow-md"
                  href={item.href}
                  key={`${item.kind}-${item.id}`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span
                      className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                        item.kind === "knowledge"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-slate-200/80 text-slate-700"
                      }`}
                    >
                      {item.relationLabel}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {item.kind === "knowledge" ? "知识卡片" : "笔记"}
                    </span>
                  </div>
                  <strong className="mt-3 pr-6 text-[15px] leading-6 text-slate-800 transition-colors group-hover:text-emerald-800">
                    {item.title}
                  </strong>
                  {item.summary && (
                    <p className="mt-1.5 line-clamp-2 text-xs leading-5 text-slate-500">{item.summary}</p>
                  )}
                  <ArrowUpRight
                    className="absolute right-4 bottom-4 text-slate-300 transition-all group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-emerald-700"
                    size={16}
                  />
                </Link>
              ))}
            </div>
          ) : (
            <div className="mt-5 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-5 py-8 text-center">
              <Network className="mx-auto text-slate-300" size={24} strokeWidth={1.5} />
              <p className="mt-2 text-sm text-slate-500">
                暂无相关知识点
              </p>
              <Link
                className="mt-3 inline-flex text-xs font-medium text-emerald-700 hover:text-emerald-900"
                href="/graph"
              >
                查看知识图谱
              </Link>
            </div>
          )}
        </section>

        {data.sources.length ? (
          <details className="group rounded-xl border border-slate-200 bg-white shadow-sm">
            <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-4">
              <span className="text-sm font-semibold text-slate-800">来源依据</span>
              <ChevronRight className="transition-transform group-open:rotate-90" size={16} />
            </summary>
            <div className="grid gap-3 border-t border-slate-200 p-4">
              {data.sources.map((source) => (
                <article className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm" key={source.id}>
                  <strong>{source.fileName}</strong>
                  <p className="mt-2 text-slate-600">{source.excerpt}</p>
                </article>
              ))}
            </div>
          </details>
        ) : null}
      </div>
    </article>
  );
}
