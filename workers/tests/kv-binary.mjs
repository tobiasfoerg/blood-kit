// From workers/: node tests/kv-binary.mjs
// Exercise the generated adapter and real Wasm with deterministic KV faults.
// The live binding counterpart is pnpm bench:check.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "../bench/build.mjs";

const root = mkdtempSync(join(tmpdir(), "kv-binary-"));
const cap = 4 * 1024 * 1024;

async function exercise(worker) {
  const call = (path, get) =>
    worker.fetch(
      new Request(`https://test.invalid/${path}`),
      {
        STORE: {
          get,
          getWithMetadata() {
            throw new Error("unexpected metadata lookup");
          },
        },
      },
      { waitUntil() {} },
    );

  // Model a native BYOB source. A read may return fewer bytes than the
  // requested capacity. No size, metadata hint or second lookup is available.
  async function check(size, fault = "") {
    let reads = 0,
      consumed = 0,
      cancelled = 0,
      released = 0,
      lookups = 0;
    const sizes = [];
    const reader = {
      async readAtLeast(min, view) {
        sizes.push([consumed, min, view.byteLength]);
        reads++;
        if (fault === "read" && reads === 2) throw new Error("broken stream");
        const n = Math.min(size - consumed, view.length, reads === 2 ? 17 : Infinity);
        if (!n) return { done: true };
        view.fill(0xa5, 0, n);
        consumed += n;
        return { done: false, value: view.subarray(0, n) };
      },
      async cancel() {
        cancelled++;
        if (fault === "cancel") throw new Error("cancel failed");
      },
      releaseLock() {
        released++;
      },
    };
    const response = await call("get/key", (key, options) => {
      lookups++;
      assert.equal(key, "key");
      assert.equal(options.type, "stream");
      return {
        getReader({ mode }) {
          assert.equal(mode, "byob");
          return reader;
        },
      };
    });
    assert.equal(lookups, 1);
    assert.equal(released, 1);
    for (const [offset, min, capacity] of sizes) {
      assert(min > 0 && min <= capacity);
      assert(capacity <= (offset === cap ? 1 : cap - offset));
    }
    assert.equal(cancelled, size > cap ? 1 : 0);
    if (!fault || fault === "cancel") assert.equal(consumed, Math.min(size, cap + 1));
    const ok = size <= cap && !fault;
    assert.equal(response.status, ok ? 200 : 502);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.alloc(ok ? size : 0, 0xa5));
  }
  for (const n of [0, 1, 8191, 8192, 8193, cap - 1, cap, cap + 1, 25 * 1024 * 1024]) await check(n);
  await check(cap, "read");
  await check(cap + 1, "cancel");
  await check(65537);
  assert.equal((await call("get/missing", () => null)).status, 404);

  // A non-byte stream must fall back before consuming anything. Each pair
  // performs a dependent read and a separate mutation in concurrent requests.
  await Promise.all(
    Array.from({ length: 8 }, async (_, i) => {
      const key = `data-${i}`;
      const data = Buffer.alloc(131073, i);
      const get = (name) =>
        new ReadableStream({
          start(controller) {
            if (name === "link") controller.enqueue(Buffer.from(key));
            else {
              assert.equal(name, key);
              controller.enqueue(data.subarray(0, 3));
              controller.enqueue(data.subarray(3));
            }
            controller.close();
          },
        });
      const linked = await call("chain/link", get);
      assert.deepEqual(Buffer.from(await linked.arrayBuffer()), data);
      const changed = await call(`use/${key}`, get);
      const expected = Buffer.from(data);
      expected[0] ^= 255;
      assert.deepEqual(Buffer.from(await changed.arrayBuffer()), expected);
    }),
  );
}

try {
  const { dir } = build(root, "blood");
  // Supply the same compiled module that Wrangler injects for the Wasm import.
  const js = readFileSync(join(dir, "build/entrypoint.mjs"), "utf8");
  const entry = join(dir, "build/test.mjs");
  writeFileSync(
    entry,
    js.replace(
      'import module from "./worker.wasm";',
      `
    import { readFileSync } from "node:fs"
    const module = new WebAssembly.Module(readFileSync(new URL("./worker.wasm", import.meta.url)))
  `,
    ),
  );
  await exercise((await import(pathToFileURL(entry))).default);
  console.log("KV binary boundaries, cancellation, recovery and concurrent reads passed");
} finally {
  rmSync(root, { recursive: true, force: true });
}
