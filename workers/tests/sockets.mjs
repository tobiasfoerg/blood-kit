// Real local Wrangler WebSocket delivery for ordinary and Durable Object sockets.
// After `vp run sockets#build`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const port = Number(process.env.SOCKETS_PORT ?? 23326);
assert(Number.isInteger(port) && port > 0 && port < 65535);
assert.equal(typeof WebSocket, "function", "Node 24 global WebSocket is required");
const origin = `http://127.0.0.1:${port}`;
const wsOrigin = `ws://127.0.0.1:${port}`;
const app = resolve("examples/sockets");
const root = mkdtempSync(join(tmpdir(), "blood-sockets-"));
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

async function fetchText(path, init) {
  const response = await fetch(origin + path, {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
    ...init,
  });
  const text = await response.text();
  return { status: response.status, text };
}

async function fetchJson(path, status = 200) {
  const result = await fetchText(path);
  assert.equal(result.status, status, `${path}: ${result.text.slice(0, 500)}`);
  if (status !== 200) return result;
  return JSON.parse(result.text);
}

function rejectUpgrade(path, method = "GET") {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        },
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode));
      },
    );
    request.on("upgrade", (response, socket) => {
      socket.destroy();
      reject(new Error(`Unexpected 101 upgrade response for ${path}`));
    });
    request.on("error", reject);
    request.end();
  });
}

class Client {
  constructor(path) {
    this.ws = new WebSocket(wsOrigin + path);
    this.ws.binaryType = "arraybuffer";
    this.queue = [];
    this.waiters = [];
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve(), { once: true });
      this.ws.addEventListener(
        "error",
        () => reject(new Error(`WebSocket failed to open: ${path}`)),
        {
          once: true,
        },
      );
    });
    this.closed = new Promise((resolve) => {
      this.ws.addEventListener(
        "close",
        (event) => {
          for (const waiter of this.waiters.splice(0)) waiter.reject(new Error("WebSocket closed"));
          resolve({ code: event.code, reason: event.reason, clean: event.wasClean });
        },
        { once: true },
      );
    });
    this.ws.addEventListener("error", () => {});
    this.ws.addEventListener("message", (event) => {
      const waiter = this.waiters.shift();
      if (waiter) waiter.resolve(event.data);
      else this.queue.push(event.data);
    });
  }

  async ready() {
    await this.opened;
    return this;
  }

  send(data) {
    this.ws.send(data);
  }

  receive(timeout = 5000) {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error("Timed out waiting for a WebSocket message"));
      }, timeout);
      this.waiters.push(waiter);
    });
  }

  async text(expected) {
    const value = await this.receive();
    assert.equal(typeof value, "string");
    assert.equal(value, expected);
    return value;
  }

  async binary(expected) {
    const value = await this.receive();
    assert(value instanceof ArrayBuffer, "expected a binary WebSocket message");
    assert.deepEqual(Buffer.from(value), Buffer.from(expected));
  }

  async closeCode(code, reason) {
    const result = await Promise.race([
      this.closed,
      wait(5000).then(() => {
        throw new Error(`Timed out waiting for close ${code}`);
      }),
    ]);
    assert.equal(result.code, code);
    if (reason !== undefined) assert.equal(result.reason, reason);
    return result;
  }

  close(code, reason) {
    this.ws.close(code, reason);
  }
}

async function open(path) {
  return await new Client(path).ready();
}

