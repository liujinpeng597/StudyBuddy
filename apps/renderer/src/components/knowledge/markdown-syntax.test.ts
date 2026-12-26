import { Schema } from "@milkdown/kit/prose/model";
import { EditorState, TextSelection } from "@milkdown/kit/prose/state";
import { expect, test, vi } from "vitest";
import { createSyntaxPlugin, withoutSyntaxPositions } from "./markdown-syntax";

test("moving across a long document updates only active delimiters", () => {
  const schema = new Schema({
    nodes: {
      doc: { content: "paragraph+" },
      paragraph: { content: "inline*" },
      text: { group: "inline" },
      md_syntax: {
        inline: true,
        group: "inline",
        atom: true,
        attrs: { token: {}, side: {}, mark: {}, marker: {} },
      },
    },
    marks: { strong: { attrs: { marker: { default: "*" } } } },
  });
  const paragraph = schema.node("paragraph", null, [
    schema.text("野指针", [schema.mark("strong")]),
  ]);
  const doc = schema.node("doc", null, Array(5000).fill(paragraph));
  let state = EditorState.create({ doc, plugins: [createSyntaxPlugin()] });
  const visit = vi.spyOn(Object.getPrototypeOf(doc), "descendants");
  try {
    for (const row of [0, 4999, 2500, 12, 0]) {
      const pos = state.doc.resolve(0).posAtIndex(row) + 2;
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
      expect(state.doc.content.size).toBe(doc.content.size + 4);
      expect(withoutSyntaxPositions(state, state.selection.from)).toBe(
        row * paragraph.nodeSize + 2,
      );
    }
    expect(visit).not.toHaveBeenCalled();
  } finally {
    visit.mockRestore();
  }
});
