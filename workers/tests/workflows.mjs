// Real local Wrangler Workflows and KV persistence. No account, deployment,
// billable service or network destination is contacted.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const port = Number(process.env.WORKFLOWS_PORT ?? 20210);
assert(
  Number.isInteger(port) && port >= 20210 && port <= 20218,
  "WORKFLOWS_PORT must be within 20210-20218",
);
const inspectorPort = port + 1;
const origin = `http://127.0.0.1:${port}`;
const app = resolve("examples/workflows");
const root = mkdtempSync(join(tmpdir(), "blood-workflows-"));
let child;
let log = "";

function stop(signal = "SIGTERM") {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}
process.on("exit", () => stop("SIGKILL"));
process.on("SIGTERM", () => process.exit(143));
process.on("SIGINT", () => process.exit(130));

async function stopChild() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, "exit");
  stop();
  const kill = setTimeout(() => stop("SIGKILL"), 4000);
  try {
    await exit;
  } finally {
    clearTimeout(kill);
  }
  child = undefined;
}

async function serve(check) {
  log = "";
  child = spawn(
    join(app, "node_modules/.bin/wrangler"),
    [
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(inspectorPort),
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
        WRANGLER_HIDE_BANNER: "true",
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_CHECK_FOR_UPDATES: "false",
        WRANGLER_WRITE_LOGS: "false",
      },
    },
  );
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (part) => {
      log += part;
    });
  try {
    const deadline = Date.now() + 30000;
    while (!log.includes(`Ready on ${origin}`)) {
      assert(
        child.exitCode === null && Date.now() < deadline,
        `Wrangler failed to start:\n${log.slice(-2000)}`,
      );
      await wait(50);
    }
    await check();
  } catch (error) {
    console.error(log.slice(-4000));
    throw error;
  } finally {
    await stopChild();
  }
}

