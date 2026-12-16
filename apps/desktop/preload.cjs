const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("kvali", {
  openFolder: (userId) => ipcRenderer.invoke("kvali:open-folder", userId),
});
