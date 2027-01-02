// From workers/: node tests/fetchers.mjs — real Wasm, controlled host failures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { dependency, stageWorkspace } from "../tools/bloods.mjs";

const root = mkdtempSync(join(tmpdir(), "blood-fetchers-"));
const app = join(root, "examples/dispatch");
const original = globalThis.fetch;
try {
  stageWorkspace(root);
  mkdirSync(join(app, "src"), { recursive: true });
  cpSync("fixtures/fetchers.blood.in", join(app, "src/main.blood"));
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
      services: [{ binding: "API", service: "test" }],
      assets: { directory: "./public", binding: "FILES" },
    }),
  );
  for (const args of [["types"], ["dispatch_test.fetch", "--typed"]]) {
    execFileSync("blood", ["run", "worker_build", "--", ...args], { cwd: app, stdio: "inherit" });
  }
  async function loadAdapter(name) {
    const entry = join(app, "build", name);
    const js = readFileSync(join(app, "build/entrypoint.mjs"), "utf8");
    // Observe the Wasm payload and host upload handoff separately from the
    // incoming request, which the fixture buffers before invoking the handler.
    const observed = js
      .replace("new Request(url.href, {", "new ObservedRequest(url.href, {")
      .replace(
        /async function outbound\(op, body, scope, original\) \{/,
        "$&\n    payloads.push(body?.length ?? 0);",
      )
      .replace(/function uploadBody\([^)]*\) \{/, "$&\n  uploads++;");
    writeFileSync(
      entry,
      observed.replace(
        'import module from "./worker.wasm";',
        `
    import { readFileSync } from "node:fs"
    export const payloads = []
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
      ),
    );
    return import(pathToFileURL(entry));
  }
  const adapter = await loadAdapter("test.mjs");
  const worker = adapter.default;
  const call = (path, env, init) =>
    worker.fetch(new Request(`https://test.invalid/${path}`, init), env, { waitUntil() {} });
  const text = async (path, env, init) => (await call(path, env, init)).text();
  const calls = [];
  globalThis.fetch = () => {
    calls.push("global");
    return new Response("public");
  };
  const api = {
    fetch() {
      calls.push("service");
      return new Response("private");
    },
  };
  const env = {
    API: api,
    FILES: {
      fetch() {
        calls.push("assets");
        return new Response("file");
      },
    },
    OTHER: api,
  };
  const guarded = {
    get API() {
      calls.push("lookup API");
      return api;
    },
    get FILES() {
      calls.push("lookup FILES");
      return env.FILES;
    },
  };
  const post = { method: "POST", body: "payload" };
  for (const target of ["global", "assets", "service"]) {
    assert.equal(await text(`integrity/${target}`, guarded, post), "integrity");
  }
  assert.equal(await text("integrity/clone", guarded), "integrity");
  assert.equal(await text("space/service", guarded, post), "integrity");
  assert.deepEqual(calls, []);
  assert.deepEqual(adapter.payloads, [0, 0, 0, 0, 0]);
  assert.equal(adapter.uploads, 0);
  const beforeCache = adapter.payloads.length;
  for (const target of ["global", "assets", "service"]) {
    for (const mode of ["reload", "force", "only"]) {
      assert.equal(await text(`cache/${mode}/${target}`, guarded, post), "cache");
    }
  }
  assert.deepEqual(calls, []);
  assert.equal(adapter.payloads.length, beforeCache + 9);
  assert.ok(adapter.payloads.slice(beforeCache).every((size) => size === 0));
  assert.equal(adapter.uploads, 0);
  const beforeEmpty = adapter.payloads.length;
  assert.equal(await text("empty/global", env, post), "public");
  assert.equal(await text("empty/assets", env, post), "file");
  assert.equal(await text("empty/service", env, post), "private");
  assert.deepEqual(adapter.payloads.slice(beforeEmpty), [7, 7, 7]);
  assert.equal(adapter.uploads, 3);
  assert.deepEqual(calls, ["global", "assets", "service"]);
  calls.length = 0;
  for (const bad of [{}, Object.create(env), { API: {} }, { API: "text" }]) {
    assert.equal(await text("service", bad), "invalid");
  }
  assert.equal(await text("wrong", env), "invalid");
  assert.equal(await text("undeclared", env), "invalid");
  assert.equal(await text("abort", env), "aborted");
  assert.deepEqual(calls, []);
  assert.equal(await text("global", env), "public");
  assert.equal(await text("assets", env), "file");
  assert.equal(await text("service", env), "private");
  assert.deepEqual(calls, ["global", "assets", "service"]);
  const response = await call(
    "post",
    {
      API: {
        async fetch(req) {
          return new Response(await req.text(), {
            status: 409,
            headers: { "x-method": req.method },
          });
        },
      },
    },
    { method: "POST", body: "payload" },
  );
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("x-method"), "POST");
  assert.equal(await response.text(), "payload");
  assert.equal(
    await text("error", {
      API: {
        async fetch() {
          throw Error("private diagnostic");
        },
      },
    }),
    "HTTP request failed",
  );
  assert.equal(
    await text("timeout", {
      API: {
        fetch(req) {
          return new Promise((_, reject) =>
            req.signal.addEventListener("abort", () => reject(req.signal.reason)),
          );
        },
      },
    }),
    "timeout",
  );
  let headersAborted = 0;
  const headersStream = (req) =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("first"));
          req.signal.addEventListener(
            "abort",
            () => {
              headersAborted++;
              try {
                c.error(req.signal.reason);
              } catch {}
            },
            { once: true },
          );
        },
      }),
    );
  const headersEnv = {
    API: { fetch: headersStream },
    FILES: { fetch: headersStream },
  };
  for (const target of ["global", "assets", "service"]) {
    const before = headersAborted;
    const saved = globalThis.fetch;
    const controller = new AbortController();
    const afterHeaders = (req) => {
      const response = headersStream(req);
      setImmediate(() => controller.abort("disconnect"));
      return response;
    };
    globalThis.fetch = afterHeaders;
    try {
      const binding = { fetch: afterHeaders };
      assert.equal(
        await text(target, { API: binding, FILES: binding }, { signal: controller.signal }),
        "aborted",
      );
    } finally {
      globalThis.fetch = saved;
    }
    assert.equal(headersAborted, before + 1, `${target} buffered disconnect signal`);
  }
  for (const target of ["global", "assets", "service"]) {
    const before = headersAborted;
    const saved = globalThis.fetch;
    globalThis.fetch = async (req) => headersStream(req);
    try {
      assert.equal(await text(`body-timeout/${target}`, headersEnv), "timeout");
    } finally {
      globalThis.fetch = saved;
    }
    assert.equal(headersAborted, before + 1, `${target} buffered deadline abort`);
  }
  for (const target of ["global", "assets", "service"]) {
    const before = headersAborted;
    const saved = globalThis.fetch;
    globalThis.fetch = async (req) => headersStream(req);
    try {
      const streamed = await call(`stream-timeout/${target}`, headersEnv);
      assert.equal(streamed.status, 200);
      const reader = streamed.body.getReader();
      const first = await reader.read();
      assert.equal(new TextDecoder().decode(first.value), "first");
      await assert.rejects(reader.read(), `${target} streamed deadline abort`);
    } finally {
      globalThis.fetch = saved;
    }
    assert.equal(headersAborted, before + 1, `${target} streamed deadline signal`);
  }
  for (const target of ["global", "assets", "service"]) {
    const before = headersAborted;
    const saved = globalThis.fetch;
    globalThis.fetch = async (req) => headersStream(req);
    const controller = new AbortController();
    try {
      const streamed = await call(`disconnect/${target}`, headersEnv, {
        signal: controller.signal,
      });
      assert.equal(streamed.status, 200);
      const reader = streamed.body.getReader();
      const first = await reader.read();
      assert.equal(new TextDecoder().decode(first.value), "first");
      controller.abort("disconnect");
      await assert.rejects(reader.read(), `${target} linked disconnect abort`);
    } finally {
      globalThis.fetch = saved;
    }
    assert.equal(headersAborted, before + 1, `${target} linked disconnect signal`);
  }
  let cancelled = 0;
  const source = {
    API: {
      fetch: () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array(4194305));
            },
            cancel() {
              cancelled++;
            },
          }),
        ),
    },
  };
  assert.equal(await text("large", source), "limit");
  await (await call("stream", source)).body.cancel();
  assert.equal(cancelled, 2);
  calls.length = 0;
  assert.equal(await text("budget", env), "limit");
  assert.deepEqual(calls, ["service", ...Array(15).fill("assets")]);
  await Promise.all(
    Array.from({ length: 8 }, async (_, i) => {
      const local = {
        API: {
          async fetch() {
            return new Response(String(i));
          },
        },
      };
      assert.equal(await text("service", local), String(i));
    }),
  );
  // Capture the constructor input before Node can supply defaults (including
  // duplex). A static asset response cannot echo the options it received.
  for (const live of [false, true]) {
    let probe = adapter;
    if (live) {
      execFileSync(
        "blood",
        ["run", "worker_build", "--", "dispatch_test.fetch", "--typed", "--stream"],
        {
          cwd: app,
          stdio: "inherit",
        },
      );
      probe = await loadAdapter("live.mjs");
    }
    const echo = (target) => async (request) => new Response(`${target}:${await request.text()}`);
    globalThis.fetch = echo("global");
    const bindings = { API: { fetch: echo("service") }, FILES: { fetch: echo("assets") } };
    for (const target of ["global", "service", "assets"]) {
      if (live) {
        const uploads = probe.uploads;
        const lookups = calls.length;
        for (const kind of ["cache/reload", "integrity"]) {
          const input = new Request(`https://test.invalid/${kind}/${target}`, post);
          const rejected = await probe.default.fetch(input, guarded, { waitUntil() {} });
          assert.equal(await rejected.text(), kind.split("/")[0]);
        }
        assert.equal(probe.uploads, uploads);
        assert.equal(calls.length, lookups);
      }
      const input = new Request(`https://test.invalid/${live ? "upload" : "options"}/${target}`, {
        method: "POST",
        body: "payload",
        headers: { cookie: "inherited", authorization: "inherited", "x-test": "kept" },
      });
      const before = probe.inputs.length;
      const reply = await probe.default.fetch(input, bindings, { waitUntil() {} });
      assert.equal(await reply.text(), `${target}:payload`);
      assert.equal(probe.inputs.length, before + 1);
      const init = probe.inputs.at(-1);
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "manual");
      assert.equal(init.cache, live ? undefined : "no-store");
      assert.equal(init.duplex, live ? "half" : undefined);
      assert.equal(init.body instanceof ReadableStream, live);
      assert(init.signal instanceof AbortSignal);
      assert.equal(init.headers.get("x-test"), "kept");
      for (const field of ["cookie", "authorization", "referer"]) assert(!init.headers.has(field));
      for (const field of [
        "mode",
        "credentials",
        "referrer",
        "referrerPolicy",
        "keepalive",
        "priority",
        "integrity",
      ]) {
        assert(!Object.hasOwn(init, field), `${target} forwarded ${field}`);
      }
    }
  }
  console.log("Fetch binding isolation, options, errors, deadline, cancellation and limits passed");
} finally {
  globalThis.fetch = original;
  rmSync(root, { recursive: true, force: true });
}
