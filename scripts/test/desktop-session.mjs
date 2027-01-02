import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes, createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";

export const dir = mkdtempSync(path.resolve(".runtime/kvali-workspaces-"));
export const at = (...parts) => path.join(dir, ...parts);

const key = randomBytes(32);
export async function session(test, binary = process.argv[2]) {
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
    await test(
      async (route, body, method = body ? "POST" : "GET") => {
        const res = await fetch(url + "/api/" + route, {
          headers,
          method,
          body: JSON.stringify(body),
        });
        if (!res.ok) throw Error(route + " " + res.status + " " + (await res.text()));
        return res.json();
      },
      url,
      token,
    );
  } finally {
    if (app.connected) app.disconnect();
    await exit;
  }
}

export function grant(current, root) {
  const expires = Date.now() + 60000;
  const signature = createHmac("sha256", key)
    .update(JSON.stringify([current, root, expires]))
    .digest("hex");
  return { action: "open", current, root, expires, signature };
}

export function cleanup() {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
