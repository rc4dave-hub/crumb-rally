import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, ".output");
const publicDir = join(output, "public");
const entry = join(output, "server", "index.mjs");
const port = 47831;

const server = spawn(process.execPath, [entry], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    NITRO_PORT: String(port),
    HOST: "127.0.0.1",
    NITRO_HOST: "127.0.0.1",
    VITE_GROK_EXTENSIONS: "0",
  },
  stdio: "inherit",
});

let html;
try {
  const deadline = Date.now() + 30_000;
  let lastError;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`Nitro server exited with code ${server.exitCode}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (!response.ok) throw new Error(`Home page returned HTTP ${response.status}`);
      const type = response.headers.get("content-type") ?? "";
      if (!type.includes("text/html")) throw new Error(`Unexpected content type: ${type}`);
      html = await response.text();
      if (!html.includes("<html")) throw new Error("Home page response is not HTML");
      break;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  if (!html) throw new Error(`Could not render Android home page: ${lastError ?? "timed out"}`);
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(join(publicDir, "index.html"), html);
  console.log("[android-shell] Wrote .output/public/index.html");
} finally {
  server.kill("SIGTERM");
}
