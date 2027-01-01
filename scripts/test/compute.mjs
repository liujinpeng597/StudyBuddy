import { spawn } from "node:child_process";
import { randomBytes,createHash } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { openChannel } from "../../packages/db/src/core-channel.cjs";

const env={KVALI_CORE_ID:randomBytes(24).toString("hex"),KVALI_CORE_KEY:randomBytes(64).toString("hex")};
const core=spawn(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe",[],{windowsHide:true});
const exit=once(core,"exit");
const signal=AbortSignal.timeout(30000);
const watchdog=setTimeout(()=>core.kill(),32000);
const channel=kind=>openChannel(kind,"",env);
const count=9000;
const layout=count+" 0\n"+Array.from({length:count},(_,i)=>
  [i%100*42,Math.floor(i/100)*40,65,0].join(" ")+"\n").join("");
let completed=0;
async function graph(){
  const c=channel("graph");
  let data="";
  c.stdout.setEncoding("utf8").on("data",s=>{data+=s;});
  const end=once(c.stdout,"end",{signal});
  c.stdin.end(layout);
  await end;
  assert.equal(data.trim().split("\n").length,count);
  completed++;
  return createHash("sha256").update(data).digest("hex");
}
function report(label,times){
  times.sort((a,b)=>a-b);
  console.log(label,"median/p95/max ms",...[24,47,49].map(i=>times[i].toFixed(2)));
}
try {
  core.stdin.write(env.KVALI_CORE_ID+"\n"+env.KVALI_CORE_KEY+"\n");
  await once(core.stdout,"data",{signal});
  const search=channel("search");
  const lines=createInterface({input:search.stdout});
  const query=async(data)=>{
    const response=once(lines,"line",{signal});
    search.stdin.write(data);
    assert.equal((await response)[0],"OK 1");
  };
  await query("P 1 5\nhelloQ hello\n");
  const start=performance.now();
  const graphs=Promise.all(Array.from({length:8},graph)).then(hashes=>{
    assert.equal(new Set(hashes).size,1);
    console.log("8 layouts ms",Math.round(performance.now()-start),"digest",hashes[0].slice(0,16));
  });
  await delay(35);
  const searches=[],control=[];
  let overlap=0;
  for(let i=0;i<50;i++){
    const begin=performance.now();
    if(completed<8) overlap++;
    const pending=query("Q hello\n").then(()=>searches.push(performance.now()-begin));
    const c=channel("performance");
    const output=createInterface({input:c.stdout});
    assert.ok(JSON.parse((await once(output,"line",{signal}))[0]).operations);
    control.push(performance.now()-begin);
    c.stop();
    await pending;
    await delay(3);
  }
  await graphs;
  console.log("probe pairs started before final layout",overlap);
  report("search",searches);
  report("control",control);
  search.stop();
  core.stdin.end();
  assert.equal((await exit)[0],0);
} finally {
  clearTimeout(watchdog);
  if(core.exitCode===null) core.kill();
  await exit;
}
