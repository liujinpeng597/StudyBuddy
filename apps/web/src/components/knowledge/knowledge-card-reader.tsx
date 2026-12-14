"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { dedupeAdjacentLabels } from "@/lib/module-path";
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpenCheck,
  CheckCircle2,
  ChevronRight,
  GitCompareArrows,
  Lightbulb,
  Network,
  ShieldAlert,
  Target,
  Trash2,
  Wrench
} from "lucide-react";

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
    if (!data || !confirm(`确认删除知识卡片“${data.node.canonical_title}”？`)) return;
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
  const get = (key: string, fallback = "暂无内容") => sections[key]?.trim() || fallback;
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
          <p className="mb-1.5 text-xs font-medium text-emerald-700">01 · 知识点名称</p>
          <h1 className="text-3xl font-semibold tracking-tight text-slate-950 sm:text-[2.5rem]">
            {data.node.canonical_title}
          </h1>
          <p className="mt-3 max-w-2xl text-[15px] leading-7 text-slate-600">{data.node.summary}</p>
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
        <CardSection icon={Target} number="02" title="干什么">
          <MarkdownBlock>{get("purpose")}</MarkdownBlock>
        </CardSection>

        <section className="overflow-hidden rounded-xl border border-emerald-100 bg-white shadow-sm">
          <SectionHeader icon={BookOpenCheck} number="03" title="概念理解" />
          <div className="border-l-4 border-emerald-600 bg-emerald-50/60 px-6 py-5 sm:px-7">
            <MarkdownBlock>{get("definition")}</MarkdownBlock>
          </div>
        </section>

        <CardSection icon={Wrench} number="04" title="实现什么功能（为什么用、怎么用）">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-800">
                <Lightbulb size={15} /> 为什么用
              </h3>
              <MarkdownBlock>{get("rationale")}</MarkdownBlock>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <h3 className="mb-2 text-sm font-semibold text-slate-800">怎么用</h3>
              <MarkdownBlock>{get("useCases")}</MarkdownBlock>
            </div>
          </div>
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-semibold text-slate-800">实现方式</h3>
            <MarkdownBlock>{get("implementation")}</MarkdownBlock>
          </div>
        </CardSection>

        <CardSection icon={GitCompareArrows} number="05" title="优缺点 / 与其他知识点的区别">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4">
              <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-emerald-800">
                <CheckCircle2 size={16} /> 优点
              </h3>
              <MarkdownBlock>{get("advantages")}</MarkdownBlock>
            </div>
            <div className="rounded-lg border border-red-200 bg-red-50 p-4">
              <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-red-800">
                <AlertTriangle size={16} /> 缺点与限制
              </h3>
              <MarkdownBlock>{get("disadvantages")}</MarkdownBlock>
            </div>
          </div>
          <div className="mt-4 rounded-lg border border-slate-200 p-4">
            <h3 className="mb-2 text-sm font-semibold text-slate-800">与其他知识点的区别</h3>
            <MarkdownBlock>{get("differences")}</MarkdownBlock>
          </div>
        </CardSection>

        <CardSection icon={AlertTriangle} number="06" title="使用常犯错误" tone="warning">
          <MarkdownBlock>{get("commonMistakes", get("differences", "暂无明确记录"))}</MarkdownBlock>
        </CardSection>

        <CardSection icon={ShieldAlert} number="07" title="注意事项">
          <MarkdownBlock>{get("precautions", get("relatedPoints", "暂无额外注意事项"))}</MarkdownBlock>
        </CardSection>

        <CardSection icon={Lightbulb} number="08" title="是否可优化" tone="success">
          <MarkdownBlock>{get("optimization", get("implementation", "需要结合具体场景判断"))}</MarkdownBlock>
        </CardSection>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="mb-1.5 font-mono text-[11px] font-medium text-emerald-700">
                09 · 知识连接
              </p>
              <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-800">
                <Network size={18} strokeWidth={1.7} />
                相关知识点
              </h2>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">
                点击卡片或笔记即可跳转；已建立的 AI 关系也会同步显示在知识图谱中。
              </p>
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
                  <p className="mt-1.5 line-clamp-2 text-xs leading-5 text-slate-500">
                    {item.summary || "点击查看完整知识点"}
                  </p>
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
                暂时没有找到相关知识卡片，导入并总结更多笔记后会自动建立联系。
              </p>
              <Link
                className="mt-3 inline-flex text-xs font-medium text-emerald-700 hover:text-emerald-900"
                href="/graph"
              >
                去知识图谱看看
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

function CardSection({
  icon: Icon,
  number,
  title,
  tone,
  children
}: {
  icon: typeof Target;
  number: string;
  title: string;
  tone?: "warning" | "success";
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <SectionHeader icon={Icon} number={number} title={title} />
      <div
        className={`mt-4 rounded-lg border p-4 ${
          tone === "warning"
            ? "border-amber-200 bg-amber-50"
            : tone === "success"
              ? "border-emerald-200 bg-emerald-50"
              : "border-slate-100 bg-slate-50/60"
        }`}
      >
        {children}
      </div>
    </section>
  );
}

function SectionHeader({
  icon: Icon,
  number,
  title
}: {
  icon: typeof Target;
  number: string;
  title: string;
}) {
  return (
    <div className="flex items-center gap-3">
      <span className="font-mono text-[11px] tabular-nums text-emerald-700">{number}</span>
      <span className="grid size-8 place-items-center rounded-lg bg-slate-100 text-slate-600">
        <Icon size={17} strokeWidth={1.5} />
      </span>
      <h2 className="text-base font-semibold text-slate-800">{title}</h2>
    </div>
  );
}

function MarkdownBlock({ children }: { children: string }) {
  return (
    <div className="text-[15px] leading-7 text-slate-600">
      <ReactMarkdown
        components={{
          p: ({ children: content }) => <p className="[&:not(:first-child)]:mt-3">{content}</p>,
          ul: ({ children: content }) => <ul className="my-2 list-disc space-y-2 pl-5">{content}</ul>,
          ol: ({ children: content }) => <ol className="my-2 list-decimal space-y-2 pl-5">{content}</ol>,
          code: ({ children: content }) => (
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-sm text-slate-700">
              {content}
            </code>
          )
        }}
        rehypePlugins={[rehypeSanitize]}
        remarkPlugins={[remarkGfm]}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
