import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHmac, randomBytes, randomUUID } from "node:crypto";

let owner;
if (!process.argv[2]?.endsWith(".exe")) throw Error("请传入 Kvali.exe 路径");
const dir = mkdtempSync(path.join(tmpdir(), "kvali-check-"));
const folderKey = randomBytes(32);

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
  assert.equal((await sync({ root, expires, signature })).added, 1);
  const graph = async (params) =>
    (await fetch(url + "/api/graph?" + new URLSearchParams(params), { headers })).json();
  const all = await graph({});
  assert.equal(all.nodes.length, 4);
  assert.equal(all.edges.length, 2);
  const folder = await graph({ folder: "知识目录" });
  assert.equal(folder.nodes.length, 3);
  const id = folder.nodes[0].noteId;
  assert.deepEqual((await graph({ note: id })).nodes, folder.nodes);
  async function search(q) {
    const response = await fetch(url + "/api/search?" + new URLSearchParams({q}), {headers});
    assert.equal(response.headers.get("X-Kvali-Search"), "native");
    return (await response.json()).results.some(hit => hit.id === "note-" + id);
  }
  assert.ok(await search("重启验证"));
  writeFileSync(file, "# 示例\n智能指针和 C++ 的 std::unique_ptr\n100%_ok");
  await sync({ action: "refresh" });
  assert.ok(await search("智能指针 unique_PTR"));
  assert.ok(await search("C++"));
  assert.ok(await search("100%_ok"));
  assert.ok(!(await search("重启验证")));
  const stream = await fetch(endpoint, { headers, signal: AbortSignal.timeout(12000) });
  assert.ok(stream.ok);
  const reader = stream.body.getReader();
  try {
    await reader.read();
    unlinkSync(file);
    const event = await reader.read();
    assert.match(new TextDecoder().decode(event.value), /data: changed/);
    assert.deepEqual((await sync({ action: "refresh" })).removed, [id]);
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
  const remove = ids => folderApi("DELETE", { path: "知识目录/临时", ids });
  assert.equal((await remove([])).status, 409);
  assert.equal((await remove([scoped.nodes[0].noteId])).status, 200);
  assert.equal((await graph({ folder: "知识目录/临时" })).nodes.length, 0);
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
  assert.ok((await graph({ folder: "知识目录/临时" })).nodes.length);
  console.log("Trash and restore passed");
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
let key;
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
      } else {
        assert.deepEqual(current, key);
        const response = await fetch(notes, { headers });
        const titles = (await response.json()).notes.map(note => note.title).sort();
        assert.deepEqual(titles, ["A", "重启验证"]);
      }
    } finally {
      if (app.connected) app.disconnect();
      assert.equal((await exit)[0], 0);
    }
  }
  console.log("Desktop restart check passed");
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
