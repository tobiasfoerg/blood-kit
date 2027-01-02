// From workers/: vp run basic#build, then node --expose-gc tests/upload-reservation.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { stageWorkspace } from "../tools/bloods.mjs";

const require = createRequire(
  import.meta.resolve("../examples/basic/node_modules/wrangler/package.json"),
);
const workerd = require.resolve("workerd/bin/workerd");
const full = Buffer.alloc(4 << 20, 97);
const port = Number(process.env.UPLOAD_PORT ?? 23200);
assert(Number.isInteger(port) && port > 0 && port < 65536);
const root = mkdtempSync(join(tmpdir(), "upload-reservation-"));

// Keep real Wasm and the generated handler, but control the pending read.
// In particular, cancel need not cause the await to resume before the next request.
async function controlled(dir, planned) {
  const entry = join(dir, "test.mjs");
  const source = readFileSync(join(dir, "entrypoint.mjs"), "utf8");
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
  const send = (request) => worker.fetch(request, {}, { waitUntil() {} });
  const post = (body, path = "") =>
    send(new Request(`http://localhost/${path}`, { method: "POST", body }));
  async function hold() {
    const controller = new AbortController();
    const request = new Request("http://localhost/", { method: "POST", signal: controller.signal });
    const ready = Promise.withResolvers(),
      pending = Promise.withResolvers();
    let reads = 0,
      cancels = 0,
      releases = 0;
    const reader = {
      read() {
        if (++reads === 1) return Promise.resolve({ done: false, value: new Uint8Array(full) });
        ready.resolve();
        return pending.promise;
      },
      async cancel() {
        cancels++;
        throw new Error("cancel rejected");
      },
      releaseLock() {
        releases++;
      },
    };
    Object.defineProperty(request, "body", { value: { getReader: () => reader, locked: true } });
    const result = send(request);
    await Promise.race([
      ready.promise,
      result.then((reply) => assert.fail(`holder returned ${reply.status}`)),
    ]);
    return {
      abort() {
        controller.abort();
        assert.equal(cancels, 1);
      },
      async finish(late) {
        if (late === "reject") pending.reject(new Error("read failed"));
        else pending.resolve(late === "data" ? { done: false, value: full } : { done: true });
        if (late)
          await assert.rejects(result, late === "reject" ? /read failed/ : { name: "AbortError" });
        else {
          const response = await result;
          assert.equal(response.status, 200);
          if (planned) assert.equal(await response.text(), String(full.length));
        }
        assert.equal(releases, 1);
        assert.equal(reads, 2);
      },
    };
  }
  const peers = await Promise.all([hold(), hold(), hold()]);
  // An ordinary read error still needs the finally path without a signal.
  await (await hold()).finish("reject");
  for (const late of ["data", "eof", "reject"]) {
    const victim = await hold();
    assert.equal((await post("x")).status, 503);
    if (planned) assert.equal(await (await post("abc", "read")).text(), "3");
    victim.abort();
    const replacement = await hold();
    await victim.finish(late);
    // A second debit from finally would let this probe through.
    assert.equal((await post("x")).status, 503);
    await replacement.finish();
  }
  for (const peer of peers) await peer.finish();
  assert.equal((await post(full)).status, 200);
  assert.equal((await post(Buffer.alloc(full.length + 1))).status, 413);
  const aborted = new Request("http://localhost/", {
    method: "POST",
    body: "x",
    signal: AbortSignal.abort(),
  });
  await assert.rejects(send(aborted), { name: "AbortError" });

  // Keep the unresolved reads reachable. Releasing only the counter would
  // leave 64 MiB of staging buffers live here, even after collection.
  // Each read also owns a distinct input chunk.
  if (globalThis.gc) {
    const stalled = [];
    // V8 can finish sweeping backing stores after gc() returns. Take the
    // lowest sample over several turns on both sides of the comparison.
    async function retained() {
      let minimum = Infinity;
      for (let i = 0; i < 4; i++) {
        globalThis.gc();
        await wait(10);
        minimum = Math.min(minimum, process.memoryUsage().arrayBuffers);
      }
      return minimum;
    }
    const before = await retained();
    for (let i = 0; i < 16; i++) {
      const request = await hold();
      request.abort();
      stalled.push(request);
    }
    const growth = (await retained()) - before;
    assert(growth < 16 << 20, `aborted uploads retained ${growth} bytes`);
    for (const request of stalled) await request.finish("eof");
  }
}

