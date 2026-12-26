"use client";

import { useConfirm } from "@/components/ui/action-dialog";

import { useEffect, useRef, useState } from "react";
import { Sparkles, Square } from "lucide-react";
import { useToast } from "@/components/ui/toast-provider";

type Note = { id: string; title: string; kind?: string; built?: boolean };

export function GraphBuilder({
  nodes,
  disabled,
  onBuilt,
}: {
  nodes: Note[];
  disabled: boolean;
  onBuilt: () => void;
}) {
  const ask = useConfirm();
  const { showToast } = useToast();
  const [progress, setProgress] = useState("");
  const running = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      running.current?.abort();
      running.current = null;
    },
    [],
  );
  const files = nodes.filter((node) => node.kind === "note");
  const rebuild = files.length === 1 && files[0]?.built;
  async function build() {
    if (running.current) {
      running.current.abort();
      return;
    }
    const queue = files.filter((file) => rebuild || !file.built);
    if (!queue.length) return showToast("当前范围的图谱已是最新，选择单篇笔记可重新构建", "info");
    const subject =
      queue.length === 1 ? "《" + queue[0]!.title + "》" : "当前范围内 " + queue.length + " 篇笔记";
    if (!(await ask({
      title: "用 AI 构建图谱？",
      message: "将" + subject + "的标题和正文发送给「笔记整理」模型，可能产生费用。",
      action: "开始构建",
      danger: false
    }))) return;
    const controller = new AbortController();
    running.current = controller;
    let completed = 0,
      skipped = 0;
    try {
      for (const [i, file] of queue.entries()) {
        if (controller.signal.aborted) break;
        setProgress(i + 1 + "/" + queue.length);
        const response = await fetch("/api/graph/build", {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ noteId: file.id, force: Boolean(rebuild) }),
        });
        const result = await response.json();
        if (!response.ok) {
          if (queue.length > 1 && [404, 409, 413].includes(response.status)) {
            skipped++;
            continue;
          }
          throw new Error(result.error || "构建失败");
        }
        if (result.skipped) skipped++;
        else completed++;
      }
      showToast("已构建 " + completed + " 篇" + (skipped ? "，跳过 " + skipped + " 篇" : ""));
    } catch (error) {
      if (!running.current) return;
      if (controller.signal.aborted) showToast("已停止，保留已完成的 " + completed + " 篇", "info");
      else showToast(error instanceof Error ? error.message : "图谱构建失败", "error");
    } finally {
      if (running.current === controller) {
        running.current = null;
        setProgress("");
        if (completed) onBuilt();
      }
    }
  }
  return (
    <button
      type="button"
      className="button compact"
      onClick={build}
      disabled={!progress && (disabled || !files.length)}
    >
      {progress ? <Square size={14} /> : <Sparkles size={15} />}
      {progress ? "停止构建 " + progress : rebuild ? "AI 重新构建" : "AI 构建图谱"}
    </button>
  );
}
