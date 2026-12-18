import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

const labels = {
  summary: "摘要",
  definition: "核心结论",
  useCases: "用法",
  commonMistakes: "易错点",
  purpose: "作用",
  implementation: "实现方式",
  rationale: "原理",
  advantages: "优点",
  disadvantages: "局限",
  differences: "区别",
  precautions: "注意事项",
  optimization: "优化建议",
  relatedPoints: "相关知识",
};

export function CardHighlights({
  summary,
  sections,
}: {
  summary: string;
  sections: Record<string, string>;
}) {
  const seen = new Set<string>();
  const rows = Object.entries(labels).flatMap(([key, label]) => {
    const value = (key === "summary" ? summary : sections[key])?.trim();
    if (!value || /^(暂无|需要结合具体场景判断|等待更多笔记建立关联|未提及$|无$)/.test(value))
      return [];
    const normalized = value.replace(/\s+/g, "").replace(/[。.!！]$/, "");
    if (seen.has(normalized)) return [];
    seen.add(normalized);
    return [{ key, label, value }];
  });
  const main = rows[0];
  const usage = rows.find((row) => ["useCases", "implementation", "purpose"].includes(row.key));
  const warning = rows.find((row) =>
    ["commonMistakes", "precautions", "differences"].includes(row.key),
  );
  const displayed = [main, usage, warning];
  const extra = rows.filter((row) => !displayed.includes(row));
  return (
    <div className="grid gap-3 bg-white p-4">
      {main && <MarkdownBlock points>{main.value}</MarkdownBlock>}
      {[usage, warning].map(
        (row) =>
          row &&
          row !== main && (
            <section key={row.key}>
              <h4
                className={
                  row === warning
                    ? "text-xs font-semibold text-amber-800"
                    : "text-xs font-semibold text-emerald-800"
                }
              >
                {row.label}
              </h4>
              <MarkdownBlock points>{row.value}</MarkdownBlock>
            </section>
          ),
      )}
      {extra.length > 0 && (
        <details className="border-t border-slate-200 pt-2">
          <summary className="cursor-pointer text-xs text-slate-500">更多内容</summary>
          {extra.map((row) => (
            <section className="mt-3" key={row.key}>
              <h4 className="text-xs font-semibold">{row.label}</h4>
              <MarkdownBlock>{row.value}</MarkdownBlock>
            </section>
          ))}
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
