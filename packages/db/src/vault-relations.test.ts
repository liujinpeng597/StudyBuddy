import { describe, expect, test } from "vitest";
import { extractVaultRelationTerms } from "./vault-relations";

describe("vault relation term index", () => {
  test("weights titles and headings above ordinary body text", () => {
    const terms = extractVaultRelationTerms(
      "智能指针与 RAII",
      "# 智能指针\nshared_ptr 通过引用计数管理对象生命周期。\n# RAII\n资源获取即初始化。"
    );
    const byTerm = new Map(terms.map((item) => [item.term, item.weight]));
    expect(byTerm.get("智能")).toBeGreaterThan(byTerm.get("引用") ?? 0);
    expect(terms.length).toBeLessThanOrEqual(48);
    expect(terms.reduce((sum, item) => sum + item.weight * item.weight, 0)).toBeCloseTo(1, 3);
  });

  test("does not treat fenced code comments as headings or relation terms", () => {
    const terms = extractVaultRelationTerms(
      "Linux 进程",
      "# 进程\n```python\n# unique_fenced_code_token\nprint('hidden')\n```\n进程状态包括运行和阻塞。"
    );
    expect(terms.some((item) => item.term === "unique_fenced_code_token")).toBe(false);
  });
});
