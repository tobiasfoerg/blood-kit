// Fault injection at the generated client's host boundary. The local Worker
// pair in rpc.mjs covers the actual binding and remote target protocol.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dir = new URL("../examples/rpc/build/", import.meta.url);
const wasm = new WebAssembly.Module(readFileSync(new URL("worker.wasm", dir)));
const source = readFileSync(new URL("entrypoint.mjs", dir), "utf8")
  .replace('import module from "./worker.wasm";', "export default function make(module, fetch) {")
  .replace("get retired()", "rpcOperation, closeResources, invocationScope, get retired()")
  .replace("export default {", "return runtime; const entry = {");
const { default: make } = await import(
  `data:text/javascript;base64,${Buffer.from(source + "\n}").toString("base64")}`
);
let fallback = 0,
  calls = 0,
  disposed = 0;
const runtime = make(wasm, () => {
  fallback++;
  throw Error("global Fetch");
});
const api = {
  echo(value) {
    calls++;
    return value;
  },
  double(value) {
    calls++;
    return value * 2;
  },
  reject() {
    throw Error("private diagnostic");
  },
  undeclared() {
    calls++;
    throw Error("not declared");
  },
  open(prefix) {
    return {
      call(arg) {
        return prefix + arg;
      },
      [Symbol.dispose]() {
        disposed++;
      },
    };
  },
};
const scope = runtime.invocationScope(1n, { API: api }, {}, null);
const other = runtime.invocationScope(2n, { API: api }, {}, null);
const invoke = (method, value, binding = "API") =>
  runtime.rpcOperation(scope, {
    kind: "invoke",
    method,
    binding,
    argument: JSON.stringify(value),
  });
for (const value of [null, 42, true, {}, ["str"], "a".repeat(65537)]) {
  assert.equal((await invoke("echo", value)).code, 8);
}
for (const value of [1.5, 2147483648, -2147483649, "42"]) {
  assert.equal((await invoke("double", value)).code, 8);
}
assert.equal((await invoke("undeclared", "x")).code, 8);
assert.equal((await invoke("echo", "x", "missing")).code, 12);
assert.equal(calls, 0);
assert.deepEqual(await invoke("reject", "x"), { code: 9 });
api.echo = () => ({
  [Symbol.dispose]() {
    disposed++;
  },
});
assert.equal((await invoke("echo", "x")).code, 8);
assert.equal(disposed, 1);
assert.equal((await invoke("double", 2147483647)).code, 8);
const decoder = new TextDecoder();
const open = async (prefix) => {
  const result = await invoke("open", prefix);
  assert.equal(result.code, 4);
  return decoder.decode(result.info);
};
const [a, b] = await Promise.all([open("one:"), open("two:")]);
assert.notEqual(a, b);
const call = (token, owner = scope) =>
  runtime.rpcOperation(owner, { kind: "call", token, argument: '"ok"' });
assert.equal((await call(a, other)).code, 15);
assert.equal(decoder.decode((await call(a)).info), "one:ok");
assert.equal((await runtime.rpcOperation(scope, { kind: "dispose", token: a })).code, 5);
assert.equal((await call(a)).code, 15);
assert.equal(decoder.decode((await call(b)).info), "two:ok");
runtime.closeResources(scope);
runtime.closeResources(scope);
assert.equal((await call(b)).code, 15);
assert.equal(disposed, 3);
assert.equal(fallback, 0);
console.log("RPC shapes, closed dispatch, invocation isolation and disposal passed");

// Exercise the exported server with arguments a typed caller could not send.
const serverDir = new URL("../examples/rpc-server/build/", import.meta.url);
const serverSource = readFileSync(new URL("entrypoint.mjs", serverDir), "utf8")
  .replace('import module from "./worker.wasm";', "export default function make(module) {")
  .replace(
    'import { WorkerEntrypoint, RpcTarget } from "cloudflare:workers"',
    "class WorkerEntrypoint {} class RpcTarget {}",
  )
  .replace("export class BloodRpc", "class BloodRpc")
  .replace("export default {", "return new BloodRpc(); const entry = {");
const { default: serverFactory } = await import(
  `data:text/javascript;base64,${Buffer.from(serverSource + "\n}").toString("base64")}`
);
const server = serverFactory(
  new WebAssembly.Module(readFileSync(new URL("worker.wasm", serverDir))),
);
assert.equal(server.undeclared, undefined);
assert.throws(() => server.echo({ value: "invalid" }), /Invalid RPC argument/);
assert.throws(() => server.double(1.5), /Invalid RPC argument/);
assert.throws(() => server.reject("x"), /RPC failed/);
const remote = server.open("test");
assert.throws(() => remote.call(false), /Invalid RPC target call/);
remote[Symbol.dispose]();
assert.throws(() => remote.call("x"), /Invalid RPC target call/);
console.log("RPC server argument validation and target expiration passed");
