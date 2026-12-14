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
        changed: true
      }
    ]);

    expect(graph.nodes.map((node) => node.clusterId)).toEqual([
      "note-1",
      "note-1",
      "note-1",
      "note-1"
    ]);
    expect(graph.nodes.filter((node) => node.kind === "section")).toHaveLength(3);
    expect(graph.edges).toHaveLength(3);
    expect(graph.edges.some((edge) => edge.source === "note-1::section:0")).toBe(true);
  });
});
