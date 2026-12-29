"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("CrumbLan", {
  startHost: json => ipcRenderer.send("crumb-lan:start-host", json),
  updateHost: json => ipcRenderer.send("crumb-lan:update-host", json),
  stopHost: () => ipcRenderer.send("crumb-lan:stop-host"),
  scan: () => ipcRenderer.sendSync("crumb-lan:scan"),
  drain: () => ipcRenderer.sendSync("crumb-lan:drain"),
  connect: (host, port) => ipcRenderer.send("crumb-lan:connect", host, port),
  hangup: () => ipcRenderer.send("crumb-lan:hangup"),
  send: json => ipcRenderer.send("crumb-lan:send", json),
  shout: json => ipcRenderer.send("crumb-lan:shout", json)
});
