// Simulate eviction between callbacks. Real handshakes run in sockets.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageWorkspace } from "../tools/bloods.mjs";

const dir = new URL("../examples/sockets/build/", import.meta.url);
// Pair support also works without a namespace, a resume hook or an object class.
const root = mkdtempSync(join(tmpdir(), "blood-socket-pair-"));
try {
  stageWorkspace(root);
  for (const path of ["examples/basic/package.blood", "examples/basic/src"]) {
    cpSync(path, join(root, path), { recursive: true });
  }
  const cwd = join(root, "examples/basic");
  const fixture = readFileSync("fixtures/socket_pair.blood.in", "utf8");
  const file = join(cwd, "src/socket.blood");
  const build = () =>
    execFileSync("blood", ["run", "worker_build", "--", "app.fetch"], { cwd, stdio: "pipe" });
  writeFileSync(file, fixture.split("pub fn fetch_socket")[0]);
  assert.throws(build, /WebSockets require/);
  writeFileSync(file, fixture);
  build();
  const ordinary = readFileSync(join(cwd, "build/entrypoint.mjs"), "utf8");
  assert.match(ordinary, /new WebSocketPair/);
  assert.doesNotMatch(ordinary, /class BloodObject|webSocketMessage\(/);
  execFileSync(process.execPath, ["--check", "build/entrypoint.mjs"], { cwd });
} finally {
  rmSync(root, { recursive: true, force: true });
}
const wasm = new WebAssembly.Module(readFileSync(new URL("worker.wasm", dir)));
const source = readFileSync(new URL("entrypoint.mjs", dir), "utf8")
  .replace(
    'import module from "./worker.wasm";',
    "export default function make(module, WebSocketPair, Response, seen) {",
  )
  .replace(
    'import { DurableObject } from "cloudflare:workers"',
    "class DurableObject { constructor(ctx) { this.ctx = ctx } }",
  )
  .replace("export { BloodObject as Room };", "")
  .replace("export default {", "return { Room: BloodObject,")
  .replace(
    "const action = socketCall(wasm.worker_socket",
    "seen.push(JSON.parse(decoder.decode(input))); const action = socketCall(wasm.worker_socket",
  );
const { default: make } = await import(
  `data:text/javascript;base64,${Buffer.from(source + "\n}").toString("base64")}`
);
const seen = [];
let server;
class Pair {
  constructor() {
    this[0] = {};
    this[1] = server = {
      sent: [],
      listeners: new Map(),
      accept() {},
      addEventListener(type, fn) {
        this.listeners.set(type, fn);
      },
      removeEventListener(type, fn) {
        assert.equal(this.listeners.get(type), fn);
        this.listeners.delete(type);
      },
      close(code) {
        this.closed = code;
      },
      send(data) {
        this.sent.push(data);
      },
      serializeAttachment(state) {
        this.saved = structuredClone(state);
      },
      deserializeAttachment() {
        return structuredClone(this.saved);
      },
    };
  }
}
class Reply {
  constructor(_, options) {
    Object.assign(this, options);
  }
}
const ctx = {
  id: "a".repeat(64),
  acceptWebSocket(ws) {
    assert.equal(ws, server);
  },
};
function wake() {
  // Both the JS instance and Wasm runtime are fresh. Only the socket survives.
  const { Room } = make(wasm, Pair, Reply, seen);
  return new Room(ctx, {});
}
const request = () =>
  new Request("https://example.test/room?name=alpha", { headers: { Upgrade: "websocket" } });
assert.equal((await wake().fetch(request())).status, 101);
wake().webSocketMessage(server, "first");
assert.equal(server.sent.length, 1);
const saved = server.saved.attachment;
wake().webSocketMessage(server, "second");
assert.equal(server.sent.length, 2);
assert.equal(seen.at(-1).attachment, saved);
wake().webSocketClose(server, 1000, "done", true);
assert.deepEqual(seen.at(-1), {
  kind: "close",
  code: 1000,
  clean: true,
  reason: "done",
  attachment: server.saved.attachment,
});
assert.equal(server.closed, 1000);
assert.equal((await wake().fetch(request())).status, 101);
wake().webSocketError(server, new Error("host detail"));
assert.equal(seen.at(-1).kind, "error");
assert.equal(server.closed, 1011);
assert.equal((await wake().fetch(request())).status, 101);
server.bufferedAmount = 1024 * 1024;
wake().webSocketMessage(server, "overflow");
assert.equal(server.closed, 1009);
assert.equal(server.sent.length, 0);
const { Room, fetch: upgrade } = make(wasm, Pair, Reply, seen);
const broken = new Room(
  {
    ...ctx,
    acceptWebSocket() {
      throw new Error("failed upgrade");
    },
  },
  {},
);
assert.equal((await broken.fetch(request())).status, 502);
assert.equal(server.closed, 1011);
const ordinary = () =>
  upgrade(new Request("https://example.test/echo", { headers: { Upgrade: "websocket" } }), {}, {});
assert.equal((await ordinary()).status, 101);
server.listeners.get("close")({ code: 1000, reason: "", wasClean: true });
assert.equal(server.listeners.size, 0);
assert.equal((await ordinary()).status, 101);
server.send = () => {
  throw new Error("failed send");
};
server.listeners.get("message")({ data: "hello" });
assert.equal(server.listeners.size, 0);
assert.equal(server.closed, 1011);
console.log("Simulated wake, terminal events, send limits and failed upgrade cleanup passed");
