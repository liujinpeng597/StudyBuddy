import { describe, expect, test } from "vitest";
import { dedupeAdjacentLabels } from "./module-path";

describe("dedupeAdjacentLabels", () => {
  test("removes repeated adjacent breadcrumb labels", () => {
    expect(dedupeAdjacentLabels(["C++", "C++", "内存管理", "智能指针"])).toEqual([
      "C++",
      "内存管理",
      "智能指针"
    ]);
  });
});
