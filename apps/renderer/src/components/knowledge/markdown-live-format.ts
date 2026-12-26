import { isHistoryTransaction } from "@milkdown/kit/prose/history";
import { $prose } from "@milkdown/kit/utils";
import { Plugin, TextSelection, type Transaction } from "@milkdown/kit/prose/state";

import type { Node } from "@milkdown/kit/prose/model";
import { type EditorView } from "@milkdown/kit/prose/view";

import {
  ESCAPABLE_CHAR,
  ESCAPE_CHAR_NODE,
  ESCAPE_MARKER_NODE,
  markdownBlockText,
} from "./markdown-escapes";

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
    for (let i = (match.index ?? 0) - 1; i >= 0 && textBeforeCursor[i] === "\\"; i--) backslashes++;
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
function formatInline(tr: Transaction, endOfParagraph?: number, edited?: EditedRange) {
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
    if (previous?.isText && (previous.text ?? "").endsWith("\\")) {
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
