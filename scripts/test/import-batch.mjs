import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { randomBytes,createHash } from "node:crypto";
import { readImportBatch } from "../../apps/worker/src/import-batch.ts";

const cwd = mkdtempSync(path.resolve(".runtime/批量 测试-"));
const id = randomBytes(24).toString("hex"), key = randomBytes(64).toString("hex");
const child = spawn(path.resolve(process.argv[2] ?? ".runtime/search/Release/kvali-core.exe"), [], { cwd, windowsHide: true });
const exit = once(child, "exit");
try {
  child.stdin.write(id+"\n"+key+"\n");
  await once(child.stdout,"data",{signal:AbortSignal.timeout(5000)});
  Object.assign(process.env,{KVALI_CORE_ID:id,KVALI_CORE_KEY:key,STORAGE_DRIVER:"local"});
  const docs = [Buffer.from("\ufeff# 中文🙂\r\n"),Buffer.alloc(5*1024*1024,65),Buffer.from("OK\n5 5\n"),Buffer.from("四")];
  function stage(bytes,i) {
    const storage_path = "users/demo/imports/job/"+i+"/示例.md";
    const file = path.join(cwd,"uploads",storage_path);
    mkdirSync(path.dirname(file),{recursive:true});
    writeFileSync(file,bytes);
    return {storage_path,checksum:createHash("sha256").update(bytes).digest("hex")};
  }
  const assets = docs.map(stage);
  assert.deepEqual(await readImportBatch(assets),docs);
  assert.equal(await readImportBatch([...assets,assets[0]]),undefined);
  assert.equal(await readImportBatch([assets[0],stage(Buffer.from("a\0b"),4)]),undefined);
  assert.equal(await readImportBatch([assets[2],{...assets[3],checksum:"0".repeat(64)}]),undefined);
  assert.equal(await readImportBatch([{...assets[0],storage_path:"users/../outside.md"}]),undefined);
  assert.deepEqual(await readImportBatch([assets[3],assets[0]]),[docs[3],docs[0]]);
  console.log("Batch framing, 5 MiB, invalid files, checksum, bounds and retry passed");
} finally {
  child.stdin.end();
  await exit;
  rmSync(cwd,{recursive:true,force:true,maxRetries:3});
}
