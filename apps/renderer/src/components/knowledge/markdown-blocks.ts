import { closeHistory } from "@milkdown/kit/prose/history";
import { sinkListItem } from "@milkdown/kit/prose/schema-list";
import { liftTarget, canSplit } from "@milkdown/kit/prose/transform";
import type { Node } from "@milkdown/kit/prose/model";
import { TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { markdownBlockText } from "./markdown-live-format";

type Parse = (source: string) => Node | null | undefined;

// Shift+Enter and a continuation paragraph can both put the cursor below
// a bullet while still inside the same list item.
function unindentContinuation(view: EditorView) {
  const { state } = view;
  const { $from } = state.selection;
  if ($from.depth < 3 || $from.node(-1).type.name !== "list_item") return false;
  const tr = closeHistory(state.tr);
  let splitAt = -1;
  $from.parent.forEach((child, offset) => {
    if (offset < $from.parentOffset && child.type.name === "hardbreak") splitAt = $from.start() + offset;
  });
  if (splitAt >= 0) {
    tr.delete(splitAt, splitAt + 1);
    if (!canSplit(tr.doc, splitAt)) return true;
    tr.split(splitAt);
    tr.setSelection(TextSelection.create(tr.doc, $from.pos + 1));
  } else if ($from.index(-1) === 0) {
    return false; // A normal list item still uses Milkdown's list commands.
  }
  const range = tr.selection.$from.blockRange();
  const depth = range && liftTarget(range);
  if (range && depth != null) view.dispatch(tr.lift(range, depth).scrollIntoView());
  return true;
}

export function markdownKey(view: EditorView, event: KeyboardEvent, parse: Parse) {
  if (
    (event.key !== "Enter" && event.key !== "Tab") ||
    view.composing ||
    event.isComposing ||
    (event.shiftKey && event.key !== "Tab") ||
    event.ctrlKey ||
    event.altKey ||
    event.metaKey
  )
    return false;
  const { state } = view;
  const { $from, empty } = state.selection;
  const block = $from.parent;
  if (event.key === "Tab" && event.shiftKey) {
    // Leave the list/table keymaps available but never tab out of the document.
    event.preventDefault();
    return empty && block.type.name === "paragraph" && unindentContinuation(view);
  }
  if (!empty || block.type.spec.code || !block.isTextblock) return false;
  if (event.key === "Tab") {
    const marker = markdownBlockText(block, 0, $from.parentOffset, "");
    if (
      block.type.name === "paragraph" &&
      (/^\s*[-+*]$/.test(marker) || /^\s*\d+\.$/.test(marker))
    ) {
      if ($from.depth >= 3 && $from.node(-1).type.name === "list_item" && $from.index(-1) === 0) {
        const tr = closeHistory(state.tr).delete($from.start(), $from.pos);
        sinkListItem($from.node(-1).type)(state.apply(tr), nested => {
          for (const step of nested.steps) tr.step(step);
        });
        view.dispatch(tr.scrollIntoView());
        return true;
      }
      // Use the same input rule (including marker and joining) as Space.
      return !!view.someProp("handleTextInput", handle =>
        handle(view, $from.pos, $from.pos, " ", () => state.tr.insertText(" ")));
    }
    if (
      $from.depth !== 1 ||
      block.type.name !== "paragraph" ||
      block.content.size ||
      !state.schema.nodes.code_block
    )
      return false;
    view.dispatch(
      state.tr.setBlockType($from.pos, $from.pos, state.schema.nodes.code_block).scrollIntoView(),
    );
    return true;
  }
  const line = markdownBlockText(block, 0, $from.parentOffset);
  const breakMarker = /( {2,}|\\)$/.exec(line)?.[1];
  if (
    breakMarker &&
    line.length > breakMarker.length &&
    !/(?:^|[^\\])(?:\\\\)+$/.test(line) &&
    state.schema.nodes.hardbreak &&
    block.canReplaceWith($from.index(), $from.index(), state.schema.nodes.hardbreak)
  ) {
    const tr = state.tr.replaceWith(
      $from.pos - breakMarker.length,
      $from.pos,
      state.schema.nodes.hardbreak.create(),
    );
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  if (
    block.type.name !== "paragraph" ||
    $from.parentOffset !== block.content.size ||
    $from.depth !== 1
  )
    return false;
  const start = $from.before(),
    end = $from.after();
  const previous = state.doc.resolve(start).nodeBefore;
  const fence = /^ {0,3}(?:\x60{3,}|~{3,})\s*([\w.+#-]*)\s*$/.exec(line);
  if (fence && state.schema.nodes.code_block) {
    const tr = state.tr.replaceWith(
      start,
      end,
      state.schema.nodes.code_block.create({ language: fence[1] }),
    );
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start + 1)).scrollIntoView());
    return true;
  }
  let source = line,
    from = start;
  const separator = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/.test(line);
  if (separator && previous?.type.name === "paragraph" && previous.textContent.includes("|")) {
    const columns = line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|").length;
    source = previous.textContent + "\n" + line + "\n|" + " |".repeat(columns);
    from -= previous.nodeSize;
  } else if (!/^(?: {4}|\t|#{1,6}\s|>\s*|[-*+]\s|\d+\.\s|(?:\*{3,}|_{3,}|-{3,})\s*$)/.test(line))
    return false;
  // Never reparse rich text from textContent: embedded marks would be lost.
  if (
    block.childCount !== 1 ||
    !block.firstChild?.isText ||
    block.firstChild.marks.length ||
    (from !== start &&
      (previous?.childCount !== 1 ||
        !previous.firstChild?.isText ||
        previous.firstChild.marks.length))
  )
    return false;
  const parsed = parse(source)?.firstChild;
  if (
    !parsed ||
    parsed.type.name === "paragraph" ||
    (from !== start && parsed.type.name !== "table")
  )
    return false;
  if (parsed.type.name === "table") {
    const tr = state.tr.replaceWith(from, end, parsed);
    const body = from + 1 + parsed.firstChild!.nodeSize;
    tr.setSelection(TextSelection.near(tr.doc.resolve(body), 1));
    view.dispatch(tr.scrollIntoView());
  } else {
    const tr = state.tr.replaceWith(start, end, [parsed, block.type.create()]);
    view.dispatch(
      tr.setSelection(TextSelection.create(tr.doc, start + parsed.nodeSize + 1)).scrollIntoView(),
    );
  }
  return true;
}

export function markdownPaste(view: EditorView, event: ClipboardEvent, parse: Parse) {
  const data = event.clipboardData;
  if (!data || data.files.length || data.getData("text/html")) return false;
  const text = data.getData("text/plain");
  const { $from, empty } = view.state.selection;
  if (
    !empty ||
    $from.depth !== 1 ||
    $from.parent.type.name !== "paragraph" ||
    $from.parent.content.size ||
    (!text.includes("\n") && !/^(?:#{1,6} |[-*>+] |\d+\. |---$)|\*[^*]+\*|~~.+~~|\x60.+\x60|\]\(/.test(text))
  )
    return false;
  const doc = parse(text);
  if (!doc?.childCount) return false;
  const from = $from.before();
  const tr = view.state.tr.replaceWith(from, $from.after(), doc.content);
  tr.setSelection(TextSelection.near(tr.doc.resolve(from + doc.content.size), -1));
  view.dispatch(tr.setMeta("paste", true).setMeta("uiEvent", "paste").scrollIntoView());
  return true;
}
