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

test("keeps explicit references within a file and skips fenced examples", () => {
  const result = buildVaultGraphStructure([{id:"a",title:"A",relative_path:"A.md",changed:false,
    content:"# A\n## X\n[[#Y]] [同一处](#Y) [[B#Z]]\n~~~~\n## Z\n[[#W]]\n~~~~\n## Y\n## Y\n## W"}]);
  expect(result.nodes.map(n=>n.title)).toEqual(["A","X","Y","Y","W"]);
  expect(result.nodes[3]?.occurrence).toBe(1);
  expect(result.edges.filter(e=>e.type==="reference")).toMatchObject([
    {source:"a::section:0", target:"a::section:1"}
  ]);
});
