import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomBytes} from "node:crypto";
import assert from "node:assert/strict";
import {reversePatch,restorePatch} from "../../packages/db/src/history.ts";

// Migrate a populated legacy table in memory. Nothing points at the user's profile.
const sql=file=>readFileSync(new URL("../../packages/db/migrations/"+file,import.meta.url),"utf8");
const db=new PGlite();
try {
  await db.exec("CREATE TABLE users(id uuid PRIMARY KEY); CREATE TABLE vault_notes(id uuid PRIMARY KEY)");
  await db.exec(sql("0028_note_history.sql"));
  await db.exec("INSERT INTO users VALUES(gen_random_uuid()); INSERT INTO vault_notes VALUES(gen_random_uuid())");
  await db.query("INSERT INTO vault_note_history(user_id,note_id,external,digest,prefix,suffix,delta) SELECT u.id,v.id,true,'test',3,3,$1 FROM users u,vault_notes v",[Buffer.from("旧🙂")]);
  const before=(await db.query("SELECT * FROM vault_note_history")).rows[0];
  await db.exec(sql("0030_history_encoding.sql"));
  const after=(await db.query("SELECT * FROM vault_note_history")).rows[0];
  assert.deepEqual(after,{...before,encoding:0});
  assert.equal(restorePatch(Buffer.from("abc新end"),after).toString(),"abc旧🙂end");
  console.log("Populated legacy history migration passed");
} finally { await db.close(); }

const id=randomBytes(24).toString("hex"), key=randomBytes(64).toString("hex");
const child=spawn(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe",[],{windowsHide:true});
const exit=once(child,"exit");
const timer=setTimeout(()=>child.kill(),45000);
try {
  child.stdin.write(id+"\n"+key+"\n");
  await once(child.stdout,"data",{signal:AbortSignal.timeout(5000)});
  process.env.KVALI_CORE_ID=id;
  process.env.KVALI_CORE_KEY=key;
  let checked=0;
  async function check(old,current,expected){
    const a=Buffer.from(old), b=Buffer.from(current);
    const patch=await reversePatch(a,b);
    assert.deepEqual(restorePatch(b,patch),a);
    if(expected!==undefined) assert.equal(patch.encoding,expected);
    checked++;
    return patch;
  }
  const middle="共同正文🙂，保留换行\r\n".repeat(6000);
  const a="甲\n"+middle+"上\n"+middle+"尾",b="乙\n"+middle+"下\n"+middle+"末";
  const patch=await check(a,b,1);
  assert.equal(patch.delta.readUInt32LE(),2);
  console.log("old single span bytes / new delta bytes",Buffer.byteLength(a)-patch.prefix-patch.suffix,patch.delta.length);
  for(const offset of [0,4,8,12]){
    const delta=Buffer.from(patch.delta);
    delta.writeUInt32LE(0xffffffff,offset);
    assert.equal(restorePatch(Buffer.from(b),{...patch,delta}),null);
  }
  await check("甲"+"🙂".repeat(500)+"X","乙"+"🙂".repeat(500)+"Z",1);
  await check("a".repeat(80000)+"\n"+middle+"A","b\n"+middle+"B",1);
  await check("a\n".repeat(600),"b\n".repeat(600),0);
  await check("",b,0);
  await check(b,"",0);
  await check("A".repeat(5242880),"A".repeat(5242879)+"B",0);
  const tiny=await check("a中b","a文b",0);
  assert.ok(tiny.prefix>0 && tiny.suffix>0);
  let seed=12;
  const pick=n=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n;
  const lines=()=>Array.from({length:pick(80)},()=>["a","重复🙂".repeat(12),"","长行".repeat(30),"C++","\r"][pick(6)]+"\n").join("");
  for(let i=0;i<200;i++)await check(lines(),lines());
  delete process.env.KVALI_CORE_ID;
  assert.deepEqual(restorePatch(Buffer.from(b),patch),Buffer.from(a));
  await check(a,b,0);
  console.log("Byte-exact round trips",checked);
} finally {
  clearTimeout(timer);
  child.stdin.end();
  await exit;
}
