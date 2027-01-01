// Serve only this run's explicit fixtures. No driver downloads, user profile
// or remote debugging endpoint. Both tests and benchmarks use the same path.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));

function chrome() {
  const override = process.env.CHROME_BIN || process.env.CHROME_PATH;
  if (override) return override;
  const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"];
  const paths = (process.env.PATH ?? "")
    .split(delimiter)
    .flatMap((dir) => names.map((name) => join(dir, name)));
  const binary = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    join(process.env.HOME ?? "", "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    join(process.env.PROGRAMFILES ?? "", "Google/Chrome/Application/chrome.exe"),
    join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
    "/snap/bin/chromium",
    ...paths,
  ].find(existsSync);
  if (!binary) throw new Error("Chrome or Chromium is required. Set CHROME_BIN.");
  return binary;
}

export async function inChrome(entry, files, paths = {}) {
  const binary = chrome();
  const fixtures = new Map([
    [
      "/",
      [
        "text/html",
        `<!doctype html><meta charset="utf-8"><script type="module" src="/${entry}"></script>`,
      ],
    ],
  ]);
  for (const file of [entry, ...files, "host/index.mjs", "host/generated.mjs"]) {
    fixtures.set(`/${file}`, [
      file.endsWith(".wasm") ? "application/wasm" : "text/javascript",
      readFileSync(paths[file] ?? join(root, file)),
    ]);
  }
  const { promise, resolve, reject } = Promise.withResolvers();
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/result") {
      let data = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        data += chunk;
        if (data.length > 1024 * 1024) {
          req.destroy();
          reject(new Error("Oversized Chrome report"));
        }
      });
      req.on("end", () => {
        res.writeHead(204).end();
        try {
          const result = JSON.parse(data);
          if (result.error) throw new Error(result.error);
          resolve(result);
        } catch (error) {
          reject(error);
        }
      });
      return;
    }
    const asset = fixtures.get(req.url);
    if (!asset || req.method !== "GET") return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": asset[0], "Cache-Control": "no-store" }).end(asset[1]);
  });
  const profile = mkdtempSync(join(tmpdir(), "web-sys-chrome-"));
  let child,
    timeout,
    log = "";
  const stop = (signal) => {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  const cleanup = () => stop("SIGKILL");
  process.once("exit", cleanup);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    child = spawn(
      binary,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--disable-extensions",
        "--disable-dev-shm-usage",
        "--no-proxy-server",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        `--user-data-dir=${profile}`,
        `http://127.0.0.1:${server.address().port}/`,
      ],
      { detached: process.platform !== "win32", stdio: ["ignore", "ignore", "pipe"] },
    );
    child.stderr.on("data", (chunk) => {
      log = (log + chunk).slice(-2000);
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      reject(new Error(`Chrome exited (${code}) before reporting: ${log}`)),
    );
    timeout = setTimeout(() => reject(new Error(`Chrome timed out: ${log}`)), 60000);
    return await promise;
  } finally {
    clearTimeout(timeout);
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      stop("SIGTERM");
      const kill = setTimeout(cleanup, 3000);
      try {
        await exited;
      } finally {
        clearTimeout(kill);
      }
    }
    process.off("exit", cleanup);
    server.close();
    server.closeAllConnections();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}
