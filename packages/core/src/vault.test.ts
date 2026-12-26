import { describe, expect, test } from "vitest";
import {
  extractNoteLinkTargets,
  extractNoteTags,
  noteTitleFromPath,
  normalizeVaultPath
} from "./vault";

describe("Obsidian-style notes", () => {
  test("normalizes vault paths and derives the note title", () => {
    expect(normalizeVaultPath("Linux\\进程管理\\进程状态.md")).toBe("Linux/进程管理/进程状态.md");
    expect(noteTitleFromPath("Linux/进程管理/进程状态.md")).toBe("进程状态");
  });

  test("extracts wikilinks, markdown note links and tags", () => {
    const markdown = "关联 [[进程状态|状态模型]]、[[匿名管道#通信]] 和 [线程](并发/线程.md)。#Linux #进程";
    expect(extractNoteLinkTargets(markdown)).toEqual([
      "进程状态",
      "匿名管道",
      "并发/线程"
    ]);
    expect(extractNoteTags(markdown + " &#x4E2D; &#25104;")).toEqual(["Linux", "进程"]);
  });
});