try {
  cpSync(join(app, "build"), join(root, "build"), { recursive: true });
  const { name, main, compatibility_date, durable_objects, migrations } = JSON.parse(
    readFileSync(join(app, "wrangler.jsonc"), "utf8").replace(/,\s*(?=[}\]])/g, ""),
  );
  writeFileSync(
    join(root, "wrangler.json"),
    JSON.stringify({ name, main, compatibility_date, durable_objects, migrations }),
  );

  await serve(async () => {
    assert.deepEqual(await fetchJson("/health"), { ok: true, service: "sockets_demo" });
    const method = await fetchText("/health", { method: "POST" });
    assert.equal(method.status, 405);
    const echoHttp = await fetchText("/echo");
    assert.equal(echoHttp.status, 426);
    const missing = await fetchText("/missing");
    assert.equal(missing.status, 404);
    const noName = await fetchText("/room");
    assert.equal(noName.status, 400);
    const emptyName = await fetchText("/room?name=");
    assert.equal(emptyName.status, 400);

    const alpha = await fetchJson("/room?name=alpha");
    assert.deepEqual(Object.keys(alpha).sort(), ["id", "ok", "state_id"]);
    assert.equal(alpha.ok, true);
    assert.match(alpha.id, /^[0-9a-f]{64}$/);
    assert.equal(alpha.id, alpha.state_id);
    assert.deepEqual(await fetchJson("/room?name=alpha"), alpha);
    const beta = await fetchJson("/room?name=beta");
    assert.notEqual(beta.id, alpha.id);

    assert.equal(await rejectUpgrade("/missing"), 404);
    assert.equal(await rejectUpgrade("/room?name="), 400);
    assert.equal(await rejectUpgrade("/echo", "POST"), 400);

    const echo = await open("/echo");
    echo.send("hello");
    await echo.text("hello");
    echo.send(Uint8Array.from([0, 255, 16, 65, 66]));
    await echo.binary([0, 255, 16, 65, 66]);
    echo.send("@state");
    await echo.text("state id=echo seq=3 object=-");
    echo.send("@reset");
    await echo.text("reset seq=0 id=echo");
    echo.send("@state");
    await echo.text("state id=echo seq=1 object=-");
    echo.send("@quiet");
    echo.send("@ping");
    await echo.text("pong seq=3 id=echo");
    echo.send("@id");
    await echo.text("id=echo seq=4");
    echo.send("@unknown");
    await echo.text("error unknown command seq=5 id=echo");
    echo.send("after");
    await echo.text("after");
    echo.close(1000, "done");
    await echo.closeCode(1000);

    const fresh = await open("/echo");
    fresh.send("@state");
    await fresh.text("state id=echo seq=1 object=-");
    fresh.send("@close");
    await fresh.closeCode(4000, "application close");

    const failed = await open("/echo");
    failed.send("@fail");
    await failed.closeCode(1011);

    const oversized = await open("/echo");
    oversized.send(new Uint8Array(65537));
    await oversized.closeCode(1009);

    const oversizedText = await open("/echo");
    oversizedText.send("x".repeat(65537));
    await oversizedText.closeCode(1009);

    const peer = await open("/echo");
    peer.send("@ping");
    await peer.text("pong seq=1 id=echo");
    peer.close(4001, "peer close");
    const peerClose = await Promise.race([
      peer.closed,
      wait(5000).then(() => {
        throw new Error("Timed out waiting for peer close");
      }),
    ]);
    assert(peerClose.code === 1000 || peerClose.code === 4001, JSON.stringify(peerClose));

    const room = await open("/room?name=alpha");
    room.send("@state");
    await room.text(`state id=${alpha.id} seq=1 object=${alpha.id}`);
    room.send("room text");
    await room.text("room text");
    room.send(Uint8Array.from([1, 2, 3, 254]));
    await room.binary([1, 2, 3, 254]);
    room.send("@state");
    await room.text(`state id=${alpha.id} seq=4 object=${alpha.id}`);
    room.send("@reset");
    await room.text(`reset seq=0 id=${alpha.id}`);
    room.send("@state");
    await room.text(`state id=${alpha.id} seq=1 object=${alpha.id}`);

    const second = await open("/room?name=alpha");
    second.send("@state");
    await second.text(`state id=${alpha.id} seq=1 object=${alpha.id}`);
    second.send("@ping");
    await second.text(`pong seq=2 id=${alpha.id}`);

    const other = await open("/room?name=beta");
    other.send("@state");
    await other.text(`state id=${beta.id} seq=1 object=${beta.id}`);
    other.send("@close");
    await other.closeCode(4000, "application close");

    room.send("@fail");
    await room.closeCode(1011);
    const roomOversized = await open("/room?name=alpha");
    roomOversized.send(new Uint8Array(65537));
    await roomOversized.closeCode(1009);

    second.close(1000, "done");
    await second.closeCode(1000);
    assert.deepEqual(await fetchJson("/room?name=alpha"), alpha);
    console.log("Wrangler: ordinary and Durable Object WebSockets, limits and attachment passed");
  });
} finally {
  rmSync(root, { force: true, recursive: true });
}
