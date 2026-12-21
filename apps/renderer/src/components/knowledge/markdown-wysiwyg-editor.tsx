"use client";

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { editorViewCtx, editorViewOptionsCtx, parserCtx } from "@milkdown/kit/core";
import { Crepe, CrepeFeature } from "@milkdown/crepe";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { presentationPlugin } from "./markdown-presentations";
import { markdownKey, markdownPaste } from "./markdown-blocks";
import { handleInlineInput, liveMarkdownInputPlugin } from "./markdown-live-format";

export function MarkdownWysiwygEditor({
  active,
  source,
  flushRef,
  onReady,
  initialValue,
  onChange,
}: {
  active: boolean;
  source: string | null;
  flushRef: RefObject<(() => void) | null>;
  onReady: () => void;
  initialValue: string;
  onChange: (markdown: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const instance = useRef<Crepe | null>(null);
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
    let disposed = false;
    let flush: (() => void) | null = null;
    const crepe = new Crepe({
      root,
      defaultValue: initialValue,
      preserveSource: true,
      featureConfigs: { [CrepeFeature.CodeMirror]: { theme: [] } },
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
      })
      .use(liveMarkdownInputPlugin)
      .use(presentationPlugin);
    crepe.on((listener) => {
      flush = () => listener.flush();
      listener.markdownUpdated((_ctx, markdown, previous) => {
        const normalized = restoreWikiLinks(markdown);
        if (normalized !== previous) onChangeRef.current(normalized);
      });
    });
    void crepe.create().then(() => {
      if (disposed) {
        void crepe.destroy();
      } else {
        instance.current = crepe;
        flushRef.current = flush;
        onReady();
      }
    });
    return () => {
      disposed = true;
      root.replaceChildren();
      if (instance.current === crepe) {
        flushRef.current?.();
        flushRef.current = null;
        instance.current = null;
        void crepe.destroy();
      }
    };
  }, [initialValue, flushRef, onReady]);

  return <div className="markdown-wysiwyg-root" ref={rootRef} />;
}

function restoreWikiLinks(markdown: string) {
  return markdown.replace(
    /\\(\[)\\(\[)([^\n]+?)(\\?\])(\\?\])/g,
    (_match, _openOne, _openTwo, body: string) => `[[${body}]]`,
  );
}
