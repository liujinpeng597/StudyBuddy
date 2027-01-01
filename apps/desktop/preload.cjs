const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("kvali", {
  graph: (input) => ipcRenderer.invoke("kvali:graph", input),
  openFolder: (userId, create) => ipcRenderer.invoke("kvali:open-folder", userId, create),
  revealWorkspace: () => ipcRenderer.invoke("kvali:reveal-workspace"),
  update: (action) => ipcRenderer.invoke("kvali:update", action),
  onUpdate: (callback) => {
    const listen = (_event, state) => callback(state);
    ipcRenderer.on("kvali:update-status", listen);
    return () => ipcRenderer.removeListener("kvali:update-status", listen);
  },
});
