"use client";

import { useEffect, useRef } from "react";
import { Crepe, CrepeFeature } from "@milkdown/crepe";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { liveMarkdownInputPlugin } from "./markdown-live-format";

export function MarkdownWysiwygEditor({
  initialValue,
  onChange
}: {
  initialValue: string;
  onChange: (markdown: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let disposed = false;
    let activeEditor: Crepe | null = null;
    const crepe = new Crepe({
      root,
      defaultValue: initialValue,
      preserveSource: true,
      features: {
        [CrepeFeature.AI]: false,
        [CrepeFeature.TopBar]: false
      },
      featureConfigs: {
        [CrepeFeature.Placeholder]: {
          text: "开始记录今天的知识… 输入 #、**文字**、- 列表、> 引用等 Markdown 语法",
          mode: "block"
        }
      }
    });
    crepe.editor.use(liveMarkdownInputPlugin);
    crepe.on((listener) => {
      listener.markdownUpdated((_ctx, markdown, previous) => {
        const normalized = restoreWikiLinks(markdown);
        if (normalized !== previous) onChangeRef.current(normalized);
      });
    });
    void crepe.create().then(() => {
      if (disposed) {
        void crepe.destroy();
      } else {
        activeEditor = crepe;
      }
    });
    return () => {
      disposed = true;
      root.replaceChildren();
      if (activeEditor) void activeEditor.destroy();
    };
  }, [initialValue]);

  return <div className="markdown-wysiwyg-root" ref={rootRef} />;
}

function restoreWikiLinks(markdown: string) {
  return markdown.replace(
    /\\(\[)\\(\[)([^\n]+?)(\\?\])(\\?\])/g,
    (_match, _openOne, _openTwo, body: string) => `[[${body}]]`
  );
}
