import {readFileSync} from "node:fs";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomBytes} from "node:crypto";
import assert from "node:assert/strict";
import {nativeSimilarity,similarities} from "../../apps/renderer/src/lib/server/similarity.ts";

// Ensure a regenerated Unicode table cannot silently alter token boundaries.
const cppSource=readFileSync(new URL("../../native/similarity/main.cpp",import.meta.url),"utf8");
const ranges=[...cppSource.matchAll(/\{(0x[\da-f]+),(0x[\da-f]+)\}/g)].map(m=>[Number(m[1]),Number(m[2])]);
const actualRanges=new Uint8Array(0x110000);
actualRanges.fill(1,0x4e00,0xa000);
for(const [a,b] of ranges) actualRanges.fill(1,a,b+1);
for(let i=0;i<actualRanges.length;i++)
  assert.equal(actualRanges[i],Number(/\p{Script=Han}/u.test(String.fromCodePoint(i))));
const id=randomBytes(24).toString("hex"),key=randomBytes(64).toString("hex");
const child=spawn(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe",[],{windowsHide:true});
const exit=once(child,"exit");
const timer=setTimeout(()=>child.kill(),30000);
try {
  child.stdin.write(id+"\n"+key+"\n");
  await once(child.stdout,"data",{signal:AbortSignal.timeout(5000)});
  const words=["","单"," C++ ","C#","指针","𠀀","中文𠀀","unique_ptr","_","#","👩","İ","A\0B","重复重复","a1","。","++","漢字"];
  let seed=28;
  const sample=()=>Array.from({length:64},()=>words[(seed=(Math.imul(seed,1664525)+1013904223)>>>0)%words.length]).join("");
  const targets=[...words,"甲".repeat(501)+"乙","x".repeat(4999)+"中文",...Array.from({length:1000},sample)];
  const source=sample();
  delete process.env.KVALI_CORE_ID;
  const queries=[source,"","C++ 𠀀中文 指针","x".repeat(4999)+"中文","甲甲乙"];
  const baseline=await Promise.all(queries.map(q=>similarities(q,targets)));
  process.env.KVALI_CORE_ID=id;
  process.env.KVALI_CORE_KEY=key;
  for(const [i,q] of queries.entries()){
    const actual=await nativeSimilarity(q,targets);
    assert.deepEqual(actual,baseline[i]);
  }
  assert.equal(await nativeSimilarity(source,Array(900).fill("a".repeat(5000))),undefined);
  console.log("Matched",queries.length*targets.length,"scores and verified size limit");
  const corpus=Array.from({length:512},()=>Array.from({length:16},sample).join(" ").slice(0,4000));
  const current=corpus[0];
  const js=[],cpp=[];
  for(let i=0;i<7;i++){
    delete process.env.KVALI_CORE_ID;
    const start=performance.now();
    const expected=await similarities(current,corpus);
    const mid=performance.now();
    process.env.KVALI_CORE_ID=id;
    const actual=await nativeSimilarity(current,corpus);
    const end=performance.now();
    assert.deepEqual(actual,expected);
    js.push(mid-start);
    cpp.push(end-mid);
  }
  const median=times=>times.sort((a,b)=>a-b)[3].toFixed(2);
  console.log("512 documents, median ms TS",median(js),"C++ with IPC",median(cpp));
}finally{
  clearTimeout(timer);
  child.stdin.end();
  await exit;
}
