const { createHash } = require("node:crypto");
const { createReadStream, createWriteStream } = require("node:fs");
const { mkdir, mkdtemp, rm, readdir } = require("node:fs/promises");
const { pipeline } = require("node:stream/promises");
const { spawn } = require("node:child_process");
const path = require("node:path");

const repo = "liujinpeng597/StudyBuddy";
const latest = "https://api.github.com/repos/" + repo + "/releases/latest";
const versionPattern = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;

function selectRelease(release, current) {
  const version = release.tag_name?.replace(/^v/, "");
  if (
    release.draft ||
    release.prerelease ||
    !versionPattern.test(version) ||
    !versionPattern.test(current)
  )
    return null;
  const parts = current.split(".").map(Number);
  const diff = version
    .split(".")
    .map((v, i) => Number(v) - parts[i])
    .find(Boolean);
  if (!diff || diff < 0) return null;
  const name = "Kvali-Setup-" + version + "-x64.exe";
  const asset = release.assets.find((a) => a.name === name && a.state === "uploaded");
  const url = "https://github.com/" + repo + "/releases/download/" + release.tag_name + "/" + name;
  if (
    !asset ||
    asset.browser_download_url !== url ||
    !/^sha256:[0-9a-f]{64}$/.test(asset.digest) ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > 1024 ** 3
  ) {
    throw Error("版本缺少可验证的 Windows 安装包");
  }
  return { version, name, size: asset.size, digest: asset.digest, url };
}

async function checkRelease(current, request) {
  const response = await request(latest, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Kvali/" + current },
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw Error("检查更新失败");
  return selectRelease(await response.json(), current);
}

async function verify(file, asset) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    size += chunk.length;
    hash.update(chunk);
  }
  if (size !== asset.size || "sha256:" + hash.digest("hex") !== asset.digest)
    throw Error("更新包校验失败");
}

async function download(asset, cache, request, progress) {
  await mkdir(cache, { recursive: true });
  const dir = await mkdtemp(path.join(cache, "release-"));
  const file = path.join(dir, asset.name);
  try {
    const response = await request(asset.url, {
      credentials: "omit",
      signal: AbortSignal.timeout(20 * 60000),
    });
    if (!response.ok || !response.body) throw Error("下载失败");
    let received = 0;
    let percent = 0;
    await pipeline(
      response.body,
      async function* (source) {
        for await (const chunk of source) {
          received += chunk.length;
          if (received > asset.size) throw Error("下载大小异常");
          const next = Math.min(99, Math.floor((received * 100) / asset.size));
          if (next > percent) {
            percent = next;
            progress(percent);
          }
          yield chunk;
        }
      },
      createWriteStream(file, { flags: "wx" }),
    );
    await verify(file, asset);
    return file;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

function registerUpdates({ app, dialog, ipcMain, net }, window, origin) {
  const current = app.getVersion();
  const contents = window.webContents;
  const cache = path.join(app.getPath("userData"), "updates");
  const request = (url, options) => net.fetch(url, options);
  let asset,
    file,
    busy = false,
    restart = false;
  let state = { phase: "idle", current };
  function publish(phase, progress) {
    state = { phase, current, version: asset?.version, progress };
    if (!contents.isDestroyed()) contents.send("kvali:update-status", state);
  }
  async function check() {
    if (busy || file || !app.isPackaged) return;
    busy = true;
    publish("checking");
    try {
      asset = await checkRelease(current, request);
      publish(asset ? "available" : asset === undefined ? "unpublished" : "latest");
    } catch {
      publish("check-error");
    } finally {
      busy = false;
    }
  }
  async function install() {
    if (!asset || busy || !app.isPackaged) return;
    busy = true;
    try {
      if (!file) {
        publish("downloading", 0);
        file = await download(asset, cache, request, (p) => publish("downloading", p));
      }
      publish("ready");
      if (contents.isDestroyed()) return;
      const choice = await dialog.showMessageBox(window, {
        type: "info",
        title: "Kvali 更新",
        message: "Kvali " + asset.version + " 已下载并校验",
        detail: "请先保存笔记。重启后会在原安装目录完成更新。",
        buttons: ["重启并更新", "稍后"],
        defaultId: 0,
        cancelId: 1,
      });
      if (choice.response !== 0 || contents.isDestroyed()) return;
      await verify(file, asset);
      restart = true;
      window.close();
    } catch {
      file = undefined;
      publish("download-error");
    } finally {
      busy = false;
    }
  }
  ipcMain.handle("kvali:update", async (event, action) => {
    if (event.senderFrame !== contents.mainFrame || new URL(contents.getURL()).origin !== origin)
      return;
    if (action === "check") await check();
    if (action === "install") await install();
    return state;
  });
  const cancelRestart = () => {
    restart = false;
  };
  if (!app.isPackaged) return cancelRestart;
  const startup = setTimeout(check, 3500);
  const repeat = setInterval(check, 6 * 60 * 60 * 1000);
  window.on("closed", () => {
    clearTimeout(startup);
    clearInterval(repeat);
    if (!restart || !file) return;
    // will-quit waits for the local database and worker to stop first.
    app.once("quit", () => {
      const child = spawn(file, ["/S", "/UPDATE", "/D=" + path.dirname(process.execPath)], {
        detached: true,
        argv0: '"' + file + '"',
        windowsVerbatimArguments: true,
        stdio: "ignore",
        cwd: path.dirname(file),
      });
      child.unref();
    });
  });
  // Each download has a private directory. Never reuse an old executable.
  readdir(cache, { withFileTypes: true })
    .then((entries) =>
      Promise.all(
        entries
          .filter((e) => e.isDirectory() && /^release-[a-zA-Z0-9]{6}$/.test(e.name))
          .map((e) => rm(path.join(cache, e.name), { recursive: true, force: true })),
      ),
    )
    .catch(() => {});
  return cancelRestart;
}

module.exports = { registerUpdates, selectRelease, checkRelease, download, verify };
