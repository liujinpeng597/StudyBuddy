import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { openChannel } from "../../packages/db/src/core-channel.cjs";

const id = randomBytes(24).toString("hex");
const key = randomBytes(64).toString("hex");
const env = { KVALI_CORE_ID: id, KVALI_CORE_KEY: key };
const cwd = mkdtempSync(path.resolve(".runtime/vector-check-"));
const cache = path.join(cwd, "vector-v1-" + id.slice(0,24));
mkdirSync(cache);
const launch = () => spawn(path.resolve(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe"), [], { windowsHide: true, cwd });
let child = launch();
let exit = once(child, "exit");
const signal = AbortSignal.timeout(45000);
const watchdog = setTimeout(() => child.kill(), 50000);
let seed = 127;
const dim = 64;
function sample() {
  return Float32Array.from({length:dim}, () => {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  });
}
function dot(a,b) {
  let result = 0;
  for (let i=0; i<dim; ++i) result += a[i]*b[i];
  return result;
}

try {
  child.stdin.write(id+"\n"+key+"\n");
  await once(child.stdout,"data",{signal});
  const pipe = openChannel("vector","",env);
  const lines = createInterface({input:pipe.stdout});
  pipe.stdin.write(dim+"\n");
  async function send(cmd,vector) {
    const reply = once(lines,"line",{signal});
    pipe.stdin.write(cmd+"\n");
    pipe.stdin.write(Buffer.from(vector.buffer));
    return (await reply)[0];
  }
  const data = Array.from({length:3072},sample);
  const norms = data.map(x=>Math.sqrt(dot(x,x)));
  const start = performance.now();
  for (let i=0; i<data.length; i+=128) {
    const batch = new Float32Array(dim*128);
    for (let j=0; j<128; j++) batch.set(data[i+j],j*dim);
    assert.equal(await send("A 128",batch),"A "+(i+128));
  }
  const built = performance.now();
  const times = [];
  let matches = 0;
  for (let n=0; n<64; n++) {
    const q = sample();
    const expected = data.map((row,i)=>[dot(q,row)/norms[i],i])
      .sort((a,b)=>b[0]-a[0]).slice(0,10).map(pair=>pair[1]);
    const t = performance.now();
    const hits = (await send("Q",q)).split(" ").slice(1).map(Number);
    times.push(performance.now()-t);
    assert.equal(new Set(hits).size,64);
    matches += hits.slice(0,10).filter(i=>expected.includes(i)).length;
  }
  times.sort((a,b)=>a-b);
  console.log("3072 x 64, build ms",Math.round(built-start),"recall@10",matches/640,"median ms",times[32].toFixed(3),"p95 ms",times[60].toFixed(3));
  assert.ok(matches/640 >= 0.95);
  pipe.stop();
  const file = path.join(cache, "graph.idx");
  const names = data.map((_, i) => i.toString(16).padStart(64,"0"));
  async function session(keys, expected, interrupt = false) {
    const c = openChannel("vector",cache,env);
    const reader = createInterface({input:c.stdout});
    async function request(text, values = []) {
      const reply = once(reader,"line",{signal});
      c.stdin.write(text + "\n");
      for (const value of values) c.stdin.write(Buffer.from(value.buffer));
      return (await reply)[0];
    }
    try {
      const mask = await request([dim,"M "+keys.length,...keys].join("\n"));
      assert.equal(mask,"M "+expected);
      const missing = keys.filter((_,i)=>expected[i]==="1").map(k=>data[parseInt(k,16)]);
      for (let i=0; i<missing.length; i+=128) {
        const batch = missing.slice(i,i+128);
        assert.equal(await request("1".repeat(batch.length),batch),"A");
      }
      if (interrupt) return;
      assert.equal(await request("C"),"C");
      const hits = await request("Q",[data[parseInt(keys[0],16)]]);
      assert.equal(hits.split(" ")[1],"0");
      assert.ok(hits.split(" ").slice(1).every(x=>Number(x)<keys.length));
    } finally { c.stop(); }
  }
  const initial = names.slice(0,512);
  await session(initial,"1".repeat(512));
  const original = readFileSync(file);
  assert.ok(!original.includes(Buffer.from("KVH1")));
  child.stdin.end();
  assert.equal((await exit)[0],0);
  child = launch();
  exit = once(child,"exit");
  child.stdin.write(id+"\n"+key+"\n");
  await once(child.stdout,"data",{signal});
  await session(initial,"0".repeat(512));
  assert.deepEqual(readFileSync(file),original);
  const edited = [names[512],...initial.slice(2)];
  await session(edited,"1"+"0".repeat(510),true);
  assert.deepEqual(readFileSync(file),original);
  await session(edited,"1"+"0".repeat(510));
  await session(edited,"0".repeat(511));
  await session(edited.slice(0,100),"0".repeat(100));
  writeFileSync(file,original.subarray(0,200));
  await session(edited,"1".repeat(511));
  console.log("Encrypted HNSW restore, incremental replacement, deletion, compaction, interruption and recovery passed");
  const invalid = openChannel("vector","",env);
  const closed = once(invalid.stdout,"end",{signal});
  invalid.stdout.resume();
  invalid.stdin.write("3\nA 1\n");
  invalid.stdin.write(Buffer.from(new Float32Array([1,NaN,0]).buffer));
  await closed;
  child.stdin.end();
  assert.equal((await exit)[0],0);
} finally {
  clearTimeout(watchdog);
  if (child.exitCode === null) child.kill();
  await exit;
  rmSync(cwd,{recursive:true,force:true,maxRetries:3});
}