async function request(path, { method = "GET", params, status = 200, json = true } = {}) {
  const url = new URL(path, origin);
  if (params) for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    method,
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url.pathname}: ${text.slice(0, 500)}`);
  return json && text.startsWith("{") ? JSON.parse(text) : text;
}

const create = (params, status = 202) =>
  request("/workflows/create", { method: "POST", params, status });
const statusOf = (id, status = 200) => request("/workflows/status", { params: { id }, status });
const counters = (order) => request("/workflows/counters", { params: { order } });

async function waitFor(id, predicate, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await statusOf(id);
    if (predicate(last)) return last;
    await wait(40);
  }
  assert.fail(`workflow ${id} did not reach expected state; last=${JSON.stringify(last)}`);
}

try {
  cpSync(join(app, "build"), join(root, "build"), { recursive: true });
  const configSource = readFileSync(join(app, "wrangler.jsonc"), "utf8").replace(
    /,\s*(?=[}\]])/g,
    "",
  );
  const config = JSON.parse(configSource);
  writeFileSync(
    join(root, "wrangler.json"),
    JSON.stringify({
      name: config.name,
      main: config.main,
      compatibility_date: config.compatibility_date,
      kv_namespaces: config.kv_namespaces,
      workflows: config.workflows,
    }),
  );

  await serve(async () => {
    assert.equal(await request("/health", { json: false }), "ok");
    await request("/health", { method: "POST", status: 405, json: false });
    await request("/workflows/create", { status: 405, json: false });
    await request("/workflows/get", { status: 400, json: false });
    await request("/unknown", { status: 404, json: false });

    // Negative binding and instance paths.
    await request("/workflows/create", {
      method: "POST",
      params: { order: "bad", id: "bad id!" },
      status: 400,
      json: false,
    });
    await request("/workflows/create", {
      method: "POST",
      params: { order: "bad", id: "batch" },
      status: 400,
      json: false,
    });
    await request("/workflows/create", {
      method: "POST",
      params: { order: "bad", id: "a".repeat(101) },
      status: 400,
      json: false,
    });
    await request("/workflows/get", { params: { id: "bad id!" }, status: 400, json: false });
    await request("/workflows/get", { params: { id: "missing-1" }, status: 404, json: false });
    await request("/workflows/status", { params: { id: "missing-1" }, status: 404, json: false });
    await request("/workflows/status-direct", {
      params: { id: "missing-1" },
      status: 404,
      json: false,
    });
    await request("/workflows/cancel", {
      method: "POST",
      params: { id: "missing-1" },
      status: 404,
      json: false,
    });
    await request("/workflows/restart", {
      method: "POST",
      params: { id: "missing-1" },
      status: 404,
      json: false,
    });
    assert.equal(
      await request("/workflows/missing", {
        params: { id: "missing-1" },
        status: 404,
        json: false,
      }),
      "missing_binding",
    );
    assert.equal(
      await request("/workflows/wrong", { params: { id: "missing-1" }, status: 409, json: false }),
      "wrong_binding",
    );

    // Success with a durable step, sleep and typed get/status chain.
    const alphaStart = Date.now();
    const alpha = await create({
      order: "alpha",
      mode: "success",
      sleep_ms: "120",
      id: "alpha-1",
    });
    assert.equal(alpha.id, "alpha-1");
    await request("/workflows/create", {
      method: "POST",
      params: { order: "alpha", id: "alpha-1" },
      status: 409,
      json: false,
    });
    assert.deepEqual(await request("/workflows/get", { params: { id: "alpha-1" } }), {
      id: "alpha-1",
    });
    const alphaDone = await waitFor("alpha-1", (value) => value.state === "complete");
    assert.ok(Date.now() - alphaStart >= 100, "workflow sleep completed too quickly");
    assert.deepEqual(alphaDone, {
      id: "alpha-1",
      state: "complete",
      error_name: "",
      error_message: "",
      output: {
        order: "alpha",
        prepared: 1,
        finished: 1,
        prepare_attempt: 1,
        mode: "success",
      },
    });
    assert.deepEqual(await counters("alpha"), { order: "alpha", prepare: 1, finish: 1 });
    assert.deepEqual(
      await request("/workflows/status-direct", { params: { id: "alpha-1" } }),
      alphaDone,
    );

    // Platform retry: the first attempt fails retryably; only the second
    // attempt performs the KV side effect.
    await create({ order: "beta", mode: "retry", sleep_ms: "10", id: "beta-1" });
    const betaDone = await waitFor("beta-1", (value) => value.state === "complete");
    assert.deepEqual(betaDone.output, {
      order: "beta",
      prepared: 1,
      finished: 1,
      prepare_attempt: 2,
      mode: "retry",
    });
    assert.deepEqual(await counters("beta"), { order: "beta", prepare: 1, finish: 1 });

    // Retry limit exhausted: the instance errors after the configured attempts
    // and performs no KV side effect.
    await create({ order: "exhaust", mode: "exhaust", sleep_ms: "10", id: "exhaust-1" });
    const exhaustDone = await waitFor("exhaust-1", (value) => value.state === "errored");
    assert.equal(exhaustDone.output, null);
    assert.ok(exhaustDone.error_name.length > 0);
    assert.deepEqual(await counters("exhaust"), { order: "exhaust", prepare: 0, finish: 0 });
    await request("/workflows/cancel", {
      method: "POST",
      params: { id: "exhaust-1" },
      status: 409,
      json: false,
    });

    // Fatal step failure errors the instance, skips the finish side effect and
    // leaves later workflow invocations healthy.
    await create({ order: "fail", mode: "fail", sleep_ms: "10", id: "fail-1" });
    const failDone = await waitFor("fail-1", (value) => value.state === "errored");
    assert.equal(failDone.output, null);
    assert.ok(failDone.error_name.length > 0);
    assert.deepEqual(await counters("fail"), { order: "fail", prepare: 1, finish: 0 });
    await request("/workflows/cancel", {
      method: "POST",
      params: { id: "fail-1" },
      status: 409,
      json: false,
    });
    await create({ order: "after-fail", mode: "success", sleep_ms: "10", id: "after-fail-1" });
    const afterFail = await waitFor("after-fail-1", (value) => value.state === "complete");
    assert.equal(afterFail.output.finished, 1);
    assert.deepEqual(await counters("after-fail"), { order: "after-fail", prepare: 1, finish: 1 });

    // Termination while sleeping cancels the instance and prevents the finish
    // step from running.
    await create({ order: "cancel", mode: "cancel", sleep_ms: "5000", id: "cancel-1" });
    {
      const deadline = Date.now() + 10000;
      while ((await counters("cancel")).prepare !== 1) {
        assert(Date.now() < deadline, "cancel workflow prepare step did not run");
        await wait(25);
      }
    }
    const beforeCancel = await statusOf("cancel-1");
    assert.ok(
      beforeCancel.state === "running" || beforeCancel.state === "waiting",
      `expected cancel workflow to be sleeping, got ${beforeCancel.state}`,
    );
    assert.deepEqual(await counters("cancel"), { order: "cancel", prepare: 1, finish: 0 });
    await wait(100);
    assert.deepEqual(
      await request("/workflows/cancel", { method: "POST", params: { id: "cancel-1" } }),
      { action: "cancelled", id: "cancel-1" },
    );
    const cancelled = await waitFor("cancel-1", (value) => value.state === "terminated");
    assert.equal(cancelled.output, null);
    await wait(150);
    assert.deepEqual(await counters("cancel"), { order: "cancel", prepare: 1, finish: 0 });
    await request("/workflows/cancel", {
      method: "POST",
      params: { id: "cancel-1" },
      status: 409,
      json: false,
    });
  });

  // Stop and start Wrangler against the same persistence directory. Completed
  // workflow history, outputs and KV side effects survive the process
  // restart. Restarting from the finish step preserves the cached prepare
  // result, so the prepare side effect is not repeated during replay.
  await serve(async () => {
    const alpha = await statusOf("alpha-1");
    assert.equal(alpha.state, "complete");
    assert.deepEqual(alpha.output, {
      order: "alpha",
      prepared: 1,
      finished: 1,
      prepare_attempt: 1,
      mode: "success",
    });
    assert.deepEqual(await counters("alpha"), { order: "alpha", prepare: 1, finish: 1 });
    const beta = await statusOf("beta-1");
    assert.equal(beta.state, "complete");
    assert.equal(beta.output.prepare_attempt, 2);
    assert.equal((await statusOf("fail-1")).state, "errored");

    await request("/workflows/restart", {
      method: "POST",
      params: { id: "alpha-1", from: "missing" },
      status: 409,
      json: false,
    });
    assert.equal((await statusOf("alpha-1")).state, "complete");

    assert.deepEqual(
      await request("/workflows/restart", {
        method: "POST",
        params: { id: "alpha-1", from: "finish" },
      }),
      { action: "restarted", id: "alpha-1" },
    );
    const replayed = await waitFor(
      "alpha-1",
      (value) => value.state === "complete" && value.output?.finished === 2,
    );
    assert.deepEqual(replayed.output, {
      order: "alpha",
      prepared: 1,
      finished: 2,
      prepare_attempt: 1,
      mode: "success",
    });
    assert.deepEqual(await counters("alpha"), { order: "alpha", prepare: 1, finish: 2 });

    // The typed full restart operation restarts a terminated instance from the
    // beginning, so the prepare step runs again before the next cancel.
    assert.deepEqual(
      await request("/workflows/restart", { method: "POST", params: { id: "cancel-1" } }),
      { action: "restarted", id: "cancel-1" },
    );
    {
      const deadline = Date.now() + 10000;
      while ((await counters("cancel")).prepare !== 2) {
        assert(Date.now() < deadline, "restarted cancel workflow prepare step did not run");
        await wait(25);
      }
    }
    assert.deepEqual(
      await request("/workflows/cancel", { method: "POST", params: { id: "cancel-1" } }),
      { action: "cancelled", id: "cancel-1" },
    );
    await waitFor("cancel-1", (value) => value.state === "terminated");
    assert.deepEqual(await counters("cancel"), { order: "cancel", prepare: 2, finish: 0 });

    await create({ order: "gamma", mode: "success", sleep_ms: "10", id: "gamma-1" });
    const gamma = await waitFor("gamma-1", (value) => value.state === "complete");
    assert.equal(gamma.output.finished, 1);
    assert.deepEqual(await counters("gamma"), { order: "gamma", prepare: 1, finish: 1 });
  });
  console.log(
    "Local Wrangler Workflows create/get/status/cancel/restart, durable steps, retries, sleep, failure, KV replay persistence and negative paths passed",
  );
} finally {
  await stopChild();
  rmSync(root, { recursive: true, force: true });
}
