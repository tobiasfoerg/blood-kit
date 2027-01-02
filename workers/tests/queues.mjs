// Synthetic Queue adapter checks. Binary framing, validation, consumer bytes
// and metrics normalization use controlled in-memory bindings and mocks; real
// local Wrangler coverage is in queues-local.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { dependency, stageWorkspace } from "../tools/bloods.mjs";

const root = mkdtempSync(join(tmpdir(), "blood-queues-"));
const app = join(root, "examples/probe");
const logs = [];
const original = new Map();
const cleanEnv = { ...process.env, BLOOD_DB: undefined };
const fixtureBytes = [0, 1, 2, 127, 128, 255, 254, 65, 0];
const mixedBytes = [0, 255, 128, 1];

async function load(dir, name) {
  const entry = join(root, `${name}.mjs`);
  const source = readFileSync(join(dir, "build/entrypoint.mjs"), "utf8");
  const wasm = join(dir, "build/worker.wasm");
  writeFileSync(
    entry,
    source.replace(
      'import module from "./worker.wasm";',
      () => `import { readFileSync } from "node:fs"
    const module = new WebAssembly.Module(readFileSync(${JSON.stringify(wasm)}))`,
    ),
  );
  return (await import(pathToFileURL(entry))).default;
}

function recordingQueue(overrides = {}) {
  const calls = [];
  return {
    calls,
    async send(body, options) {
      calls.push({ kind: "send", body, options });
      return { metadata: { metrics: { backlogCount: 9, backlogBytes: 9 } } };
    },
    async sendBatch(messages, options) {
      calls.push({ kind: "sendBatch", messages, options });
      return { metadata: { metrics: { backlogCount: 9, backlogBytes: 9 } } };
    },
    async metrics() {
      calls.push({ kind: "metrics" });
      return { backlogCount: 3, backlogBytes: 12, oldestMessageTimestamp: new Date(1700000000000) };
    },
    ...overrides,
  };
}

function trigger(messages) {
  return {
    queue: "jobs",
    messages: messages.map((message, index) => ({
      id: `m${index}`,
      timestamp: new Date(1700000000000),
      attempts: 1,
      ...message,
      ack() {
        decisions.push(["ack", index]);
      },
      retry(options) {
        decisions.push(["retry", index, options?.delaySeconds]);
      },
    })),
  };
}

let decisions = [];

