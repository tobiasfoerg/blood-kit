// After `vp run events#build`. Use real local Wrangler delivery and fresh state.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const port = Number(process.env.EVENTS_PORT ?? 23320);
assert(Number.isInteger(port) && port > 0 && port < 65535);
const origin = `http://127.0.0.1:${port}`;
const root = mkdtempSync(join(tmpdir(), "blood-events-"));
const example = resolve("examples/events");
let child,
  output = "";
function stop() {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
  }
}
process.on("exit", stop);
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));
async function logged(marker, from = 0) {
  const end = Date.now() + 30000;
  while (!output.includes(marker, from)) {
    assert(
      child.exitCode === null && Date.now() < end,
      `Missing ${marker}\n${output.slice(-3000)}`,
    );
    await wait(50);
  }
  console.log(marker);
}
async function post(path, ...markers) {
  const from = output.length;
  const response = await fetch(origin + path, {
    method: "POST",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 202, `${path}: ${await response.text()}\n${output.slice(-1500)}`);
  for (const marker of markers) await logged(`events ${marker}`, from);
}
try {
  cpSync(join(example, "build"), join(root, "build"), { recursive: true });
  const { name, main, compatibility_date, queues, triggers } = JSON.parse(
    readFileSync(join(example, "wrangler.jsonc"), "utf8").replace(/,\s*(?=[}\]])/g, ""),
  );
  writeFileSync(
    join(root, "wrangler.json"),
    JSON.stringify({ name, main, compatibility_date, queues, triggers }),
  );
  child = spawn(
    join(example, "node_modules/.bin/wrangler"),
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
    stream.setEncoding("utf8").on("data", (s) => {
      output += s;
    });
  await logged(`Ready on ${origin}`);
  for (const action of ["reject", "forward", "read"]) {
    const body = `From: display@example.invalid\r\nTo: demo@example.invalid\r\nMessage-ID: <${action}@example.invalid>\r\nSubject: ${action}\r\n\r\nLocal test\r\n`;
    const response = await fetch(
      `${origin}/cdn-cgi/local/email?from=sender@example.invalid&to=test@example.invalid`,
      {
        method: "POST",
        body,
        signal: AbortSignal.timeout(10000),
      },
    );
    const result = await response.text();
    assert.equal(response.status, action === "reject" ? 400 : 200);
    if (action === "reject") assert.match(result, /Local test rejection/);
    await logged(`events email ${action === "read" ? action : action + "ed"}`);
  }
  await post("/send", "ack send attempt=1");
  await post("/batch", "ack batch-text attempt=1", "ack batch-json attempt=1");
  await post("/ack-all", "ack-all count=");
  await post("/retry", "retry retry attempt=1", "ack retry attempt=2");
  await post("/delay", "retry delay attempt=1", "ack delay attempt=2");
  await post("/retry-all", "retry-all count=", "ack retry-all attempt=2");
  await post("/fail", "fail attempt=1", "ack fail attempt=2");
  const cron = "*/5 * * * *";
  const query = new URLSearchParams({ format: "json", cron, time: "1700000000000" });
  const response = await fetch(`${origin}/cdn-cgi/local/scheduled?${query}`, {
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  assert.equal(result.outcome, "ok", JSON.stringify(result));
  assert.equal(result.noRetry, true);
  await logged(`events scheduled no-retry cron=${cron} time=1700000000000`);
  await logged("events scheduled sent");
  await logged("events ack cron attempt=1");
} finally {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    stop();
    await exit;
  }
  rmSync(root, { recursive: true, force: true });
}
