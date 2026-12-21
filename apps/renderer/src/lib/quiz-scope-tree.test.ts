import { describe, expect, test } from "vitest";
import {
  buildQuizScopeTree,
  countFolderNotes,
  filterQuizScopeTree,
  findScopeFolder
} from "./quiz-scope-tree";

const notes = [
  { id: "1", title: "智能指针", relativePath: "C++/智能指针.md" },
  { id: "2", title: "移动语义", relativePath: "C++/C++进阶/移动语义.md" },
  { id: "3", title: "装饰器", relativePath: "Python/装饰器.md" },
  { id: "4", title: "根目录笔记", relativePath: "总览.md" }
];

describe("quiz scope tree", () => {
  test("builds nested folders and counts notes including descendants", () => {
    const tree = buildQuizScopeTree(notes);
    expect(tree.folders.map((folder) => folder.path)).toEqual(["C++", "Python"]);
    expect(tree.notes.map((note) => note.id)).toEqual(["4"]);
    const cpp = findScopeFolder(tree, "C++");
    expect(cpp).not.toBeNull();
    expect(cpp?.folders[0]?.path).toBe("C++/C++进阶");
    expect(countFolderNotes(cpp!)).toBe(2);
  });

  test("filters by folder or note name while keeping matching hierarchy", () => {
    const tree = buildQuizScopeTree(notes);
    const filtered = filterQuizScopeTree(tree, "移动");
    expect(filtered.folders).toHaveLength(1);
    expect(filtered.folders[0]?.path).toBe("C++");
    expect(filtered.folders[0]?.folders[0]?.path).toBe("C++/C++进阶");
    expect(filtered.folders[0]?.folders[0]?.notes[0]?.title).toBe("移动语义");
    expect(filtered.notes).toHaveLength(0);

    const folderSearch = filterQuizScopeTree(tree, "python");
    expect(folderSearch.folders.map((folder) => folder.path)).toEqual(["Python"]);
  });
});

test("hide only the registered vault root while preserving real quiz paths", () => {
  const tree = buildQuizScopeTree([...notes, ...[...notes, {id:"5",title:"private",relativePath:".kvali/private.md"}].map(n => ({
    ...n, id: "local-" + n.id, relativePath: "27秋招 (2)/" + n.relativePath, vaultPrefix:"27秋招 (2)"
  }))]);
  expect(tree.folders.map(f => f.name)).toEqual(["C++","C++","Python","Python"]);
  expect(findScopeFolder(tree,"27秋招 (2)/C++/C++进阶")?.displayPath).toBe("C++/C++进阶");
  expect(tree.notes).toHaveLength(2);
  expect(filterQuizScopeTree(tree,"秋招")).toEqual({folders:[],notes:[]});
});
