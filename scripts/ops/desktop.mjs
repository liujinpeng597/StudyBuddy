import { execFileSync, fork, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { renameSync, unlinkSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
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
const home = realpathSync(data);
const id = createHash("sha256").update(home).digest("hex").slice(0, 24);
const lock = createServer((socket) => socket.destroy());
lock.listen(process.platform === "win32" ? "\\\\.\\pipe\\kvali-" + id : "\0kvali-" + id);
await once(lock, "listening").catch((error) => {
  if (error.code === "EADDRINUSE") {
    console.error("此数据目录已有 Kvali 实例运行");
    process.exit(2);
  }
  throw error;
});

const pointer = path.join(home, "backup-active");
const request = path.join(home, "backup-request");
const status = path.join(home, "backup-status");
const profile = existsSync(pointer) ? readFileSync(pointer,"utf8") : "base";
if (profile !== "base" && !/^\d{13}$/.test(profile)) throw Error("Invalid profile");
const root = profile === "base" ? home : path.join(home,"recovered-"+profile);
if (profile !== "base" && (realpathSync(root) !== root || !existsSync(path.join(root,"db")) ||
    !existsSync(path.join(root,"key")))) throw Error("Missing recovered profile");
// Do not replay a pending request after a crash.
if (existsSync(request)) unlinkSync(request);
const dbPath = path.join(root, "db");
const keyPath = path.join(root, "key");
if (!existsSync(dbPath) && !existsSync(keyPath)) {
  writeFileSync(keyPath, randomBytes(32), { flag: "wx", mode: 0o600 });
}
const key = readFileSync(keyPath);
if (key.length !== 32) throw Error("本地密钥损坏，请从备份恢复");

const { db, server } = await openLocalDb(dbPath);
const children = [];
let core;
const coreExe = bundled ? path.join(import.meta.dirname, "kvali-core.exe")
  : path.resolve(import.meta.dirname, "../../.runtime/search/Release/kvali-core.exe");

// Only the parent owns the control pipe. The C++ process never needs database
// credentials, the desktop session token or model keys.
function superviseCore(env, failures = 0) {
  if (stop.signal.aborted || process.platform !== "win32") return;
  const child = spawn(coreExe, [], {
    windowsHide: true, cwd: root, stdio: ["pipe", "ignore", "ignore"],
    env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP },
  });
  core = child;
  const started = Date.now();
  child.on("error", () => {}); // close also fires on spawn failure
  child.stdin.on("error", () => {});
  child.stdin.write(env.KVALI_CORE_ID + "\n" + env.KVALI_CORE_KEY + "\n");
  child.once("close", () => {
    if (stop.signal.aborted) return;
    const count = Date.now() - started > 15000 ? 0 : Math.min(failures + 1, 6);
    setTimeout(() => superviseCore(env, count), 250 * 2 ** count).unref();
  });
}
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM", "disconnect"]) {
  process.once(signal, () => stop.abort());
}

async function listen(socket, port) {
  socket.listen(port, "127.0.0.1");
  await once(socket, "listening");
  return socket.address().port;
}

let readyToBackup = false;
async function checkpoint() {
  if (!readyToBackup || process.platform !== "win32") return;
  const run = (...args) => execFileSync(coreExe, args, { cwd: home, windowsHide: true, timeout: 120000,
    env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP } });
  const save = (file, value) => {
    const tmp = file + "-" + randomBytes(8).toString("hex");
    writeFileSync(tmp, value, {flag:"wx"});
    renameSync(tmp, file);
  };
  let state = "backup-error";
  try {
    const selected = existsSync(request) ? readFileSync(request,"utf8") : "";
    if (selected) unlinkSync(request);
    run("--backup", String(Date.now()), profile, selected || "-");
    state = "saved";
    if (/^\d{13}$/.test(selected)) {
      state = "restore-error";
      const next = String(Date.now());
      run("--restore",selected,next,"-");
      const restored = path.join(home,"recovered-"+next);
      const copy = await openLocalDb(path.join(restored,"db"));
      try {
        await copy.db.query("SELECT count(*) FROM vault_notes");
        // Keep the recovered contents independent of later external edits.
        await copy.db.exec("DELETE FROM local_vaults");
      } finally { await copy.db.close(); }
      save(pointer,next);
      state = "restored";
    }
  } catch { console.error("Kvali",state); }
  try { save(status,state); } catch { console.error("Kvali backup status unavailable"); }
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
    KVALI_CORE_ID: process.env.KVALI_CORE_ID || randomBytes(24).toString("hex"),
    KVALI_CORE_KEY: process.env.KVALI_CORE_KEY || randomBytes(64).toString("hex"),
    KVALI_SEARCH_CACHE_ROOT: root,
    KVALI_BACKUP_HOME: home,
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
  superviseCore(env);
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
  readyToBackup = true;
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
  if (core?.pid && core.exitCode === null && core.signalCode === null) {
    const exited = once(core, "exit");
    core.stdin.end();
    const timeout = setTimeout(() => core.kill(), 3000);
    await exited;
    clearTimeout(timeout);
  }
  if (server.drain) await server.drain();
  else server.close();
  await db.close();
  await checkpoint();
  lock.close();
}
