import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const credentials = { email: "test@example.org", password: randomUUID() };
if (!process.argv[2]?.endsWith(".exe")) throw Error("请传入 Kvali.exe 路径");
const dir = mkdtempSync(path.join(tmpdir(), "kvali-check-"));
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
      ELECTRON_RUN_AS_NODE: "1",
    },
  });
}
let key;
try {
  for (const action of ["setup", "login"]) {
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
          await fetch(url + "/api/auth/logout", {
            method: "POST",
            headers: { ...headers, origin: "https://example.org" },
          })
        ).status,
        403,
      );
      const auth = await fetch(url + "/api/auth/" + action, {
        method: "POST",
        headers,
        body: JSON.stringify(credentials),
      });
      assert.equal(auth.status, 200);
      headers.cookie = auth.headers.get("set-cookie").split(";")[0];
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
              headers: { cookie: headers.cookie, origin: url, "x-kvali-session": token },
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
      } else {
        assert.deepEqual(current, key);
        const response = await fetch(notes, { headers });
        assert.equal((await response.json()).notes[0].title, "重启验证");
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
