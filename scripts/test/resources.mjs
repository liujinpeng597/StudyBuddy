import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { openChannel } from "../../packages/db/src/core-channel.cjs";

const env = { KVALI_CORE_ID: randomBytes(24).toString("hex"), KVALI_CORE_KEY: randomBytes(64).toString("hex") };
const child = spawn(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe", [], {windowsHide:true});
const exit = once(child, "exit");
const signal = AbortSignal.timeout(60000);
const timer = setTimeout(() => child.kill(), 65000);
async function request() {
  const channel = openChannel("markdown", "", env);
  try {
    const reply = once(channel.stdout, "data", {signal});
    channel.stdin.write("6\n中文");
    assert.deepEqual(JSON.parse((await reply)[0]), [[], "中文"]);
  } finally { channel.stop(); }
}
try {
  child.stdin.write(env.KVALI_CORE_ID + "\n" + env.KVALI_CORE_KEY + "\n");
  await once(child.stdout, "data", {signal});
  const samples = [];
  for (let batch = 0; batch < 5; batch++) {
    for (let i = 0; i < 125; i++) await Promise.all(Array.from({length:8},request));
    await delay(250);
    const stats = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command",
      "Get-Process -Id "+child.pid+" | Select-Object Handles,PrivateMemorySize64,@{n='Threads';e={$_.Threads.Count}} | ConvertTo-Json -Compress"], {windowsHide:true}).toString());
    samples.push(stats);
    console.log((batch+1)*1000, stats);
  }
  assert.ok(samples.at(-1).Handles <= samples[0].Handles + 8);
  assert.equal(samples.at(-1).Threads,samples[0].Threads);
  child.stdin.end();
  assert.equal((await exit)[0],0);
} finally {
  clearTimeout(timer);
  if(child.exitCode===null) child.kill();
  await exit;
}
