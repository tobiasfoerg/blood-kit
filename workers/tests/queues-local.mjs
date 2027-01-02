// Real local Wrangler queue round trips, delivery decisions and metrics.
// Uses the built events example with fresh temporary state and no account or
// billable service. Mocked metrics and adapter errors live in queues.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const port = Number(process.env.QUEUES_PORT ?? 20172);
assert(
  Number.isInteger(port) && port >= 20170 && port <= 20178,
  "QUEUES_PORT must be 20170..20178",
);
const origin = `http://127.0.0.1:${port}`;
const example = resolve("examples/events");
const root = mkdtempSync(join(tmpdir(), "blood-queues-local-"));
let child;
let output = "";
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

async function logged(marker, from = 0) {
  const end = Date.now() + 20000;
  while (!output.includes(marker, from)) {
    assert(
      child.exitCode === null && Date.now() < end,
      `Missing ${marker}\n${output.slice(-4000)}`,
    );
    await wait(50);
  }
  console.log(marker);
}

async function request(path, init) {
  const response = await fetch(origin + path, {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
    ...init,
  });
  return { status: response.status, text: await response.text() };
}

async function expectText(path, status, text, init) {
  const result = await request(path, init);
  assert.equal(result.status, status, `${path}: ${result.text}`);
  assert.equal(result.text, text, `${path}: ${result.text}`);
}

async function post(path, ...markers) {
  const from = output.length;
  await expectText(path, 202, "queued", { method: "POST" });
  for (const marker of markers) await logged(marker, from);
  return from;
}

async function metrics(path) {
  const result = await request(path);
  assert.equal(result.status, 200, `${path}: ${result.text}`);
  const value = JSON.parse(result.text);
  assert.ok(Number.isInteger(value.backlog_count) && value.backlog_count >= 0);
  assert.ok(Number.isInteger(value.backlog_bytes) && value.backlog_bytes >= 0);
  assert.ok(
    value.oldest_message_timestamp_ms === null ||
      (Number.isInteger(value.oldest_message_timestamp_ms) &&
        value.oldest_message_timestamp_ms >= 0),
  );
  return value;
}

try {
  cpSync(join(example, "build"), join(root, "build"), { recursive: true });
  const source = JSON.parse(
    readFileSync(join(example, "wrangler.jsonc"), "utf8").replace(/,\s*(?=[}\]])/g, ""),
  );
  const { $schema: _schema, build: _build, ...config } = source;
  writeFileSync(join(root, "wrangler.json"), JSON.stringify(config));
  child = spawn(
    resolve("examples/events/node_modules/.bin/wrangler"),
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
      output += chunk;
    });
  const deadline = Date.now() + 30000;
  while (!output.includes(`Ready on ${origin}`)) {
    assert(child.exitCode === null && Date.now() < deadline, `Wrangler failed to start\n${output}`);
    await wait(50);
  }

  // Real local metrics contract: empty backlog, then units and freshness.
  assert.deepEqual(await metrics("/metrics"), {
    backlog_count: 0,
    backlog_bytes: 0,
    oldest_message_timestamp_ms: null,
  });
  assert.deepEqual(await metrics("/metrics/backlog"), {
    backlog_count: 0,
    backlog_bytes: 0,
    oldest_message_timestamp_ms: null,
  });
  await expectText("/metrics/missing", 404, "missing_binding");
  await expectText("/metrics/wrong", 409, "wrong_binding");

  const backlogFrom = output.length;
  const beforeSend = Date.now();
  await post("/backlog/send");
  const first = await metrics("/metrics/backlog");
  assert.equal(first.backlog_count, 1);
  assert.equal(first.backlog_bytes, 4);
  assert.ok(first.oldest_message_timestamp_ms >= beforeSend - 1000);
  assert.ok(first.oldest_message_timestamp_ms <= Date.now() + 1000);
  await post("/backlog/send-empty");
  const second = await metrics("/metrics/backlog");
  assert.equal(second.backlog_count, 2);
  assert.equal(second.backlog_bytes, 4);
  assert.equal(second.oldest_message_timestamp_ms, first.oldest_message_timestamp_ms);

  // Bounded validation rejects before dispatch: the backlog does not change.
  await expectText("/bytes/oversize", 413, "limit_exceeded", { method: "POST" });
  await expectText("/bytes/batch-oversize", 413, "limit_exceeded", { method: "POST" });
  await expectText("/bytes/batch-empty", 400, "invalid", { method: "POST" });
  await expectText("/bytes/invalid-delay", 400, "invalid", { method: "POST" });
  assert.deepEqual(await metrics("/metrics/backlog"), second);

  // Single empty and arbitrary binary round trips, then mixed text/JSON/binary.
  await post("/batch", "events ack batch-text attempt=1", "events ack batch-json attempt=1");
  await post("/bytes/empty", "events ack bytes attempt=1 len=0 hex=");
  await post("/bytes", "events ack bytes attempt=1 len=9 hex=0001027f80fffe4100");
  await post(
    "/mixed",
    "events ack mixed-text attempt=1",
    "events ack mixed-json attempt=1",
    "events ack bytes attempt=1 len=4 hex=00ff8001",
  );

  // Explicit per-message decisions preserve acknowledgements while another
  // message in the same binary batch is retried. Only the retried message is
  // redelivered; a separate failure still follows the existing retry path.
  const decisionsFrom = output.length;
  await expectText("/bytes/decisions", 202, "queued", { method: "POST" });
  for (const marker of [
    "events ack ack-bytes attempt=1 len=9 hex=61636b2d6279746573",
    "events retry retry-bytes attempt=1 len=11 hex=72657472792d6279746573",
    "events ack done-bytes attempt=1 len=10 hex=646f6e652d6279746573",
  ])
    await logged(marker, decisionsFrom);
  await logged("events ack retry-bytes attempt=2", decisionsFrom);
  await wait(500);
  assert.ok(!output.includes("events ack ack-bytes attempt=2"));
  assert.ok(!output.includes("events ack done-bytes attempt=2"));
  assert.ok(!output.includes("events retry retry-bytes attempt=2"));
  await expectText("/bytes/fail", 202, "queued", { method: "POST" });
  await logged("events fail fail-bytes attempt=1 len=10 hex=6661696c2d6279746573", decisionsFrom);
  await logged("events ack fail-bytes attempt=2", decisionsFrom);

  // After the backlog consumer drains, a fresh metrics call reports empty.
  const drainDeadline = Date.now() + 10000;
  for (;;) {
    const drained = await metrics("/metrics/backlog");
    if (
      drained.backlog_count === 0 &&
      drained.backlog_bytes === 0 &&
      drained.oldest_message_timestamp_ms === null
    )
      break;
    assert.ok(Date.now() < drainDeadline, `Backlog did not drain: ${JSON.stringify(drained)}`);
    await wait(100);
  }
  await logged("events ack bytes attempt=1 len=4 hex=deadbeef", backlogFrom);
  await logged("events ack bytes attempt=1 len=0 hex=", backlogFrom);
  console.log("Local Wrangler binary queue round trips, retries/acks and metrics passed");
} catch (error) {
  if (output) console.error(`--- Wrangler log ---\n${output.slice(-4000)}`);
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
