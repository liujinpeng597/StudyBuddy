import { describe, expect, test } from "vitest";
import { normalizeModulePathParts } from "./knowledge-modules";

describe("normalizeModulePathParts", () => {
  test("collapses adjacent duplicate module names case-insensitively", () => {
    expect(
      normalizeModulePathParts([" C++ ", "c++", null, "内存管理", "", "智能指针 "])
    ).toEqual(["C++", "内存管理", "智能指针"]);
  });

  test("keeps non-adjacent repeated names", () => {
    expect(normalizeModulePathParts(["Linux", "进程管理", "Linux"])).toEqual([
      "Linux",
      "进程管理",
      "Linux"
    ]);
  });
});
