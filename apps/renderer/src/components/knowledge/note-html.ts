import { defaultSchema, type Options } from "rehype-sanitize";

// Convert only known presentation tags. Never hand raw HTML to the browser.
type HtmlNode = {
  type: string;
  value?: string;
  tagName?: string;
  children?: HtmlNode[];
  properties?: Record<string, string>;
};

const colors =
  /^(?:#[a-f\d]{3,4}|#[a-f\d]{6}|#[a-f\d]{8}|[a-z]{1,24}|(?:rgb|hsl)a?\([\d.,%\s/+-]{1,60}\))$/i;

export function presentationTag(raw: string) {
  const tag = /^<(\/?)(u|mark|sup|sub|kbd|b|i|strong|em|del|s|center|span|p|div)\b([^<>]*)>$/i.exec(
    raw,
  );
  if (!tag) return null;
  const name = tag[2]!.toLowerCase();
  const attr = tag[3]!.trim();
  if (tag[1]) return attr ? null : { name, close: true, style: "" };
  if (name === "span") {
    const color = /^style\s*=\s*["']\s*color\s*:\s*([^;"']+?)\s*;?\s*["']$/i.exec(attr)?.[1];
    if (!color || !colors.test(color)) return null;
    return { name, close: false, style: "color:" + color };
  }
  if (
    (name === "center" && !attr) ||
    ((name === "p" || name === "div") &&
      /^(?:align\s*=\s*["']center["']|style\s*=\s*["']\s*text-align\s*:\s*center\s*;?\s*["'])$/i.test(
        attr,
      ))
  ) {
    return { name, close: false, style: "display:block;text-align:center" };
  }
  if (attr || name === "p" || name === "div" || name === "center") return null;
  return { name, close: false, style: "" };
}

export const noteSchema: Options = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "u", "mark"],
  attributes: {
    ...defaultSchema.attributes,
    span: [
      ...(defaultSchema.attributes?.span ?? []),
      ["style", /^(?:color:[a-zA-Z0-9#,().% +\/-]+|display:block;text-align:center)$/],
    ],
  },
};

function transform(parent: HtmlNode) {
  if (!parent.children || parent.tagName === "code" || parent.tagName === "pre") return;
  const output: HtmlNode[] = [];
  const stack: { name: string; start: number; style: string }[] = [];
  function consume(raw: string) {
    if (/^<br\s*\/?>$/i.test(raw)) {
      output.push({ type: "element", tagName: "br", children: [] });
      return;
    }
    const tag = presentationTag(raw);
    const top = stack.at(-1);
    if (tag?.close && tag.name === top?.name && top) {
      stack.pop();
      const children = output.splice(top.start + 1);
      output[top.start] = {
        type: "element",
        tagName: top.style ? "span" : tag.name,
        properties: top.style ? { style: top.style } : {},
        children,
      };
      return;
    }
    if (tag && !tag.close) stack.push({ name: tag.name, style: tag.style, start: output.length });
    output.push({ type: "text", value: raw });
  }
  for (const node of parent.children) {
    if (node.type !== "raw") {
      transform(node);
      output.push(node);
      continue;
    }
    // Block HTML arrives as one raw token, inline tags as separate tokens.
    for (const part of (node.value ?? "").split(/(<[^<>]*>)/)) if (part) consume(part);
  }
  parent.children = output;
}

export function noteHtml() {
  return (tree: unknown) => transform(tree as HtmlNode);
}
