import { $prose } from "@milkdown/kit/utils";
import { Plugin, TextSelection, type Transaction } from "@milkdown/kit/prose/state";

import type { Node } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";

type InlineRule = {
  markName: "strongEmphasis" | "strong" | "emphasis" | "strike_through" | "inlineCode";
  pattern: RegExp;
};

const INLINE_RULES: InlineRule[] = [
  { markName: "strongEmphasis", pattern: /(?<!\*)\*\*\*([^*\n]+?)\*\*\*$/ },
  { markName: "strongEmphasis", pattern: /(?<!_)___([^_\n]+?)___$/ },
  { markName: "strong", pattern: /(?<!\*)\*\*([^*\n]+?)\*\*$/ },
  { markName: "strong", pattern: /(?<!_)__([^_\n]+?)__$/ },
  { markName: "strike_through", pattern: /~~([^~\n]+?)~~$/ },
  { markName: "inlineCode", pattern: /`([^`\n]+?)`$/ },
  { markName: "emphasis", pattern: /(?<!\*)\*([^*\n]+?)\*(?!\*)$/ },
  { markName: "emphasis", pattern: /(?<![_\w])_([^_\n]+?)_(?![\w_])$/ },
];

export type LiveMarkdownMatch = {
  markName: InlineRule["markName"];
  content: string;
  fullLength: number;
};

export function matchInlineMarkdown(textBeforeCursor: string): LiveMarkdownMatch | null {
  for (const rule of INLINE_RULES) {
    const match = textBeforeCursor.match(rule.pattern);
    if (!match) continue;
    const content = match[1];
    if (!content?.trim() || content.includes("\ufffc")) continue;
    if (textBeforeCursor[(match.index ?? 0) - 1] === "\\") continue;
    return {
      markName: rule.markName,
      content,
      fullLength: match[0].length,
    };
  }
  return null;
}

// Keep live formatting local to the text block and preserve marks inside the delimiters.
function formatInline(tr: Transaction, endOfParagraph?: number) {
  if (!tr.selection.empty) return null;
  const $from = endOfParagraph === undefined ? tr.selection.$from : tr.doc.resolve(endOfParagraph);
  const block = $from.parent;
  if (!block.isTextblock || block.type.spec.code || !$from.parentOffset) return null;
  if (endOfParagraph === undefined) {
    const last = block.textBetween($from.parentOffset - 1, $from.parentOffset);
    if (!/[*_~\x60]/.test(last)) return null;
  }
  const before = block.textBetween(0, $from.parentOffset, undefined, "\ufffc").trimEnd();
  const match = matchInlineMarkdown(before);
  if (!match) return null;
  const { marks } = tr.doc.type.schema;
  const combined = match.markName === "strongEmphasis";
  const type = combined ? marks.strong : marks[match.markName];
  if (!type || !block.type.allowsMarkType(type)) return null;
  const end = $from.start() + before.length;
  const start = end - match.fullLength;
  if (marks.inlineCode && tr.doc.rangeHasMark(start, end, marks.inlineCode)) return null;
  const size = (match.fullLength - match.content.length) / 2;
  const cursor = start + match.content.length;
  tr.delete(end - size, end).delete(start, start + size);
  tr.addMark(start, cursor, type.create());
  if (combined && marks.emphasis) tr.addMark(start, cursor, marks.emphasis.create());
  // ProseMirror maps the new paragraph selection through the delimiter deletions.
  if (endOfParagraph === undefined) tr.setSelection(TextSelection.create(tr.doc, cursor));
  tr.setStoredMarks([]);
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
  if (view.composing || from !== to || !/[*_~\x60)>]$/.test(text)) return false;
  const { state } = view;
  const $pos = state.doc.resolve(from);
  if (
    !$pos.parent.isTextblock ||
    $pos.parent.type.spec.code ||
    $pos.marks().some((m) => m.type.name === "inlineCode")
  )
    return false;
  const before = $pos.parent.textBetween(0, $pos.parentOffset, undefined, "\ufffc") + text;
  const inserted = state.tr.insertText(text, from, to);
  // The default bold rule otherwise consumes the first two closing stars.
  if (/(?:^|[^*])\*{3}[^*\n]+\*{1,2}$|(?:^|[^_])_{3}[^_\n]+_{1,2}$/.test(before)) {
    view.dispatch(inserted.setMeta("liveMarkdownFormat", true));
    return true;
  }
  const escaped = /\\([*_~\x60])([^\n\\]+?)\\\1$/.exec(before);
  if (escaped && !escaped[0].includes("\ufffc")) {
    const end = from + text.length;
    inserted.delete(end - 2, end - 1).delete(end - escaped[0].length, end - escaped[0].length + 1);
    view.dispatch(inserted.setMeta("escapedEnd", end - 2).setMeta("liveMarkdownFormat", true));
    return true;
  }
  if (/[)>]$/.test(before)) {
    const token =
      /(?:!?\[[^\[\]\n]*\]\([^()\n]+\)|<(u|span|mark|kbd|sub|sup|b|i|strong|em|del|s|center|div|p)\b[^<>]*>[^<>\n]+<\/\1>)$/i.exec(
        before,
      );
    if (!token || token[0].includes("\ufffc") || before[token.index - 1] === "\\") return false;
    const start = from + text.length - token[0].length;
    if (
      start < $pos.start() ||
      (state.schema.marks.inlineCode &&
        state.doc.rangeHasMark(start, from, state.schema.marks.inlineCode))
    )
      return false;
    // Parse in an inline context so a standalone image does not become a block.
    const parsed = parse("x " + token[0])?.firstChild;
    if (!parsed || parsed.type.name !== "paragraph") return false;
    const inline = parsed.content.cut(2);
    const tr = inserted.replaceWith(start, from + text.length, inline);
    tr.setSelection(TextSelection.create(tr.doc, start + inline.size)).setStoredMarks([]);
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  const tr = formatInline(inserted);
  if (!tr) return false;
  view.dispatch(tr.scrollIntoView());
  return true;
}

export const liveMarkdownInputPlugin = $prose(() => {
  let composing = false;
  return new Plugin<number | null>({
    state: {
      init: () => null,
      apply(tr, end) {
        if (tr.getMeta("escapedEnd")) return tr.getMeta("escapedEnd");
        if (end === null) return null;
        return tr.mapping.mapResult(end, -1).deleted ? null : tr.mapping.map(end, -1);
      },
    },
    props: {
      handleDOMEvents: {
        compositionstart() {
          composing = true;
          return false;
        },
        compositionend(view) {
          composing = false;
          queueMicrotask(() => {
            if (view.isDestroyed || composing) return;
            const tr = formatInline(view.state.tr);
            if (tr) view.dispatch(tr);
          });
          return false;
        },
      },
    },
    appendTransaction(transactions, oldState, state) {
      if (!transactions.some((tr) => tr.docChanged)) return null;
      if (transactions.some((tr) => tr.getMeta("liveMarkdownFormat") || tr.getMeta("paste")))
        return null;
      const { $from } = state.selection;
      // Enter (including native mobile splits) has already moved the cursor.
      // Only revisit the block that was just split, never unrelated paragraphs.
      const oldStart = oldState.selection.$from.start();
      if ($from.parent.isTextblock && !$from.parentOffset && $from.start() > oldStart) {
        const previous = TextSelection.findFrom(state.doc.resolve($from.before()), -1, true);
        if (previous?.$from.start() === oldStart) {
          if (previous.from === this.getState(state)) return null;
          return formatInline(state.tr, previous.from);
        }
      }
      return composing ? null : formatInline(state.tr);
    },
  });
});
