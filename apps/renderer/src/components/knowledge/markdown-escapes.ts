import { $nodeSchema, $prose, $remark } from "@milkdown/kit/utils";
import { Plugin } from "@milkdown/kit/prose/state";
import type { Node, NodeType } from "@milkdown/kit/prose/model";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { changedRanges } from "./markdown-changes";
export const ESCAPABLE_CHAR = /^[!"#$%&'()*+,\-./:;<=>?@\[\\\]^_\x60{|}~]$/;
export const ESCAPE_MARKER_NODE = "md_escape_marker";
export const ESCAPE_CHAR_NODE = "md_escape_char";
const ESCAPE_PLACEHOLDER = "\uE100";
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

type MarkdownTree = {
  type?: string;
  value?: string;
  children?: MarkdownTree[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

// Only reconstruct escapes when the original text and parser output agree.
// URLs, code, HTML, entities and user-defined Unicode are owned by remark.
export function restoreTextEscapes(tree: MarkdownTree, source: string): MarkdownTree {
  if (!tree.children) return tree;
  tree.children = tree.children.flatMap((child): MarkdownTree[] => {
    if (child.type !== "text") return [restoreTextEscapes(child, source)];
    const start = child.position?.start.offset;
    const end = child.position?.end.offset;
    if (start == null || end == null) return [child];
    const raw = source.slice(start, end);
    if (!raw.includes("\\")) return [child];
    const parts: MarkdownTree[] = [];
    let offset = 0;
    for (let i = 0; i < raw.length - 1; i++) {
      if (raw[i] !== "\\" || !ESCAPABLE_CHAR.test(raw[i + 1]!)) continue;
      if (i > offset) parts.push({ type: "text", value: raw.slice(offset, i) });
      parts.push({ type: "mdEscape", value: raw[++i] });
      offset = i + 1;
    }
    if (!parts.length) return [child];
    if (offset < raw.length) parts.push({ type: "text", value: raw.slice(offset) });
    return parts.map((p) => p.value).join("") === child.value ? parts : [child];
  });
  return tree;
}

export const markdownEscapeRemark = $remark("mdEscapeRemark", () => {
  return function markdownEscapeParser(this: unknown) {
    const processor = this as {
      parser: (doc: string, file?: unknown) => MarkdownTree;
    };
    const original = processor.parser;
    processor.parser = (doc, file) => {
      const tree = original.call(processor, doc, file);
      return String(doc).includes("\\") ? restoreTextEscapes(tree, String(doc)) : tree;
    };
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
  toDOM: () => ["span", { class: "md-escape-marker", "data-md-escape-marker": "true" }, "\\"],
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
        for (const range of state.selection.ranges) {
          state.doc.nodesBetween(
            Math.max(0, range.$from.pos - 2),
            Math.min(state.doc.content.size, range.$to.pos + 1),
            (node, pos) => {
              if (node.type === markerType)
                decorations.push(
                  Decoration.node(pos, pos + node.nodeSize, { class: "md-escape-marker--visible" }),
                );
            },
          );
        }
        return DecorationSet.create(state.doc, decorations);
      },
    },
    appendTransaction(transactions, _oldState, state) {
      const markerType = state.schema.nodes[ESCAPE_MARKER_NODE];
      const charType = state.schema.nodes[ESCAPE_CHAR_NODE];
      if (!markerType || !charType) return null;
      // Only edits at a pair's boundary can orphan one of its halves.
      const fixes = new Map<number, Node>();
      transactions.forEach((tr, i) => {
        if (!tr.docChanged) return;
        changedRanges(tr, (from, to) => {
          for (let j = i + 1; j < transactions.length; j++) {
            from = transactions[j]!.mapping.map(from, -1);
            to = transactions[j]!.mapping.map(to, 1);
          }
          state.doc.nodesBetween(
            Math.max(0, from - 1),
            Math.min(state.doc.content.size, to + 1),
            (node, pos) => {
              if (
                (node.type === markerType &&
                  state.doc.nodeAt(pos + node.nodeSize)?.type !== charType) ||
                (node.type === charType && state.doc.resolve(pos).nodeBefore?.type !== markerType)
              )
                fixes.set(pos, node);
            },
          );
        });
      });
      if (!fixes.size) return null;
      const tr = state.tr;
      for (const [pos, node] of fixes)
        tr.replaceWith(
          pos,
          pos + 1,
          state.schema.text(node.type === markerType ? "\\" : String(node.attrs.char), node.marks),
        );
      return tr;
    },
  });
});