try {
  stageWorkspace(root);
  mkdirSync(join(app, "src"), { recursive: true });
  writeFileSync(
    join(app, "package.blood"),
    `Package {
    name: "queue_probe"
    deps: [Dep { name: "worker", caps: [] }, ${dependency("web_sys")}]
    caps: []
    src: "src"
}`,
  );
  cpSync("fixtures/queues.blood.in", join(app, "src/main.blood"));
  writeFileSync(
    join(app, "wrangler.json"),
    JSON.stringify({ queues: { producers: [{ binding: "JOBS", queue: "jobs" }] } }),
  );
  for (const args of [
    ["types", "--strict"],
    ["queue_probe.fetch", "--typed", "--strict"],
  ])
    execFileSync("blood", ["run", "worker_build", "--", ...args], {
      cwd: app,
      stdio: "inherit",
      env: cleanEnv,
    });
  const fixture = await load(app, "fixture");
  const example = await load("examples/events", "example");
  for (const method of ["debug", "log", "info", "warn", "error"]) {
    original.set(method, console[method]);
    console[method] = (...args) => logs.push(args.join(" "));
  }

  async function request(worker, path, env, method = "POST") {
    const response = await worker.fetch(
      new Request(`https://test.invalid${path}`, { method }),
      env,
      {
        waitUntil() {},
      },
    );
    return { status: response.status, text: await response.text() };
  }
  async function check(worker, path, env, status, text, method = "POST") {
    const result = await request(worker, path, env, method);
    assert.equal(result.status, status, `${path}: ${result.text}`);
    assert.equal(result.text, text, path);
  }
  const expectBytes = (actual, expected) => {
    assert.ok(actual instanceof Uint8Array, `expected Uint8Array, got ${actual}`);
    assert.deepEqual(Array.from(actual), expected);
  };

  // Binary sends preserve empty and arbitrary bodies with native content types.
  const queue = recordingQueue();
  const env = { JOBS: queue, STORE: { send() {} } };
  await check(fixture, "/bytes", env, 202, "sent");
  assert.equal(queue.calls.length, 1);
  assert.equal(queue.calls[0].kind, "send");
  expectBytes(queue.calls[0].body, fixtureBytes);
  assert.deepEqual(queue.calls[0].options, { contentType: "bytes" });
  queue.calls.length = 0;
  await check(fixture, "/bytes-empty", env, 202, "sent");
  expectBytes(queue.calls[0].body, []);
  assert.deepEqual(queue.calls[0].options, { contentType: "bytes" });
  queue.calls.length = 0;
  await check(fixture, "/mixed", env, 202, "sent");
  assert.equal(queue.calls[0].kind, "sendBatch");
  assert.deepEqual(queue.calls[0].options, { delaySeconds: 0 });
  const mixed = queue.calls[0].messages;
  assert.equal(mixed.length, 4);
  assert.deepEqual(mixed[0], { body: "mixed-text", contentType: "text" });
  assert.deepEqual(mixed[1], { body: { action: "mixed-json" }, contentType: "json" });
  expectBytes(mixed[2].body, []);
  assert.equal(mixed[2].contentType, "bytes");
  expectBytes(mixed[3].body, mixedBytes);
  assert.equal(mixed[3].contentType, "bytes");

  // Validation rejects oversized, empty and stale operations before any host call.
  queue.calls.length = 0;
  await check(fixture, "/large", env, 413, "limit");
  await check(fixture, "/large-batch", env, 413, "limit");
  await check(fixture, "/batch-empty", env, 400, "invalid");
  await check(fixture, "/invalid-delay", env, 400, "invalid");
  await check(fixture, "/bad-binding", env, 400, "invalid");
  assert.equal(queue.calls.length, 0);
  for (const send of [
    async () => {
      throw new Error("private send detail");
    },
    () => {
      throw new Error("private sync detail");
    },
  ]) {
    const failed = await request(fixture, "/bytes", { JOBS: recordingQueue({ send }) });
    assert.equal(failed.status, 503);
    assert.equal(failed.text, "unavailable");
    assert.ok(!failed.text.includes("private"));
  }
  const batchFailed = await request(fixture, "/mixed", {
    JOBS: recordingQueue({ sendBatch: async () => Promise.reject(new Error("private batch")) }),
  });
  assert.equal(batchFailed.status, 503);
  assert.equal(batchFailed.text, "unavailable");

  // Mocked metrics acceptance covers the current runtime shape (Date or number)
  // and missing-oldest cases; local Wrangler values are checked separately.
  const metricEnv = (raw) => ({
    JOBS: {
      send() {
        throw new Error("metrics must not send");
      },
      sendBatch() {
        throw new Error("metrics must not send");
      },
      metrics: async () => raw,
    },
  });
  for (const [raw, expected] of [
    [
      { backlogCount: 3, backlogBytes: 12, oldestMessageTimestamp: new Date(1700000000000) },
      "metrics 3 12 some:1700000000000",
    ],
    [
      { backlogCount: 1, backlogBytes: 1, oldestMessageTimestamp: 1700000000123 },
      "metrics 1 1 some:1700000000123",
    ],
    [{ backlogCount: 0, backlogBytes: 0, oldestMessageTimestamp: undefined }, "metrics 0 0 none"],
    [{ backlogCount: 0, backlogBytes: 0 }, "metrics 0 0 none"],
    [{ backlogCount: 0, backlogBytes: 0, oldestMessageTimestamp: null }, "metrics 0 0 none"],
    [{ backlogCount: 0, backlogBytes: 0, oldestMessageTimestamp: 0 }, "metrics 0 0 none"],
    [{ backlogCount: 0, backlogBytes: 0, oldestMessageTimestamp: new Date(0) }, "metrics 0 0 none"],
    [
      { backlogCount: 2, backlogBytes: 3, oldestMessageTimestamp: 1, extra: "ignored" },
      "metrics 2 3 some:1",
    ],
  ]) {
    await check(fixture, "/metrics", metricEnv(raw), 200, expected, "GET");
  }
  for (const bad of [
    null,
    42,
    [],
    {},
    { backlogCount: -1, backlogBytes: 0 },
    { backlogCount: 1.5, backlogBytes: 0 },
    { backlogCount: 9007199254740992, backlogBytes: 0 },
    { backlogCount: "1", backlogBytes: 0 },
    { backlogCount: 1, backlogBytes: -1 },
    { backlogCount: 1, backlogBytes: 2.5 },
    { backlogCount: 1, backlogBytes: "2" },
    { backlogCount: 1, backlogBytes: 2, oldestMessageTimestamp: new Date(NaN) },
    { backlogCount: 1, backlogBytes: 2, oldestMessageTimestamp: "now" },
    { backlogCount: 1, backlogBytes: 2, oldestMessageTimestamp: -1 },
    { backlogCount: 1, backlogBytes: 2, oldestMessageTimestamp: 1.5 },
    { backlogCount: 1, backlogBytes: 2, oldestMessageTimestamp: 9007199254740992 },
    { backlogCount: 1, backlogBytes: 2, oldestMessageTimestamp: true },
  ]) {
    await check(fixture, "/metrics", metricEnv(bad), 400, "invalid", "GET");
  }
  await check(
    fixture,
    "/metrics",
    {
      JOBS: {
        send() {},
        sendBatch() {},
        async metrics() {
          throw new Error("private metrics failure");
        },
      },
    },
    503,
    "unavailable",
    "GET",
  );
  await check(
    fixture,
    "/metrics",
    {
      JOBS: {
        send() {},
        sendBatch() {},
        get metrics() {
          throw new Error("private metrics getter");
        },
      },
    },
    503,
    "unavailable",
    "GET",
  );
  const inaccessible = {};
  Object.defineProperty(inaccessible, "JOBS", {
    enumerable: true,
    get() {
      throw new Error("private queue getter");
    },
  });
  await check(fixture, "/metrics", inaccessible, 503, "unavailable", "GET");
  const descriptorProxy = new Proxy(
    {},
    {
      getOwnPropertyDescriptor() {
        throw new Error("private descriptor trap");
      },
    },
  );
  for (const [worker, path] of [
    [fixture, "/bytes"],
    [fixture, "/mixed"],
    [example, "/bytes"],
    [example, "/mixed"],
  ]) {
    const failed = await request(worker, path, descriptorProxy);
    assert.equal(failed.status, 503, `${path}: ${failed.text}`);
    assert.equal(failed.text, "unavailable", path);
    assert.ok(!failed.text.includes("private"));
  }
  for (const worker of [fixture, example]) {
    const failed = await request(worker, "/metrics", descriptorProxy, "GET");
    assert.equal(failed.status, 503, failed.text);
    assert.equal(failed.text, "unavailable");
    assert.ok(!failed.text.includes("private"));
  }
  await check(fixture, "/metrics", {}, 404, "missing", "GET");
  await check(
    fixture,
    "/metrics",
    Object.create({ JOBS: recordingQueue() }),
    404,
    "missing",
    "GET",
  );
  await check(fixture, "/metrics", { JOBS: { send() {}, sendBatch() {} } }, 409, "wrong", "GET");
  await check(
    fixture,
    "/metrics-wrong",
    { JOBS: { send() {}, sendBatch() {}, metrics: 1 }, STORE: {} },
    409,
    "wrong",
    "GET",
  );
  await check(
    fixture,
    "/metrics-wrong",
    { JOBS: { send() {}, sendBatch() {}, metrics() {} }, STORE: {} },
    409,
    "wrong",
    "GET",
  );

  // Consumer binary bodies strip view offsets, preserve empty bodies and reject
  // malformed or oversized structured clones before delivery.
  decisions = [];
  logs.length = 0;
  await fixture.queue(
    trigger([
      { body: "text" },
      { body: { action: "json" } },
      { body: Uint8Array.from([9, 1, 2, 255, 9]).subarray(1, 4) },
      { body: new Uint8Array(0) },
    ]),
    {},
    {},
  );
  assert.deepEqual(decisions, [
    ["ack", 0],
    ["ack", 1],
    ["ack", 2],
    ["ack", 3],
  ]);
  assert.ok(
    logs.some((line) => line.includes("queue ack bytes len=3 first=1")),
    JSON.stringify(logs),
  );
  assert.ok(
    logs.some((line) => line.includes("queue ack bytes len=0 first=0")),
    JSON.stringify(logs),
  );
  assert.ok(
    logs.some((line) => line.includes("queue ack text text")),
    JSON.stringify(logs),
  );
  assert.ok(
    logs.some((line) => line.includes("queue ack json json")),
    JSON.stringify(logs),
  );

  decisions = [];
  logs.length = 0;
  await fixture.queue(trigger([{ body: Uint8Array.from([9, 0xfa, 8, 9]).subarray(1, 3) }]), {}, {});
  assert.deepEqual(decisions, [["retry", 0, 1]]);
  assert.ok(logs.some((line) => line.includes("queue retry bytes len=2")));
  for (const body of [
    new ArrayBuffer(131073),
    new Date(),
    new Map(),
    (() => {
      let shared = {};
      for (let i = 0; i < 50; i++) shared = { left: shared, right: shared };
      return shared;
    })(),
  ]) {
    decisions = [];
    await assert.rejects(fixture.queue(trigger([{ body }]), {}, {}));
    assert.deepEqual(decisions, []);
  }

  // The built example has the same binary and metrics surface with its JSON
  // metrics reply and text/JSON routes unchanged.
  const exampleJobs = recordingQueue();
  const exampleBacklog = recordingQueue({
    calls: [],
  });
  exampleJobs.calls.length = 0;
  exampleBacklog.calls.length = 0;
  const exampleEnv = {
    JOBS: exampleJobs,
    BACKLOG: exampleBacklog,
    NOT_A_QUEUE: "local placeholder",
  };
  await check(example, "/bytes", exampleEnv, 202, "queued");
  expectBytes(exampleJobs.calls[0].body, fixtureBytes);
  assert.deepEqual(exampleJobs.calls[0].options, { contentType: "bytes" });
  exampleJobs.calls.length = 0;
  await check(example, "/bytes/empty", exampleEnv, 202, "queued");
  expectBytes(exampleJobs.calls[0].body, []);
  exampleJobs.calls.length = 0;
  await check(example, "/mixed", exampleEnv, 202, "queued");
  assert.equal(exampleJobs.calls[0].messages.length, 4);
  assert.equal(exampleJobs.calls[0].messages[2].contentType, "bytes");
  expectBytes(exampleJobs.calls[0].messages[3].body, mixedBytes);
  exampleBacklog.calls.length = 0;
  await check(example, "/bytes/oversize", exampleEnv, 413, "limit_exceeded");
  await check(example, "/bytes/batch-oversize", exampleEnv, 413, "limit_exceeded");
  await check(example, "/bytes/batch-empty", exampleEnv, 400, "invalid");
  await check(example, "/bytes/invalid-delay", exampleEnv, 400, "invalid");
  assert.equal(exampleBacklog.calls.length, 0);
  const exampleMetrics = await request(example, "/metrics", exampleEnv, "GET");
  assert.equal(exampleMetrics.status, 200, exampleMetrics.text);
  assert.deepEqual(JSON.parse(exampleMetrics.text), {
    backlog_count: 3,
    backlog_bytes: 12,
    oldest_message_timestamp_ms: 1700000000000,
  });
  await check(example, "/metrics/missing", exampleEnv, 404, "missing_binding", "GET");
  await check(example, "/metrics/wrong", exampleEnv, 409, "wrong_binding", "GET");
  await check(
    example,
    "/metrics",
    { JOBS: { send() {}, sendBatch() {} }, BACKLOG: exampleBacklog, NOT_A_QUEUE: "x" },
    409,
    "wrong_binding",
    "GET",
  );
  const failedMetrics = await request(
    example,
    "/metrics",
    {
      JOBS: recordingQueue({
        metrics: async () => {
          throw new Error("private example metrics");
        },
      }),
      BACKLOG: exampleBacklog,
      NOT_A_QUEUE: "local placeholder",
    },
    "GET",
  );
  assert.equal(failedMetrics.status, 503);
  assert.equal(failedMetrics.text, "unavailable");
  await check(
    example,
    "/bytes",
    {
      JOBS: recordingQueue({ send: () => Promise.reject(new Error("private")) }),
      NOT_A_QUEUE: "x",
    },
    503,
    "unavailable",
  );

  decisions = [];
  logs.length = 0;
  await example.queue(
    trigger([
      { body: Uint8Array.from([0, 1, 255]) },
      { body: new TextEncoder().encode("retry-bytes") },
      { body: new TextEncoder().encode("done-bytes") },
    ]),
    {},
    {},
  );
  assert.deepEqual(decisions, [
    ["ack", 0],
    ["retry", 1, 1],
    ["ack", 2],
  ]);
  assert.ok(logs.some((line) => line.includes("events ack bytes attempt=1 len=3")));
  assert.ok(logs.some((line) => !line.includes("events ack bytes attempt=1 len=3 hex=")));
  assert.ok(
    logs.some((line) =>
      line.includes("events retry retry-bytes attempt=1 len=11 hex=72657472792d6279746573"),
    ),
  );
  assert.ok(
    logs.some((line) =>
      line.includes("events ack done-bytes attempt=1 len=10 hex=646f6e652d6279746573"),
    ),
  );
  decisions = [];
  logs.length = 0;
  await assert.rejects(
    example.queue(trigger([{ body: new TextEncoder().encode("fail-bytes") }]), {}, {}),
    /handler failed/,
  );
  assert.ok(
    logs.some((line) =>
      line.includes("events fail fail-bytes attempt=1 len=10 hex=6661696c2d6279746573"),
    ),
  );
} finally {
  for (const [method, fn] of original) console[method] = fn;
  rmSync(root, { force: true, recursive: true });
}
console.log(
  "Synthetic Queue binary framing, validation, consumer bytes and mocked metrics coverage passed (local Wrangler coverage: queues-local.mjs)",
);
