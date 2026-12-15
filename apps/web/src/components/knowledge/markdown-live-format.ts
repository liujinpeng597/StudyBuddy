import { $prose } from "@milkdown/kit/utils";
import { Plugin, TextSelection } from "@milkdown/kit/prose/state";

type InlineRule = {
  markName: "strong" | "emphasis" | "strike_through" | "inlineCode";
  pattern: RegExp;
  contentGroup: number;
};

const INLINE_RULES: InlineRule[] = [
  { markName: "strong", pattern: /(\*\*|__)([^*_\n]+?)\1$/, contentGroup: 2 },
  { markName: "strike_through", pattern: /~~([^~\n]+?)~~$/, contentGroup: 1 },
  { markName: "inlineCode", pattern: /`([^`\n]+?)`$/, contentGroup: 1 },
  { markName: "emphasis", pattern: /(?<!\*)\*([^*\n]+?)\*(?!\*)$/, contentGroup: 1 },
  { markName: "emphasis", pattern: /(?<![_\w])_([^_\n]+?)_(?![\w_])$/, contentGroup: 1 }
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
    const content = match[rule.contentGroup];
    if (!content) continue;
    return {
      markName: rule.markName,
      content,
      fullLength: match[0].length
    };
  }
  return null;
}

export const liveMarkdownInputPlugin = $prose(
  () =>
    new Plugin({
      appendTransaction(transactions, _oldState, newState) {
        if (!transactions.some((transaction) => transaction.docChanged)) return null;
        if (transactions.some((transaction) => transaction.getMeta("liveMarkdownFormat"))) {
          return null;
        }
        if (!newState.selection.empty) return null;

        const { $from } = newState.selection;
        if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null;

        const textBeforeCursor = $from.parent.textBetween(
          0,
          $from.parentOffset,
          undefined,
          "\ufffc"
        );
        const match = matchInlineMarkdown(textBeforeCursor);
        if (!match) return null;

        const markType = newState.schema.marks[match.markName];
        if (!markType) return null;

        const from = $from.start() + $from.parentOffset - match.fullLength;
        const tr = newState.tr.replaceWith(
          from,
          from + match.fullLength,
          newState.schema.text(match.content, [markType.create()])
        );
        tr.setSelection(TextSelection.create(tr.doc, from + match.content.length));
        tr.setMeta("liveMarkdownFormat", true);
        return tr;
      }
    })
);
