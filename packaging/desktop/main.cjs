const { app, BrowserWindow } = require("electron");
const { spawn } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");

const PORT = 47321;
let server;

function outputRoot() {
  if (app.isPackaged) return path.join(process.resourcesPath, "output");
  return path.resolve(__dirname, "../../.output");
}

function startServer() {
  const entry = path.join(outputRoot(), "server", "index.mjs");
  server = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NITRO_PORT: String(PORT),
      NITRO_HOST: "127.0.0.1",
      HOST: "127.0.0.1",
      PORT: String(PORT),
      VITE_GROK_EXTENSIONS: "0",
    },
    stdio: "inherit",
  });
}

function waitForServer() {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const req = http.get(`http://127.0.0.1:${PORT}/`, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => {
        if (Date.now() - started > 25000) reject(new Error("Crumb Rally server did not start"));
        else setTimeout(tick, 200);
      });
    };
    tick();
  });
}

function stopServer() {
  if (server && !server.killed) server.kill();
  server = undefined;
}

app.on("window-all-closed", () => {
  stopServer();
  app.quit();
});

app.on("before-quit", stopServer);

app.whenReady().then(async () => {
  startServer();
  await waitForServer();
  const win = new BrowserWindow({
    width: 420,
    height: 860,
    minWidth: 360,
    minHeight: 640,
    autoHideMenuBar: true,
    backgroundColor: "#140e0a",
    title: "Crumb Rally",
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  await win.loadURL(`http://127.0.0.1:${PORT}/`);
});