// Use a direct workerd socket: a dev proxy can buffer or reframe the upload.
async function reset(dir, chunked) {
  writeFileSync(
    join(dir, "test.capnp"),
    `
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "app", worker = (compatibilityDate = "2026-12-17",
    modules = [(name = "entrypoint.mjs", esModule = embed "entrypoint.mjs"),
               (name = "worker.wasm", wasm = embed "worker.wasm")]))],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "app")]
);`,
  );
  const child = spawn(workerd, ["serve", "test.capnp", "--control-fd=3"], {
    cwd: dir,
    stdio: ["ignore", "ignore", "inherit", "pipe"],
  });
  const exit = once(child, "exit");
  const sockets = [];
  const url = `http://127.0.0.1:${port}/`;
  async function probe(body) {
    const reply = await fetch(url, { method: "POST", body, signal: AbortSignal.timeout(5000) });
    await reply.arrayBuffer();
    return reply.status;
  }
  try {
    const lines = createInterface({ input: child.stdio[3] });
    const [line] = await once(lines, "line", { signal: AbortSignal.timeout(5000) });
    assert.equal(JSON.parse(line).event, "listen");
    const header = chunked ? "Transfer-Encoding: chunked" : `Content-Length: ${full.length}`;
    for (let i = 0; i < 4; i++) {
      const socket = connect(port, "127.0.0.1");
      sockets.push(socket);
      await once(socket, "connect");
      socket.setTimeout(10000, () => socket.destroy(new Error("holder timeout")));
      socket.write(`POST / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n${header}\r\n\r\n`);
      if (chunked) socket.write(`${full.length.toString(16)}\r\n`);
      socket.write(chunked ? full : full.subarray(0, -1));
      if (chunked) socket.write("\r\n");
      if (socket.writableNeedDrain) await once(socket, "drain");
    }
    // Socket drain only confirms local delivery. Wait for actual admission
    // pressure before resetting one connection.
    for (let i = 0; i < 50 && (await probe("x")) !== 503; i++) await wait(10);
    assert.equal(await probe("x"), 503);
    assert(sockets.every((s) => !s.destroyed && !s.readableLength));
    sockets.shift().resetAndDestroy();
    let status = 503;
    for (const delay of [0, 50, 200, 750]) {
      await wait(delay);
      status = await probe("x");
      if (status !== 503) break;
    }
    assert.equal(status, 200, "capacity unavailable after reset");
    assert.equal(await probe(full), 200, "full replacement while three peers remain charged");
    await Promise.all(
      sockets.map(async (socket) => {
        socket.write(chunked ? "0\r\n\r\n" : "a");
        let response = "";
        for await (const chunk of socket) response += chunk;
        assert.match(response, /^HTTP\/1\.1 200 /);
      }),
    );
  } finally {
    for (const socket of sockets) socket.destroy();
    child.kill();
    await exit;
  }
}

try {
  const basic = join(root, "basic");
  cpSync("examples/basic/build", basic, { recursive: true });
  stageWorkspace(root);
  cpSync("examples/basic/package.blood", join(root, "examples/basic/package.blood"));
  const app = join(root, "examples/basic");
  cpSync("fixtures/upload_plan.blood.in", join(app, "src/main.blood"));
  execFileSync("blood", ["run", "worker_build", "--", "app.fetch"], { cwd: app, stdio: "inherit" });
  for (const dir of [basic, join(app, "build")]) {
    for (const chunked of [false, true]) await reset(dir, chunked);
    await controlled(dir, dir !== basic);
    console.log(`${dir === basic ? "Ordinary" : "Planned"} upload recovery and late reads passed`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
