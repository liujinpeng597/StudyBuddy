import { spawn,execFileSync } from "node:child_process";
import { createConnection } from "node:net";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const id=randomBytes(24).toString("hex"),key=randomBytes(64).toString("hex");
const child=spawn(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe",[],{windowsHide:true});
const exit=once(child,"exit");
const watchdog=setTimeout(()=>child.kill(),25000);
const signal=AbortSignal.timeout(20000);
const sockets=new Set();
function threads(){
  return Number(execFileSync("powershell.exe",["-NoProfile","-Command",
    "(Get-Process -Id "+child.pid+").Threads.Count"],{windowsHide:true}).toString().trim());
}
async function connect() {
  const s=createConnection("\\\\.\\pipe\\kvali-core-"+id);
  sockets.add(s);
  s.once("close",()=>sockets.delete(s));
  s.on("error",()=>{});
  let hello="";
  while(hello.length<65) hello+=(await once(s,"data",{signal}))[0].toString();
  assert.equal(hello,key.slice(0,64)+"\n");
  return s;
}
async function idle() {
  const s=await connect();
  s.write(key.slice(64)+" markdown\n0\n");
  assert.deepEqual(JSON.parse((await once(s,"data",{signal}))[0]),[[],""]);
  return s;
}
try {
  child.stdin.write(id+"\n"+key+"\n");
  await once(child.stdout,"data",{signal});
  const before=threads();
  for(let i=0;i<5;i++) await Promise.all(Array.from({length:8},idle));
  const after=threads();
  console.log("threads before / 40 idle channels",before,after);
  if(process.argv[3]!=="baseline"){
    // The general compute pool starts lazily on the first Markdown request.
    assert.ok(after<=before+4);
    const stale=await connect();
    const timeout=once(stale,"close",{signal});
    const blocked=await connect();
    blocked.pause();
    blocked.write(key.slice(64)+" markdown\n1048576\n"+"a".repeat(1048576));
    for(let i=0;i<10;i++){
      await Promise.all(Array.from({length:8},async()=>{
        const s=await connect();
        s.write(key.slice(64,92));
        await delay(2);
        s.write(key.slice(92)+" markdown\n6\n中文");
        assert.deepEqual(JSON.parse((await once(s,"data",{signal}))[0]),[[],"中文"]);
        s.destroy();
      }));
    }
    await timeout;
    console.log("80 fragmented requests, stalled reader and handshake expiry passed");
    // 40 idle readers + 1 blocked writer + 23 additional channels fill the budget.
    const extra=[];
    for(let i=0;i<23;i++) extra.push(await idle());
    const overflow=createConnection("\\\\.\\pipe\\kvali-core-"+id);
    let connected=false;
    overflow.once("connect",()=>{connected=true;});
    overflow.on("error",()=>{});
    let received=0;
    overflow.on("data",data=>{received+=data.length;});
    await new Promise((resolve,reject)=>{
      overflow.once("close",resolve);
      signal.addEventListener("abort",()=>{overflow.destroy();reject(signal.reason);},{once:true});
    });
    assert.ok(connected);
    assert.equal(received,0);
    extra.pop().destroy();
    await delay(100);
    await idle();
    console.log("64-session limit and slot reuse passed");
  }
  const start=performance.now();
  child.stdin.end();
  assert.equal((await exit)[0],0);
  console.log("parent EOF to exit ms",Math.round(performance.now()-start));
} finally {
  clearTimeout(watchdog);
  for(const s of sockets) s.destroy();
  if(child.exitCode===null) child.kill();
  await exit;
}
