import { searchExe } from "../ops/build-search.mjs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const dir = mkdtempSync(path.resolve(".runtime/索引 测试-"));
const exe = process.argv[2] ?? searchExe;
const key = (id, rev = 1) => (id % 16).toString(16) +
  createHash("sha256").update(id + ":" + rev).digest("hex");
const restore = keys => ["R " + keys.length, ...keys, ""].join("\n");
const put = (id, rev, text) => "P " + id + " " + Buffer.byteLength(text) + " " + rev + "\n" + text;
const run = input => execFileSync(exe, [dir], { input, encoding: "utf8", windowsHide: true, timeout: 30000 })
  .trimEnd().split("\n");

try {
  const a = key(1), b = key(2), c = key(17);
  const text = "持久化 unique_ptr 💡\nQ test";
  assert.deepEqual(run(restore([a,b,c]) + put(1,a,text) + put(2,b,text) + put(3,c,"已删")
    + "Q unique_ptr\n"), ["R 000", "OK 1 2"]);
  const file = path.join(dir, "1.idx");
  assert.ok(!readFileSync(file).includes(Buffer.from("unique_ptr")));
  const clean = readFileSync(path.join(dir, "2.idx"));
  assert.deepEqual(run(restore([b,a]) + "Q 已删\nQ 持久化 💡\nQ Q\n"),
    ["R 11", "OK", "OK 1 2", "OK 1 2"]);
  const edited = key(1,2);
  assert.deepEqual(run(restore([edited,b,c]) + put(1,edited,"变更后") + "Q 持久化\nQ 变更\n"),
    ["R 010", "OK 2", "OK 1"]);
  assert.deepEqual(readFileSync(path.join(dir, "2.idx")), clean);
  const damaged = readFileSync(file);
  damaged[Math.floor(damaged.length / 2)] ^= 1;
  writeFileSync(file, damaged);
  assert.deepEqual(run(restore([edited,b]) + put(1,edited,"变更后") + "Q 持久化\n"),
    ["R 01", "OK 2"]);
  assert.deepEqual(run(restore([edited,b]) + "D 1\nQ 变更\n"), ["R 11", "OK"]);
  assert.deepEqual(run(restore([edited,b]) + "Q unique_ptr\n"), ["R 01","OK 2"]);
  console.log("Encrypted cache, ordering, isolated edits, deletion, corruption and recovery passed");
  const first = "00000000-0000-4000-8000-000000000001";
  const second = "00000000-0000-4000-8000-000000000002";
  const body = value => "A " + Buffer.byteLength(value) + "\n" + value;
  const init = "M -1 5 2\n" + first + " " + a + "\n" + second + " " + b + "\n";
  assert.deepEqual(run(init + body("旧正文") + "V 5 旧正文\n" +
    "M 5 8 2\n" + first + " " + edited + "\n" + second + " -\n" +
    body("新正文\nQ test") + "V 8 旧正文\nV 8 新正文\nV 8 unique_ptr\n"),
    ["M 10", "OK " + first, "M 10", "OK", "OK " + first, "OK"]);
  const resume = "M -1 8 1\n" + first + " " + edited + "\n";
  assert.deepEqual(run(resume + "V 8 新正文\n"), ["M 0", "OK " + first]);
  assert.throws(() => run(resume + "V 9 新正文\n"));
  assert.throws(() => run(resume + "M 7 9 1\n" + first + " -\n"));
  assert.throws(() => run(resume + "M 8 9 1\n" + first + " " + a + "\nA 100\npartial"));
  assert.deepEqual(run(resume + "V 8 新正文\n"), ["M 0", "OK " + first]);
  console.log("Version checks, interrupted updates and incremental cache reuse passed");
  const keys = Array.from({length:10000}, (_, i) => key(i + 100));
  const manifest = restore(keys);
  const query = "Q 编号-8888。\n";
  const input = manifest + keys.map((rev,i) => put(i+1,rev,
    "智能指针和内存管理，std::vector，异常安全。\n".repeat(12) + "编号-" + i + "。")).join("") + query;
  const start = performance.now();
  assert.deepEqual(run(input), ["R " + "0".repeat(keys.length), "OK 8889"]);
  const built = performance.now();
  assert.deepEqual(run(manifest + query), ["R " + "1".repeat(keys.length), "OK 8889"]);
  console.log("10k process incl. exit, cold build+persist:", Math.round(built-start),
    "ms, restore:", Math.round(performance.now()-built), "ms");
} finally {
  rmSync(dir,{recursive:true,force:true,maxRetries:3});
}
