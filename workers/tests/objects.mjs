// Real local namespace, stub and class. Reuse the same configuration and
// persistence directory across two independent Wrangler processes.
import assert from "node:assert/strict";
import { storageChecks } from "./object-storage.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

const port = Number(process.env.OBJECTS_PORT ?? 23324);
assert(Number.isInteger(port) && port > 0 && port < 65535);
const origin = `http://127.0.0.1:${port}`;
const app = resolve("examples/objects");
const root = mkdtempSync(join(tmpdir(), "blood-objects-"));
let child;
function stop(signal = "SIGTERM") {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch (e) {
    if (e.code !== "ESRCH") throw e;
  }
}
process.on("exit", () => stop("SIGKILL"));
process.on("SIGTERM", () => process.exit(143));
process.on("SIGINT", () => process.exit(130));

async function serve(check) {
  let log = "";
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
      String(port + 1),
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
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_CHECK_FOR_UPDATES: "false",
        WRANGLER_WRITE_LOGS: "false",
      },
    },
  );
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (s) => {
      log += s;
    });
  try {
    const deadline = Date.now() + 30000;
    while (!log.includes(`Ready on ${origin}`)) {
      assert(child.exitCode === null && Date.now() < deadline, "Wrangler failed to start");
      await wait(50);
    }
    await check();
  } catch (error) {
    console.error(log.slice(-3000));
    throw error;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      stop();
      const kill = setTimeout(() => stop("SIGKILL"), 3000);
      try {
        await exit;
      } finally {
        clearTimeout(kill);
      }
    }
  }
}

async function get(path, params, status = 200) {
  const res = await fetch(`${origin}/objects/${path}?${new URLSearchParams(params)}`, {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  const body = await res.text();
  assert.equal(res.status, status, `${path}: ${body.slice(0, 500)}`);
  if (status === 200) return JSON.parse(body);
}
const named = async (name) => (await get("id/name", { name })).id;
const byName = (name) => get("counter/by-name", { name });
const byId = (id) => get("counter/by-id", { id });
const counter = (id, count) => ({ id, state_id: id, count });
let alpha;
// Exercise the real Wasm with a reduced reply budget on just the second
// call. The rejected update must leave the first snapshot intact.
async function checkRollback() {
  const source = readFileSync(join(app, "build/entrypoint.mjs"), "utf8")
    .replace(
      'import module from "./worker.wasm";',
      `import { readFileSync } from "node:fs"
      const module = new WebAssembly.Module(readFileSync(new URL("./build/worker.wasm", import.meta.url)))`,
    )
    .replace(
      'import { DurableObject } from "cloudflare:workers"',
      "class DurableObject { constructor(ctx) { this.ctx = ctx } }",
    )
    .replace(
      "length = sizes.getUint32(0, true)",
      "length = rejectReply ? bodyLimit + 1 : sizes.getUint32(0, true);",
    );
  const adapter =
    source + "\nlet rejectReply = false; export function fault(on) { rejectReply = on }";
  const file = join(root, "rollback.mjs");
  writeFileSync(file, adapter);
  const { Counter, fault } = await import(pathToFileURL(file));
  const instance = new Counter({ id: alpha });
  const call = () => instance.fetch(new Request(origin));
  assert.deepEqual(await (await call()).json(), counter(alpha, 1));
  fault(true);
  await assert.rejects(call(), /Invalid buffered Durable Object reply/);
  fault(false);
  assert.deepEqual(await (await call()).json(), counter(alpha, 2));
  // Simulate unavailable storage. The callback rejects delivery for retry;
  // a rejected turn must not poison the next request.
  await assert.rejects(instance.alarm(), /alarm handler requested retry/);
  assert.deepEqual(await (await call()).json(), counter(alpha, 3));
}
try {
  cpSync(join(app, "build"), join(root, "build"), { recursive: true });
  const { name, main, compatibility_date, durable_objects, migrations } = JSON.parse(
    // This fixture uses JSONC trailing commas and no comments.
    readFileSync(join(app, "wrangler.jsonc"), "utf8").replace(/,\s*(?=[}\]])/g, ""),
  );
  writeFileSync(
    join(root, "wrangler.json"),
    JSON.stringify({ name, main, compatibility_date, durable_objects, migrations }),
  );
  await serve(async () => {
    for (const name of ["", "é".repeat(1025)]) await get("id/name", { name }, 400);
    for (const id of ["", "a".repeat(63), "g".repeat(64), "a".repeat(65), "0".repeat(64)]) {
      await get("id/parse", { id }, 400);
      await get("counter/by-id", { id }, 400);
    }
    alpha = await named("alpha");
    const beta = await named("β / beta");
    const unique = (await get("id/unique")).id;
    const other = (await get("id/unique")).id;
    const ids = new Set([alpha, beta, unique, other]);
    assert.equal(ids.size, 4);
    for (const id of ids) {
      assert.match(id, /^[0-9a-f]{64}$/);
      assert.deepEqual(await get("id/parse", { id }), { id });
    }
    assert.deepEqual(await get("id/roundtrip", { name: "alpha" }), {
      name: "alpha",
      first: alpha,
      second: alpha,
      same: true,
    });
    assert.deepEqual(await byName("alpha"), counter(alpha, 1));
    assert.deepEqual(await byId(alpha), counter(alpha, 2));
    assert.deepEqual(await byId(unique), counter(unique, 1));
    assert.deepEqual(await byId(other), counter(other, 1));
    assert.deepEqual(await byId(unique), counter(unique, 2));
    await Promise.all(
      [
        [alpha, "alpha", 2],
        [beta, "β / beta", 0],
      ].map(async ([id, name, start]) => {
        const replies = await Promise.all(
          Array.from({ length: 12 }, (_, i) => (i % 2 ? byName(name) : byId(id))),
        );
        replies.sort((a, b) => a.count - b.count);
        replies.forEach((reply, i) => assert.deepEqual(reply, counter(id, start + i + 1)));
      }),
    );
    console.log("Wrangler: IDs, validation, stub routing and concurrent instance isolation passed");
    await storageChecks(origin, alpha, false);
  });
  await serve(async () => {
    assert.equal(await named("alpha"), alpha);
    assert.deepEqual(await byId(alpha), counter(alpha, 1));
    assert.deepEqual(await byName("alpha"), counter(alpha, 2));
    console.log("Wrangler restart: same named ID, fresh in-memory counter");
    await storageChecks(origin, alpha, true);
  });
  await checkRollback();
} finally {
  rmSync(root, { recursive: true, force: true });
}
