"use client";
import {
  markdownEscapeCharSchema,
  markdownEscapeMarkerSchema,
  markdownEscapePlugin,
  markdownEscapeRemark,
} from "./markdown-escapes";

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import {
  editorViewCtx,
  editorViewOptionsCtx,
  parserCtx,
  remarkStringifyOptionsCtx,
} from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { inlineNodesCursorPlugin } from "@milkdown/kit/preset/commonmark";
import { Crepe, CrepeFeature } from "@milkdown/crepe";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { presentationPlugin } from "./markdown-presentations";
import { markdownKey, markdownPaste } from "./markdown-blocks";
import { handleInlineInput, liveMarkdownInputPlugin } from "./markdown-live-format";
import {
  markdownSyntaxPlugin,
  markdownSyntaxSchema,
  withoutSyntaxPositions,
} from "./markdown-syntax";

export function MarkdownWysiwygEditor({
  version,
  active,
  source,
  flushRef,
  onReady,
  initialValue,
  onChange,
}: {
  version: number;
  active: boolean;
  source: string | null;
  flushRef: RefObject<(() => void) | null>;
  onReady: () => void;
  initialValue: string;
  onChange: (markdown: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const instance = useRef<Crepe | null>(null);
  const resume = useRef<{ top: number; anchor: number; head: number } | null>(null);
  const pendingSource = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (source !== null) pendingSource.current = source;
    else if (active && instance.current && pendingSource.current !== null) {
      const markdown = pendingSource.current;
      pendingSource.current = null;
      if (markdown !== restoreWikiLinks(instance.current.getMarkdown())) {
        instance.current.setMarkdown(markdown, { origin: "source" });
        flushRef.current?.();
      }
    }
    if (active) instance.current?.editor.action((ctx) => ctx.get(editorViewCtx).focus());
  }, [active, source, flushRef]);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const pane = root.closest<HTMLElement>(".document-pane-scroll");
    let disposed = false;
    let flush: (() => void) | null = null;
    const crepe = new Crepe({
      root,
      defaultValue: initialValue,
      preserveSource: true,
      featureConfigs: {
        [CrepeFeature.CodeMirror]: { theme: [] },
        [CrepeFeature.Cursor]: { virtual: false },
      },
      features: {
        [CrepeFeature.AI]: false,
        [CrepeFeature.TopBar]: false,
        [CrepeFeature.Placeholder]: false,
      },
    });
    crepe.editor
      .config((ctx) => {
        ctx.update(editorViewOptionsCtx, (options) => ({
          ...options,
          handleTextInput: (view, from, to, text) =>
            handleInlineInput(view, from, to, text, ctx.get(parserCtx)),
          handleKeyDown: (view, event) => markdownKey(view, event, ctx.get(parserCtx)),
          handlePaste: (view, event) => markdownPaste(view, event, ctx.get(parserCtx)),
        }));
        ctx.update(remarkStringifyOptionsCtx, (options) => ({
          ...options,
          handlers: {
            ...options.handlers,
            mdEscapeMarker: () => "\\",
            mdEscape: (node: { value?: string }) => node.value ?? "",
          },
        }));
      })
      .use(markdownSyntaxSchema)
      .use(markdownEscapeMarkerSchema)
      .use(markdownEscapeCharSchema)
      .use(markdownEscapeRemark)
      .use(markdownEscapePlugin)
      .use(liveMarkdownInputPlugin)
      .use(presentationPlugin)
      .use(markdownSyntaxPlugin);
    crepe.on((listener) => {
      flush = () => listener.flush();
      listener.markdownUpdated((_ctx, markdown, previous) => {
        const normalized = restoreWikiLinks(markdown);
        if (normalized !== previous) onChangeRef.current(normalized);
      });
    });
    // Live delimiter atoms are real inline nodes; the stock inline-node cursor
    // plugin would swallow typing between them and wrap them in widgets.
    void crepe.editor
      .remove(inlineNodesCursorPlugin)
      .then(() => crepe.create())
      .then(() => {
        if (disposed) {
          void crepe.destroy();
        } else {
          instance.current = crepe;
          flushRef.current = flush;
          const saved = resume.current;
          resume.current = null;
          if (saved && pane) {
            crepe.editor.action((ctx) => {
              const view = ctx.get(editorViewCtx);
              const { doc, tr } = view.state;
              const resolve = (pos: number) => doc.resolve(Math.min(pos, doc.content.size));
              view.dispatch(
                tr.setSelection(TextSelection.between(resolve(saved.anchor), resolve(saved.head))),
              );
              if (document.activeElement === document.body) view.focus();
            });
            pane.scrollTop = saved.top;
            root.style.minHeight = "";
          }
          onReady();
        }
      });
    return () => {
      disposed = true;
      // A real external change can replace a clean document while the caret is inside it.
      if (
        root.isConnected &&
        pane &&
        instance.current === crepe &&
        root.contains(document.activeElement)
      ) {
        const saved = crepe.editor.action((ctx) => {
          const state = ctx.get(editorViewCtx).state;
          return {
            anchor: withoutSyntaxPositions(state, state.selection.anchor),
            head: withoutSyntaxPositions(state, state.selection.head),
          };
        });
        resume.current = { top: pane.scrollTop, ...saved };
        root.style.minHeight = root.offsetHeight + "px";
      }
      root.replaceChildren();
      if (instance.current === crepe) {
        flushRef.current?.();
        flushRef.current = null;
        instance.current = null;
        void crepe.destroy();
      }
    };
  }, [initialValue, version, flushRef, onReady]);

  return <div className="markdown-wysiwyg-root" ref={rootRef} />;
}

function restoreWikiLinks(markdown: string) {
  return markdown.replace(
    /\\(\[)\\(\[)([^\n]+?)(\\?\])(\\?\])/g,
    (_match, _openOne, _openTwo, body: string) => `[[${body}]]`,
  );
}
