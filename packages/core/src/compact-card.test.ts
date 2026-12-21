import { expect, test } from "vitest";
import { compactCardResponse } from "./compact-card";

const title = "map 和 vector的区别？";
const sections = {
  purpose: "根据访问方式选择合适的容器。",
  definition: [
    "map 是有序关联容器，每个唯一的键对应一个值，元素按键的比较规则排列。",
    "vector 是顺序容器，通常用连续内存存储元素，可以通过位置下标直接访问。",
  ],
  implementation: "按键管理映射或按位置组织序列。",
  rationale: "按用户编号查找与按时间顺序遍历需要不同的访问方式。",
  useCases: ["用 map 存用户编号和姓名的映射。", "用 vector 顺序存储聊天记录。"],
  advantages: "map 自动按键排序；vector 随机访问快。",
  disadvantages: "map 节点开销较高；vector 中间插入需要移动后续元素。",
  differences: "map 按键查找通常为 O(log n)，vector 按下标访问为 O(1)，按值查找一般为 O(n)。",
  commonMistakes: "用 map 的 [] 读取不存在的键会插入元素。",
  precautions: "vector 扩容会使已有迭代器失效。",
  optimization: "可以。已知元素数量时，给 vector 提前 reserve，减少重新分配。",
};
function parse(fields: Record<string, unknown>) {
  return compactCardResponse(title).parse({
    candidates: [{ title, sections: fields, sourceExcerpts: ["map 与 vector"] }],
  }).candidates[0]!;
}
test("keeps both concepts and all eight parts without the former length cutoff", () => {
  const result = parse(sections);
  expect(result.title).toBe(title);
  expect(result.sections.definition).toBe(sections.definition.join("\n"));
  expect(result.sections.useCases).toBe(sections.useCases.join("\n"));
  expect(result.sections.optimization).toBe(sections.optimization);
});
test("rejects one-sided comparisons and incomplete sections", () => {
  expect(() => parse({ ...sections, definition: sections.definition[1] })).toThrow();
  expect(() =>
    parse({ ...sections, differences: "unordered_map 不保证键的顺序，vector 按位置存储。" }),
  ).toThrow();
  for (const key of Object.keys(sections))
    expect(() => parse({ ...sections, [key]: "暂无明确记录" })).toThrow();
});
test("accepts a single topic and deduplicates bullets", () => {
  const result = compactCardResponse("vector").parse({
    candidates: [
      {
        title: "vector",
        sourceExcerpts: ["vector"],
        sections: { ...sections, definition: ["1. 连续存储", "- 连续存储", "支持随机访问"] },
      },
    ],
  });
  expect(result.candidates[0]?.sections.definition).toBe("连续存储\n支持随机访问");
});
