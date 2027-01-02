// From workers/: vp run kv#build, then node tests/adapter-retirement.mjs
// Use the generated adapter's actual timer, outbound and cleanup paths. Only
// the first instance gets a fault; recovery must instantiate fresh Wasm.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dir = new URL("../examples/kv/build/", import.meta.url);
const module = new WebAssembly.Module(readFileSync(new URL("worker.wasm", dir)));
const source =
  readFileSync(new URL("entrypoint.mjs", dir), "utf8")
    .replace(
      'import module from "./worker.wasm";',
      "export default function make(module, instantiate, setTimeout, clearTimeout, fetch) {",
    )
    .replace(
      "new WebAssembly.Instance(module, {",
      "instantiate(module, () => invocations.values().next().value, outbound, {",
    )
    .replace("export default {", "return {") + "\n}";
const { default: make } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

for (const fault of [
  "worker_read_chunk",
  "worker_abort_timer",
  "worker_release_request",
  "worker_release_timer",
  "worker_release_controller",
]) {
  const chunk = fault === "worker_read_chunk";
  const failure = chunk ? new Error("host import failed") : new WebAssembly.RuntimeError(fault);
  const pending = new Set(),
    cancelled = [],
    tasks = [],
    reentry = [];
  let instances = 0,
    failed = false,
    outboundResult,
    signal;
  const request = chunk
    ? new Request("https://test.invalid/kv/binary")
    : new Request("https://test.invalid/kv/stream", { method: "PUT", body: "unread" });
  const ctx = {
    waitUntil(task) {
      tasks.push(task);
    },
  };

  function instantiate(module, current, outbound, imports) {
    const instance = new WebAssembly.Instance(module, imports);
    if (++instances > 1) return instance;
    const env = imports.env;
    const exports = { ...instance.exports };
    // Leave the upload untouched, like a handler returning early.
    if (!chunk)
      exports.worker_fetch = () => {
        const scope = current();
        if (!scope.requestId) env.blood_watch_request(1n);
        env.blood_abort_schedule(1000n, 2n);
        env.blood_abort_schedule(2000n, 3n);
        env.blood_retain_controller(4n);
        scope.streams.push({
          stream: new ReadableStream({
            cancel() {
              cancelled.push("reader");
            },
          }),
        });
        scope.downloads.set(
          1,
          new ReadableStream({
            cancel() {
              cancelled.push("download");
            },
          }),
        );
        if (fault === "worker_abort_timer") {
          outboundResult = outbound(
            {
              family: "",
              binding: "",
              url: "https://silent.invalid",
              method: "GET",
              timer_ids: ["2"],
            },
            undefined,
            scope,
            request,
          );
          const fire = pending.values().next().value;
          assert.throws(fire, (error) => error === failure);
          assert.equal(signal.aborted, true);
        }
        return 0n;
      };
    for (const [name, fn] of Object.entries(exports)) {
      if (typeof fn !== "function") continue;
      exports[name] = (...args) => {
        if (failed) reentry.push(name);
        if (name === fault) {
          failed = true;
          throw failure;
        }
        return fn(...args);
      };
    }
    return { exports };
  }
  const worker = make(
    module,
    instantiate,
    (fn) => {
      pending.add(fn);
      return fn;
    },
    (fn) => pending.delete(fn),
    (req) =>
      new Promise((_, reject) => {
        signal = req.signal;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  );
  const STORE = {
    get: () => new Response(new Uint8Array(65537)).body,
    getWithMetadata() {
      throw new Error("unexpected metadata lookup");
    },
  };
  const result = worker.fetch(request, { STORE }, ctx);
  if (fault === "worker_abort_timer") {
    await result;
    assert.equal((await outboundResult).code, 11); // timeout
  } else {
    await assert.rejects(result, (error) => error === failure);
  }
  await Promise.all(tasks);
  assert.equal(pending.size, 0);
  if (!chunk) {
    assert.deepEqual(cancelled, ["reader", "download"]);
    assert.equal(request.bodyUsed, true);
  }
  assert.deepEqual(reentry, []);
  const next = await worker.fetch(new Request("https://test.invalid/missing"), {}, ctx);
  assert.equal(next.status, 404);
  assert.equal(instances, 2);
  console.log(`${fault}: cleanup and recovery passed`);
}
