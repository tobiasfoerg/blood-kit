// One local Worker exercises EventTarget on GET and stream transfers on POST.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fixture, reference } from "./event-target-reference.mjs";
import { stageWorkspace } from "../tools/bloods.mjs";

const expected = await reference();
const port = Number(process.env.EVENT_TARGET_PORT ?? 26318);
assert(Number.isInteger(port) && port > 0 && port < 65535);
const origin = `http://127.0.0.1:${port}`;
const root = mkdtempSync(join(tmpdir(), "blood-event-target-"));
const app = join(root, "examples/basic");
let child;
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
try {
  stageWorkspace(root);
  mkdirSync(join(app, "src"), { recursive: true });
  cpSync("examples/basic/package.blood", join(app, "package.blood"));
  writeFileSync(
    join(app, "src/main.blood"),
    `namespace app
${fixture}
${readFileSync("fixtures/stream_pipe.blood.in", "utf8")}
@derive(worker.Start)
pub fn start() {}

@derive(worker.Fetch)
pub fn fetch(req: worker.Request) -> worker.Response {
    if req.inner.method == "POST" { return pipe_request(req) }
    let .Ok(calls) = try event_trace() else { return worker.Response.error() }
    worker.Response.json(calls) ?? worker.Response.error()
}
`,
  );
  const env = { ...process.env };
  delete env.BLOOD_DB;
  execFileSync("blood", ["run", "--frozen", "worker_build", "--", "app.fetch", "--stream"], {
    cwd: app,
    env,
    stdio: "inherit",
  });
  writeFileSync(
    join(app, "wrangler.json"),
    JSON.stringify({
      name: "event-target-test",
      main: "build/entrypoint.mjs",
      compatibility_date: "2026-12-17",
    }),
  );
  child = spawn(
    resolve("examples/basic/node_modules/.bin/wrangler"),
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
      cwd: app,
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
  let logs = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      logs += chunk;
    });
  const end = Date.now() + 30000;
  while (!logs.includes(`Ready on ${origin}`)) {
    assert(child.exitCode === null && Date.now() < end, logs);
    await wait(50);
  }
  for (let i = 0; i < 2; i++) {
    const response = await fetch(origin, { signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 200, logs);
    assert.deepEqual(await response.json(), expected);
  }
  console.log("EventTarget: Blood in Wrangler matched native JavaScript", expected);
  for (const size of [1, 65536, 65537, 262147]) {
    const body = Buffer.alloc(size);
    for (let i = 0; i < size; i++) body[i] = i % 251;
    const response = await fetch(origin, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, 200, logs);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert(bytes.equals(Buffer.concat([body, Buffer.from([33, 42])])), `pipe mismatch at ${size}`);
  }
  console.log(
    "Streams: bounded stall, transform failure, cancellation and live transfer with one flush passed",
  );
} finally {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    stop("SIGTERM");
    const timer = setTimeout(() => stop("SIGKILL"), 3000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }
  rmSync(root, { force: true, recursive: true });
}
