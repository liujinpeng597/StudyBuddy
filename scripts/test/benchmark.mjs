import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { openChannel } from "../../packages/db/src/core-channel.cjs";

const exe = path.resolve(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe");
const signal = AbortSignal.timeout(180000);
const ms = n => Number(n.toFixed(3));
const runs = [];
async function run(size) {
  const cwd = mkdtempSync(path.resolve(".runtime/benchmark-"));
  const env = { KVALI_CORE_ID: randomBytes(24).toString("hex"), KVALI_CORE_KEY: randomBytes(64).toString("hex") };
  const core = spawn(exe, [], { cwd, windowsHide: true, env: { SystemRoot: process.env.SystemRoot } });
  const exit = once(core, "exit");
  let channel;
  try {
    core.stdin.write(env.KVALI_CORE_ID + "\n" + env.KVALI_CORE_KEY + "\n");
    await once(core.stdout, "data", { signal });
    channel = openChannel("search", "", env);
    const lines = createInterface({ input: channel.stdout });
    async function query(q) {
      const reply = once(lines, "line", { signal });
      channel.stdin.write("Q " + q + "\n");
      return (await reply)[0];
    }
    async function metrics() {
      const c = openChannel("performance", "", env);
      try {
        const stream = createInterface({ input: c.stdout });
        return JSON.parse((await once(stream, "line", { signal }))[0]);
      } finally { c.stop(); }
    }
    assert.equal(await query("empty"), "OK");
    const before = await metrics();
    const term = i => "编号-" + i + "。";
    const prefix = "智能指针和内存管理，std::vector，异常安全。\n".repeat(6);
    const frames = [];
    let bytes = 0;
    for (let i = 1; i <= size; i++) {
      const body = "## C++ 笔记 " + i + "\n" + prefix + term(i);
      const length = Buffer.byteLength(body);
      bytes += length;
      frames.push("P " + i + " " + length + "\n" + body);
    }
    const start = performance.now();
    for (const frame of frames) {
      if (!channel.stdin.write(frame)) await once(channel.stdin, "drain", { signal });
    }
    const first = await query(term(size));
    const buildMs = ms(performance.now() - start);
    assert.equal(first, "OK " + size);
    async function measure(common) {
      const times = [];
      for (let i = 0; i < 111; i++) {
        const id = 1 + (i * 7919) % size;
        const q = common ? "智能指针" : term(id);
        const t = performance.now();
        const line = await query(q);
        if (i >= 10) times.push(performance.now() - t);
        if (common) {
          const ids = line.split(" ").slice(1).map(Number);
          assert.equal(new Set(ids).size, 12);
          assert.ok(ids.every(x => x > 0 && x <= size));
        } else assert.equal(line, "OK " + id);
      }
      times.sort((a,b) => a-b);
      return { p50Ms: ms(times[50]), p95Ms: ms(times[95]) };
    }
    const unique = await measure(false);
    const common = await measure(true);
    const after = await metrics();
    assert.equal(after.operations.index.count, size);
    assert.equal(after.operations.search.count, 224);
    const result = { size, bytes, buildMs, unique, common, cpuMs: ms((after.cpuUs-before.cpuUs)/1000),
      peakMiB: ms(after.peak/1048576), native: after.operations };
    console.log({ size, buildMs, unique, common, peakMiB: result.peakMiB });
    runs.push(result);
  } finally {
    channel?.stop();
    core.stdin.end();
    await exit.catch(() => {});
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}
for (const size of [10000, 50000, 100000]) await run(size);
const report = { version: JSON.parse(readFileSync("package.json", "utf8")).version,
  date: new Date().toISOString(), cpu: cpus()[0].model, os: release(), samples: 101, warmup: 10,
  scope: "Synthetic in-memory search including local IPC. No database, persistence or UI.", runs };
const file = path.resolve(".runtime/core-benchmark.json");
writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
console.log(file);
