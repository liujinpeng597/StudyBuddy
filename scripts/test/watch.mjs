import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { watchExe } from "../ops/build-search.mjs";

const root = mkdtempSync(path.resolve(".runtime/watch-"));
const sub = path.join(root, "中文 路径");
mkdirSync(sub);
mkdirSync(path.join(root, ".kvali"));
const child = spawn(watchExe, [root], { windowsHide: true });
const exit = once(child, "exit");
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const timeout = setTimeout(() => child.kill(), 15000);
async function expectLine(value) {
  assert.equal((await lines.next()).value, value);
}
try {
  await expectLine("R");
  writeFileSync(path.join(root, ".kvali", "hidden.md"), "ignore");
  const file = path.join(sub, "笔记.md");
  for (let i = 0; i < 50; i++) writeFileSync(file, String(i));
  await expectLine("P 中文 路径\\笔记.md");
  await expectLine("E");
  renameSync(file, path.join(sub, "修改.MD"));
  await expectLine("P 中文 路径\\修改.MD");
  await expectLine("P 中文 路径\\笔记.md");
  await expectLine("E");
  renameSync(sub, path.join(root, "新目录"));
  await expectLine("F");
  for (let i = 0; i < 260; i++) writeFileSync(path.join(root, i + ".md"), "");
  await expectLine("F");
  child.stdin.destroy();
  assert.equal((await exit)[0], 0);
  console.log("Native watch: burst, hidden paths, rename, full rescan and disconnect passed");
} finally {
  clearTimeout(timeout);
  child.kill();
  await exit;
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
