import { nativeScan } from "../../packages/db/src/native-scan.ts";
import { digest } from "../../packages/db/src/local-vault.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(path.join(tmpdir(), "kvali-scan-"));
const root = path.join(dir, "中文 目录");
const vault = { root, vault_id: "test", prefix: "测试" };
const id = randomBytes(24).toString("hex");
const key = randomBytes(64).toString("hex");
const core = spawn(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe", [], { windowsHide: true });
const exit = once(core, "exit");
const timeout = setTimeout(() => core.kill(), 25000);
try {
  core.stdin.write(id + "\n" + key + "\n");
  await once(core.stdout, "data", {signal: AbortSignal.timeout(5000)});
  process.env.KVALI_CORE_ID = id;
  process.env.KVALI_CORE_KEY = key;
  mkdirSync(root);
  const scan = () => nativeScan(vault, [], new Map());
  assert.deepEqual(await scan(), { dirs: ["测试"], files: [], skippedPaths: [] });
  const expected = new Map();
  for (let i = 0; i < 16; i++) {
    const folder = path.join(root, "章节" + i, "子目录");
    mkdirSync(folder, { recursive: true });
    for (let j = 0; j < 64; j++) {
      const file = path.join(folder, j + (j % 2 ? ".MD" : ".markdown"));
      const text = j ? "# 标题 🎉" + i + "-" + j : "";
      writeFileSync(file, text);
      expected.set(file, digest(text));
    }
  }
  for (const name of [".kvali", "NODE_MODULES"]) {
    mkdirSync(path.join(root, name));
    writeFileSync(path.join(root, name, "hidden.md"), "hidden");
  }
  symlinkSync(root, path.join(root, "loop"), "junction");
  writeFileSync(path.join(root, "other.txt"), "ignored");
  writeFileSync(path.join(root, "large.md"), Buffer.alloc(5242881));
  const start = performance.now();
  const first = await scan();
  assert.ok(first);
  assert.equal(first.dirs.length, 33);
  assert.equal(first.files.length, expected.size + 1);
  assert.equal(first.skippedPaths.length, 3);
  assert.equal(first.files.find(f => f.key.endsWith("/large.md")).revision, "large");
  const notes = [], cache = new Map();
  for (const {key, file, revision} of first.files) {
    if (revision === "large") continue;
    assert.equal(revision.slice(-64), expected.get(file));
    cache.set(key, revision);
    notes.push({ id: key, relative_path: key, checksum: expected.get(file) });
  }
  const warm = performance.now();
  assert.deepEqual(await nativeScan(vault, notes, cache), first);
  console.log("1024 notes: cold/warm ms", Math.round(warm - start), Math.round(performance.now() - warm));
  const file = first.files.find(f => f.key.endsWith("/1.MD")).file;
  writeFileSync(file, "changed");
  const next = await nativeScan(vault, notes, cache);
  assert.equal(next.files.find(f => f.file === file).revision.slice(-64), digest(readFileSync(file)));
  renameSync(file, file + ".md");
  assert.equal((await scan()).files.some(f => f.file === file), false);
  assert.equal(await nativeScan({ ...vault, root: path.join(dir, "missing") }, [], cache), undefined);
  core.stdin.end();
  await exit;
  assert.equal(await scan(), undefined);
  console.log("Native scan, exclusions, cache invalidation, rename and unavailable service passed");
} finally {
  clearTimeout(timeout);
  if (core.exitCode === null) core.kill();
  await exit;
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
