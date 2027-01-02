// Generated Wasm with controlled host bindings for Version Metadata, Rate
// Limiting and Analytics Engine success, wrong types, limits and failures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { dependency, stageWorkspace } from "../tools/bloods.mjs";

const root = mkdtempSync(join(tmpdir(), "blood-telemetry-"));
const app = join(root, "examples/probe");
const records = [];
const originalConsole = {
  log: console.log,
  info: console.info,
  warn: console.warn,
  error: console.error,
  debug: console.debug,
};
try {
  stageWorkspace(root);
  mkdirSync(join(app, "src"), { recursive: true });
  cpSync("fixtures/telemetry_tests.blood.in", join(app, "src/main.blood"));
  writeFileSync(
    join(app, "package.blood"),
    `Package {
    name: "telemetry_tests"
    deps: [Dep { name: "worker", caps: [] }, ${dependency("web_sys")}]
    caps: []
    src: "src"
}`,
  );
  writeFileSync(
    join(app, "wrangler.json"),
    JSON.stringify({
      version_metadata: { binding: "VERSION_METADATA" },
      ratelimits: [
        { name: "RATE_LIMITER", namespace_id: "1001", simple: { limit: 2, period: 10 } },
      ],
      analytics_engine_datasets: [{ binding: "ANALYTICS", dataset: "sample" }],
    }),
  );
  for (const args of [["types"], ["telemetry_tests.fetch", "--typed"]]) {
    execFileSync("blood", ["run", "worker_build", "--", ...args], { cwd: app, stdio: "inherit" });
  }
  const entry = join(app, "build/test.mjs");
  const source = readFileSync(join(app, "build/entrypoint.mjs"), "utf8");
  writeFileSync(
    entry,
    source.replace(
      'import module from "./worker.wasm";',
      `
    import { readFileSync } from "node:fs"
    const module = new WebAssembly.Module(readFileSync(new URL("./worker.wasm", import.meta.url)))
  `,
    ),
  );
  const worker = (await import(pathToFileURL(entry))).default;
  const collect = (...args) => records.push(JSON.stringify(args));
  console.log = collect;
  console.info = collect;
  console.warn = collect;
  console.error = collect;
  console.debug = collect;

  async function response(path, env, ctx = {}) {
    return worker.fetch(new Request(`https://test.invalid${path}`), env, {
      waitUntil() {},
      ...ctx,
    });
  }
  async function check(path, env, status, text, ctx = {}) {
    const reply = await response(path, env, ctx);
    const body = await reply.text();
    assert.equal(reply.status, status, `${path}: ${body}`);
    assert.equal(body, text, path);
  }
  const limiter = (handler = () => Promise.resolve({ success: true })) => ({
    limit: handler,
  });
  const analytics = (handler = () => {}) => ({ writeDataPoint: handler });

  // Deployment metadata binding is distinct from invocation context metadata.
  const metadata = {
    id: "deploy-version-123",
    tag: "release-7",
    timestamp: "2026-12-30T01:02:03Z",
  };
  {
    const reply = await response(
      "/metadata",
      { VERSION_METADATA: metadata },
      { version: "invocation-context-9" },
    );
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), {
      ...metadata,
      context_version: "invocation-context-9",
    });
  }
  for (const bad of [
    "text",
    42,
    null,
    [],
    {},
    { id: "x", tag: "", timestamp: 7 },
    { id: 1, tag: "", timestamp: "now" },
  ]) {
    await check("/metadata", { VERSION_METADATA: bad }, 409, "wrong_binding");
  }
  await check("/metadata", {}, 404, "missing_binding");
  {
    const env = {};
    Object.defineProperty(env, "VERSION_METADATA", {
      enumerable: true,
      get() {
        throw new Error("private version failure");
      },
    });
    await check("/metadata", env, 503, "unavailable");
  }
  await check("/metadata/wrong", { ANALYTICS: analytics() }, 409, "wrong_binding");
  await check(
    "/metadata/wrong",
    {
      get ANALYTICS() {
        throw new Error("unrelated");
      },
    },
    409,
    "wrong_binding",
  );
  await check("/metadata/missing", {}, 404, "missing_binding");
  await check(
    "/metadata",
    { VERSION_METADATA: { id: "x".repeat(70000), tag: "", timestamp: "now" } },
    413,
    "limit_exceeded",
  );

  // Rate limit allowed, denied, weighted and failure decisions.
  {
    const calls = [];
    const env = {
      RATE_LIMITER: limiter((options) => {
        calls.push(options);
        return Promise.resolve({ success: options.key !== "blocked" });
      }),
    };
    await check("/rate?key=alice&delta=2", env, 200, "allowed");
    await check("/rate?key=alice", env, 200, "allowed");
    await check("/rate?key=blocked&delta=3", env, 429, "denied");
    await check("/rate", env, 200, "allowed");
    assert.deepEqual(calls, [
      { key: "alice", delta: 2 },
      { key: "alice", delta: 1 },
      { key: "blocked", delta: 3 },
      { key: "key", delta: 1 },
    ]);
    await check("/rate?key=x&delta=4294967296", env, 400, "invalid_delta");
    await check("/rate/escaped", env, 200, "allowed");
    assert.equal(calls.at(-1).key, "\x01".repeat(65536));
  }
  {
    const gate = Promise.withResolvers();
    const calls = [];
    const env = {
      RATE_LIMITER: limiter((options) => {
        calls.push(options);
        return gate.promise;
      }),
    };
    const pending = response("/rate?key=deferred", env);
    await Promise.race([
      pending.then(() => assert.fail("request completed before the limiter resolved")),
      new Promise((resolve) => setImmediate(resolve)),
    ]);
    assert.deepEqual(calls, [{ key: "deferred", delta: 1 }]);
    gate.resolve({ success: false });
    const reply = await pending;
    assert.equal(reply.status, 429);
    assert.equal(await reply.text(), "denied");
  }
  await check("/rate", {}, 404, "missing_binding");
  await check(
    "/rate",
    new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error("descriptor");
        },
      },
    ),
    503,
    "unavailable",
  );
  for (const bad of [{}, { limit: 1 }, "text", 7, null]) {
    await check("/rate", { RATE_LIMITER: bad }, 409, "wrong_binding");
  }
  {
    const env = {};
    Object.defineProperty(env, "RATE_LIMITER", {
      enumerable: true,
      get() {
        throw new Error("private limiter failure");
      },
    });
    await check("/rate", env, 503, "unavailable");
  }
  await check(
    "/rate",
    {
      RATE_LIMITER: limiter(() => {
        throw new Error("private limit failure");
      }),
    },
    503,
    "unavailable",
  );
  await check(
    "/rate",
    { RATE_LIMITER: limiter(() => Promise.reject(new Error("private reject"))) },
    503,
    "unavailable",
  );
  await check("/rate", { RATE_LIMITER: limiter(() => Promise.resolve({})) }, 400, "invalid");
  {
    let called = false;
    const env = {
      RATE_LIMITER: limiter(() => {
        called = true;
        return Promise.resolve({ success: true });
      }),
      ANALYTICS: analytics(() => {
        called = true;
      }),
    };
    await check("/rate/wrong", env, 409, "wrong_binding");
    await check("/rate/missing", env, 404, "missing_binding");
    await check("/rate/invalid", env, 400, "invalid");
    await check("/rate/large-key", env, 413, "limit_exceeded");
    assert.equal(called, false);
  }

  // Analytics Engine points are validated and passed as bounded data points.
  {
    const writes = [];
    const env = { ANALYTICS: analytics((point) => writes.push(point)) };
    await check("/analytics", env, 200, "written");
    assert.deepEqual(writes, [{ blobs: ["alpha", "é"], doubles: [1.5, -2], indexes: ["index"] }]);
    await check("/analytics/op?op=empty", env, 200, "written");
    assert.deepEqual(writes.at(-1), { blobs: [], doubles: [], indexes: [] });
    for (const [op, status, text] of [
      ["blobs20", 200, "written"],
      ["blobs21", 413, "limit_exceeded"],
      ["doubles20", 200, "written"],
      ["doubles21", 413, "limit_exceeded"],
      ["indexes2", 413, "limit_exceeded"],
      ["direct", 413, "limit_exceeded"],
      ["index96", 200, "written"],
      ["index97", 413, "limit_exceeded"],
      ["bytes16000", 200, "written"],
      ["bytes16001", 413, "limit_exceeded"],
      ["utf816000", 200, "written"],
      ["utf816002", 413, "limit_exceeded"],
      ["infinity", 400, "invalid"],
      ["nan", 400, "invalid"],
    ]) {
      const before = writes.length;
      const reply = await response(`/analytics/op?op=${op}`, env);
      const body = await reply.text();
      assert.equal(reply.status, status, `${op}: ${body}`);
      assert.equal(body, text, op);
      if (status === 200) {
        assert.equal(writes.length, before + 1, op);
      } else {
        assert.equal(writes.length, before, `${op} reached the binding`);
      }
    }
  }
  {
    const writes = [];
    const env = { ANALYTICS: analytics((point) => writes.push(point)) };
    await check("/analytics/op?op=burst250", env, 200, "written");
    assert.equal(writes.length, 250);
    await check("/analytics/op?op=burst251", env, 413, "limit_exceeded");
    assert.equal(writes.length, 500);
    await check("/analytics", env, 200, "written");
    assert.equal(writes.length, 501);
  }
  await check("/analytics", {}, 404, "missing_binding");
  for (const bad of [{}, { writeDataPoint: 1 }, "text", 7, null]) {
    await check("/analytics", { ANALYTICS: bad }, 409, "wrong_binding");
  }
  {
    const env = {};
    Object.defineProperty(env, "ANALYTICS", {
      enumerable: true,
      get() {
        throw new Error("private analytics failure");
      },
    });
    await check("/analytics", env, 503, "unavailable");
  }
  await check(
    "/analytics",
    {
      ANALYTICS: analytics(() => {
        throw new Error("private write failure");
      }),
    },
    503,
    "unavailable",
  );
  {
    let called = false;
    const env = {
      ANALYTICS: analytics(() => {
        called = true;
      }),
      RATE_LIMITER: limiter(),
    };
    await check("/analytics/op?op=wrong", env, 409, "wrong_binding");
    await check("/analytics/op?op=missing", env, 404, "missing_binding");
    assert.equal(called, false);
  }
  assert.deepEqual(records, []);
  originalConsole.log(
    "Telemetry metadata, rate limit decisions, analytics bounds and failures passed",
  );
} finally {
  console.log = originalConsole.log;
  console.info = originalConsole.info;
  console.warn = originalConsole.warn;
  console.error = originalConsole.error;
  console.debug = originalConsole.debug;
  rmSync(root, { force: true, recursive: true });
}
