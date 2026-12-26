import { $nodeSchema, $prose } from "@milkdown/kit/utils";
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@milkdown/kit/prose/state";

import type { Mark, Node, NodeType, Schema } from "@milkdown/kit/prose/model";
import { type EditorView } from "@milkdown/kit/prose/view";

import { changedRanges } from "./markdown-changes";
import { ESCAPE_CHAR_NODE, ESCAPE_MARKER_NODE } from "./markdown-escapes";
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
  for (let i = 0; i < children.length;) {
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
      if (has(i - 1)) continue;
      const left = i;
      let right = i;

      while (has(right + 1)) right++;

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
  const boundaries = Array.from(new Set([...opens.keys(), ...closes.keys()])).sort((a, b) => a - b);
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
  const allAtoms = (syntaxKey.getState(state) ?? []).map((pos) => ({ pos }));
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
        if (atom.boundary !== want.boundary || !sameSyntaxSpec(atomSpec(atom.node), want.spec)) {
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
export function withoutSyntaxPositions(state: EditorState, pos: number) {
  return pos - (syntaxKey.getState(state) ?? []).filter(at => at < pos).length;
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
    return previous?.isText || previous?.type.name === ESCAPE_CHAR_NODE ? previous.marks : [];
  }
  if (opens > 0 && slot > closes) {
    const next = analysis.baseChildren[boundary];
    return next?.isText || next?.type.name === ESCAPE_CHAR_NODE ? next.marks : [];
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
    const start = event.key === "Home";
    const edge = state.doc.resolve(start ? 0 : state.doc.content.size);
    const selection = TextSelection.findFrom(edge, start ? 1 : -1, true);
    if (!selection) return false;
    target = selection.from;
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
  if (adjacent && (adjacent.type === escapeMarkerType || adjacent.type === escapeCharType)) {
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
  const index = children.findIndex(
    (child) =>
      child.node.type === atomType && (forward ? child.from === $pos.pos : child.to === $pos.pos),
  );
  if (index < 0) return false;
  // Step past the whole adjacent marker run in the direction of deletion to
  // find the nearest editable text character.
  let target = index + (forward ? 1 : -1);
  while (children[target]?.node.type === atomType) target += forward ? 1 : -1;
  const child = children[target];
  if (!child) return true;
  if (child.node.type === escapeMarkerType || child.node.type === escapeCharType) {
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

const syntaxKey = new PluginKey<number[]>("markdown-delimiters");
function syntaxPositions(doc: Node, from: number, to: number, positions: Set<number>) {
  if (from >= to) return;
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === SYNTAX_NODE) positions.add(pos);
  });
}
const syntaxState = {
  init(_: unknown, state: EditorState) {
    const positions = new Set<number>();
    syntaxPositions(state.doc, 0, state.doc.content.size, positions);
    return [...positions];
  },
  apply(tr: Transaction, old: number[]) {
    if (!tr.docChanged) return old;
    const positions = new Set<number>();
    for (const pos of old) {
      const mapped = tr.mapping.mapResult(pos);
      if (!mapped.deleted && tr.doc.nodeAt(mapped.pos)?.type.name === SYNTAX_NODE)
        positions.add(mapped.pos);
    }
    changedRanges(tr, (from, to) => syntaxPositions(tr.doc, from, to, positions));
    return [...positions].sort((a, b) => a - b);
  },
};
export function createSyntaxPlugin() {
  let composing = false;
  return new Plugin<number[]>({
    key: syntaxKey,
    state: syntaxState,
    props: {
      handleKeyDown: (view, event) =>
        handleSyntaxNavigation(view, event) || handleSyntaxKey(view, event),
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
            if (!$from.sameParent($to) || !$from.parent.isTextblock || $from.parent.type.spec.code)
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
      const collapsedFromRange = !oldState.selection.empty && state.selection.empty && docChanged;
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
}
export const markdownSyntaxPlugin = $prose(createSyntaxPlugin);
