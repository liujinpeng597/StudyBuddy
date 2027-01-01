import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { nativeLinks } from "../../packages/db/src/links.ts";
import { resolveVaultLinks } from "../../apps/renderer/src/lib/server/vault-links.ts";

const id = randomBytes(24).toString("hex");
const key = randomBytes(64).toString("hex");
const child = spawn(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe", [], { windowsHide: true });
const exit = once(child, "exit");
const signal = AbortSignal.timeout(15000);
const timer = setTimeout(() => child.kill(), 20000);
try {
  child.stdin.write(id + "\n" + key + "\n");
  await once(child.stdout, "data", {signal});
  process.env.KVALI_CORE_ID = id;
  process.env.KVALI_CORE_KEY = key;
  for (const n of [8,1000,10000]) {
    const notes = Array.from({length:n},(_,i)=>({
      id:String(i),relative_path:"目录"+i+"/测试.md",title:i<2?"重名":"名字"+i,
      link_targets:["测试","名字3","名字3","重名","目录2/测试","不存在","目录"+i+"/测试"]
    }));
    notes[5].relative_path="测试.markdown";
    const rows = notes.map(note=>({path:note.relative_path.replace(/\.(md|markdown)$/i,""),title:note.title,links:note.link_targets}));
    const a=[],b=[];
    for(let i=0;i<8;i++){
      const start=performance.now();
      const map=resolveVaultLinks(notes);
      const expected=[map.get(String(i)).map(t=>+t.id),notes.filter(note=>map.get(note.id).some(t=>t.id===String(i))).map(t=>+t.id)];
      const mid=performance.now();
      const result=await nativeLinks(rows,i);
      const end=performance.now();
      assert.deepEqual(result,expected);
      a.push(mid-start); b.push(end-mid);
    }
    console.log(n,"TS and native milliseconds",a.map(x=>x.toFixed(2)).join(","),b.map(x=>x.toFixed(2)).join(","));
    if(n===10000){
      const samples=[];
      for(let i=0;i<12;i++){
        rows[8].links=i%2 ? ["名字3"] : ["不存在"];
        const start=performance.now();
        const actual=await nativeLinks(rows,8);
        samples.push(performance.now()-start);
        assert.deepEqual(actual[0],i%2?[3]:[]);
        assert.deepEqual(actual[1],[]);
      }
      console.log("12 single edits",samples.map(t=>t.toFixed(2)).join(","));
    }
  }

  // Reuse the same row objects so that accidental aliasing of the baseline fails.
  const rows=[
    {path:"A/网络",title:"协议",links:["新名","协议","网络"]},
    {path:"B/网络",title:"协议",links:["网络","网络","新名"]},
    {path:"入口",title:"入口",links:["协议","网络","A/网络","新名"]},
  ];
  function expected(input,i) {
    const notes=input.map((row,j)=>({id:String(j),relative_path:row.path+".md",title:row.title,link_targets:row.links}));
    const map=resolveVaultLinks(notes);
    return [map.get(String(i)).map(t=>+t.id),notes.filter(note=>map.get(note.id).some(t=>t.id===String(i))).map(t=>+t.id)];
  }
  let checks=0;
  async function check(input=rows) {
    for(let i=0;i<input.length;i++){
      assert.deepEqual(await nativeLinks(input,i),expected(input,i));
      checks++;
    }
  }
  await check();
  rows.push({path:"网络",title:"新名",links:["入口"]});
  await check();
  rows[1].title="独立";
  rows[0].links.splice(0,2,"入口");
  await check();
  rows.pop();
  await check();
  rows.reverse();
  await check();
  rows.splice(1,1);
  await check();
  const other=rows.map(row=>({...row,links:[]}));
  const reply=await Promise.all([nativeLinks(other,0),nativeLinks(rows,0)]);
  assert.deepEqual(reply,[expected(other,0),expected(rows,0)]);
  await check();
  let seed=42;
  const random=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n);
  for(let i=0;i<60;i++){
    const item={path:random(2)+"/"+random(5),title:String(random(4)),links:[String(random(7)),String(random(5))]};
    rows.splice(random(rows.length),rows.length>8?2:random(2),item);
    await check();
  }
  console.log("Incremental checks",checks,"plus concurrent snapshots passed");
} finally {
  clearTimeout(timer);
  child.stdin.end();
  await exit;
}
