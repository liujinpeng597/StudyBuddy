import { expect, test } from "vitest";
import {
  separate,
  type Position,
  type Positions,
} from "./graph-motion";
import { layoutFiles } from "./file-layout";

test("video meeting references stay uncrossed and evenly spaced on initial placement", () => {
  const titles = [
    "视频会议项目",
    "视频会议",
    "基本功能",
    "客户端五层架构",
    "服务器架构",
    "虚拟机网络",
    "MD5 摘要",
    "Reactor模型",
    "epoll模型与阻塞socket",
    "EPOLLONESHOT事件",
    "MD5消息摘要算法",
    "客户端五层架构概述",
    "同步异步与阻塞非阻塞",
  ];
  const nodes = titles.map((title, i) => ({
    title,
    id: String(i),
    kind: i ? ("section" as const) : ("note" as const),
    noteId: "0",
    module: "项目",
    summary: title,
  }));
  const edges = nodes.slice(1).map(({ id }) => ({
    source: Number(id) >= 2 && Number(id) <= 6 ? "1" : "0",
    target: id,
    type: "section",
    origin: "structure",
  }));
  for (const [a, b] of [
    [4, 8],
    [7, 8],
    [7, 9],
    [8, 12],
    [10, 12],
    [11, 12],
  ]) {
    edges.push({ source: String(a), target: String(b), type: "reference", origin: "structure" });
  }

  const sizes = nodes.map((n) => ({ id: n.id, width: Math.min(10, n.title.length) * 10 }));
  const start = separate(layoutFiles(nodes, edges), sizes, undefined, 24, 1, 1, 12);
  function check(p: Positions) {
    const points = Object.values(p);
    const side = (a: Position, b: Position, c: Position) =>
      (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    for (const e of edges)
      for (const f of edges) {
        const a = p[e.source]!,
          b = p[e.target]!,
          c = p[f.source]!,
          d = p[f.target]!;
        expect(side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0).toBe(false);
      }
    const nearest = points.map((a) =>
      Math.min(...points.filter((b) => a !== b).map((b) => Math.hypot(a.x - b.x, a.y - b.y))),
    );
    expect(Math.min(...nearest)).toBeGreaterThan(115);
    expect(Math.max(...nearest) / Math.min(...nearest)).toBeLessThan(1.55);
  }
  check(start);
});
