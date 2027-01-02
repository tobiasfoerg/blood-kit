// Real local Wrangler Service RPC validation for the typed Blood client and
// server pair. After `vp run rpc-server#build` and `vp run rpc#build`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const port = Number(process.env.RPC_PORT ?? 23330);
assert(Number.isInteger(port) && port > 0 && port < 65527);
assert.equal(typeof fetch, "function", "Node 24 global fetch is required");
const clientOrigin = `http://127.0.0.1:${port}`;
const serverPort = port + 2;
const serverOrigin = `http://127.0.0.1:${serverPort}`;
const clientApp = resolve("examples/rpc");
const serverApp = resolve("examples/rpc-server");
const wrangler = join(clientApp, "node_modules/.bin/wrangler");
const root = mkdtempSync(join(tmpdir(), "blood-rpc-"));
const children = [];

function signal(child, name) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, name);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}
process.on("exit", () => {
  for (const child of children) signal(child, "SIGKILL");
});
process.on("SIGTERM", () => process.exit(143));
process.on("SIGINT", () => process.exit(130));

async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, "exit");
  signal(child, "SIGTERM");
  const kill = setTimeout(() => signal(child, "SIGKILL"), 3000);
  try {
    await exit;
  } finally {
    clearTimeout(kill);
  }
}

function config(app, dir, extra = {}) {
  const source = JSON.parse(
    readFileSync(join(app, "wrangler.jsonc"), "utf8").replace(/,\s*(?=[}\]])/g, ""),
  );
  const { $schema: _schema, build: _build, ...config } = source;
  mkdirSync(join(dir, "build"), { recursive: true });
  cpSync(join(app, "build"), join(dir, "build"), { recursive: true });
  cpSync(join(app, "rpc.json"), join(dir, "rpc.json"));
  writeFileSync(join(dir, "wrangler.json"), JSON.stringify({ ...config, ...extra }));
  return dir;
}

function start(name, dir, listenPort, inspectorPort, origin) {
  let log = "";
  const child = spawn(
    wrangler,
    [
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(listenPort),
      "--inspector-port",
      String(inspectorPort),
    ],
    {
      cwd: dir,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: root,
        CI: "1",
        NO_COLOR: "1",
        WRANGLER_REGISTRY_PATH: join(root, "registry"),
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_CHECK_FOR_UPDATES: "false",
        WRANGLER_WRITE_LOGS: "false",
      },
    },
  );
  children.push(child);
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (chunk) => {
      log += chunk;
    });
  return {
    name,
    child,
    log: () => log,
    async ready() {
      const deadline = Date.now() + 30000;
      while (!log.includes(`Ready on ${origin}`)) {
        assert(
          child.exitCode === null && Date.now() < deadline,
          `${name} Wrangler failed to start`,
        );
        await wait(50);
      }
    },
  };
}

async function serve(check) {
  let server;
  let client;
  try {
    server = start("server", join(root, "server"), serverPort, serverPort + 1, serverOrigin);
    await server.ready();
    client = start("client", join(root, "client"), port, port + 1, clientOrigin);
    await client.ready();
    await check();
  } catch (error) {
    if (server) console.error(`--- ${server.name} log ---\n${server.log().slice(-3000)}`);
    if (client) console.error(`--- ${client.name} log ---\n${client.log().slice(-3000)}`);
    throw error;
  } finally {
    await stop(client?.child);
    await stop(server?.child);
  }
}

async function request(base, path, init) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
    ...init,
  });
  const text = await response.text();
  return { status: response.status, text };
}

async function expectText(base, path, status, text, init) {
  const result = await request(base, path, init);
  assert.equal(result.status, status, `${path}: ${result.text.slice(0, 500)}`);
  assert.equal(result.text, text, `${path}: ${result.text.slice(0, 500)}`);
  return result;
}

async function expectJson(base, path, status, expected) {
  const result = await request(base, path);
  assert.equal(result.status, status, `${path}: ${result.text.slice(0, 500)}`);
  assert.deepEqual(JSON.parse(result.text), expected);
  return result;
}

const valuePath = (path, value) => `${path}?value=${encodeURIComponent(value)}`;
const capPath = (seed, arg) =>
  `/cap?value=${encodeURIComponent(seed)}&arg=${encodeURIComponent(arg)}`;

