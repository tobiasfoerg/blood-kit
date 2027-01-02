// Real local Wrangler checks for the telemetry example: version metadata,
// rate-limit decisions and local Analytics Engine acceptance.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const port = Number(process.env.TELEMETRY_PORT ?? 23360);
assert(Number.isInteger(port) && port > 0 && port < 65535);
const origin = `http://127.0.0.1:${port}`;
const example = resolve("examples/telemetry");
const root = mkdtempSync(join(tmpdir(), "blood-telemetry-wrangler-"));
let child;
let log = "";
function stop(signal) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}
process.on("exit", () => stop("SIGKILL"));
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

async function request(path, init) {
  const response = await fetch(origin + path, {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
    ...init,
  });
  const text = await response.text();
  return { status: response.status, text };
}
async function expectText(path, status, text, init) {
  const result = await request(path, init);
  assert.equal(result.status, status, `${path}: ${result.text}`);
  assert.equal(result.text, text, `${path}: ${result.text}`);
}
try {
  cpSync(join(example, "build"), join(root, "build"), { recursive: true });
  const source = JSON.parse(
    readFileSync(join(example, "wrangler.jsonc"), "utf8").replace(/,\s*(?=[}\]])/g, ""),
  );
  const { $schema: _schema, build: _build, ...config } = source;
  writeFileSync(join(root, "wrangler.json"), JSON.stringify(config));
  child = spawn(
    resolve("examples/telemetry/node_modules/.bin/wrangler"),
    [
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(port + 1),
    ],
    {
      cwd: root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: root,
        CI: "1",
        NO_COLOR: "1",
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_CHECK_FOR_UPDATES: "false",
        WRANGLER_WRITE_LOGS: "false",
      },
    },
  );
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (chunk) => {
      log += chunk;
    });
  const deadline = Date.now() + 30000;
  while (!log.includes(`Ready on ${origin}`)) {
    assert(child.exitCode === null && Date.now() < deadline, `Wrangler failed to start\n${log}`);
    await wait(50);
  }

  const metadata = await request("/metadata");
  assert.equal(metadata.status, 200, metadata.text);
  const parsed = JSON.parse(metadata.text);
  assert.match(parsed.id, /^[0-9a-f-]{36}$/);
  assert.equal(parsed.tag, "");
  assert.equal(typeof parsed.timestamp, "string");
  assert.ok(!Number.isNaN(Date.parse(parsed.timestamp)));
  await expectText("/metadata/wrong", 409, "wrong_binding");
  await expectText("/metadata/missing", 404, "missing_binding");
  const context = await request("/context");
  assert.equal(context.status, 200, context.text);
  assert.ok(["none", "invocation-context-9"].includes(context.text));

  const phase = Date.now() % 10000;
  if (phase > 8500) await wait(10000 - phase + 100);
  const key = `local-${Date.now()}-${Math.random()}`;
  await expectText(`/rate?key=${encodeURIComponent(key)}`, 200, "allowed");
  await expectText(`/rate?key=${encodeURIComponent(key)}`, 200, "allowed");
  await expectText(`/rate?key=${encodeURIComponent(key)}`, 429, "denied");
  await expectText(`/rate?key=${encodeURIComponent(key)}-other`, 200, "allowed");
  await expectText(`/rate?key=${encodeURIComponent(key)}-weighted&delta=2`, 200, "allowed");
  await expectText(`/rate?key=${encodeURIComponent(key)}-weighted`, 429, "denied");
  await expectText("/rate?delta=0", 400, "invalid");
  await expectText("/rate/wrong", 409, "wrong_binding");
  await expectText("/rate/missing", 404, "missing_binding");
  await expectText("/rate", 405, "method_not_allowed", { method: "POST" });

  await expectText("/analytics", 200, "written", { method: "POST" });
  await expectText("/analytics/limit", 413, "limit_exceeded", { method: "POST" });
  await expectText("/analytics/invalid", 400, "invalid", { method: "POST" });
  await expectText("/analytics/wrong", 409, "wrong_binding", { method: "POST" });
  await expectText("/analytics/missing", 404, "missing_binding", { method: "POST" });
  await expectText("/analytics", 405, "method_not_allowed");
  console.log("Wrangler telemetry metadata, rate-limit decisions and analytics acceptance passed");
} catch (error) {
  if (log) console.error(`--- Wrangler log ---\n${log.slice(-3000)}`);
  throw error;
} finally {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    stop("SIGTERM");
    const timer = setTimeout(() => stop("SIGKILL"), 3000);
    try {
      await exit;
    } finally {
      clearTimeout(timer);
    }
  }
  rmSync(root, { force: true, recursive: true });
}
