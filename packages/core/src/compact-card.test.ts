import { expect, test } from "vitest";
import { compactCardResponse } from "./compact-card";

const input = { title: "虚函数", sourceExcerpts: ["虚函数支持多态。"] };
function parse(sections: Record<string, string | string[]>) {
  return compactCardResponse.parse({
    candidates: [
      { ...input, sections },
      { ...input, sections },
    ],
  }).candidates;
}
test("one short card omits repetition and filler", () => {
  const cards = parse({
    definition: "运行时多态。",
    useCases: "运行时多态",
    commonMistakes: "暂无明确记录",
    advantages: "多余内容",
  });
  expect(cards).toHaveLength(1);
  expect(cards[0]?.summary).toBe("运行时多态。");
  expect(Object.values(cards[0]!.sections).filter(Boolean)).toEqual(["运行时多态。"]);
});
test("short notes need only a conclusion and a source", () => {
  expect(parse({ definition: "核心观点" })[0]?.sections.useCases).toBe("");
  expect(() => parse({ definition: " " })).toThrow();
});
test("bounds verbose answers and prefers complete sentences", () => {
  const { sections } = parse({
    definition: "一句话。" + "解释".repeat(60),
    useCases: "例子".repeat(50),
    commonMistakes: "警告".repeat(60),
  })[0]!;
  expect(sections.definition).toBe("一句话。");
  expect(sections.useCases.length).toBeLessThanOrEqual(50);
  expect(sections.commonMistakes.length).toBeLessThanOrEqual(40);
});

test("keeps up to three distinct bullets within the shared budget", () => {
  const [card] = parse({
    definition: ["1. 独占所有权。", "独占所有权", "- 自动释放", "• 不可复制", "第四点"],
    useCases: "自动释放。",
  });
  expect(card?.summary).toBe("独占所有权。\n自动释放\n不可复制");
  expect(card?.sections.useCases).toBe("");
  expect(parse({ definition: "- 甲\n- 乙" })[0]?.summary).toBe("甲\n乙");
  expect(parse({ definition: ["短句", "长".repeat(60)] })[0]?.summary).toBe("短句");
  expect(() => parse({ definition: [] })).toThrow();
});
