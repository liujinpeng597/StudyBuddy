import { describe, expect, test } from "vitest";
import { matchInlineMarkdown } from "./markdown-live-format";

describe("live Markdown formatting", () => {
  test.each([
    ["***粗斜体***", "strongEmphasis", "粗斜体"],
    ["___粗斜体___", "strongEmphasis", "粗斜体"],
    ["前缀**unique_ptr**", "strong", "unique_ptr"],
    ["**可优化**", "strong", "可优化"],
    ["前缀 __重点__", "strong", "重点"],
    ["~~旧内容~~", "strike_through", "旧内容"],
    ["`inline code`", "inlineCode", "inline code"],
    ["*斜体*", "emphasis", "斜体"],
    ["前缀 _斜体_", "emphasis", "斜体"],
  ])("matches %s", (input, markName, content) => {
    expect(matchInlineMarkdown(input)).toMatchObject({ markName, content });
  });

  test("does not match incomplete or already formatted text", () => {
    expect(matchInlineMarkdown("**未闭合")).toBeNull();
    expect(matchInlineMarkdown("**   **")).toBeNull();
    expect(matchInlineMarkdown("\\**字面量**")).toBeNull();
    expect(matchInlineMarkdown("普通文本")).toBeNull();
    expect(matchInlineMarkdown("***嵌套**")).toBeNull();
  });

  test("accepts padding whitespace by moving it outside the delimiters", () => {
    expect(matchInlineMarkdown("interestin * a *")).toMatchObject({
      markName: "emphasis",
      content: "a",
      leadingWhitespace: 1,
      trailingWhitespace: 1,
    });
    expect(matchInlineMarkdown("** 加粗 **")).toMatchObject({
      markName: "strong",
      content: "加粗",
      leadingWhitespace: 1,
      trailingWhitespace: 1,
    });
    expect(matchInlineMarkdown("~~ 删除 ~~")).toMatchObject({
      markName: "strike_through",
      content: "删除",
      leadingWhitespace: 1,
      trailingWhitespace: 1,
    });
    expect(matchInlineMarkdown("**   **")).toBeNull();
    // Underscores inside words (snake_case) stay literal.
    expect(matchInlineMarkdown("my__init__name")).toBeNull();
    expect(matchInlineMarkdown("___ 双下划线 ___")).toMatchObject({
      markName: "strongEmphasis",
      content: "双下划线",
    });
    // Code spans may keep padding spaces.
    expect(matchInlineMarkdown("` code `")).toMatchObject({
      markName: "inlineCode",
      content: " code ",
    });
    // An escaped backslash leaves the delimiter active.
    expect(matchInlineMarkdown("\\\\**粗体**")).toMatchObject({ markName: "strong" });
  });

  test("keeps the literal-flanking checks that do not depend on padding", () => {
    // Underscores inside words (snake_case) stay literal.
    expect(matchInlineMarkdown("my__init__name")).toBeNull();
    expect(matchInlineMarkdown("___双下划线___")).toMatchObject({ markName: "strongEmphasis" });
  });
});
