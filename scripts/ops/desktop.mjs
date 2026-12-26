import { fork } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openLocalDb } from "../dev/local-db.ts";

const bundled = process.env.KVALI_BUNDLED === "1";
if (!process.env.KVALI_SESSION) throw Error("请通过 Kvali 桌面程序启动");
const entry = bundled
  ? path.join(import.meta.dirname, "../start.mjs")
  : path.resolve(import.meta.dirname, "../dev/renderer.mjs");
const data =
  process.env.KVALI_DATA_DIR || path.join(process.env.LOCALAPPDATA || homedir(), "Kvali");
mkdirSync(data, { recursive: true, mode: 0o700 });
const root = realpathSync(data);
const id = createHash("sha256").update(root).digest("hex").slice(0, 24);
const lock = createServer((socket) => socket.destroy());
lock.listen(process.platform === "win32" ? "\\\\.\\pipe\\kvali-" + id : "\0kvali-" + id);
await once(lock, "listening").catch((error) => {
  if (error.code === "EADDRINUSE") {
    console.error("此数据目录已有 Kvali 实例运行");
    process.exit(2);
  }
  throw error;
});

const dbPath = path.join(root, "db");
const keyPath = path.join(root, "key");
if (!existsSync(dbPath) && !existsSync(keyPath)) {
  writeFileSync(keyPath, randomBytes(32), { flag: "wx", mode: 0o600 });
}
const key = readFileSync(keyPath);
if (key.length !== 32) throw Error("本地密钥损坏，请从备份恢复");

const { db, server } = await openLocalDb(dbPath);
const children = [];
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM", "disconnect"]) {
  process.once(signal, () => stop.abort());
}

async function listen(socket, port) {
  socket.listen(port, "127.0.0.1");
  await once(socket, "listening");
  return socket.address().port;
}

try {
  // pg appends /.s.PGSQL.<port> for socket hosts. Windows maps //./pipe to local IPC.
  let database;
  if (process.platform === "win32") {
    const pipe = "//./pipe/kvali-db-" + randomBytes(24).toString("hex");
    server.listen(pipe + "/.s.PGSQL.5432");
    await once(server, "listening");
    database = "postgresql://postgres@localhost:5432/postgres?host=" + encodeURIComponent(pipe);
  } else {
    database = "postgresql://postgres@127.0.0.1:" + (await listen(server, 0)) + "/postgres";
  }
  const { migrate } = await import("../../packages/db/src/migrate.ts");
  await migrate(database);
  const probe = createServer();
  const port = await listen(probe, 37626).catch((error) => {
    if (error.code !== "EADDRINUSE") throw error;
    return listen(probe, 0);
  });
  await new Promise((resolve) => probe.close(resolve));
  const url = "http://127.0.0.1:" + port;
  const env = {
    ...process.env,
    NODE_ENV: bundled ? "production" : "development",
    KVALI_DESKTOP: "1",
    KVALI_SEARCH_EXE: bundled ? path.join(import.meta.dirname, "kvali-search.exe")
      : path.resolve(import.meta.dirname, "../../.runtime/search/Release/kvali-search.exe"),
    STUDYBUDDY_TEST_MODE: "false",
    APP_URL: url,
    PORT: String(port),
    DATABASE_URL: database,
    WORKER_HEALTH_URL: "http://127.0.0.1:0/health",
    STORAGE_DRIVER: "local",
    LOCAL_STORAGE_PATH: path.join(root, "uploads"),
    SECRET_BOX_ACTIVE_KEY_ID: "local",
    SECRET_BOX_KEYS_JSON: JSON.stringify({ local: key.toString("base64") }),
    LOG_FILE: path.join(root, "kvali.log"),
    NEXT_TELEMETRY_DISABLED: "1",
  };
  function launch(file, execArgv) {
    const child = fork(file, { env, execArgv, windowsHide: true });
    children.push(child);
    child.once("error", (error) => stop.abort(error));
    child.once("exit", (code) => {
      if (file === entry && code === 23 && !stop.signal.aborted) process.exitCode = 23;
      if (!stop.signal.aborted) stop.abort(Error("服务意外退出 " + path.basename(file)));
    });
    return child;
  }
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(bundled ? 45000 : 120000)]);
  signal.throwIfAborted();
  const worker = bundled
    ? launch(path.join(import.meta.dirname, "worker.mjs"), [])
    : launch(path.resolve(import.meta.dirname, "../../apps/worker/src/index.ts"), [
        "--import",
        "tsx",
      ]);
  const ready = once(worker, "message", { signal });
  const renderer = launch(entry, []);
  renderer.on("message", (message) => {
    if (message === "import-queued" && worker.connected) worker.send(message);
  });
  await ready;
  while (
    !(
      await fetch(url + "/api/workspace", {
        method: "HEAD",
        headers: { "x-kvali-session": env.KVALI_SESSION ?? "" },
        signal,
      }).catch(() => null)
    )?.ok
  ) {
    await delay(150, undefined, { signal });
  }
  console.log("Kvali " + url);
  process.send?.(url);
  if (!stop.signal.aborted) await once(stop.signal, "abort");
  if (stop.signal.reason?.name !== "AbortError") throw stop.signal.reason;
} catch (error) {
  if (process.exitCode !== 23 && stop.signal.reason?.name !== "AbortError") throw stop.signal.reason ?? error;
} finally {
  stop.abort();
  await Promise.all(
    children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      if (child.connected) child.disconnect();
      const timeout = setTimeout(() => child.kill(), 5000);
      await exited;
      clearTimeout(timeout);
    }),
  );
  server.close();
  await db.close();
  lock.close();
}
