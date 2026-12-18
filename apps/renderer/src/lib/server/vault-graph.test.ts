import { describe, expect, test } from "vitest";
import { buildVaultGraphStructure } from "./vault-graph";

describe("buildVaultGraphStructure", () => {
  test("keeps each file as a separate cluster with an internal heading network", () => {
    const graph = buildVaultGraphStructure([
      {
        id: "note-1",
        title: "C++ 内存管理",
        relative_path: "C++/C++ 内存管理.md",
        content:
          "# C++ 内存管理\n## 智能指针\n管理对象生命周期。\n### RAII\n资源获取即初始化。\n## 内存布局\n栈和堆。",
        changed: true,
      },
    ]);

    expect(graph.nodes.map((node) => node.clusterId)).toEqual([
      "note-1",
      "note-1",
      "note-1",
      "note-1",
    ]);
    expect(graph.nodes.filter((node) => node.kind === "section")).toHaveLength(3);
    expect(graph.edges).toHaveLength(3);
    expect(graph.edges.some((edge) => edge.source === "note-1::section:0")).toBe(true);
  });
});

test("keeps explicit references within a file and skips fenced examples", () => {
  const result = buildVaultGraphStructure([
    {
      id: "a",
      title: "A",
      relative_path: "A.md",
      changed: false,
      content: "# A\n## X\n[[#Y]] [同一处](#Y) [[B#Z]]\n~~~~\n## Z\n[[#W]]\n~~~~\n## Y\n## Y\n## W",
    },
  ]);
  expect(result.nodes.map((n) => n.title)).toEqual(["A", "X", "Y", "Y", "W"]);
  expect(result.nodes[3]?.occurrence).toBe(1);
  expect(result.edges.filter((e) => e.type === "reference")).toMatchObject([
    { source: "a::section:0", target: "a::section:1" },
  ]);
});

test("prioritizes explicit links and limits automatic relations to the exact folder", () => {
  const notes = [
    "智能指针",
    "共享指针",
    "独占指针",
    "弱引用",
    "生命周期",
    "析构函数",
    "跨目录",
  ].map((title, i) => ({
    title,
    id: String(i),
    changed: false,
    relative_path: (i === 6 ? "其他/C++/" : "C++/") + title + ".md",
    content:
      "资源释放 作用域 所有权 shared_ptr unique_ptr" +
      (i === 0 ? " [[共享指针|链接]] [[跨目录]]" : ""),
  }));
  const { edges } = buildVaultGraphStructure(notes);
  expect(edges.filter((e) => e.type === "wikilink")).toMatchObject([{ source: "0", target: "1" }]);
  expect(edges.some((e) => e.target === "6" || e.source === "6")).toBe(false);
  const auto = edges.filter((e) => e.type === "related");
  expect(auto.length).toBeGreaterThan(0);
  expect(auto[0]?.evidence).toContain("共同关键词");
  for (const { id } of notes)
    expect(auto.filter((e) => e.source === id || e.target === id).length).toBeLessThanOrEqual(2);
  expect(new Set(edges.map((e) => [e.source, e.target].sort().join("|"))).size).toBe(edges.length);
});

test("links related sibling sections without adding a second parent or parsing fenced links", () => {
  const { edges } = buildVaultGraphStructure([
    {
      id: "a",
      title: "A",
      relative_path: "A.md",
      changed: false,
      content:
        "## 独占指针\nRAII 释放资源 unique_ptr\n## 资源回收\nunique_ptr 释放资源 RAII\n~~~\n[[B]]\n~~~",
    },
    { id: "b", title: "B", relative_path: "B.md", changed: false, content: "网络协议" },
  ]);
  expect(edges.filter((e) => e.type === "section")).toHaveLength(2);
  expect(edges.filter((e) => e.origin === "knowledge")).toMatchObject([
    { source: "a::section:0", target: "a::section:1", type: "related" },
  ]);
});
