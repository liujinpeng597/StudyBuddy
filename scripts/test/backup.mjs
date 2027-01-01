import assert from "node:assert/strict";
import { fork, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";


const dir = mkdtempSync(path.resolve(".runtime/kvali-backup-"));
const at = (...parts) => path.join(dir,...parts);

function native() {
  const exe = path.resolve(".runtime/search/Release/kvali-core.exe");
  const run = (...args) => execFileSync(exe,[...args,"-"],{cwd:dir}).toString().trim();
  mkdirSync(at("db","empty"),{recursive:true});
  mkdirSync(at("uploads"));
  writeFileSync(at("key"),randomBytes(32));
  const bytes = randomBytes(1048580);
  const id = n => String(1700000000000+n);
  for (let i=0;i<9;i++) {
    bytes[1048576]=i;
    writeFileSync(at("uploads","中文"),bytes);
    assert.equal(run("--backup",id(i),"base"),i===0?"3":"1");
  }
  assert.equal(run("--backup",id(9),"base"),"0");
  const files = readdirSync(at("backups-v1"));
  assert.equal(files.filter(f=>f.endsWith(".bak")).length,7);
  assert.equal(files.filter(f=>f.endsWith(".blk")).length,9);
  run("--restore",id(8),id(10));
  assert.deepEqual(readFileSync(at("recovered-"+id(10),"uploads","中文")),bytes);
  for (const f of files.filter(f=>f.endsWith(".blk"))) writeFileSync(at("backups-v1",f),"bad");
  assert.throws(()=>run("--restore",id(8),id(11)));
  assert.deepEqual(readFileSync(at("uploads","中文")),bytes);
}

async function session(test) {
  const exe = path.resolve(process.argv[2]);
  const web = path.join(path.dirname(exe),"resources/app/web");
  const token = randomBytes(32).toString("hex");
  const app = fork(path.join(web,"ops/desktop.mjs"),[web],{
    cwd:web,execPath:exe,execArgv:[],windowsHide:true,
    env:{...process.env,KVALI_DATA_DIR:dir,KVALI_BUNDLED:"1",KVALI_SESSION:token,
      KVALI_FOLDER_KEY:randomBytes(32).toString("hex"),ELECTRON_RUN_AS_NODE:"1"}
  });
  const exit = once(app,"exit");
  try {
    const [url] = await Promise.race([once(app,"message"),exit]);
    assert.equal(typeof url,"string");
    const headers = {origin:url,"x-kvali-session":token,"content-type":"application/json"};
    await test(async (route,body,method=body?"POST":"GET")=>{
      const res = await fetch(url+"/api/"+route,{headers,method,body:JSON.stringify(body)});
      assert.ok(res.ok,route+" "+res.status);
      return res.json();
    });
  } finally {
    if (app.connected) app.disconnect();
    await exit;
  }
}

async function desktop() {
  let route, second;
  const edit = async (api,content) => api(route,{content,baseChecksum:(await api(route)).note.checksum},"PATCH");
  await session(async api=>{
    route = "notes/"+(await api("notes",{name:"备份验证"})).note.id;
    await edit(api,"第一版");
  });
  await session(async api=>{
    const {status,ids} = await api("backups");
    assert.equal(status,"saved");
    assert.equal(ids.length,1);
    await edit(api,"第二版");
    await api("backups",{id:ids[0]});
    await api("backups",{id:null});
    assert.equal((await api("backups")).pending,"");
    await api("backups",{id:ids[0]});
  });
  await session(async api=>{
    const {status,ids} = await api("backups");
    assert.equal(status,"restored");
    assert.equal((await api(route)).note.content,"第一版");
    second=ids[0];
    await api("backups",{id:second});
  });
  await session(async api=>{
    assert.equal((await api("backups")).status,"restored");
    assert.equal((await api(route)).note.content,"第二版");
  });
}

try {
  if(process.argv[2]) await desktop();
  else native();
  console.log("Backup tests passed");
} finally {
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
