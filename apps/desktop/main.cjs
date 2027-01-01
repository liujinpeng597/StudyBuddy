const { app, BrowserWindow, Menu, dialog, ipcMain } = require("electron");
const { fork } = require("node:child_process");
const { randomBytes, createHmac } = require("node:crypto");
const path = require("node:path");
const { registerUpdates } = require("./updates.cjs");

let window,
  service,
  closing = false;
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("will-quit", (event) => {
    if (!service) return;
    event.preventDefault();
    closing = true;
    if (service.connected) service.disconnect();
  });
  app.on("window-all-closed", () => app.quit());
  app.whenReady().then(() => {
    const dev = !app.isPackaged && process.env.KVALI_DEV_NODE;
    const root = dev ? path.resolve(__dirname, "../..") : path.join(__dirname, "web");
    const token = randomBytes(32).toString("hex");
    const core = { KVALI_CORE_ID: randomBytes(24).toString("hex"), KVALI_CORE_KEY: randomBytes(64).toString("hex") };
    const folderKey = randomBytes(32);
    service = fork(path.join(root, dev ? "scripts/ops/desktop.mjs" : "ops/desktop.mjs"), [root], {
      cwd: root,
      execPath: dev || process.execPath,
      execArgv: dev ? ["--import", "tsx"] : [],
      windowsHide: true,
      env: {
        ...process.env,
        ...core,
        KVALI_SESSION: token,
        KVALI_FOLDER_KEY: folderKey.toString("hex"),
        ...(dev
          ? { KVALI_DATA_DIR: path.join(app.getPath("userData"), "dev-data"), KVALI_BUNDLED: "" }
          : { ELECTRON_RUN_AS_NODE: "1", KVALI_BUNDLED: "1" }),
      },
    });
    service.once("error", (error) => dialog.showErrorBox("Kvali", error.message));
    service.once("exit", (code) => {
      service = null;
      if (!closing) dialog.showErrorBox("Kvali", code === 23
        ? "安装目录中的程序依赖发生冲突。请使用新版安装包原地升级，无需删除学习数据。"
        : "本地服务已停止，请检查数据目录和 kvali.log。");
      app.quit();
    });
    service.once("message", (url) => {
      if (closing) return;
      window = new BrowserWindow({
        width: 1320,
        height: 860,
        minWidth: 800,
        minHeight: 560,
        backgroundColor: "#fafbf9",
        autoHideMenuBar: true,
        title: "Kvali",
        icon: path.join(root, "apps/renderer/public/icons/kvali-192.png"),
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          preload: path.join(__dirname, "preload.cjs"),
        },
      });
      window.on("closed", () => {
        window = null;
      });
      const contents = window.webContents;
      contents.on("context-menu", (_event, params) => {
        if (!params.isEditable && !params.selectionText) return;
        const items = params.isEditable ? [
          ["undo", "撤销"], ["redo", "重做"], ["cut", "剪切"], ["copy", "复制"],
          ["paste", "粘贴"], ["pasteAndMatchStyle", "粘贴为纯文本"], ["selectAll", "全选"]
        ] : [["copy", "复制"]];
        Menu.buildFromTemplate(items.map(([role, label]) => ({ role, label }))).popup({ window });
      });
      const { openChannel } = require(dev ? "../../packages/db/src/core-channel.cjs" : "./core-channel.cjs");
      let layout;
      ipcMain.handle("kvali:graph", (event, input) => {
        if (event.senderFrame !== contents.mainFrame || new URL(contents.getURL()).origin !== url ||
            typeof input !== "string" || input.length > 4 * 1024 * 1024) return null;
        layout?.stop();
        return new Promise(resolve => {
          const channel = openChannel("graph", "", core);
          layout = channel;
          const timer = setTimeout(channel.stop, 5000);
          let result = "";
          channel.stdout.setEncoding("utf8").on("data", chunk => {
            result += chunk;
            if (result.length > 4 * 1024 * 1024) channel.stop();
          });
          channel.stdout.once("end", () => {
            clearTimeout(timer);
            const active = layout === channel;
            if (active) layout = null;
            resolve(active && result && result.length <= 4 * 1024 * 1024 ? result : null);
          });
          channel.stdin.end(input + "\n");
        });
      });
      window.once("closed", () => layout?.stop());
      const cancelRestart = registerUpdates(require("electron"), window, url);
      ipcMain.handle("kvali:reveal-workspace", async event => {
        if (event.senderFrame !== contents.mainFrame || new URL(contents.getURL()).origin !== url) return false;
        const response = await fetch(url+"/api/workspaces",{ headers: {"x-kvali-session":token} });
        const root = (await response.json()).find(item => item.active)?.root;
        if (!root || !(await require("node:fs/promises").lstat(root)).isDirectory()) return false;
        return !(await require("electron").shell.openPath(root));
      });
      ipcMain.handle("kvali:open-folder", async (event, userId, create) => {
        if (
          event.senderFrame !== contents.mainFrame ||
          new URL(contents.getURL()).origin !== url ||
          typeof userId !== "string"
        )
          return null;
        const result = await dialog.showOpenDialog(window, {
          title: create ? "选择新知识库的存放位置" : "打开知识文件夹",
          buttonLabel: create ? "在此创建" : "用 Kvali 管理",
          properties: ["openDirectory", "createDirectory"],
        });
        if (result.canceled || !result.filePaths.length) return null;
        const root = result.filePaths[0];
        const expires = Date.now() + 60000;
        const signature = createHmac("sha256", folderKey)
          .update(JSON.stringify([userId, root, expires]))
          .digest("hex");
        return { root, expires, signature };
      });
      contents.session.webRequest.onBeforeSendHeaders((request, done) => {
        const headers = request.requestHeaders;
        if (new URL(request.url).origin === url) headers["x-kvali-session"] = token;
        done({ requestHeaders: headers });
      });
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-navigate", (event, target) => {
        if (new URL(target).origin !== url) event.preventDefault();
      });
      contents.on("will-prevent-unload", (event) => {
        if (
          dialog.showMessageBoxSync(window, {
            message: "笔记尚未保存，确定离开？",
            buttons: ["继续编辑", "放弃更改"],
            cancelId: 0,
          }) === 1
        )
          event.preventDefault();
        else cancelRestart();
      });
      window.loadURL(url);
    });
  });
}
