// Controlled dynamic dispatch adapter checks: real generated Wasm, closed
// namespace selector, bounded target/options, isolated errors and no fallback.
// No Wrangler, account, deployment or remote Worker is contacted.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { dependency, stageWorkspace } from "../tools/bloods.mjs";

const root = mkdtempSync(join(tmpdir(), "blood-dispatch-"));
const app = join(root, "examples/dispatch-probe");
const originalFetch = globalThis.fetch;
const bloodEnv = { ...process.env, BLOOD_DB: undefined, BLOOD_OFFLINE: "1" };
const privateText = "private-diagnostic-do-not-leak";
try {
  stageWorkspace(root);
  mkdirSync(join(app, "src"), { recursive: true });
  cpSync("fixtures/dispatch.blood.in", join(app, "src/main.blood"));
  writeFileSync(
    join(app, "package.blood"),
    `Package {
    name: "dispatch_test"
    deps: [Dep { name: "worker", caps: [] }, ${dependency("web_sys")}]
    caps: []
    src: "src"
}`,
  );
  writeFileSync(
    join(app, "wrangler.json"),
    JSON.stringify({
      dispatch_namespaces: [
        { binding: "TENANTS", namespace: "private-dispatch-namespace" },
        { binding: "BACKUP", namespace: "private-backup-namespace" },
      ],
      services: [{ binding: "API", service: "private-service" }],
    }),
  );
  for (const args of [
    ["types", "--strict"],
    ["dispatch_test.fetch", "--typed", "--strict"],
  ]) {
    execFileSync("blood", ["run", "worker_build", "--", ...args], {
      cwd: app,
      env: bloodEnv,
      stdio: "inherit",
    });
  }
  const generated = readFileSync(join(app, "src/ext/bindings.blood"), "utf8");
  assert.match(generated, /fn TENANTS\(env: Self\) -> worker\.DispatchNamespace/);
  assert.match(generated, /fn BACKUP\(env: Self\) -> worker\.DispatchNamespace/);
  assert.match(generated, /worker\.Env\.dispatch_namespace\(env, "TENANTS"\)/);
  assert.doesNotMatch(generated, /private-dispatch-namespace|private-backup-namespace/);
  assert.doesNotMatch(generated, /fn API\(env: Self\) -> worker\.DispatchNamespace/);

  const entry = join(app, "build/probe.mjs");
  const source = readFileSync(join(app, "build/entrypoint.mjs"), "utf8");
  const observed = source
    .replace("new Request(url.href, {", "new ObservedRequest(url.href, {")
    .replace(
      /async function outbound\(op, body, scope, original\) \{/,
      "$&\n    payloads.push(body?.length ?? 0);\n    commands.push(JSON.parse(JSON.stringify(op)));",
    )
    .replace(/function uploadBody\([^)]*\) \{/, "$&\n  uploads++;")
    .replace(
      'import module from "./worker.wasm";',
      `
    import { readFileSync } from "node:fs"
    export const payloads = []
    export const commands = []
    export let uploads = 0
    export const inputs = []
    class ObservedRequest extends Request {
      constructor(url, init) {
        inputs.push(init)
        super(url, init)
      }
    }
    const module = new WebAssembly.Module(readFileSync(new URL("./worker.wasm", import.meta.url)))
  `,
    );
  writeFileSync(entry, observed + "\nexport { invocations }\n");
  assert.match(source, /case "dispatch:" \+ "TENANTS":/);
  assert.match(source, /case "dispatch:" \+ "BACKUP":/);
  assert.doesNotMatch(source, /case "dispatch:" \+ "OTHER":/);
  assert.doesNotMatch(source, /case "dispatch:" \+ "API":/);
  assert.doesNotMatch(
    source,
    /private-dispatch-namespace|private-backup-namespace|private-service/,
  );
  const adapter = await import(pathToFileURL(entry));

  let globalCalls = 0;
  globalThis.fetch = () => {
    globalCalls++;
    return new Response("public fallback");
  };
  const call = (path, env, init) =>
    adapter.default.fetch(new Request(`https://test.invalid${path}`, init), env, {
      waitUntil() {},
    });
  const text = async (path, env, init) => {
    const response = await call(path, env, init);
    return { status: response.status, body: await response.text() };
  };

  function namespace(name, handlers = {}) {
    const record = { gets: 0, calls: [], fetches: 0 };
    const value = {
      get(target, args, options) {
        record.gets++;
        record.calls.push({ target, args, options });
        if (handlers.get) return handlers.get(target, args, options, record);
        return {
          async fetch(request) {
            record.fetches++;
            if (handlers.fetch) return handlers.fetch(request, target, args, options, record);
            return new Response(`${name}:${target}:${await request.text()}`, { status: 201 });
          },
        };
      },
    };
    return { value, record };
  }
  function envWith(values, reads, names) {
    const env = { ...values };
    for (const name of names) {
      Object.defineProperty(env, name, {
        enumerable: true,
        get() {
          reads.push(name);
          throw new Error(privateText);
        },
      });
    }
    return env;
  }

  // Successful dispatch sends the declared namespace binding, dynamic target,
  // props object and supported limits, and returns the target's response.
  {
    const primary = namespace("primary");
    const backup = namespace("backup");
    const apiCalls = [];
    const env = {
      TENANTS: primary.value,
      BACKUP: backup.value,
      API: {
        fetch() {
          apiCalls.push("fetch");
        },
      },
    };
    const success = await text("/options", env);
    assert.equal(success.status, 201);
    assert.equal(success.body, "primary:tenant-alpha:");
    assert.deepEqual(primary.record.calls, [
      {
        target: "tenant-alpha",
        args: { props: { tenant: "alpha", permissions: ["read", "write"] } },
        options: { limits: { cpuMs: 50, subRequests: 5 } },
      },
    ]);
    assert.equal(primary.record.fetches, 1);
    assert.equal(backup.record.gets, 0);
    assert.equal(apiCalls.length, 0);

    const plain = await text("/plain", env);
    assert.equal(plain.status, 201);
    assert.equal(plain.body, "primary:tenant-beta:");
    const last = primary.record.calls.at(-1);
    assert.equal(last.target, "tenant-beta");
    assert.deepEqual(last.args, {});
    assert.equal(last.options, undefined);
    const input = adapter.inputs.at(-1);
    assert.equal(input.redirect, "manual");
    assert(!Object.hasOwn(input, "mode"));
    assert(!Object.hasOwn(input, "credentials"));

    const post = await text("/post", env, { method: "POST", body: "payload" });
    assert.equal(post.status, 201);
    assert.equal(post.body, "primary:tenant-post:payload");
    assert.equal(primary.record.calls.at(-1).target, "tenant-post");
    assert.equal(globalCalls, 0);
    assert.equal(adapter.invocations.size, 0);
  }

  // Streaming responses stay scoped to the invocation; cancelling the reply
  // cancels the target stream without affecting later calls.
  {
    let cancelled = 0;
    const primary = namespace("primary", {
      fetch() {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("first"));
              controller.enqueue(new TextEncoder().encode("second"));
              controller.close();
            },
            cancel() {
              cancelled++;
            },
          }),
          { status: 200 },
        );
      },
    });
    const response = await call("/stream", { TENANTS: primary.value });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "firstsecond");
    assert.equal(cancelled, 0);
    assert.equal(adapter.invocations.size, 0);
    assert.equal(globalCalls, 0);

    let stalledCancelled = 0;
    const stalled = namespace("primary", {
      fetch() {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("first"));
            },
            cancel() {
              stalledCancelled++;
            },
          }),
          { status: 200 },
        );
      },
    });
    const cancelResponse = await call("/stream", { TENANTS: stalled.value });
    assert.equal(cancelResponse.status, 200);
    const reader = cancelResponse.body.getReader();
    const first = await reader.read();
    assert.equal(new TextDecoder().decode(first.value), "first");
    await reader.cancel("done");
    assert.equal(stalledCancelled, 1);
    assert.equal(adapter.invocations.size, 0);
    assert.equal(globalCalls, 0);
  }

  // Invalid target/options/props and oversized props reject before namespace
  // lookup, payload serialization or upload transfer.
  {
    const primary = namespace("primary");
    const backup = namespace("backup");
    const reads = [];
    const env = envWith({ TENANTS: primary.value, BACKUP: backup.value }, reads, ["OTHER", "API"]);
    const beforePayloads = adapter.payloads.length;
    const beforeUploads = adapter.uploads;
    for (const path of [
      "/invalid/target/empty",
      "/invalid/target/chars",
      "/invalid/target/long",
      "/invalid/cpu-zero",
      "/invalid/sub-over",
      "/invalid/props-array",
    ]) {
      const result = await text(path, env);
      assert.equal(result.status, 400, path);
      assert.equal(result.body, "invalid:Invalid dispatch request", path);
    }
    const oversized = await text("/limit/props", env);
    assert.equal(oversized.status, 413);
    assert.equal(oversized.body, "limit");
    assert.equal(primary.record.gets, 0);
    assert.equal(backup.record.gets, 0);
    assert.deepEqual(reads, []);
    assert.equal(globalCalls, 0);
    assert(adapter.payloads.slice(beforePayloads).every((size) => size === 0));
    assert.equal(adapter.uploads, beforeUploads);

    const beforePost = adapter.payloads.length;
    const post = await text("/invalid/target/chars", env, { method: "POST", body: "private-body" });
    assert.equal(post.status, 400);
    assert.equal(adapter.payloads.length, beforePost + 1);
    assert.equal(adapter.payloads.at(-1), 0);
    assert.equal(adapter.uploads, beforeUploads);
    assert.equal(primary.record.gets, 0);
    assert.equal(globalCalls, 0);
    assert.equal(adapter.invocations.size, 0);
  }

  // Missing targets, malformed namespace objects and remote get failures are
  // isolated categories; raw diagnostics never reach Blood or the response.
  {
    const backup = namespace("backup");
    const reads = [];
    const makeEnv = (tenants) =>
      envWith(
        tenants === undefined
          ? { BACKUP: backup.value }
          : { BACKUP: backup.value, TENANTS: tenants },
        reads,
        ["OTHER", "API"],
      );
    const missing = await text("/plain", makeEnv());
    assert.equal(missing.status, 409);
    assert.equal(missing.body, "invalid:Unavailable fetch binding");
    const wrongFamily = await text(
      "/plain",
      makeEnv({
        fetch() {
          throw new Error(privateText);
        },
      }),
    );
    assert.equal(wrongFamily.status, 409);
    assert.equal(wrongFamily.body, "invalid:Unavailable fetch binding");
    const throwingGet = namespace("primary", {
      get() {
        throw new Error(`${privateText} Worker not found`);
      },
    });
    const missingTarget = await text("/plain", makeEnv(throwingGet.value));
    assert.equal(missingTarget.status, 404);
    assert.equal(missingTarget.body, "invalid:Unavailable dispatch target");
    assert(!missingTarget.body.includes(privateText));
    assert(!missingTarget.body.includes("Worker not found"));
    assert.equal(throwingGet.record.gets, 1);
    assert.equal(throwingGet.record.fetches, 0);
    for (const stub of [null, {}, { fetch: 1 }]) {
      const invalid = namespace("primary", { get: () => stub });
      const result = await text("/plain", makeEnv(invalid.value));
      assert.equal(result.status, 404);
      assert.equal(result.body, "invalid:Unavailable dispatch target");
    }
    const getterEnv = envWith({ BACKUP: backup.value }, reads, ["OTHER", "API"]);
    Object.defineProperty(getterEnv, "TENANTS", {
      enumerable: true,
      get() {
        reads.push("TENANTS");
        throw new Error(privateText);
      },
    });
    const inaccessible = await text("/plain", getterEnv);
    assert.equal(inaccessible.status, 422);
    assert.equal(inaccessible.body, "invalid:Invalid HTTP request");
    assert(!inaccessible.body.includes(privateText));
    assert.equal(backup.record.gets, 0);
    assert.deepEqual(reads, ["TENANTS"]);
    assert.equal(globalCalls, 0);
    assert.equal(adapter.invocations.size, 0);
  }

  // namespace.get is synchronous per the Cloudflare contract. Promises and
  // arbitrary thenables fail closed without awaiting or invoking then, and a
  // rejected Promise is observed without an unhandled rejection.
  {
    const reads = [];
    const makeEnv = (tenants) =>
      envWith({ BACKUP: namespace("backup").value, TENANTS: tenants }, reads, ["OTHER", "API"]);
    const stub = {
      async fetch() {
        return new Response("should not run");
      },
    };
    const resolved = namespace("primary", { get: () => Promise.resolve(stub) });
    let result = await text("/plain", makeEnv(resolved.value));
    assert.equal(result.status, 404);
    assert.equal(result.body, "invalid:Unavailable dispatch target");
    assert.equal(resolved.record.fetches, 0);
    const rejected = namespace("primary", { get: () => Promise.reject(new Error(privateText)) });
    result = await text("/plain", makeEnv(rejected.value));
    assert.equal(result.status, 404);
    assert.equal(result.body, "invalid:Unavailable dispatch target");
    await new Promise((resolve) => setImmediate(resolve));
    let thenCalls = 0;
    let fetchCalls = 0;
    const thenable = {
      fetch() {
        fetchCalls++;
        return new Response("should not run");
      },
    };
    Object.defineProperty(thenable, String.fromCharCode(116, 104, 101, 110), {
      enumerable: true,
      value(resolve) {
        thenCalls++;
        resolve(stub);
      },
    });
    const tricky = namespace("primary", { get: () => thenable });
    result = await text("/plain", makeEnv(tricky.value));
    assert.equal(result.status, 404);
    assert.equal(result.body, "invalid:Unavailable dispatch target");
    assert.equal(thenCalls, 0);
    assert.equal(fetchCalls, 0);
    assert.equal(globalCalls, 0);
    assert.equal(adapter.invocations.size, 0);
  }

  // Pre-aborted dispatch fails before lookup and never falls back; streaming
  // cancellation is covered above.
  {
    const primary = namespace("primary");
    const backup = namespace("backup");
    const result = await text("/abort", { TENANTS: primary.value, BACKUP: backup.value });
    assert.equal(result.status, 499);
    assert.equal(result.body, "aborted");
    assert.equal(primary.record.gets, 0);
    assert.equal(primary.record.fetches, 0);
    assert.equal(backup.record.gets, 0);
    assert.equal(globalCalls, 0);
    assert.equal(adapter.invocations.size, 0);
  }

  // Undeclared, cross-family and sibling namespace names stay closed and
  // never fall back to another namespace or global Fetch.
  {
    const primary = namespace("primary");
    const backup = namespace("backup");
    const api = {
      fetch() {
        throw new Error("API fetch must not run");
      },
    };
    const reads = [];
    const env = envWith({ TENANTS: primary.value, BACKUP: backup.value, API: api }, reads, [
      "OTHER",
    ]);
    const undeclared = await text("/undeclared", env);
    assert.equal(undeclared.status, 409);
    assert.equal(undeclared.body, "invalid:Unavailable fetch binding");
    const wrong = await text("/wrong", env);
    assert.equal(wrong.status, 409);
    assert.equal(wrong.body, "invalid:Unavailable fetch binding");
    const missingBinding = await text("/plain", { BACKUP: backup.value });
    assert.equal(missingBinding.status, 409);
    assert.equal(missingBinding.body, "invalid:Unavailable fetch binding");
    assert.equal(primary.record.gets, 0);
    assert.equal(backup.record.gets, 0);
    assert.deepEqual(reads, []);
    assert.equal(globalCalls, 0);
    assert.equal(adapter.invocations.size, 0);
  }

  // Remote exceptions and rejected promises are opaque network failures; HTTP
  // error responses remain normal Fetched results.
  {
    for (const fetch of [
      () => {
        throw new Error(privateText);
      },
      async () => {
        throw new Error(privateText);
      },
      () => Promise.reject(new Error(privateText)),
    ]) {
      const primary = namespace("primary", { fetch });
      const result = await text("/plain", { TENANTS: primary.value });
      assert.equal(result.status, 502);
      assert.equal(result.body, "network:HTTP request failed");
      assert(!result.body.includes(privateText));
      assert.equal(globalCalls, 0);
      assert.equal(adapter.invocations.size, 0);
    }
    const upstream = namespace("primary", {
      fetch: () => new Response("upstream failure", { status: 503 }),
    });
    const forwarded = await text("/plain", { TENANTS: upstream.value });
    assert.equal(forwarded.status, 503);
    assert.equal(forwarded.body, "upstream failure");
    assert.equal(globalCalls, 0);
    const recovered = namespace("primary");
    const ok = await text("/plain", { TENANTS: recovered.value });
    assert.equal(ok.status, 201);
    assert.equal(ok.body, "primary:tenant-beta:");
  }

  // Operation budget applies to dispatch fetches and stops before another
  // namespace lookup; the invocation recovers cleanly afterward.
  {
    const primary = namespace("primary");
    const backup = namespace("backup");
    const result = await text("/budget", { TENANTS: primary.value, BACKUP: backup.value });
    assert.equal(result.status, 413);
    assert.equal(result.body, "limit");
    assert.equal(primary.record.gets, 16);
    assert.equal(primary.record.fetches, 16);
    assert.equal(backup.record.gets, 0);
    assert.equal(globalCalls, 0);
    assert.equal(adapter.invocations.size, 0);
    const after = await text("/plain", { TENANTS: primary.value });
    assert.equal(after.status, 201);
  }

  // Concurrent invocations keep separate namespaces, state and failures.
  {
    const gate = Promise.withResolvers();
    const failing = namespace("primary", {
      async fetch() {
        await gate.promise;
        throw new Error(privateText);
      },
    });
    const pending = text("/plain", { TENANTS: failing.value });
    await Promise.race([
      pending.then(() => assert.fail("request completed before rejection")),
      new Promise((resolve) => setImmediate(resolve)),
    ]);
    const good = namespace("good");
    const concurrent = await Promise.all([
      text("/options", { TENANTS: good.value }),
      text("/post", { TENANTS: namespace("other").value }, { method: "POST", body: "body" }),
    ]);
    assert.equal(concurrent[0].status, 201);
    assert.equal(concurrent[0].body, "good:tenant-alpha:");
    assert.equal(concurrent[1].status, 201);
    assert.equal(concurrent[1].body, "other:tenant-post:body");
    assert.equal(adapter.invocations.size, 0);
    gate.reject(new Error(privateText));
    const failed = await pending;
    assert.equal(failed.status, 502);
    assert.equal(failed.body, "network:HTTP request failed");
    assert.equal(adapter.invocations.size, 0);
    assert.equal(globalCalls, 0);
  }

  // Existing global and service Fetch commands keep the legacy wire fields;
  // only dispatch commands carry the optional dispatch object.
  {
    const commandsBefore = adapter.commands.length;
    const serviceCalls = [];
    const serviceEnv = {
      API: {
        async fetch(request) {
          serviceCalls.push(request.method);
          return new Response("service-ok", { status: 200 });
        },
      },
    };
    const service = await text("/service", serviceEnv);
    assert.equal(service.status, 200);
    assert.equal(service.body, "service-ok");
    assert.deepEqual(serviceCalls, ["GET"]);
    const globalBefore = globalCalls;
    const global = await text("/global", {});
    assert.equal(global.status, 200);
    assert.equal(global.body, "public fallback");
    assert.equal(globalCalls, globalBefore + 1);
    const recorded = adapter.commands.slice(commandsBefore);
    assert.equal(recorded.length, 2);
    const legacyKeys = [
      "binding",
      "cache",
      "exact_length",
      "family",
      "follows_request",
      "headers",
      "kind",
      "method",
      "mode",
      "object_id",
      "redirect",
      "stream_response",
      "timer_ids",
      "url",
    ];
    assert.deepEqual(Object.keys(recorded[0]).sort(), legacyKeys);
    assert.deepEqual(Object.keys(recorded[1]).sort(), legacyKeys);
    assert.equal(recorded[0].family, "service");
    assert.equal(recorded[1].family, "");
    assert(!Object.hasOwn(recorded[0], "dispatch"));
    assert(!Object.hasOwn(recorded[1], "dispatch"));
    const dispatchCommand = adapter.commands.find((op) => op.family === "dispatch");
    assert.deepEqual(Object.keys(dispatchCommand).sort(), [...legacyKeys, "dispatch"].sort());
    assert.deepEqual(dispatchCommand.dispatch, {
      target: "tenant-alpha",
      props: '{"tenant":"alpha","permissions":["read","write"]}',
      cpu_ms: 50,
      sub_requests: 5,
    });
  }

  // The committed typed example uses the generated accessor and dispatches
  // with its fixed limits; invalid and undeclared routes stay local.
  {
    const exampleDir = "examples/dispatch/build";
    const exampleEntry = join(root, "example-probe.mjs");
    const exampleSource = readFileSync(join(exampleDir, "entrypoint.mjs"), "utf8").replace(
      'import module from "./worker.wasm";',
      `import { readFileSync } from "node:fs"
      const module = new WebAssembly.Module(readFileSync(${JSON.stringify(join(exampleDir, "worker.wasm"))}))`,
    );
    writeFileSync(exampleEntry, exampleSource);
    const example = (await import(pathToFileURL(exampleEntry))).default;
    const exampleGets = [];
    const exampleEnv = {
      TENANTS: {
        get(target, args, options) {
          exampleGets.push({ target, args, options });
          return {
            async fetch() {
              return new Response("example-body", { status: 202 });
            },
          };
        },
      },
    };
    const reply = await example.fetch(
      new Request("https://test.invalid/dispatch/tenant-a"),
      exampleEnv,
      { waitUntil() {} },
    );
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), {
      target: "tenant-a",
      status: 202,
      body: "example-body",
    });
    assert.deepEqual(exampleGets, [
      { target: "tenant-a", args: {}, options: { limits: { cpuMs: 50, subRequests: 5 } } },
    ]);
    const invalidReply = await example.fetch(
      new Request("https://test.invalid/dispatch/bad.target"),
      exampleEnv,
      { waitUntil() {} },
    );
    assert.equal(invalidReply.status, 400);
    assert.equal(await invalidReply.text(), "Invalid dispatch request");
    const undeclaredReply = await example.fetch(
      new Request("https://test.invalid/undeclared"),
      exampleEnv,
      { waitUntil() {} },
    );
    assert.equal(undeclaredReply.status, 409);
    assert.equal(await undeclaredReply.text(), "Unavailable fetch binding");
    assert.equal(exampleGets.length, 1);
    assert.equal(globalCalls, 1);
  }
  assert.equal(globalCalls, 1);
} finally {
  globalThis.fetch = originalFetch;
  rmSync(root, { recursive: true, force: true });
}
console.log(
  "Dispatch namespace, target/options bounds, errors, limits, isolation and no-fallback passed",
);
