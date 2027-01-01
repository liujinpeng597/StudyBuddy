import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHmac, randomBytes, randomUUID } from "node:crypto";

let owner;
if (!process.argv[2]?.endsWith(".exe")) throw Error("请传入 Kvali.exe 路径");
const dir = mkdtempSync(path.join(tmpdir(), "kvali-check-"));
const folderKey = randomBytes(32);

let savedGraph;
const batchTitles = Array.from({length:20}, (_,i) => i === 1 ? "批量0 (2)" : "批量" + i);
async function batchImport(url, headers) {
  const imports = url + "/api/imports";
  const job = imports + "/" + (await (await fetch(imports,{method:"POST",headers,body:"{}"})).json()).id;
  const docs = batchTitles.map((_,i) => "# 标题 " + i + "\r\n智能指针🙂 RAII 第" + i + "篇\n" + (i===3 ? "额外内容".repeat(10000) : ""));
  async function upload(i) {
    const name = (i === 1 ? batchTitles[0] : batchTitles[i]) + ".md";
    const form = new FormData();
    form.set("file", new File([docs[i]],name,{type:"text/markdown"}));
    form.set("path", name);
    return fetch(job + "/assets",{method:"POST",headers:{origin:url,"x-kvali-session":headers["x-kvali-session"]},body:form});
  }
  const metrics = async () => (await (await fetch(url+"/api/performance",{headers})).json()).operations.importBatch.count;
  const before = await metrics();
  for (let i=0; i<docs.length; i++) {
    assert.ok((await upload(i)).ok);
    if (i===0) assert.equal((await upload(i)).ok,false);
  }
  assert.ok((await fetch(job+"/submit",{method:"POST",headers})).ok);
  const signal = AbortSignal.timeout(45000);
  for (;;) {
    const data = await (await fetch(job,{headers,signal})).json();
    assert.notEqual(data.status,"failed",data.errorMessage);
    if (data.status !== "completed") { await delay(200); continue; }
    const notes = data.summary.notesCreated;
    assert.deepEqual(notes.map(n=>n.title),batchTitles);
    for (const [i,n] of notes.entries()) {
      const detail = await (await fetch(url+"/api/notes/"+n.id,{headers})).json();
      assert.equal(detail.note.content,docs[i]);
    }
    break;
  }
  assert.equal(await metrics()-before,5);
  console.log("20-file import, five native batches, duplicate rejection, conflict names and exact contents passed");
}
async function checkFolder(url, headers, userId) {
  const root = path.join(dir, "知识目录");
  mkdirSync(root);
  const file = path.join(root, "示例.md");
  writeFileSync(file, "# 示例\n## 章节\n### 子章节\n[[重启验证]]");
  const expires = Date.now() + 60000;
  const signature = createHmac("sha256", folderKey)
    .update(JSON.stringify([userId, root, expires]))
    .digest("hex");
  const endpoint = url + "/api/vault/local";
  const sync = async (body) => {
    const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(body) });
    assert.ok(response.ok);
    return response.json();
  };
  const initialScan = await sync({ root, expires, signature });
  assert.equal(initialScan.added, 1);
  assert.equal(initialScan.nativeScans, 1);
  console.log("Native vault scan passed");
  const graph = async (params) =>
    (await fetch(url + "/api/graph?" + new URLSearchParams(params), { headers })).json();
  const all = await graph({});
  assert.equal(all.nodes.length, 4);
  assert.equal(all.edges.length, 2);
  const folder = await graph({ folder: "知识目录" });
  assert.equal(folder.nodes.length, 3);
  const id = folder.nodes[0].noteId;
  assert.deepEqual((await graph({ note: id })).nodes, folder.nodes);
  async function search(q, expected = id) {
    const response = await fetch(url + "/api/search?" + new URLSearchParams({q}), {headers});
    assert.equal(response.headers.get("X-Kvali-Search"), "native");
    return (await response.json()).results.some(hit => hit.id === "note-" + expected);
  }
  assert.ok(await search("重启验证"));
  writeFileSync(file, "# 示例\n智能指针和 C++ 的 std::unique_ptr 用于内存管理\n100%_ok");
  assert.equal((await sync({ action: "refresh" })).nativeScans, 1);
  assert.ok(await search("智能指针 unique_PTR"));
  assert.ok(await search("智能指针内存管理"));
  assert.ok(await search("C++"));
  assert.ok(await search("100%_ok"));
  assert.ok(!(await search("重启验证")));
  const history = url + "/api/notes/" + id + "/history";
  const { versions } = await (await fetch(history, { headers })).json();
  assert.equal(versions[0].external, true);
  const preview = await (await fetch(history + "?version=" + versions[0].version, { headers })).json();
  assert.equal(preview.content, "# 示例\n## 章节\n### 子章节\n[[重启验证]]");
  assert.ok(preview.ops.includes("+") && preview.ops.includes("-"));
  const latest = readFileSync(file, "utf8");
  const restore = item => fetch(url + "/api/notes/" + id, {
    headers, method:"PATCH", body:JSON.stringify({ content:item.content, baseChecksum:item.checksum }),
  });
  writeFileSync(file, "磁盘尚未同步");
  assert.equal((await restore(preview)).status, 409);
  assert.equal(readFileSync(file,"utf8"), "磁盘尚未同步");
  assert.equal((await (await fetch(history, { headers })).json()).versions.length, versions.length);
  writeFileSync(file, latest);
  assert.equal((await restore(preview)).status, 200);
  assert.equal(readFileSync(file,"utf8"), preview.content);
  const undo = (await (await fetch(history, { headers })).json()).versions[0];
  const original = await (await fetch(history + "?version=" + undo.version, { headers })).json();
  assert.equal((await restore(original)).status, 200);
  assert.equal(readFileSync(file,"utf8"), latest);
  console.log("External edit history, native diff, conflicts and disk restore passed");
  const stream = await fetch(endpoint, { headers, signal: AbortSignal.timeout(30000) });
  assert.ok(stream.ok);
  const reader = stream.body.getReader();
  try {
    await reader.read();
    async function nextChange(count) {
      const event = await reader.read();
      assert.match(new TextDecoder().decode(event.value), /data: changed/);
      const result = await sync({ action: "changes" });
      assert.equal(result.incrementalFiles, count);
      return result;
    }
    await nextChange(0); // watcher ready, reconcile the startup gap
    writeFileSync(file, "# 示例\n智能指针 增量更新");
    assert.deepEqual((await nextChange(1)).updatedIds, [id]);
    assert.ok(await search("增量更新"));
    const renamed = path.join(root, "新名称.markdown");
    renameSync(file, renamed);
    assert.equal((await nextChange(2)).renamed[0].id, id);
    writeFileSync(file, "# 新内容\n## 独占指针\nRAII 释放资源 unique_ptr\n## 资源回收\nunique_ptr 释放资源 RAII");
    assert.equal((await nextChange(1)).added, 1);
    const related = (await graph({ folder: "知识目录" })).edges.filter(edge => edge.type === "related");
    assert.ok(related.some(edge => edge.evidence.includes("共同关键词") && edge.source.includes("::section:")));
    console.log("Packaged graph relations passed");
    unlinkSync(file);
    unlinkSync(renamed);
    const removed = (await nextChange(2)).removed;
    assert.equal(removed.length, 2);
    assert.ok(removed.includes(id));
    console.log("Native incremental sync passed");
    assert.equal((await graph({ note: id })).nodes.length, 0);
    assert.ok(!(await search("智能指针")));
    console.log("Native note search, edit and deletion passed");
  } finally {
    await reader.cancel();
  }
  const folderApi = (method, data) => fetch(url + "/api/folders", {
    method, headers, body: JSON.stringify(data)
  });
  assert.equal((await folderApi("DELETE", { path: "知识目录", ids: [] })).status, 409);
  assert.equal((await folderApi("POST", { parentPath: "知识目录", name: "临时" })).status, 201);
  const sub = path.join(root, "临时");
  writeFileSync(path.join(sub, "A.md"), "# A\n## 一级\n[[#末尾]]\n## 中间\n###### 末尾");
  await sync({ action: "refresh" });
  const scoped = await graph({ folder: "知识目录/临时" });
  assert.equal(scoped.edges.filter(e => e.type === "reference").length, 1);
  const subId = scoped.nodes[0].noteId;
  assert.ok(await search("末尾", subId));
  const remove = ids => folderApi("DELETE", { path: "知识目录/临时", ids });
  assert.equal((await remove([])).status, 409);
  assert.equal((await remove([scoped.nodes[0].noteId])).status, 200);
  assert.equal((await graph({ folder: "知识目录/临时" })).nodes.length, 0);
  assert.ok(!(await search("末尾", subId)));
  console.log("Folder watcher, deletion and scoped graph passed");
  const trash = url + "/api/trash";
  const { entries } = await (await fetch(trash, { headers })).json();
  const deleted = entries.find(item => item.relative === "知识目录/临时");
  assert.ok(deleted?.folder);
  const restored = await fetch(trash, {
    method: "POST", headers, body: JSON.stringify({ action: "restore", keys: [deleted.key] })
  });
  assert.equal(restored.status, 200);
  assert.match(readFileSync(path.join(sub, "A.md"), "utf8"), /###### 末尾/);
  const restoredGraph = await graph({ folder: "知识目录/临时" });
  assert.ok(restoredGraph.nodes.length);
  assert.ok(await search("末尾", restoredGraph.nodes[0].noteId));
  console.log("Incremental search across trash and restore passed");
}
function start(token) {
  const exe = path.resolve(process.argv[2]);
  const web = path.join(path.dirname(exe), "resources/app/web");
  return fork(path.join(web, "ops/desktop.mjs"), [web], {
    cwd: web,
    execPath: exe,
    execArgv: [],
    windowsHide: true,
    env: {
      ...process.env,
      KVALI_DATA_DIR: dir,
      KVALI_BUNDLED: "1",
      KVALI_SESSION: token,
      KVALI_FOLDER_KEY: folderKey.toString("hex"),
      ELECTRON_RUN_AS_NODE: "1",
    },
  });
}
let key, previousIndex;
async function checkSearchRestart(url, headers) {
  const endpoint = url + "/api/search?" + new URLSearchParams({q: "桌面导入测试"});
  // The native process writes changed shards after replying. A second request
  // on the same pipe is a barrier before checking the encrypted files.
  for (let i = 0; i < 2; i++) {
    const response = await fetch(endpoint, { headers });
    assert.equal(response.headers.get("X-Kvali-Search"), "native");
    assert.ok((await response.json()).results.some(hit => hit.id.startsWith("note-")));
  }
  const folder = readdirSync(dir).find(name => name.startsWith("search-v1-"));
  assert.ok(folder);
  const cache = path.join(dir, folder);
  const files = readdirSync(cache).filter(name => name.endsWith(".idx")).sort();
  assert.ok(files.length);
  const index = files.map(name => readFileSync(path.join(cache, name)));
  if (previousIndex) {
    assert.deepEqual(index, previousIndex);
    console.log("Encrypted search index reused after desktop restart");
  }
  previousIndex = index;
}
try {
  for (const action of ["setup", "restart"]) {
    const token = randomUUID();
    const app = start(token);
    const exit = once(app, "exit");
    try {
      const [url] = await Promise.race([once(app, "message"), exit]);
      assert.match(url, /^http:\/\/127\.0\.0\.1:/);
      const headers = { origin: url, "content-type": "application/json" };

      assert.equal((await fetch(url + "/api/notes")).status, 403);
      headers["x-kvali-session"] = token;
      assert.equal(
        (
          await fetch(url + "/api/notes", {
            method: "POST",
            headers: { ...headers, origin: "https://example.org" },
          })
        ).status,
        403,
      );
      const workspace = await fetch(url + "/api/workspace", { headers });
      assert.equal(workspace.status, 200);
      const { id } = await workspace.json();
      assert.ok(id);
      if (owner) assert.equal(id, owner);
      owner = id;
      const notes = url + "/api/notes";
      const current = readFileSync(path.join(dir, "key"));
      if (action === "setup") {
        key = current;
        const duplicate = start(token);
        assert.equal((await once(duplicate, "exit", { signal: AbortSignal.timeout(10000) }))[0], 2);
        const imports = url + "/api/imports";
        const created = await fetch(imports, { method: "POST", headers, body: "{}" });
        assert.ok(created.ok);
        const job = imports + "/" + (await created.json()).id;
        const body = new FormData();
        body.set(
          "file",
          new File(["# 重启验证\n\n桌面导入测试"], "重启验证.md", { type: "text/markdown" }),
        );
        body.set("path", "重启验证.md");
        assert.ok(
          (
            await fetch(job + "/assets", {
              method: "POST",
              headers: { origin: url, "x-kvali-session": token },
              body,
            })
          ).ok,
        );
        const submitted = Date.now();
        assert.ok((await fetch(job + "/submit", { method: "POST", headers })).ok);
        const signal = AbortSignal.timeout(15000);
        while (true) {
          const result = await fetch(job, { headers, signal });
          assert.ok(result.ok);
          const { status, errorMessage } = await result.json();
          if (status === "completed") {
            console.log("Import completed in", Date.now() - submitted, "ms");
            break;
          }
          assert.notEqual(status, "failed", errorMessage);
          await delay(250);
        }
        await checkFolder(url, headers, owner);
        await batchImport(url, headers);
      } else {
        assert.deepEqual(current, key);
        const response = await fetch(notes, { headers });
        const titles = (await response.json()).notes.map(note => note.title).sort();
        assert.deepEqual(titles, ["A", "重启验证", ...batchTitles].sort());
      }
      const graphReply = await fetch(url + "/api/graph", { headers });
      const graphData = await graphReply.json();
      if (action === "setup") {
        savedGraph = graphData;
      } else {
        assert.deepEqual(graphData, savedGraph);
        const count = graphData.nodes.filter(node => node.kind === "note").length;
        assert.ok(count > 0);
        assert.equal(graphReply.headers.get("x-kvali-graph-hits"), String(count));
        console.log("Encrypted graph fragments reused after restart:", count);
      }
      await checkSearchRestart(url, headers);
      const metrics = await fetch(url + "/api/performance", { headers });
      assert.equal(metrics.status, 200);
      assert.equal(metrics.headers.get("cache-control"), "no-store");
      const perf = await metrics.json();
      assert.ok(perf.rss > 0 && perf.peak >= perf.rss && perf.processors > 0);
      assert.ok(perf.cache.bytes <= perf.cache.budget && perf.operations.search.count > 0);
      assert.ok(perf.operations.graphCache.count > 0);
      for (const op of Object.values(perf.operations)) assert.ok(op.p95 >= op.p50);
      console.log("Native performance metrics passed");
    } finally {
      if (app.connected) app.disconnect();
      assert.equal((await exit)[0], 0);
    }
  }
  console.log("Desktop restart check passed");
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
