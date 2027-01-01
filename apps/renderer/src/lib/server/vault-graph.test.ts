import { generatedGraphSchema } from "./ai-graph";
import { describe, expect, test } from "vitest";
import { buildVaultGraphStructure } from "./vault-graph";

describe("buildVaultGraphStructure", () => {
  test("keeps each file as a separate cluster with an internal heading network", async () => {
    const graph = await buildVaultGraphStructure([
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

test("keeps explicit references within a file and skips fenced examples", async () => {
  const result = await buildVaultGraphStructure([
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

test("prioritizes explicit links and limits automatic relations to the exact folder", async () => {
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
  const { edges } = await buildVaultGraphStructure(notes);
  expect(edges.filter((e) => e.type === "wikilink")).toMatchObject([{ source: "0", target: "1" }]);
  expect(edges.some((e) => e.target === "6" || e.source === "6")).toBe(false);
  const auto = edges.filter((e) => e.type === "related");
  expect(auto.length).toBeGreaterThan(0);
  expect(auto[0]?.evidence).toContain("共同关键词");
  for (const { id } of notes)
    expect(auto.filter((e) => e.source === id || e.target === id).length).toBeLessThanOrEqual(2);
  expect(new Set(edges.map((e) => [e.source, e.target].sort().join("|"))).size).toBe(edges.length);
});

test("links related sibling sections without adding a second parent or parsing fenced links", async () => {
  const { edges } = await buildVaultGraphStructure([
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

test("omits a linked vault name from previews without merging folders", async () => {
  const base = {content:"## 第一章",changed:false,title:"基本功能"};
  const data = await buildVaultGraphStructure([
    {...base,id:"a",relative_path:"27秋招 (2)/基本功能.md"},
    {...base,id:"b",relative_path:"27秋招 (2)/网络/基本功能.md"}
  ], ["27秋招 (2)"]);
  expect(data.nodes.map(n=>n.module)).toEqual(["","","网络","网络"]);
  expect(data.nodes[2]?.folderPath).toBe("27秋招 (2)/网络");
});

test("AI relationships cannot escape the source file or duplicate its headings", async () => {
  const note = {id:"a", title:"内存", relative_path:"内存.md", content:"## 指针\n### 地址", changed:false};
  const concepts = [{title:"指针",summary:"变量",position:{x:20,y:30}},{title:"地址",summary:"位置"}];
  const graph = await buildVaultGraphStructure([{...note,ai_graph:{concepts,relations:[
    {from:"指针",to:"地址",reason:"指针存储地址"}
  ]}}]);
  expect(graph.nodes).toHaveLength(3);
  expect(graph.edges).toHaveLength(2);
  expect(graph.nodes[1]?.hint).toEqual({x:20,y:30});
  expect(graph.edges[1]?.evidence).toBe("指针存储地址");
  const invalid = await buildVaultGraphStructure([{...note,ai_graph:{concepts,relations:[
    {from:"指针",to:"other::section:0",reason:"无效内容"}
  ]}}]);
  expect(invalid.nodes[0]?.built).toBe(false);
});

test("AI layout uses bounded coordinates and thins dense cached results without touching headings",async () =>{
  const concepts = ["A","B","C","D","E"].map((title,i)=>({title,summary:title,position:{x:i*70,y:130}}));
  const relations = concepts.flatMap(({title:from},i)=>concepts.slice(i+1).map(({title:to})=>({from,to,reason:"相关"})));
  expect(generatedGraphSchema.safeParse({concepts,relations}).success).toBe(false);
  expect(generatedGraphSchema.safeParse({concepts:concepts.slice(0,2),relations:relations.slice(0,1)}).success).toBe(true);
  expect(generatedGraphSchema.safeParse({concepts:[{title:"X",summary:"X",position:{x:99999,y:0}}],relations:[]}).success).toBe(false);
  const graph = await buildVaultGraphStructure([{id:"x",title:"星图",relative_path:"星图.md",content:"正文",changed:false,ai_graph:{concepts,relations}}]);
  expect(graph.nodes.filter(n=>n.ai)).toHaveLength(4);
  expect(graph.nodes[1]!.hint).toEqual({x:0,y:130});
  expect(graph.edges).toHaveLength(4);
  expect(graph.edges.filter(e=>e.source==="x")).toHaveLength(1);
});
