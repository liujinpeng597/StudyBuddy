import type { KeyboardEvent } from "react";

export function sourceKey(event: KeyboardEvent<HTMLTextAreaElement>, update: (text: string) => void) {
  if (event.nativeEvent.isComposing || event.altKey) return;
  const field = event.currentTarget;
  const { value, selectionStart: start, selectionEnd: end } = field;
  const selected = value.slice(start, end);
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const line = value.slice(lineStart, start);

  function replace(from: number, to: number, text: string, a = text.length, b = a) {
    event.preventDefault();
    field.setSelectionRange(from, to);
    // Chromium keeps edits in the same native undo history as typing.
    if (!document.execCommand(text ? "insertText" : "delete", false, text))
      field.setRangeText(text, from, to, "end");
    field.setSelectionRange(from + a, from + b);
    update(field.value);
  }
  if (event.ctrlKey || event.metaKey) {
    const key = event.key.toLowerCase();
    const marker = key === "b" ? "**" : key === "i" ? "*" : key === "e" ? "\x60" : "";
    if (marker && !event.shiftKey) {
      if (marker === "\x60") {
        if (value.slice(0, start).endsWith(marker) && value.slice(end).startsWith(marker))
          replace(start - marker.length, end + marker.length, selected, 0, selected.length);
        else replace(start, end, marker + selected + marker, marker.length, marker.length + selected.length);
      } else {
        // Count the complete delimiter run around the selection. A bold
        // selection (`**text**`) is not italic formatting, so Ctrl+I must add
        // italic (`***text***`) instead of eating one `*` from each side.
        const char = marker[0]!;
        let before = 0;
        for (let i = start - 1; i >= 0 && value[i] === char; i--) before++;
        let after = 0;
        for (let i = end; i < value.length && value[i] === char; i++) after++;
        const hasMark =
          before === after &&
          before >= marker.length &&
          (marker === "**" ? before >= 2 : before % 2 === 1);
        if (hasMark)
          replace(start - marker.length, end + marker.length, selected, 0, selected.length);
        else
          replace(
            start,
            end,
            marker + selected + marker,
            marker.length,
            marker.length + selected.length,
          );
      }
    }
    return;
  }
  if (event.key === "Tab") {
    if (!selected && !event.shiftKey) return replace(start, end, "  ");
    const text = value.slice(lineStart, end);
    const result = event.shiftKey ? text.replace(/^(?: {1,2}|\t)/gm, "") : text.replace(/^(?!$)/gm, "  ");
    event.preventDefault();
    if (text !== result) replace(lineStart, end, result, selected ? 0 : result.length, result.length);
  }
  if (event.key !== "Enter" || event.shiftKey || selected) return;
  const indent = /^\s*/.exec(line)![0];
  const item = /^(\s*(?:>\s*)*)([-+*]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/.exec(line);
  if (!item && !indent && !line.startsWith(">")) return;
  let fence = "";
  for (const m of value.slice(0, lineStart).matchAll(/^ {0,3}(\x60{3,}|~{3,})(.*)$/gm)) {
    if (!fence) fence = m[1]!;
    else if (m[1]!.startsWith(fence) && !m[2]!.trim()) fence = "";
  }
  if (!fence && item) {
    if (!item[4] && (!value[end] || value[end] === "\n")) return replace(lineStart, end, item[1]!.trim() ? item[1]! : "");
    const marker = item[2]!.replace(/^\d+/, n => String(Number(n) + 1));
    return replace(start, end, "\n" + item[1] + marker + (item[3] ? " [ ] " : " "));
  }
  const quote = !fence && /^(\s*(?:>\s*)+)/.exec(line)?.[1];
  if (quote === line && (!value[end] || value[end] === "\n")) return replace(lineStart, end, line.replace(/>\s*$/, ""));
  if (quote || indent) replace(start, end, "\n" + (quote || indent));
}
