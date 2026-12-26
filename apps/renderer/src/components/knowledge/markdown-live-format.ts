import { isHistoryTransaction } from "@milkdown/kit/prose/history";
import { $nodeSchema, $prose, $remark } from "@milkdown/kit/utils";
import {
  Plugin,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@milkdown/kit/prose/state";

import type { Mark, Node, NodeType, Schema } from "@milkdown/kit/prose/model";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";

type InlineRule = {
  markName: "strongEmphasis" | "strong" | "emphasis" | "strike_through" | "inlineCode";
  pattern: RegExp;
};

const INLINE_RULES: InlineRule[] = [
  { markName: "strongEmphasis", pattern: /(?<!\*)\*\*\*([^*\n]+?)\*\*\*$/ },
  { markName: "strongEmphasis", pattern: /(?<![\w_])___([^_\n]+?)___(?![\w_])$/ },
  { markName: "strong", pattern: /(?<!\*)\*\*([^*\n]+?)\*\*$/ },
  { markName: "strong", pattern: /(?<![\w_])__([^_\n]+?)__(?![\w_])$/ },
  { markName: "strike_through", pattern: /~~([^~\n]+?)~~$/ },
  { markName: "inlineCode", pattern: /`([^`\n]+?)`$/ },
  { markName: "emphasis", pattern: /(?<!\*)\*([^*\n]+?)\*(?!\*)$/ },
  { markName: "emphasis", pattern: /(?<![_\w])_([^_\n]+?)_(?![\w_])$/ },
];

const ESCAPABLE_CHAR = /^[!"#$%&'()*+,\-./:;<=>?@\[\\\]^_\x60{|}~]$/;
export const ESCAPE_MARKER_NODE = "md_escape_marker";
export const ESCAPE_CHAR_NODE = "md_escape_char";
const ESCAPE_PLACEHOLDER = "\uE100";
const ESCAPE_SENTINEL_START = 0xe000;

function isAsciiPunctuation(char: string) {
  return ESCAPABLE_CHAR.test(char);
}

function sentinelFor(char: string) {
  return String.fromCharCode(ESCAPE_SENTINEL_START + char.charCodeAt(0) - 33);
}

function sentinelCharFor(code: number) {
  return code >= ESCAPE_SENTINEL_START && code <= ESCAPE_SENTINEL_START + 93
    ? String.fromCharCode(33 + code - ESCAPE_SENTINEL_START)
    : null;
}

// Escaped punctuation is stored as two real inline nodes (backslash + char),
// so the backslash has a real cursor position and can be edited or removed.
// The extra nodes are ignored by the formatting text extraction.
export function markdownLeafText(node: Node) {
  return node.type.name === ESCAPE_CHAR_NODE || node.type.name === ESCAPE_MARKER_NODE
    ? ESCAPE_PLACEHOLDER
    : "\ufffc";
}

export function markdownBlockText(block: Node, from: number, to: number, blockSeparator?: string) {
  return block.textBetween(from, to, blockSeparator, markdownLeafText);
}

// Code spans and fenced blocks keep their backslashes verbatim. Outside code
// a backslash before ASCII punctuation is protected as a sentinel character
// before remark parses the document, so Markdown never mistakes it for syntax.
function protectInlineEscapes(line: string) {
  let out = "";
  let i = 0;
  while (i < line.length) {
    const char = line[i]!;
    if (char === "\x60") {
      let run = 1;
      while (line[i + run] === "\x60") run++;
      const ticks = "\x60".repeat(run);
      let j = i + run;
      let close = -1;
      while (j < line.length) {
        if (line[j] === "\x60") {
          let other = 1;
          while (line[j + other] === "\x60") other++;
          if (other === run) {
            close = j;
            break;
          }
          j += other;
        } else j++;
      }
      if (close >= 0) {
        out += line.slice(i, close + run);
        i = close + run;
      } else {
        out += ticks;
        i += run;
      }
      continue;
    }
    if (char === "<" && /[A-Za-z!/?]/.test(line[i + 1] ?? "")) {
      const close = line.indexOf(">", i + 1);
      if (close >= 0) {
        out += line.slice(i, close + 1);
        i = close + 1;
        continue;
      }
    }
    if (
      char === "\\" &&
      i + 1 < line.length &&
      isAsciiPunctuation(line[i + 1]!)
    ) {
      out += sentinelFor(line[i + 1]!);
      i += 2;
      continue;
    }
    out += char;
    i++;
  }
  return out;
}

export function protectMarkdownEscapes(markdown: string) {
  const lines = markdown.match(/[^\n]*(?:\n|$)/g) ?? [];
  let fenceChar: string | null = null;
  let fenceLength = 0;
  const out = lines.map((line) => {
    if (!line) return line;
    const content = line.replace(/\r?\n$/, "");
    if (fenceChar) {
      const closing = new RegExp(
        `^ {0,3}${fenceChar === "\x60" ? "\x60" : "~"}{${fenceLength},}\\s*$`,
      );
      if (closing.test(content)) {
        fenceChar = null;
        fenceLength = 0;
      }
      return line;
    }
    const open = /^ {0,3}(\x60{3,}|~{3,})/.exec(content);
    if (open) {
      fenceChar = open[1]![0]!;
      fenceLength = open[1]!.length;
      return line;
    }
    if (/^( {4}|\t)/.test(content)) return line;
    return protectInlineEscapes(line);
  });
  return out.join("");
}

type MarkdownTree = {
  type?: string;
  value?: string;
  children?: MarkdownTree[];
};

function transformEscapeTree(tree: MarkdownTree): MarkdownTree {
  if (!tree.children) return tree;
  const children: MarkdownTree[] = [];
  for (const child of tree.children) {
    if (child.type === "text" && typeof child.value === "string") {
      let buffer = "";
      const flush = () => {
        if (buffer) children.push({ type: "text", value: buffer });
        buffer = "";
      };
      for (const char of child.value) {
        const decoded = sentinelCharFor(char.charCodeAt(0));
        if (decoded) {
          flush();
          children.push({ type: "mdEscape", value: decoded });
        } else buffer += char;
      }
      flush();
    } else {
      transformEscapeTree(child);
      children.push(child);
    }
  }
  tree.children = children;
  return tree;
}

export const markdownEscapeRemark = $remark("mdEscapeRemark", () => {
  return function markdownEscapeParser(this: unknown) {
    const processor = this as {
      parser: (doc: string, file?: unknown) => MarkdownTree;
    };
    const original = processor.parser;
    processor.parser = (doc, file) =>
      transformEscapeTree(
        original.call(processor, protectMarkdownEscapes(String(doc)), file),
      );
  };
});

export const markdownEscapeMarkerSchema = $nodeSchema(ESCAPE_MARKER_NODE, () => ({
  inline: true,
  group: "inline",
  atom: true,
  selectable: false,
  draggable: false,
  attrs: {},
  parseDOM: [{ tag: "span.md-escape-marker" }],
  toDOM: () => [
    "span",
    { class: "md-escape-marker", "data-md-escape-marker": "true" },
    "\\",
  ],
  parseMarkdown: { match: () => false, runner: () => {} },
  toMarkdown: {
    match: (node) => node.type.name === ESCAPE_MARKER_NODE,
    runner: (state) => {
      state.addNode("mdEscapeMarker" as never, undefined, "\\");
    },
  },
}));

export const markdownEscapeCharSchema = $nodeSchema(ESCAPE_CHAR_NODE, () => ({
  inline: true,
  group: "inline",
  atom: true,
  selectable: false,
  draggable: false,
  attrs: { char: { default: "*" } },
  parseDOM: [
    {
      tag: "span.md-escape-char",
      getAttrs: (dom) => ({
        char: (dom as HTMLElement).dataset.char ?? "*",
      }),
    },
  ],
  toDOM: (node) => [
    "span",
    { class: "md-escape-char", "data-char": node.attrs.char },
    String(node.attrs.char),
  ],
  parseMarkdown: {
    match: (node) => node.type === "mdEscape",
    runner: (state, node) => {
      const nodes = (
        state as unknown as {
          schema: { nodes: Record<string, NodeType> };
        }
      ).schema.nodes;
      state.addNode(nodes[ESCAPE_MARKER_NODE]!, {});
      state.addNode(nodes[ESCAPE_CHAR_NODE]!, {
        char: String((node as { value?: string }).value ?? "*"),
      });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === ESCAPE_CHAR_NODE,
    runner: (state, node) => {
      state.addNode("mdEscape" as never, undefined, String(node.attrs.char));
    },
  },
}));

// The backslash is hidden while the caret is away from its escape pair and
// revealed (with a real cursor position) as soon as the caret approaches it.
// Orphaned halves (after deleting one half of an escape) degrade to literal
// text, so the document never keeps a dangling syntax node.
export const markdownEscapePlugin = $prose(() => {
  return new Plugin({
    props: {
      decorations(state) {
        const markerType = state.schema.nodes[ESCAPE_MARKER_NODE];
        if (!markerType) return null;
        const decorations: Decoration[] = [];
        state.doc.descendants((node, pos) => {
          if (node.type !== markerType) return;
          const active = state.selection.ranges.some(
            (range) => range.$from.pos <= pos + 2 && range.$to.pos >= pos,
          );
          decorations.push(
            Decoration.node(pos, pos + node.nodeSize, {
              class: active
                ? "md-escape-marker md-escape-marker--visible"
                : "md-escape-marker",
            }),
          );
        });
        return DecorationSet.create(state.doc, decorations);
      },
    },
    appendTransaction(transactions, _oldState, state) {
      if (!transactions.some((tr) => tr.docChanged)) return null;
      const markerType = state.schema.nodes[ESCAPE_MARKER_NODE];
      const charType = state.schema.nodes[ESCAPE_CHAR_NODE];
      if (!markerType || !charType) return null;
      const fixes: { pos: number; text: string; marks: readonly Mark[] }[] = [];
      state.doc.descendants((node, pos) => {
        if (node.type === markerType) {
          const next = state.doc.nodeAt(pos + node.nodeSize);
          if (next?.type !== charType)
            fixes.push({ pos, text: "\\", marks: node.marks });
        } else if (node.type === charType) {
          const previous = state.doc.resolve(pos).nodeBefore;
          if (previous?.type !== markerType)
            fixes.push({
              pos,
              text: String(node.attrs.char),
              marks: node.marks,
            });
        }
      });
      if (!fixes.length) return null;
      const tr = state.tr;
      for (const fix of fixes.sort((a, b) => b.pos - a.pos))
        tr.replaceWith(fix.pos, fix.pos + 1, state.schema.text(fix.text, fix.marks));
      return tr;
    },
  });
});

export type LiveMarkdownMatch = {
  markName: InlineRule["markName"];
  content: string;
  fullLength: number;
  leadingWhitespace?: number;
  trailingWhitespace?: number;
};

export function matchInlineMarkdown(textBeforeCursor: string): LiveMarkdownMatch | null {
  for (const rule of INLINE_RULES) {
    const match = textBeforeCursor.match(rule.pattern);
    if (!match) continue;
    const raw = match[1];
    if (!raw?.trim() || raw.includes("\ufffc")) continue;
    let backslashes = 0;
    for (let i = (match.index ?? 0) - 1; i >= 0 && textBeforeCursor[i] === "\\"; i--)
      backslashes++;
    if (backslashes % 2 === 1) continue;
    if (rule.markName === "inlineCode")
      return { markName: rule.markName, content: raw, fullLength: match[0].length };
    // Users often type `* text *` with padding whitespace. Standard Markdown
    // will not parse that as emphasis, so move the padding outside the
    // delimiters and format only the non-space content. The resulting source
    // (` *text* `) is valid Markdown and survives reload/reading view.
    const content = raw.trim();
    const leadingWhitespace = raw.length - raw.trimStart().length;
    const trailingWhitespace = raw.length - raw.trimEnd().length;
    return {
      markName: rule.markName,
      content,
      fullLength: match[0].length,
      leadingWhitespace,
      trailingWhitespace,
    };
  }
  return null;
}

// Keep live formatting local to the text block and preserve marks inside the delimiters.
type EditedRange = { block: Node; from: number; to: number };
function formatInline(
  tr: Transaction,
  endOfParagraph?: number,
  edited?: EditedRange,
) {
  if (!tr.selection.empty) return null;
  const $from = endOfParagraph === undefined ? tr.selection.$from : tr.doc.resolve(endOfParagraph);
  const block = $from.parent;
  if (!block.isTextblock || block.type.spec.code || !$from.parentOffset) return null;
  if (endOfParagraph === undefined) {
    const last = markdownBlockText(block, $from.parentOffset - 1, $from.parentOffset);
    if (!/[*_~\x60]/.test(last)) return null;
  }
  const before = markdownBlockText(block, 0, $from.parentOffset).trimEnd();
  const match = matchInlineMarkdown(before);
  if (!match) return null;
  const { marks } = tr.doc.type.schema;
  const combined = match.markName === "strongEmphasis";
  const type = combined ? marks.strong : marks[match.markName];
  if (!type || !block.type.allowsMarkType(type)) return null;
  const end = $from.start() + before.length;
  const start = end - match.fullLength;
  if (edited && (edited.to <= start || edited.from >= end)) return null;
  if (marks.inlineCode && tr.doc.rangeHasMark(start, end, marks.inlineCode)) return null;
  const leading = match.leadingWhitespace ?? 0;
  const trailing = match.trailingWhitespace ?? 0;
  const size = (match.fullLength - match.content.length - leading - trailing) / 2;
  const contentStart = start + leading;
  const contentEnd = contentStart + match.content.length;
  const cursor = contentEnd + trailing;
  tr.delete(end - size, end).delete(start, start + size);
  const marker = before.at(-1);
  tr.addMark(contentStart, contentEnd, type.create({ marker }));
  if (combined && marks.emphasis)
    tr.addMark(contentStart, contentEnd, marks.emphasis.create({ marker }));
  // ProseMirror maps the new paragraph selection through the delimiter deletions.
  if (endOfParagraph === undefined)
    tr.setSelection(TextSelection.create(tr.doc, cursor)).setStoredMarks([]);
  return tr.setMeta("liveMarkdownFormat", true);
}

// Some input methods commit a whole phrase in one event. The default
// Markdown rules assume that the opening delimiter is already in the doc.
export function handleInlineInput(
  view: EditorView,
  from: number,
  to: number,
  text: string,
  parse: (value: string) => Node | null | undefined,
) {
  if (view.composing || from !== to) return false;
  const { state } = view;
  const $pos = state.doc.resolve(from);
  if (
    !$pos.parent.isTextblock ||
    $pos.parent.type.spec.code ||
    $pos.marks().some((m) => m.type.name === "inlineCode")
  )
    return false;
  if (text.length === 1 && ESCAPABLE_CHAR.test(text)) {
    const previous = $pos.nodeBefore;
    if (
      previous?.isText &&
      (previous.text ?? "").endsWith("\\")
    ) {
      const markerType = state.schema.nodes[ESCAPE_MARKER_NODE];
      const charType = state.schema.nodes[ESCAPE_CHAR_NODE];
      if (markerType && charType) {
        // Keep the backslash and the escaped character as real nodes so the
        // source can be revealed and edited like Typora's hybrid view.
        const markerNode = markerType.create({}, null, previous.marks);
        const charNode = charType.create({ char: text }, null, previous.marks);
        const tr = state.tr.replaceWith(from - 1, from, [markerNode, charNode]);
        tr.setSelection(TextSelection.create(tr.doc, from + 1));
        view.dispatch(tr.scrollIntoView());
        return true;
      }
    }
  }
  if (!/[*_~\x60)>]$/.test(text)) return false;
  const before = markdownBlockText($pos.parent, 0, $pos.parentOffset) + text;
  const inserted = state.tr.insertText(text, from, to);
  // The default bold rule otherwise consumes the first two closing stars.
  if (/(?:^|[^*])\*{3}[^*\n]+\*{1,2}$|(?:^|[^_])_{3}[^_\n]+_{1,2}$/.test(before)) {
    view.dispatch(inserted.setMeta("liveMarkdownFormat", true));
    return true;
  }
  if (/[)>]$/.test(before)) {
    const token =
      /(?:!?\[[^\[\]\n]*\]\([^()\n]+\)|<(u|span|mark|kbd|sub|sup|b|i|strong|em|del|s|center|div|p)\b[^<>]*>[^<>\n]+<\/\1>)$/i.exec(
        before,
      );
    if (token && !token[0].includes("\ufffc") && before[token.index - 1] !== "\\") {
      const start = from + text.length - token[0].length;
      if (
        start >= $pos.start() &&
        !(
          state.schema.marks.inlineCode &&
          state.doc.rangeHasMark(start, from, state.schema.marks.inlineCode)
        )
      ) {
        // Parse in an inline context so a standalone image does not become a block.
        const parsed = parse("x " + token[0])?.firstChild;
        if (parsed && parsed.type.name === "paragraph") {
          const inline = parsed.content.cut(2);
          const tr = inserted.replaceWith(start, from + text.length, inline);
          tr.setSelection(TextSelection.create(tr.doc, start + inline.size)).setStoredMarks([]);
          view.dispatch(tr.scrollIntoView());
          return true;
        }
      }
    }
  }
  const tr = formatInline(inserted);
  if (!tr) {
    // Take over the delimiter input so ProseMirror/Milkdown's built-in mark
    // input rules cannot format across escaped punctuation. Our own
    // formatInline above already handled every unescaped case.
    view.dispatch(inserted.scrollIntoView());
    return true;
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

function delimiter(mark: Mark) {
  switch (mark.type.name) {
    case "strong":
      return mark.attrs.marker === "_" ? "__" : "**";
    case "emphasis":
      return mark.attrs.marker === "_" ? "_" : "*";
    case "strike_through":
      return "~~";
    case "inlineCode":
      return "\x60";
    default:
      return "";
  }
}

const SYNTAX_NODE = "md_syntax";

// Live delimiters are real inline atoms so the caret can sit before, between
// and after the marker characters. The Markdown serializer ignores them, so
// they never enter saved notes, the clipboard or undo history.
export const markdownSyntaxSchema = $nodeSchema(SYNTAX_NODE, () => ({
  inline: true,
  group: "inline",
  atom: true,
  selectable: false,
  draggable: false,
  marks: "",
  attrs: {
    token: { default: "*" },
    side: { default: "open" },
    mark: { default: "strong" },
    marker: { default: "" },
  },
  parseDOM: [
    {
      tag: "span.md-syntax",
      getAttrs: (dom) => {
        const el = dom as HTMLElement;
        return {
          token: el.dataset.syntaxToken ?? "*",
          side: el.dataset.syntaxSide === "close" ? "close" : "open",
          mark: el.dataset.syntaxMark ?? "strong",
          marker: el.dataset.syntaxMarker ?? "",
        };
      },
    },
  ],
  toDOM: (node) => [
    "span",
    {
      class: "md-syntax",
      contenteditable: "false",
      "data-syntax-token": node.attrs.token,
      "data-syntax-side": node.attrs.side,
      "data-syntax-mark": node.attrs.mark,
      "data-syntax-marker": node.attrs.marker,
    },
    node.attrs.token,
  ],
  parseMarkdown: {
    match: () => false,
    runner: () => {},
  },
  toMarkdown: {
    match: (node) => node.type.name === SYNTAX_NODE,
    runner: () => {},
  },
}));

type SyntaxSpec = {
  token: string;
  side: "open" | "close";
  mark: string;
  marker: string;
};

type Span = { mark: Mark; left: number; right: number; token: string; order: number };

type BlockSyntax = {
  start: number;
  blockEnd: number;
  baseChildren: Node[];
  boundaryOffsets: number[];
  atoms: { pos: number; node: Node; boundary: number }[];
  desired: { boundary: number; spec: SyntaxSpec }[];
  emptyPair: { marks: readonly Mark[]; size: number } | null;
  baseCaret: number;
  slot: number;
  groupSize: number;
  boundaryAt: number;
  childAt: number;
};

function atomSpec(node: Node): SyntaxSpec {
  return {
    token: String(node.attrs.token ?? ""),
    side: node.attrs.side === "close" ? "close" : "open",
    mark: String(node.attrs.mark ?? ""),
    marker: String(node.attrs.marker ?? ""),
  };
}

function sameSyntaxSpec(a: SyntaxSpec, b: SyntaxSpec) {
  return a.token === b.token && a.side === b.side && a.mark === b.mark && a.marker === b.marker;
}

// Reconstruct marks from a run of opening delimiter atoms so typing in an
// emptied pair creates formatted text again.
function emptyPairMarks(openSpecs: SyntaxSpec[], schema: Schema): readonly Mark[] | null {
  const seen = new Set<string>();
  const marks: Mark[] = [];
  for (const spec of openSpecs) {
    const id = spec.mark + "\u0000" + spec.marker;
    if (seen.has(id)) continue;
    seen.add(id);
    const type = schema.marks[spec.mark];
    if (!type) return null;
    marks.push(type.create({ marker: spec.marker }));
  }
  return marks.length ? marks : null;
}

// A run of adjacent atoms is a valid empty pair when it is opening markers
// followed by the matching closing markers (e.g. `**` + `**`, or the three
// markers of bold italic).
function splitEmptyPair(specs: SyntaxSpec[]): SyntaxSpec[] | null {
  const open: SyntaxSpec[] = [];
  const close: SyntaxSpec[] = [];
  let closed = false;
  for (const spec of specs) {
    if (spec.side === "open") {
      if (closed) return null;
      open.push(spec);
    } else {
      closed = true;
      close.push(spec);
    }
  }
  if (!open.length || !close.length) return null;
  const key = (spec: SyntaxSpec) => `${spec.mark}\u0000${spec.token}\u0000${spec.marker}`;
  const counts = new Map<string, number>();
  for (const spec of open) counts.set(key(spec), (counts.get(key(spec)) ?? 0) + 1);
  for (const spec of close) {
    const id = key(spec);
    const left = counts.get(id) ?? 0;
    if (!left) return null;
    counts.set(id, left - 1);
  }
  for (const left of counts.values()) if (left) return null;
  return open;
}

type EmptyPairAt = {
  marks: readonly Mark[];
  insertPos: number;
  from: number;
  to: number;
};

// Locate an empty delimiter pair whose marker group strictly contains `pos`.
// The caret can sit anywhere between the opening and closing markers.
function emptyPairAtPos(state: EditorState, pos: number): EmptyPairAt | null {
  const $pos = state.doc.resolve(pos);
  const block = $pos.parent;
  if (!block.isTextblock || block.type.spec.code) return null;
  const atomType = state.schema.nodes[SYNTAX_NODE];
  if (!atomType) return null;
  const children: { node: Node; from: number; to: number }[] = [];
  let cursor = $pos.start();
  block.forEach((node) => {
    children.push({ node, from: cursor, to: cursor + node.nodeSize });
    cursor += node.nodeSize;
  });
  for (let i = 0; i < children.length; ) {
    if (children[i]!.node.type !== atomType) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < children.length && children[j + 1]!.node.type === atomType) j++;
    const runFrom = children[i]!.from;
    const runTo = children[j]!.to;
    if (pos > runFrom && pos < runTo) {
      const specs = children.slice(i, j + 1).map((child) => atomSpec(child.node));
      const open = splitEmptyPair(specs);
      if (open) {
        const marks = emptyPairMarks(open, state.schema);
        if (marks) {
          return {
            marks,
            insertPos: runFrom + open.length,
            from: runFrom,
            to: runTo,
          };
        }
      }
    }
    i = j + 1;
  }
  return null;
}

function spanSpecs(span: Span, side: "open" | "close"): SyntaxSpec[] {
  const marker = String(span.mark.attrs.marker ?? "");
  return Array.from(span.token, (token) => ({
    token,
    side,
    mark: span.mark.type.name,
    marker,
  }));
}

function analyzeBlock(state: EditorState, atomType: NodeType): BlockSyntax | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const $from = selection.$from;
  const block = $from.parent;
  if (!block.isTextblock || block.type.spec.code) return null;
  const start = $from.start();
  const blockEnd = start + block.content.size;
  const baseChildren: Node[] = [];
  const boundaryOffsets: number[] = [0];
  const atoms: BlockSyntax["atoms"] = [];
  let pos = start;
  let baseOffset = 0;
  block.forEach((child) => {
    if (child.type === atomType) {
      atoms.push({ pos, node: child, boundary: baseChildren.length });
    } else {
      baseChildren.push(child);
      baseOffset += child.nodeSize;
      boundaryOffsets.push(baseOffset);
    }
    pos += child.nodeSize;
  });

  const atomPositions = new Set(atoms.map((atom) => atom.pos));
  let slot = 0;
  for (let p = selection.from; atomPositions.has(p - 1); p--) slot++;
  let after = 0;
  for (let p = selection.from; atomPositions.has(p); p++) after++;
  const atomsBefore = atoms.filter(
    (atom) => atom.pos + atom.node.nodeSize <= selection.from,
  ).length;
  const baseCaret = selection.from - start - atomsBefore;
  const boundaryAt = boundaryOffsets.indexOf(baseCaret);
  let childAt = -1;
  if (boundaryAt < 0) {
    for (let i = 0; i < baseChildren.length; i++) {
      if (baseCaret > (boundaryOffsets[i] ?? 0) && baseCaret < (boundaryOffsets[i + 1] ?? 0)) {
        childAt = i;
        break;
      }
    }
  }

  // Group delimiters by text node so nested marks share one boundary group.
  // A change of inner style must not close and reopen the outer mark.
  const spans: Span[] = [];
  let order = 0;
  for (let i = 0; i < baseChildren.length; i++) {
    const child = baseChildren[i]!;
    for (const mark of child.marks) {
      const token = delimiter(mark);
      if (!token) continue;
      const has = (index: number) => {
        const node = baseChildren[index];
        return !!node && mark.isInSet(node.marks);
      };
      let left = i;
      let right = i;
      while (has(left - 1)) left--;
      while (has(right + 1)) right++;
      if (left !== i) continue;
      spans.push({ mark, left, right, token, order: order++ });
    }
  }
  const active = spans.filter((span) =>
    boundaryAt >= 0
      ? boundaryAt >= span.left && boundaryAt <= span.right + 1
      : childAt >= span.left && childAt <= span.right,
  );
  const opens = new Map<number, Span[]>();
  const closes = new Map<number, Span[]>();
  for (const span of active) {
    opens.set(span.left, [...(opens.get(span.left) ?? []), span]);
    closes.set(span.right + 1, [...(closes.get(span.right + 1) ?? []), span]);
  }
  let desired: BlockSyntax["desired"] = [];
  const boundaries = Array.from(new Set([...opens.keys(), ...closes.keys()])).sort(
    (a, b) => a - b,
  );
  for (const boundary of boundaries) {
    const closing = [...(closes.get(boundary) ?? [])].sort(
      (a, b) => b.left - a.left || b.order - a.order,
    );
    const opening = [...(opens.get(boundary) ?? [])].sort(
      (a, b) => b.right - a.right || a.order - b.order,
    );
    for (const span of closing)
      for (const spec of spanSpecs(span, "close")) desired.push({ boundary, spec });
    for (const span of opening)
      for (const spec of spanSpecs(span, "open")) desired.push({ boundary, spec });
  }

  // Deleting the last character of a formatted span leaves a contiguous run
  // of opening and closing markers. Keep that run as an empty formatting pair
  // while the caret stays inside it, so the user can type replacement text
  // (and still see `**|**`) instead of losing the markers entirely.
  let emptyPair: BlockSyntax["emptyPair"] = null;
  if (boundaryAt >= 0 && desired.length === 0) {
    const group = atoms.filter((atom) => atom.boundary === boundaryAt);
    if (group.length === atoms.length && group.length > 1 && slot > 0 && slot < group.length) {
      const open = splitEmptyPair(group.map((atom) => atomSpec(atom.node)));
      if (open) {
        const marks = emptyPairMarks(open, state.schema);
        if (marks) {
          emptyPair = { marks, size: group.length };
          desired = group.map((atom) => ({ boundary: boundaryAt, spec: atomSpec(atom.node) }));
        }
      }
    }
  }

  return {
    start,
    blockEnd,
    baseChildren,
    boundaryOffsets,
    atoms,
    desired,
    emptyPair,
    baseCaret,
    slot,
    groupSize: slot + after,
    boundaryAt,
    childAt,
  };
}

function syncSyntax(
  state: EditorState,
  collapsedFromRange = false,
  stayInside = false,
): Transaction | null {
  const atomType = state.schema.nodes[SYNTAX_NODE];
  if (!atomType) return null;
  // Keep markers in place while a range is selected so shift-arrows and mouse
  // drags can move across them without collapsing the selection.
  if (!state.selection.empty) return null;
  const allAtoms: { pos: number; node: Node }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type === atomType) allAtoms.push({ pos, node });
  });
  const analysis = analyzeBlock(state, atomType);
  const outside = analysis
    ? allAtoms.filter((atom) => atom.pos < analysis.start || atom.pos >= analysis.blockEnd)
    : allAtoms;
  let matches = outside.length === 0;
  if (analysis) {
    const existing = analysis.atoms;
    const desired = analysis.desired;
    if (existing.length !== desired.length) matches = false;
    else
      for (let i = 0; i < existing.length; i++) {
        const atom = existing[i]!;
        const want = desired[i]!;
        if (
          atom.boundary !== want.boundary ||
          !sameSyntaxSpec(atomSpec(atom.node), want.spec)
        ) {
          matches = false;
          break;
        }
      }
  }
  // Replacing selected text inside a span leaves the caret after the closing
  // markers in the DOM; keep typing inside the span instead.
  const collapseToContentEnd = !!(
    collapsedFromRange &&
    analysis &&
    analysis.boundaryAt >= 0 &&
    analysis.groupSize > 0 &&
    analysis.slot === analysis.groupSize &&
    analysis.desired.some(
      (item) => item.boundary === analysis.boundaryAt && item.spec.side === "close",
    ) &&
    analysis.baseChildren[analysis.boundaryAt - 1]?.marks.some((mark) => delimiter(mark))
  );
  if (matches) {
    if (collapseToContentEnd && analysis) {
      const target = state.selection.from - analysis.groupSize;
      const tr = state.tr.setSelection(TextSelection.create(state.doc, target));
      const marks = boundaryMarks(analysis, 0);
      if (marks) tr.setStoredMarks(marks);
      return tr.setMeta("mdSyntaxSync", true).setMeta("addToHistory", false);
    }
    // Keep the mark context of the next input in sync with the caret's
    // position inside the marker group. Chromium resolves composition around
    // non-editable marker spans from the stored marks, so without this an
    // input method would commit the text before the span without its marks.
    if (analysis && analysis.boundaryAt >= 0 && state.storedMarks === null) {
      const marks = boundaryMarks(analysis, analysis.slot);
      if (marks)
        return state.tr
          .setStoredMarks(marks)
          .setMeta("mdSyntaxSync", true)
          .setMeta("addToHistory", false);
    }
    return null;
  }

  const tr = state.tr;
  for (let i = allAtoms.length - 1; i >= 0; i--) {
    const atom = allAtoms[i]!;
    tr.delete(atom.pos, atom.pos + 1);
  }
  if (analysis?.desired.length) {
    const shift = outside.filter((atom) => atom.pos < analysis.start).length;
    const start = analysis.start - shift;
    let inserted = 0;
    for (const item of analysis.desired) {
      tr.insert(
        start + (analysis.boundaryOffsets[item.boundary] ?? 0) + inserted,
        atomType.create(item.spec),
      );
      inserted++;
    }
    const counts = new Map<number, number>();
    const closingCounts = new Map<number, number>();
    for (const item of analysis.desired) {
      counts.set(item.boundary, (counts.get(item.boundary) ?? 0) + 1);
      if (item.spec.side === "close")
        closingCounts.set(item.boundary, (closingCounts.get(item.boundary) ?? 0) + 1);
    }
    let before = 0;
    if (analysis.boundaryAt >= 0) {
      for (let b = 0; b < analysis.boundaryAt; b++) before += counts.get(b) ?? 0;
      const atBoundary = counts.get(analysis.boundaryAt) ?? 0;
      const closes = closingCounts.get(analysis.boundaryAt) ?? 0;
      before +=
        analysis.groupSize > 0
          ? collapseToContentEnd
            ? 0
            : Math.min(analysis.slot, atBoundary)
          : stayInside && closes > 0
            ? // Content was just typed inside an existing delimiter pair.
              // Keep the caret before the closing markers so continued input
              // stays inside the span instead of jumping past the markers.
              0
            : closes;
    } else {
      for (let b = 0; b <= analysis.childAt; b++) before += counts.get(b) ?? 0;
    }
    tr.setSelection(TextSelection.create(tr.doc, start + analysis.baseCaret + before));
    if (state.storedMarks !== null) tr.setStoredMarks(state.storedMarks);
    else if (analysis.boundaryAt >= 0) {
      let prior = 0;
      for (let b = 0; b < analysis.boundaryAt; b++) prior += counts.get(b) ?? 0;
      const marks = boundaryMarks(analysis, before - prior);
      if (marks) tr.setStoredMarks(marks);
    }
  }
  return tr.setMeta("mdSyntaxSync", true).setMeta("addToHistory", false);
}

// Saved selection positions must not include the transient delimiter atoms.
export function withoutSyntaxPositions(doc: Node, pos: number) {
  let count = 0;
  doc.descendants((node, at) => {
    if (node.type.name === SYNTAX_NODE && at + node.nodeSize <= pos) count++;
  });
  return pos - count;
}

// Typing at or between delimiters stays inside the marked span instead of
// inserting plain text between the marker characters.
function handleSyntaxInput(view: EditorView, from: number, to: number, text: string) {
  if (view.composing || from !== to) return false;
  const { state } = view;
  const $pos = state.doc.resolve(from);
  if (!$pos.parent.isTextblock || $pos.parent.type.spec.code) return false;
  const atomType = state.schema.nodes[SYNTAX_NODE];
  if (!atomType) return false;
  const pairing = emptyPairAtPos(state, from);
  if (pairing) {
    const marks = state.storedMarks ?? pairing.marks;
    const tr = state.tr.insert(pairing.insertPos, state.schema.text(text, marks));
    tr.setSelection(TextSelection.create(tr.doc, pairing.insertPos + text.length));
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  const isAtom = (node: Node | null | undefined, side: "open" | "close") =>
    node?.type === atomType && node.attrs.side === side;
  const hasDelimiter = (node: Node | null | undefined) =>
    !!node &&
    (node.isText || node.type.name === ESCAPE_CHAR_NODE) &&
    node.marks.some((mark) => delimiter(mark));
  const before = $pos.nodeBefore;
  const after = $pos.nodeAfter;
  let insertPos = -1;
  let marks: readonly Mark[] = [];
  if (isAtom(before, "open")) {
    if (isAtom(after, "open")) {
      let pos = from;
      let node = state.doc.resolve(pos).nodeAfter;
      while (node?.type === atomType) {
        pos += node.nodeSize;
        node = state.doc.resolve(pos).nodeAfter;
      }
      if (!hasDelimiter(node)) return false;
      insertPos = pos;
      marks = node!.marks;
    } else if (hasDelimiter(after)) {
      insertPos = from;
      marks = after!.marks;
    } else {
      insertPos = from;
      marks = [];
    }
  } else if (isAtom(before, "close") && isAtom(after, "close")) {
    let pos = from;
    let node = state.doc.resolve(pos).nodeBefore;
    while (node?.type === atomType) {
      pos -= node.nodeSize;
      node = state.doc.resolve(pos).nodeBefore;
    }
    if (!hasDelimiter(node)) return false;
    insertPos = pos;
    marks = node!.marks;
  } else if (isAtom(before, "close")) {
    insertPos = from;
    const stored = state.storedMarks;
    marks = stored?.some((mark) => delimiter(mark)) ? stored : [];
  } else if (isAtom(after, "close") && hasDelimiter(before)) {
    insertPos = from;
    marks = before!.marks;
  } else if (isAtom(after, "open")) {
    insertPos = from;
    marks =
      before?.isText || before?.type.name === ESCAPE_CHAR_NODE
      ? before.marks.filter((mark) => mark.type.name !== SYNTAX_NODE)
      : [];
  } else return false;
  const tr = state.tr.insert(insertPos, state.schema.text(text, marks));
  tr.setSelection(TextSelection.create(tr.doc, insertPos + text.length));
  view.dispatch(tr.scrollIntoView());
  return true;
}

// Marks that typing at a delimiter-group boundary should inherit. Content
// inside `**bold**` continues bold at every slot inside the closing markers,
// while slots before an opening group or after a closing group are outside
// the span. `slot` is the number of delimiter atoms before the caret in the
// group at the boundary.
function boundaryMarks(analysis: BlockSyntax, slot: number): readonly Mark[] | null {
  if (analysis.boundaryAt < 0) return null;
  const boundary = analysis.boundaryAt;
  const specs = analysis.desired.filter((item) => item.boundary === boundary);
  if (!specs.length) return null;
  if (analysis.emptyPair)
    return slot > 0 && slot < analysis.emptyPair.size ? analysis.emptyPair.marks : [];
  const closes = specs.filter((item) => item.spec.side === "close").length;
  const opens = specs.length - closes;
  if (closes > 0 && slot < closes) {
    const previous = analysis.baseChildren[boundary - 1];
    return previous?.isText || previous?.type.name === ESCAPE_CHAR_NODE
      ? previous.marks
      : [];
  }
  if (opens > 0 && slot > closes) {
    const next = analysis.baseChildren[boundary];
    return next?.isText || next?.type.name === ESCAPE_CHAR_NODE
      ? next.marks
      : [];
  }
  return [];
}

// Home/End should cross the non-editable delimiter atoms instead of stopping
// at the edge of the editable text node around them.
function handleSyntaxNavigation(view: EditorView, event: KeyboardEvent) {
  if (event.key !== "Home" && event.key !== "End") return false;
  if (view.composing || event.isComposing || event.shiftKey || event.altKey) return false;
  const { state } = view;
  const atomType = state.schema.nodes[SYNTAX_NODE];
  if (!atomType) return false;
  const mod = event.ctrlKey || event.metaKey;
  let target = -1;
  if (mod) {
    let first = -1;
    let last = -1;
    state.doc.descendants((node, pos) => {
      if (node.isTextblock) {
        if (first < 0) first = pos + 1;
        last = pos + node.nodeSize - 1;
      }
    });
    target = event.key === "Home" ? first : last;
  } else {
    const $head = state.selection.$head;
    const block = $head.parent;
    if (!block.isTextblock || block.type.spec.code) return false;
    let hasAtom = false;
    block.forEach((node) => {
      if (node.type === atomType) hasAtom = true;
    });
    if (!hasAtom) return false;
    target = event.key === "Home" ? $head.start() : $head.end();
  }
  if (target < 0) return false;
  if (state.selection.empty && state.selection.from === target && !state.storedMarks?.length)
    return true;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, target)).scrollIntoView());
  return true;
}

// Backspace/Delete next to a visible delimiter deletes the adjacent content
// character: markers behave like source characters, not an atomic formatting
// block. The caret stays on the content side of the markers, so deleting the
// last character leaves an empty formatting pair in place.
function handleSyntaxKey(view: EditorView, event: KeyboardEvent) {
  if (event.key !== "Backspace" && event.key !== "Delete") return false;
  if (
    view.composing ||
    event.isComposing ||
    event.shiftKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  )
    return false;
  const { state } = view;
  if (!state.selection.empty) return false;
  const $pos = state.selection.$from;
  const block = $pos.parent;
  if (!block.isTextblock || block.type.spec.code) return false;
  const atomType = state.schema.nodes[SYNTAX_NODE];
  if (!atomType) return false;
  const forward = event.key === "Delete";
  const escapeMarkerType = state.schema.nodes[ESCAPE_MARKER_NODE];
  const escapeCharType = state.schema.nodes[ESCAPE_CHAR_NODE];
  const adjacent = forward ? $pos.nodeAfter : $pos.nodeBefore;
  if (
    adjacent &&
    (adjacent.type === escapeMarkerType || adjacent.type === escapeCharType)
  ) {
    const from = forward ? $pos.pos : $pos.pos - adjacent.nodeSize;
    const to = from + adjacent.nodeSize;
    const tr = state.tr.delete(from, to);
    tr.setSelection(TextSelection.create(tr.doc, from));
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  const pairing = emptyPairAtPos(state, $pos.pos);
  if (pairing) {
    const tr = state.tr.delete(pairing.from, pairing.to);
    tr.setSelection(TextSelection.near(tr.doc.resolve(pairing.from)));
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  const atom = forward ? $pos.nodeAfter : $pos.nodeBefore;
  if (atom?.type !== atomType) return false;
  const children: { node: Node; from: number; to: number }[] = [];
  let pos = $pos.start();
  block.forEach((node) => {
    children.push({ node, from: pos, to: pos + node.nodeSize });
    pos += node.nodeSize;
  });
  const index = children.findIndex((child) =>
    child.node.type === atomType &&
    (forward ? child.from === $pos.pos : child.to === $pos.pos),
  );
  if (index < 0) return false;
  // Step past the whole adjacent marker run in the direction of deletion to
  // find the nearest editable text character.
  let target = index + (forward ? 1 : -1);
  while (children[target]?.node.type === atomType) target += forward ? 1 : -1;
  const child = children[target];
  if (!child) return true;
  if (
    child.node.type === escapeMarkerType ||
    child.node.type === escapeCharType
  ) {
    const tr = state.tr.delete(child.from, child.to);
    tr.setSelection(TextSelection.create(tr.doc, child.from));
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  if (!child.node.isText || !child.node.text) return true;
  const chars = Array.from(child.node.text);
  const character = forward ? chars[0]! : chars.at(-1)!;
  const size = character.length;
  const tr = state.tr;
  if (forward) {
    tr.delete(child.from, child.from + size);
    tr.setSelection(TextSelection.create(tr.doc, child.from));
  } else {
    tr.delete(child.to - size, child.to);
    tr.setSelection(TextSelection.create(tr.doc, child.to - size));
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

// When text is entered between existing markers the closing delimiter is after the caret.
function formatAtCaret(tr: Transaction) {
  const direct = formatInline(tr);
  if (direct || !tr.selection.empty) return direct;
  const { $from } = tr.selection;
  const after = $from.nodeAfter?.text;
  const closing = after && /^(?:\*{1,3}|_{1,3}|~~|\x60)/.exec(after);
  if (!closing || !$from.parentOffset) return null;
  const formatted = formatInline(tr, $from.pos + closing[0].length);
  // Text was typed inside an existing delimiter pair: the caret belongs
  // before the closing markers, not after them. Stored marks are cleared so a
  // caret that later leaves the span cannot keep typing in bold.
  if (formatted) formatted.setMeta("liveMarkdownInside", true);
  return formatted;
}

export const liveMarkdownInputPlugin = $prose(() => {
  let composing = false;
  // Only retry a block that was edited here. Navigation through existing text
  // (including escaped literal asterisks) must never format the document.
  let pending: EditedRange | null = null;
  return new Plugin({
    props: {
      handleDOMEvents: {
        compositionstart() {
          composing = true;
          return false;
        },
        compositionend(view) {
          composing = false;
          queueMicrotask(() => {
            if (
              view.isDestroyed ||
              composing ||
              pending?.block !== view.state.selection.$from.parent ||
              pending.to !== view.state.selection.from
            )
              return;
            const tr = formatAtCaret(view.state.tr);
            if (tr) view.dispatch(tr);
          });
          return false;
        },
      },
    },
    appendTransaction(transactions, oldState, state) {
      const previous = oldState.selection.$from;
      const { $from } = state.selection;
      const edited = pending?.block === previous.parent ? pending : null;
      if (!transactions.some((tr) => tr.docChanged)) {
        if (composing || previous.sameParent($from)) return null;
        pending = null;
        return edited ? formatInline(state.tr, previous.end(), edited) : null;
      }
      pending = null;
      if (
        transactions.some(
          (tr) =>
            isHistoryTransaction(tr) ||
            tr.getMeta("liveMarkdownFormat") ||
            tr.getMeta("paste") ||
            tr.getMeta("uiEvent") ||
            tr.getMeta("addToHistory") === false,
        )
      )
        return null;
      if (!$from.parent.isTextblock || !state.selection.empty) return null;
      if (edited && !$from.parentOffset && $from.start() > previous.start()) {
        const prior = TextSelection.findFrom(state.doc.resolve($from.before()), -1, true);
        if (prior?.$from.start() === previous.start())
          return formatInline(state.tr, prior.from, edited);
      }
      // Only text inserted at the caret may trigger a shortcut. Deleting,
      // applying marks or moving the selection must not parse nearby literals.
      const last = transactions.filter((tr) => tr.docChanged).at(-1);
      last?.mapping.maps.at(-1)?.forEach((_a, _b, from, to) => {
        if (from < to && from >= $from.start() && to === $from.pos)
          pending = { block: $from.parent, from, to };
      });
      return pending && !composing ? formatAtCaret(state.tr) : null;
    },
  });
});

export const markdownSyntaxPlugin = $prose(() => {
  let composing = false;
  return new Plugin({
    props: {
      handleKeyDown: (view, event) =>
        handleSyntaxNavigation(view, event) ||
        handleSyntaxKey(view, event),
      handleTextInput: (view, from, to, text) => handleSyntaxInput(view, from, to, text),
      handleDOMEvents: {
        beforeinput(view, raw) {
          const event = raw as InputEvent;
          if (
            event.inputType !== "insertText" ||
            typeof event.data !== "string" ||
            !event.data ||
            view.composing
          )
            return false;
          const { selection } = view.state;
          if (!selection.empty) {
            // Replacing selected text inside a block with live markers must
            // keep the caret before the closing markers.
            const { $from, $to } = selection;
            if (
              !$from.sameParent($to) ||
              !$from.parent.isTextblock ||
              $from.parent.type.spec.code
            )
              return false;
            const atomType = view.state.schema.nodes[SYNTAX_NODE];
            let hasAtom = false;
            $from.parent.forEach((node) => {
              if (node.type === atomType) hasAtom = true;
            });
            if (!hasAtom) return false;
            const tr = view.state.tr.insertText(event.data, selection.from, selection.to);
            tr.setSelection(TextSelection.create(tr.doc, selection.from + event.data.length));
            view.dispatch(tr.scrollIntoView());
            event.preventDefault();
            return true;
          }
          if (!handleSyntaxInput(view, selection.from, selection.to, event.data)) return false;
          event.preventDefault();
          return true;
        },
        compositionstart() {
          composing = true;
          return false;
        },
        compositionend(view) {
          composing = false;
          queueMicrotask(() => {
            if (view.isDestroyed || composing) return;
            const tr = syncSyntax(view.state);
            if (tr) view.dispatch(tr);
          });
          return false;
        },
      },
    },
    appendTransaction(transactions, oldState, state) {
      if (composing || transactions.some((tr) => tr.getMeta("mdSyntaxSync"))) return null;
      const docChanged = transactions.some((tr) => tr.docChanged);
      const collapsedFromRange =
        !oldState.selection.empty && state.selection.empty && docChanged;
      const stayInside = transactions.some((tr) => tr.getMeta("liveMarkdownInside"));
      const tr = syncSyntax(state, collapsedFromRange, stayInside);
      // A mark toggled with an empty selection (Ctrl+B) stays active while
      // typing. The DOM input transaction clears stored marks, so restore them
      // across the marker-sync transaction unless something explicitly chose
      // an empty mark set (for example a completed `**bold**` shortcut).
      if (tr && docChanged && state.storedMarks === null && oldState.storedMarks?.length)
        tr.setStoredMarks(oldState.storedMarks);
      return tr;
    },
  });
});
