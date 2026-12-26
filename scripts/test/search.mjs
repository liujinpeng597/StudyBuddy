import { searchExe } from "../ops/build-search.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

const child = spawn(searchExe, {windowsHide:true});
const replies = createInterface({input:child.stdout});
const signal = AbortSignal.timeout(30000);
function put(key, body) {
  child.stdin.write("P " + key + " " + Buffer.byteLength(body) + "\n" + body);
}
async function search(term) {
  const response = once(replies, "line", {signal});
  child.stdin.write("Q " + term + "\n");
  const [line] = await response;
  assert.match(line, /^OK(?: \d+){0,12}$/);
  return line.split(" ").slice(1).map(Number);
}
try {
  put(1, "虚函数\nC++ 💡 指针 D 1\nQ test\n");
  put(2, "虚函数 虚函数 虚函数 指针");
  put(3, "指针");
  assert.deepEqual(await search("虚函数"), [2,1]);
  assert.deepEqual(await search("虚函数 指针"), [2,1]);
  assert.deepEqual(await search("💡"), [1]);
  assert.deepEqual(await search("C++"), [1]);
  assert.deepEqual(await search("针 不存在"), []);
  child.stdin.write("D 1\nD 2\nD 3\n");
  assert.deepEqual(await search("指针"), []);

  const start = performance.now();
  for (let i=0; i<10000; i++) {
    put(i+4, "## C++ 笔记 " + i + "\n" + "智能指针和内存管理，std::vector，异常安全。\n".repeat(12) + "编号-" + i + "。");
  }
  assert.deepEqual(await search("编号-8888。"), [8892]);
  const built = performance.now();
  const times = [];
  for (let i=0; i<101; i++) {
    const t = performance.now();
    const n = i*91;
    assert.deepEqual(await search("编号-" + n + "。"), [n+4]);
    times.push(performance.now()-t);
  }
  times.sort((a,b)=>a-b);
  console.log("10000 notes, index + first query:", Math.round(built-start), "ms, warm median:",
    times[50].toFixed(2), "ms, p95:", times[95].toFixed(2), "ms (pipe included, no SQL/UI)");
  assert.equal((await search("智能指针")).length,12);
  const mixed = [];
  for (let i=0; i<101; i++) {
    const n = i*91;
    const t = performance.now();
    assert.deepEqual(await search("智能指针 编号-" + n + "。"), [n+4]);
    mixed.push(performance.now()-t);
  }
  mixed.sort((a,b)=>a-b);
  console.log("common + unique, median:", mixed[50].toFixed(3), "ms, p95:", mixed[95].toFixed(3), "ms");
  assert.deepEqual(await search("编号-8888。 智能指针"), [8892]);
  assert.deepEqual(await search("智能指针 编号-10000。"), []);
  put(10004, "red blue");
  put(10005, "blue red red red");
  put(10006, "red only");
  assert.deepEqual(await search("red blue"), [10004,10005]);
  assert.deepEqual(await search("blue red"), [10005,10004]);
  child.stdin.write("D 10004\n");
  assert.deepEqual(await search("red blue"), [10005]);
} finally {
  child.stdin.end();
}
