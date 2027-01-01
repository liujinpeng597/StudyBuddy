import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomBytes} from "node:crypto";
import assert from "node:assert/strict";
import {treePlan} from "../../apps/renderer/src/lib/server/tree-plan.ts";
import {assembleTree, fallbackTree} from "../../apps/renderer/src/lib/server/tree.ts";

const id=randomBytes(24).toString("hex"),key=randomBytes(64).toString("hex");
const child=spawn(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe",[],{windowsHide:true});
const exit=once(child,"exit");
const timer=setTimeout(()=>child.kill(),30000);
try {
  child.stdin.write(id+"\n"+key+"\n");
  await once(child.stdout,"data",{signal:AbortSignal.timeout(5000)});
  process.env.KVALI_CORE_ID=id;
  process.env.KVALI_CORE_KEY=key;
  const check=async(folders,paths)=>{
    const notes=paths.map((relative_path,i)=>({relative_path,id:String(i),title:["乙","甲","甲","A"][i%4],changed:i%2===0}));
    const input=folders.concat(paths);
    const plan=await treePlan(input,folders.length);
    assert.ok(plan);
    assert.deepEqual(assembleTree(plan,notes),fallbackTree(folders,notes));
    assert.equal(await treePlan([...input],folders.length),plan);
    notes.reverse().forEach((n,i)=>{n.title="新"+i;n.changed=!n.changed;});
    notes.reverse();
    assert.deepEqual(assembleTree(plan,notes),fallbackTree(folders,notes));
  };
  await check(["库/空","库/空","//库///😀/","A","a"],["b.md","a.md","库/😀/a.md","库/😀/b.md","库/😀/c.md","库/新/𠀀/1.md/"]);
  await check(["x/y"],[]);
  await check([],["x/y"]);
  await check([],["x/z"]);
  await check([],["根.md","根2.md"]);
  assert.equal(await treePlan(["a\0b"],0),undefined);
  const paths=Array.from({length:10000},(_,i)=>"库/科目"+(i%25)+"/笔记"+(i%400)+"/第"+i+"篇.md");
  await check([],paths);
  const notes=paths.map((relative_path,i)=>({relative_path,id:String(i),title:"标题"+i,changed:false}));
  const times=[[],[],[]];
  for(let i=0;i<8;i++){
    paths[0]=notes[0].relative_path="库/"+i+".md";
    const t=performance.now();
    const expected=fallbackTree([],notes);
    const a=performance.now();
    const build=async()=>assembleTree(await treePlan(notes.map(n=>n.relative_path),0),notes);
    const cold=await build();
    const b=performance.now();
    const warm=await build();
    const c=performance.now();
    if(i) [a-t,b-a,c-b].forEach((ms,j)=>times[j].push(ms));
    assert.deepEqual(cold,expected);
    assert.deepEqual(warm,expected);
  }
  console.log("10000 notes median ms TS / native miss / hit",times.map(t=>t.sort((a,b)=>a-b)[3].toFixed(2)));
  delete process.env.KVALI_CORE_ID;
  assert.equal(await treePlan(paths,0),undefined);
} finally {
  clearTimeout(timer);
  child.stdin.end();
  await exit;
}
