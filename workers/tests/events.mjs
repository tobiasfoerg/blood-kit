// Generated, events-only Wasm with controlled binding promises and faults.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stageWorkspace } from "../tools/bloods.mjs";

const root = mkdtempSync(join(tmpdir(), "blood-event-probe-"));
const app = join(root, "examples/probe");
const info = console.info;
try {
  stageWorkspace(root);
  for (const file of [
    "queue_tests",
    "transport_tests",
    "email_tests",
    "send_email_tests",
    "dispatch_tests",
    "bindings_send_email_tests",
    "bindings_dispatch_tests",
    "workflows_tests",
    "bindings_workflows_tests",
    "bindings_env_tests",
    "bindings_service_assets_tests",
    "bindings_queue_tests",
    "bindings_durable_tests",
    "bindings_rpc_tests",
    "bindings_telemetry_tests",
    "bindings_ai_vectorize_tests",
    "ai_vectorize_tests",
    "bindings_hyperdrive_tests",
  ]) {
    const pkg = file.startsWith("bindings") ? "worker_build" : "worker";
    cpSync(`fixtures/${file}.blood.in`, join(root, "workers/pkg", pkg, "src", `${file}.blood`));
  }
  mkdirSync(join(app, "src"), { recursive: true });
  const fixture = readFileSync("fixtures/events.blood.in", "utf8");
  const main = join(app, "src/main.blood");
  writeFileSync(main, fixture);
  writeFileSync(
    join(app, "package.blood"),
    `Package {
    name: "event_probe"
    deps: [Dep { name: "worker", caps: [] }]
    caps: []
    src: "src"
}`,
  );
  writeFileSync(
    join(app, "wrangler.json"),
    JSON.stringify({
      queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
    }),
  );
  for (const pkg of ["workers/pkg/worker", "workers/pkg/worker_build"]) {
    for (const flags of [[], ["--release"]]) {
      execFileSync("blood", ["test", pkg, "--engine", "native", ...flags], {
        cwd: root,
        stdio: "inherit",
      });
    }
  }
  const args = ["run", "worker_build", "--", "event_probe.run", "--tracing", "--strict"];
  execFileSync("blood", args, { cwd: app, stdio: "inherit" });
  const source = readFileSync(join(app, "build/entrypoint.mjs"), "utf8");
  const entry = join(app, "build/probe.mjs");
  writeFileSync(
    entry,
    source.replace(
      'import module from "./worker.wasm";',
      `
    import { readFileSync } from "node:fs"
    const module = new WebAssembly.Module(readFileSync(new URL("./worker.wasm", import.meta.url)))
    export { invocations }
  `,
    ),
  );
  const { default: worker, invocations } = await import(pathToFileURL(entry));
  assert.deepEqual(Object.keys(worker).sort(), ["queue", "trace"]);
  const records = [];
  const active = new AsyncLocalStorage();
  console.info = (value) => records.push([active.getStore(), value]);
  await worker.trace([], {}, {});
  function probe(id, queue = "jobs", body = "plain", ctx = {}) {
    const decisions = [];
    const gate = Promise.withResolvers();
    const messages = ["first", id].map((id, i) => ({
      id,
      body,
      timestamp: new Date(),
      attempts: 1,
      ack() {
        decisions.push(["ack", i]);
      },
      retry(options) {
        decisions.push(["retry", i, options.delaySeconds]);
      },
    }));
    const sends = [];
    const env = {
      ID: id,
      JOBS: {
        send(value, options) {
          sends.push([value, options]);
          return gate.promise;
        },
        sendBatch() {
          throw new Error("unexpected batch");
        },
      },
    };
    const task = worker.queue({ messages, queue }, env, ctx);
    return { task, decisions, gate, sends };
  }
  const entries = [];
  const pending = Array.from({ length: 16 }, (_, i) =>
    probe(`job-${i}`, "jobs", "plain", {
      tracing: {
        enterSpan(name, run) {
          entries.push(name);
          const result = active.run(i, run);
          if (i === 0) throw Error("telemetry failed after submitting the job");
          return result;
        },
      },
    }),
  );
  assert.equal(invocations.size, 0);
  await assert.rejects(probe("bad", "pass").task, /Pass-through requires Fetch/);
  for (const [i, job] of pending.entries()) {
    assert.deepEqual(job.sends, [[`job-${i}`, { contentType: "text", delaySeconds: 0 }]]);
    assert.deepEqual(job.decisions, [["ack", 0]]);
  }
  for (const job of pending.reverse()) {
    job.gate.resolve();
    await job.task;
    assert.deepEqual(job.decisions, [
      ["ack", 0],
      ["retry", 1, 86400],
    ]);
    assert.equal(invocations.size, 0);
  }
  assert.deepEqual(entries, Array(16).fill("blood.queue"));
  assert.deepEqual(
    records,
    Array.from({ length: 16 }, (_, i) => [
      15 - i,
      { kind: "event", level: "info", name: "resumed" },
    ]),
  );
  const failed = probe("failure");
  failed.gate.reject(new Error("synthetic rejection"));
  await assert.rejects(failed.task, /handler failed/);
  assert.deepEqual(failed.decisions, [["ack", 0]]);
  for (const mode of ["reply", "fail"]) {
    const job = probe("failure", mode);
    await assert.rejects(job.task, /handler failed/);
    assert.deepEqual(job.decisions, [["ack", 0]]);
  }
  let shared = {};
  for (let i = 0; i < 50; i++) shared = { left: shared, right: shared };
  for (const body of [shared, new Date(), new Map(), { x: Infinity }, "x".repeat(131073)]) {
    const job = probe("bad", "jobs", body);
    await assert.rejects(job.task);
    assert.deepEqual(job.decisions, []);
  }
  for (const body of [new Uint8Array([0, 255]), new ArrayBuffer(0)]) {
    const job = probe("binary", "jobs", body);
    job.gate.resolve();
    await job.task;
    assert.deepEqual(job.decisions, [
      ["ack", 0],
      ["retry", 1, 86400],
    ]);
  }
  const many = Array.from({ length: 40 }, () => ({
    id: "x",
    timestamp: new Date(),
    attempts: 1,
    body: "x".repeat(128000),
  }));
  await assert.rejects(worker.queue({ queue: "jobs", messages: many }, {}, {}), /4 MiB/);
  assert.equal(invocations.size, 0);
  writeFileSync(
    main,
    fixture.replace("run_trace(", "run_tail(") +
      "\n" +
      fixture.slice(fixture.indexOf("pub fn run_trace")),
  );
  const bad = spawnSync("blood", args, { cwd: app, encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Use only one Tail callback/);
  // A synchronous event-only module needs neither a resume nor a fake Fetch.
  writeFileSync(
    main,
    fixture.slice(0, fixture.indexOf("// Deliberately")) +
      fixture.slice(fixture.indexOf("pub fn run_trace")),
  );
  execFileSync("blood", args, { cwd: app, stdio: "inherit" });
  const sync = readFileSync(join(app, "build/entrypoint.mjs"), "utf8");
  writeFileSync(
    entry,
    sync.replace(
      'import module from "./worker.wasm";',
      `
    import { readFileSync } from "node:fs"
    const module = new WebAssembly.Module(readFileSync(new URL("./worker.wasm", import.meta.url)))
  `,
    ),
  );
  const only = (await import(`${pathToFileURL(entry)}?sync`)).default;
  assert.deepEqual(Object.keys(only), ["trace"]);
  await only.trace([], {}, {});
  info("Event-only dispatch, decisions, concurrent resumes and negative checks passed");
} finally {
  console.info = info;
  rmSync(root, { force: true, recursive: true });
}
