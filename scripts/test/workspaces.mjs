import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes, createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = mkdtempSync(path.resolve(".runtime/kvali-workspaces-"));
const at = (...parts) => path.join(dir, ...parts);

const key = randomBytes(32);
async function session(test, binary = process.argv[2]) {
  const exe = path.resolve(binary);
  const web = path.join(path.dirname(exe), "resources/app/web");
  const token = randomBytes(32).toString("hex");
  const app = fork(path.join(web, "ops/desktop.mjs"), [web], {
    cwd: web,
    execPath: exe,
    execArgv: [],
    windowsHide: true,
    env: {
      ...process.env,
      KVALI_DATA_DIR: dir,
      KVALI_BUNDLED: "1",
      KVALI_SESSION: token,
      KVALI_FOLDER_KEY: key.toString("hex"),
      ELECTRON_RUN_AS_NODE: "1",
    },
  });
  const exit = once(app, "exit");
  try {
    const [url] = await Promise.race([once(app, "message"), exit]);
    assert.equal(typeof url, "string");
    const headers = { origin: url, "x-kvali-session": token, "content-type": "application/json" };
    await test(async (route, body, method = body ? "POST" : "GET") => {
      const res = await fetch(url + "/api/" + route, {
        headers,
        method,
        body: JSON.stringify(body),
      });
      if (!res.ok) throw Error(route + " " + res.status + " " + (await res.text()));
      return res.json();
    });
  } finally {
    if (app.connected) app.disconnect();
    await exit;
  }
}

function grant(current, root) {
  const expires = Date.now() + 60000;
  const signature = createHmac("sha256", key)
    .update(JSON.stringify([current, root, expires]))
    .digest("hex");
  return { action: "open", current, root, expires, signature };
}
try {
  let first, second, note;
  const original = at("旧库");
  mkdirSync(original);
  writeFileSync(at("旧库", "原文.md"), "测试内容");
  await session(async (api) => {
    first = (await api("workspace")).id;
    await api("vault/local", grant(first, original));
    note = (await api("notes")).notes[0].id;
  }, process.argv[3] || process.argv[2]);
  await session(async (api) => {
    assert.equal((await api("workspaces"))[0].id, first);
    await assert.rejects(api("workspaces", { ...grant(first, dir), name: "../x" }), /400/);
    await assert.rejects(api("workspaces", { ...grant(first, original), name: "嵌套" }), /400/);
    await assert.rejects(
      api("workspaces", { ...grant(first, dir), signature: "0".repeat(64) }),
      /403/,
    );
    second = (await api("workspaces", { ...grant(first, dir), name: "新库" })).id;
    assert.notEqual(first, second);
    assert.deepEqual((await api("notes")).notes, []);
    await assert.rejects(api("notes/" + note), /404/);
    await api("notes", { parentPath: "新库", name: "第二篇" });
    assert.equal(readFileSync(at("新库", "第二篇.md"), "utf8"), "");
    await assert.rejects(api("workspaces", { action: "switch", current: first, id: first }), /409/);
  });
  await session(async (api) => {
    assert.equal((await api("workspace")).id, second);
    assert.equal((await api("notes")).notes[0].title, "第二篇");
    await api("workspaces", { action: "switch", current: second, id: first });
    assert.equal((await api("notes/" + note)).note.content, "测试内容");
    await api("workspaces", { action: "hide", current: first, id: second });
    assert.equal((await api("workspaces")).length, 1);
    assert.equal((await api("workspaces", grant(first, at("新库")))).id, second);
    assert.equal((await api("workspaces")).length, 2);
    const external = at("外部笔记");
    mkdirSync(external);
    writeFileSync(at("外部笔记", "原文.md"), "同名文件，独立内容");
    await assert.rejects(api("workspaces", { ...grant(second, dir), name: "外部笔记" }), /400/);
    assert.equal((await api("workspace")).id, second);
    const third = (await api("workspaces", grant(second, external))).id;
    const imported = (await api("notes")).notes;
    assert.equal(imported.length, 1);
    assert.notEqual(imported[0].id, note);
    assert.equal((await api("notes/" + imported[0].id)).note.content, "同名文件，独立内容");
    assert.equal((await api("workspaces", grant(third, original))).id, first);
    assert.equal((await api("workspaces")).length, 3);
    assert.equal(readFileSync(at("旧库", "原文.md"), "utf8"), "测试内容");
  });
  console.log("Workspace migration, isolation, restart, switch, hide and reopen passed");
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