try {
  config(clientApp, join(root, "client"));
  config(serverApp, join(root, "server"));

  await serve(async () => {
    await expectJson(clientOrigin, "/health", 200, { ok: true, service: "rpc_demo" });
    await expectJson(serverOrigin, "/health", 200, { ok: true, service: "rpc_server" });
    await expectText(clientOrigin, "/health", 405, "Method not allowed", { method: "POST" });
    await expectText(serverOrigin, "/health", 405, "Method not allowed", { method: "POST" });
    await expectText(clientOrigin, "/missing", 404, "Not found");
    await expectText(serverOrigin, "/missing", 404, "Not found");

    await expectText(clientOrigin, valuePath("/echo", "hello rpc"), 200, "hello rpc");
    await expectText(clientOrigin, valuePath("/echo", "Blood ✓ 日本語"), 200, "Blood ✓ 日本語");
    await expectText(clientOrigin, valuePath("/echo", ""), 200, "");
    await expectText(clientOrigin, "/echo", 400, "Missing value");

    await expectText(clientOrigin, valuePath("/double", 21), 200, "42");
    await expectText(clientOrigin, valuePath("/double", -7), 200, "-14");
    await expectText(clientOrigin, valuePath("/double", 0), 200, "0");
    await expectText(clientOrigin, valuePath("/double", 1073741823), 200, "2147483646");
    await expectText(clientOrigin, valuePath("/double", -1073741824), 200, "-2147483648");
    await expectText(clientOrigin, valuePath("/double", "abc"), 400, "Invalid integer");
    await expectText(
      clientOrigin,
      valuePath("/double", 2147483648),
      400,
      "Integer out of i32 range",
    );
    await expectText(
      clientOrigin,
      valuePath("/double", -2147483649),
      400,
      "Integer out of i32 range",
    );
    await expectText(
      clientOrigin,
      valuePath("/double", 1073741824),
      400,
      "Double result out of i32 range",
    );
    await expectText(
      clientOrigin,
      valuePath("/double", -1073741825),
      400,
      "Double result out of i32 range",
    );
    await expectText(clientOrigin, "/double", 400, "Missing value");

    await expectText(clientOrigin, valuePath("/fail", "boom"), 502, "Remote RPC error");
    await expectText(clientOrigin, "/fail", 502, "Remote RPC error");
    await expectJson(clientOrigin, "/health", 200, { ok: true, service: "rpc_demo" });

    await expectJson(clientOrigin, capPath("seed", "ping"), 200, {
      seed: "seed",
      call: "seed/ping",
      disposed: true,
      stale: "expired",
    });
    await expectJson(clientOrigin, "/cap", 200, {
      seed: "seed",
      call: "seed/ping",
      disposed: true,
      stale: "expired",
    });

    const concurrent = await Promise.all(
      Array.from({ length: 24 }, (_, i) => {
        if (i % 3 === 0) {
          const value = `echo-${i}`;
          return request(clientOrigin, valuePath("/echo", value)).then((result) => {
            assert.equal(result.status, 200, result.text);
            assert.equal(result.text, value);
          });
        }
        if (i % 3 === 1) {
          const value = i * 7 - 50;
          return request(clientOrigin, valuePath("/double", value)).then((result) => {
            assert.equal(result.status, 200, result.text);
            assert.equal(result.text, String(value * 2));
          });
        }
        const value = `fail-${i}`;
        return request(clientOrigin, valuePath("/fail", value)).then((result) => {
          assert.equal(result.status, 502, result.text);
          assert.equal(result.text, "Remote RPC error");
        });
      }),
    );
    assert.equal(concurrent.length, 24);

    const capabilities = await Promise.all(
      Array.from({ length: 16 }, (_, i) => {
        const seed = `seed-${i}`;
        const arg = `arg-${i}`;
        return expectJson(clientOrigin, capPath(seed, arg), 200, {
          seed,
          call: `${seed}/${arg}`,
          disposed: true,
          stale: "expired",
        });
      }),
    );
    assert.equal(capabilities.length, 16);
    await expectJson(serverOrigin, "/health", 200, { ok: true, service: "rpc_server" });
    console.log(
      "Wrangler: Service RPC methods, capabilities, errors, disposal and concurrent isolation passed",
    );
  });
} finally {
  rmSync(root, { force: true, recursive: true });
}
