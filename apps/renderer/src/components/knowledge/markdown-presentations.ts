import { $prose } from "@milkdown/kit/utils";
import { Plugin } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { ReplaceStep, ReplaceAroundStep } from "@milkdown/kit/prose/transform";
import type { Node } from "@milkdown/kit/prose/model";
import { presentationTag } from "./note-html";

// Style paired HTML atoms without replacing their Markdown or making them executable.
function decorations(doc: Node) {
  const result: Decoration[] = [];
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return;
    if (block.type.spec.code) return false;
    const stack: { name: string; style: string; at: number }[] = [];
    block.forEach((node, offset) => {
      if (node.type.name !== "html") return;
      const at = pos + 1 + offset;
      // A centered block can also arrive as a single HTML atom.
      const whole = /^(<(center|div|p)\b[^<>]*>)([^<>]+)<\/\2>$/i.exec(node.attrs.value);
      if (whole && presentationTag(whole[1]!)?.style) {
        result.push(Decoration.node(at, at + 1, { class: "md-hidden-tag" }));
        result.push(
          Decoration.widget(
            at,
            () => {
              const span = document.createElement("span");
              span.style.display = "block";
              span.style.textAlign = "center";
              span.textContent = whole[3]!;
              return span;
            },
            { key: "center:" + whole[3] },
          ),
        );
        return;
      }
      const tag = presentationTag(node.attrs.value);
      if (!tag) return;
      if (!tag.close) {
        stack.push({ ...tag, at });
        return;
      }
      const top = stack.at(-1);
      if (!top || top.name !== tag.name) return;
      stack.pop();
      if (at <= top.at + 1) return;
      for (const marker of [top.at, at])
        result.push(Decoration.node(marker, marker + 1, { class: "md-hidden-tag" }));
      result.push(
        Decoration.inline(
          top.at + 1,
          at,
          top.style ? { style: top.style } : { nodeName: top.name },
        ),
      );
    });
    return false;
  });
  return DecorationSet.create(doc, result);
}

export const presentationPlugin = $prose(
  () =>
    new Plugin<DecorationSet>({
      state: {
        init: (_, state) => decorations(state.doc),
        apply(tr, current) {
          if (!tr.docChanged) return current;
          if (
            !current.find().length &&
            !tr.steps.some(
              (step) =>
                (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) &&
                hasHtml(step.slice.content),
            )
          )
            return current;
          return decorations(tr.doc);
        },
      },
      props: {
        decorations(state) {
          return this.getState(state);
        },
      },
    }),
);

function hasHtml(fragment: Pick<Node, "descendants">) {
  let found = false;
  fragment.descendants((node) => {
    if (node.type.name === "html") found = true;
    return !found;
  });
  return found;
}
