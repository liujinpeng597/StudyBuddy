import { coreExe, graphExe, relationsExe } from "../ops/build-search.mjs";
import { openChannel } from "../../packages/db/src/core-channel.cjs";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const cwd = mkdtempSync(path.resolve(".runtime/core-中文 目录-"));
const key = randomBytes(64).toString("hex");
const id = randomBytes(24).toString("hex");
const env = { KVALI_CORE_ID: id, KVALI_CORE_KEY: key };
const child = spawn(process.argv[2] ?? coreExe, [], { cwd, windowsHide: true });
const exit = once(child, "exit");
const watchdog = setTimeout(() => child.kill(), 20000);
const signal = AbortSignal.timeout(15000);
function line(channel) {
  const lines = createInterface({ input: channel.stdout });
  return async (input = "") => {
    const reply = once(lines, "line", { signal });
    if (input) channel.stdin.write(input);
    return (await reply)[0];
  };
}
function graph(input, options = env) {
  const c = openChannel("graph", "", options);
  let text = "";
  c.stdout.setEncoding("utf8").on("data", chunk => { text += chunk; });
  const done = once(c.stdout, "end", {signal});
  c.stdin.end(input);
  return done.then(() => text);
}
try {
  child.stdin.write(id + "\n" + key + "\n");
  assert.equal((await once(child.stdout, "data", {signal}))[0].toString().trim(), "READY");
  let seed = 5;
  const pick = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  function randomLines() {
    return Array.from({length:pick(24)}, () => ["A\n","🙂\n","重复\n","\r\n","\n"][pick(5)]);
  }
  for (let trial = 0; trial < 100; trial++) {
    const a = randomLines(), b = randomLines();
    const source = a.join(""), target = b.join("");
    const pipe = openChannel("history", "", env);
    try {
      const ops = await line(pipe)("D " + Buffer.byteLength(source) + " " + Buffer.byteLength(target) + "\n" + source + target);
      let i = 0, j = 0;
      for (const op of ops) {
        assert.ok("+-=".includes(op));
        if (op === "=") assert.equal(a[i], b[j]);
        if (op !== "+") i++;
        if (op !== "-") j++;
      }
      assert.equal(i, a.length);
      assert.equal(j, b.length);
    } finally { pipe.stop(); }
  }
  console.log("100 randomized Markdown edit scripts passed");
  const fusion = openChannel("rrf", "", env);
  // Exact title, dual hit, tied first-place single hits (text first), remaining hits.
  assert.equal(await line(fusion)("6 1 0 0 2 3 0 3 0 1 4 0 0 0 1 0 0 2 0\n"), "R 2 1 0 4 5 3");
  fusion.stop();
  const md = openChannel("markdown", "", env);
  const parse = line(md);
  const document = ["# 笔记", "~~~js", "# 示例", "~~~", "## 标题", "[[#中文|别名]] [链接](#abc) `[[#忽略]]`", "正文".repeat(6000)].join("\r\n");
  const result = JSON.parse(await parse(Buffer.byteLength(document) + "\n" + document));
  assert.deepEqual(result, [
    [[1, " 笔记", [], ""], [2, " 标题", ["中文", "abc"], document.split("\r\n").slice(-2).join("\n")]],
    "[[#中文|别名]] [链接](#abc) \n" + "正文".repeat(6000),
  ]);
  assert.deepEqual(JSON.parse(await parse("0\n")), [[], ""]);
  md.stop();
  const points = "1 0\n12 8 0 0\n";
  assert.equal(await graph(points, {...env, KVALI_CORE_KEY: key.slice(0,64) + "0".repeat(64)}), "");
  assert.equal(await graph("50001 0\n"), "");
  const watch = openChannel("watch", cwd, env);
  const event = line(watch);
  assert.equal(await event(), "R");
  const change = event();
  writeFileSync(path.join(cwd, "指针.md"), "demo");
  const rel = openChannel("relations", "", env);
  const rank = line(rel);
  const search = openChannel("search", "", env);
  const find = line(search);
  const body = "智能指针 std::vector\nQ embedded\n".repeat(4096);
  const query = "P 1 " + Buffer.byteLength(body) + "\n" + body + "Q 智能指针\n";
  const relation = "G 2 0 0 1 0 0.9 1 1 1 0 0.8 1\n";
  const expected = (exe,input) => execFileSync(exe, [], {input, encoding:"utf8", windowsHide:true}).trim();
  const results = await Promise.all([find(query), rank(relation),
    ...Array.from({length: 12}, () => graph(points))]);
  assert.equal(results[0], "OK 1");
  assert.equal(results[1], expected(relationsExe, relation));
  const coordinates = expected(graphExe, points);
  for (const reply of results.slice(2)) assert.equal(reply.trim(), coordinates);
  assert.equal(await change, "P 指针.md");
  assert.equal(await find("D 1\nQ 智能指针\n"), "OK");
  const group = "4 0 0 1 7 0.9 1 1 1 7 0.8 1 2 1 8 0.7 1 3 1 8 0.6 1\n";
  const full = input => expected(relationsExe, "G " + input);
  assert.equal(await rank("I 23 " + group), "0 " + full(group));
  const file = path.join(cwd, "relations-v1", "23.idx");
  const encrypted = readFileSync(file);
  assert.ok(encrypted.length && !encrypted.includes("KVALI-REL-1"));
  rel.stop();
  assert.equal(await find("Q embedded\n"), "OK");
  const abandoned = openChannel("graph", "", env);
  abandoned.stdin.write("100 2\n");
  abandoned.stop();
  assert.equal((await graph(points)).trim(), coordinates);
  child.stdin.end();
  assert.equal((await exit)[0], 0);
  // A new process with the same profile must reuse disk rows, then invalidate
  // only affected neighbors. Each check opens a fresh in-memory session.
  const next = spawn(process.argv[2] ?? coreExe, [], { cwd, windowsHide: true });
  const closed = once(next, "exit");
  try {
    next.stdin.write(id + "\n" + key + "\n");
    await once(next.stdout, "data", { signal });
    async function verify(input, hits, scope = 23) {
      const channel = openChannel("relations", "", env);
      try {
        assert.equal(await line(channel)("I " + scope + " " + input), hits + " " + full(input));
      } finally { channel.stop(); }
    }
    async function stats() {
      const pipe = openChannel("cache-stats", "", env);
      try { return JSON.parse(await line(pipe)()); } finally { pipe.stop(); }
    }
    await verify(group, 4);
    const cold = await stats();
    assert.ok(cold.bytes > 0 && cold.misses > 0);
    await verify(group, 4);
    assert.equal((await stats()).hits, cold.hits + 1);
    assert.deepEqual(readFileSync(file), encrypted);
    const edited = group.replace("0.8", "0.3");
    await verify(edited, 2);
    await verify(edited, 4);
    const removed = edited.replace("4 0", "3 0").replace(" 3 1 8 0.6 1", "");
    await verify(removed, 2);
    await verify(removed, 3);
    await verify(edited, 0, 23 + 256);
    await verify(edited, 4, 23 + 256);
    const linked = group.replace("4 0", "4 1").trimEnd() + " 0 1\n";
    await verify(linked, 0);
    await verify(linked, 4);
    await verify(group, 2);
    writeFileSync(file, "broken");
    await verify(group, 0);
    await verify(group, 4);
    const dir = path.dirname(file);
    renameSync(dir, dir + ".saved");
    writeFileSync(dir, "unavailable");
    await verify(group, 0);
    assert.equal(readFileSync(dir, "utf8"), "unavailable");
    const keys = Array.from({ length: 300 }, (_, i) => i.toString(16).padStart(64, "0").split("").reverse().join(""));
    async function fragments(changed, expectedMissing) {
      const pipe = openChannel("vault-graph", "", env);
      try {
        const replies = createInterface({ input: pipe.stdout })[Symbol.asyncIterator]();
        const entries = keys.map((key, i) => [key, changed && !i ? keys[1] : key, -1].join(" "));
        pipe.stdin.write([keys.length, 0, ...entries].join(" ") + "\n");
        const plan = (await replies.next()).value.trim();
        const missing = plan ? plan.split(" ").map(Number) : [];
        assert.deepEqual(missing, expectedMissing);
        const nodes = keys.map((id, i) => ({ id, title: changed && !i ? "新标题" : "示例" + i }));
        for (const i of missing) pipe.stdin.write(JSON.stringify([nodes[i]]) + "\t[]\t{}\n");
        assert.deepEqual(JSON.parse((await replies.next()).value), { nodes, edges: [] });
      } finally { pipe.stop(); }
    }
    await fragments(false, keys.map((_, i) => i));
    await fragments(false, []);
    await fragments(true, [0]);
    const shard = path.join(cwd, "vault-graph-v1", "0.idx");
    assert.ok(!readFileSync(shard).includes("新标题"));
    await fragments(true, []); // Reload the just-written shard before external corruption.
    const before = await stats();
    assert.ok(before.bytes <= before.budget && before.hits > cold.hits + 1);
    const damaged = readFileSync(shard);
    damaged[Math.floor(damaged.length / 2)] ^= 1;
    writeFileSync(shard, damaged);
    await fragments(true, keys.map((_, i) => i).filter(i => i % 16 === 0));
    await fragments(true, []);
    const after = await stats();
    assert.ok(after.invalidations > before.invalidations && after.bytes <= after.budget);
    const searchDir = path.join(cwd, "search-v1-" + id.slice(0, 24));
    mkdirSync(searchDir);
    const rev = "e".repeat(65);
    const writer = openChannel("search", searchDir, env);
    try {
      const request = line(writer);
      assert.equal(await request("P 1 5 " + rev + "\nhelloQ hello\n"), "OK 1");
      assert.equal(await request("Q hello\n"), "OK 1"); // Previous checkpoint committed.
    } finally { writer.stop(); }
    const baseline = await stats();
    await Promise.all(Array.from({ length: 8 }, async () => {
      const reader = openChannel("search", searchDir, env);
      try { assert.equal(await line(reader)("R 1\n" + rev + "\n"), "R 1"); }
      finally { reader.stop(); }
    }));
    const shared = await stats();
    assert.equal(shared.misses - baseline.misses, 1);
    assert.equal(shared.hits - baseline.hits, 7);
    console.log("Shared snapshot cache:", shared);
    console.log("Graph fragments: 299/300 reused after edit, damaged shard rebuilt");
    console.log("Encrypted relations: restart, edits, deletion, slot collision and recovery passed");
  } finally {
    next.stdin.end();
    await closed;
  }
  console.log("Core IPC: authentication, concurrent channels, Unicode, cancellation and parent exit passed");
} finally {
  clearTimeout(watchdog);
  if (child.exitCode === null) child.kill();
  await exit;
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
}
