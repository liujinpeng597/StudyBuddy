import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

const groups = [
  ["干什么", [["purpose", ""]]],
  ["概念的理解", [["definition", ""]]],
  [
    "实现什么功能",
    [
      ["implementation", "功能"],
      ["rationale", "为什么用"],
      ["useCases", "怎么用"],
    ],
  ],
  [
    "优缺点 / 与其他知识点的区别",
    [
      ["advantages", "优点"],
      ["disadvantages", "缺点"],
      ["differences", "区别"],
    ],
  ],
  ["使用常犯错误", [["commonMistakes", ""]]],
  ["注意事项", [["precautions", ""]]],
  ["是否可优化", [["optimization", ""]]],
] as const;

export function CardHighlights({
  summary,
  sections,
}: {
  summary: string;
  sections: Record<string, string>;
}) {
  const custom = Object.keys(sections).filter(key => /^customTitle\d+$/.test(key))
    .map(key => Number(key.slice("customTitle".length)))
    .sort((a, b) => a - b)
    .map(i => ({
      title: sections["customTitle" + i]!,
      entries: [{key: String(i), label: "", value: sections["customBody" + i]!}],
    }));
  const content = custom.length ? custom : groups.map(([title, fields]) => ({
    title,
    entries: fields.flatMap(([key, label]) => {
      const value = sections[key]?.trim() || (key === "definition" ? summary?.trim() : "");
      if (!value || /^(暂无|需要结合具体场景判断|等待更多笔记建立关联)/.test(value)) return [];
      return [{ key, label, value }];
    }),
  }));
  return (
    <div className="divide-y divide-slate-100 rounded-xl bg-white px-4">
      {content.map(({ title, entries }, i) => (
        <section key={title} className="py-3">
          <h4 className="mb-1 text-sm font-semibold text-emerald-900">
            {i + 2}. {title}
          </h4>
          {entries.length ? (
            entries.map(({ key, label, value }) => (
              <div key={key} className="mt-1">
                {label && <strong className="text-xs text-slate-600">{label}</strong>}
                <MarkdownBlock points>{value}</MarkdownBlock>
              </div>
            ))
          ) : (
            <span className="text-slate-400">—</span>
          )}
        </section>
      ))}
      {content.some((group) => !group.entries.length) && (
        <p className="py-2 text-xs text-slate-500">旧卡片缺少部分内容，可在笔记中重新总结。</p>
      )}
      {sections.relatedPoints && !sections.relatedPoints.startsWith("等待更多") && (
        <details className="py-2 text-sm">
          <summary>相关知识</summary>
          <MarkdownBlock>{sections.relatedPoints}</MarkdownBlock>
        </details>
      )}
    </div>
  );
}

function MarkdownBlock({ children, points = false }: { children: string; points?: boolean }) {
  // Preserve existing Markdown lists, fenced code and tables in older cards.
  const asList = points && !/^\s*(?:[-*+]\s|\d+[.)]\s|\x60{3}|~~~|[|>#])/m.test(children);
  const markdown = asList
    ? children
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => "- " + line)
        .join("\n")
    : children;
  return (
    <div className="text-sm leading-7 text-slate-600">
      <ReactMarkdown
        components={{
          p: ({ children: content }) => <p className="[&:not(:first-child)]:mt-3">{content}</p>,
          ul: ({ children: content }) => (
            <ul className="my-1 list-disc space-y-1 pl-5 marker:text-emerald-700">{content}</ul>
          ),
          ol: ({ children: content }) => (
            <ol className="my-2 list-decimal space-y-2 pl-5">{content}</ol>
          ),
          code: ({ children: content }) => (
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-sm text-slate-700">
              {content}
            </code>
          ),
        }}
        rehypePlugins={[rehypeSanitize]}
        remarkPlugins={[remarkGfm]}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
