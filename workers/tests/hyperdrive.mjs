// Generated Wasm with controlled in-memory Hyperdrive bindings. Never start
// Wrangler, connect to a database or use real credentials here.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { dependency } from "../../../tools/bloods.mjs"

const root = mkdtempSync(join(tmpdir(), "blood-hyperdrive-"))
const app = join(root, "examples/probe")
const secret =
  "postgres://privateuser:privatepass@private-host.invalid:6543/privatedb?sslmode=require"
const second = "mysql://otheruser:otherpass@other-host.invalid:3306/otherdb"
const logs = []
const original = new Map()

async function load(dir, name) {
  const entry = join(root, `${name}.mjs`)
  const wasm = join(dir, "build/worker.wasm")
  const source = readFileSync(join(dir, "build/entrypoint.mjs"), "utf8")
  const resumed = source.replace(
    /wasm\.worker_resume\((\s*)a,(\s*)state\.length,/,
    (_, afterOpen, afterA) =>
      `(states.push(new TextDecoder().decode(state)), wasm.worker_resume)(${afterOpen}a,${afterA}state.length,`,
  )
  assert.notEqual(resumed, source, "expected generated resume call")
  const observed = resumed.replace(
    'import module from "./worker.wasm";',
    () => `import { readFileSync } from "node:fs"
    const module = new WebAssembly.Module(readFileSync(${JSON.stringify(wasm)}))
    export const states = []
    export { invocations }`,
  )
  writeFileSync(entry, observed)
  return import(pathToFileURL(entry))
}

function config(connectionString) {
  return JSON.stringify({
    hyperdrive: [
      {
        binding: "HYPERDRIVE",
        id: "DO_NOT_EMIT_HYPERDRIVE_ID",
        localConnectionString: connectionString,
      },
    ],
    kv_namespaces: [{ binding: "KV", id: "DO_NOT_EMIT_KV_ID" }],
    ratelimits: [
      {
        name: "LIMITER",
        namespace_id: "1001",
        simple: { limit: 10, period: 10 },
      },
    ],
  })
}

function connectError(message) {
  return new Error(message)
}

try {
  for (const path of ["workspace.blood", "worker", "worker_build", "package.lock"]) {
    cpSync(path, join(root, path), { recursive: true })
  }
  mkdirSync(join(app, "src"), { recursive: true })
  cpSync("pkg/web_sys/fixtures/hyperdrive.blood.in", join(app, "src/main.blood"))
  writeFileSync(
    join(app, "package.blood"),
    `Package {
    name: "hyperdrive_probe"
    deps: [Dep { name: "worker", caps: [] }, ${dependency("web_sys")}]
    caps: []
    src: "src"
}`,
  )
  writeFileSync(join(app, "wrangler.json"), config(secret))
  for (const args of [
    ["types", "--strict"],
    ["hyperdrive_probe.fetch", "--typed", "--strict"],
  ])
    execFileSync("blood", ["run", "worker_build", "--", ...args], { cwd: app, stdio: "inherit" })

  const bindingsSource = readFileSync(join(app, "src/ext/bindings.blood"), "utf8")
  assert.match(bindingsSource, /fn HYPERDRIVE\(env: Self\) -> worker\.Hyperdrive/)
  assert.match(bindingsSource, /worker\.Env\.hyperdrive\(env, "HYPERDRIVE"\)/)
  for (const text of ["privateuser", "privatepass", "private-host", "privatedb"]) {
    assert.ok(!bindingsSource.includes(text), `generated bindings leaked ${text}`)
  }
  const firstEntry = readFileSync(join(app, "build/entrypoint.mjs"))
  const firstWasm = readFileSync(join(app, "build/worker.wasm"))
  for (const [label, data] of [
    ["entrypoint", firstEntry.toString("utf8")],
    ["wasm", firstWasm.toString("latin1")],
    ["bindings", bindingsSource],
  ]) {
    for (const text of [
      "privateuser",
      "privatepass",
      "private-host",
      "privatedb",
      "DO_NOT_EMIT_HYPERDRIVE_ID",
    ]) {
      assert.ok(!data.includes(text), `${label} leaked ${text}`)
    }
  }

  // Different configured connection details must produce identical artifacts:
  // they cannot enter generated source, adapter selectors, Wasm or state.
  writeFileSync(join(app, "wrangler.json"), config(second))
  for (const args of [
    ["types", "--strict"],
    ["hyperdrive_probe.fetch", "--typed", "--strict"],
  ])
    execFileSync("blood", ["run", "worker_build", "--", ...args], { cwd: app, stdio: "inherit" })
  assert.equal(readFileSync(join(app, "src/ext/bindings.blood"), "utf8"), bindingsSource)
  assert.deepEqual(readFileSync(join(app, "build/entrypoint.mjs")), firstEntry)
  assert.deepEqual(readFileSync(join(app, "build/worker.wasm")), firstWasm)

  const { default: worker, invocations, states } = await load(app, "probe")
  for (const method of ["debug", "log", "info", "warn", "error"]) {
    original.set(method, console[method])
    console[method] = (...args) => logs.push(JSON.stringify(args))
  }

  async function request(path, env, method = "GET") {
    return worker.fetch(new Request(`https://test.invalid${path}`, { method }), env, {
      waitUntil() {},
    })
  }
  async function check(path, env, status, text, method = "GET") {
    const reply = await request(path, env, method)
    const body = await reply.text()
    assert.equal(reply.status, status, `${path}: ${body}`)
    assert.equal(body, text, path)
    assert.ok(!body.includes("private") && !body.includes("secret"))
  }
  function drive(connectionString = secret, options = {}) {
    const binding = {
      connectionString,
      connect() {
        throw connectError("connect must not be called by the SDK")
      },
      ...options,
    }
    return { HYPERDRIVE: binding }
  }

  assert.ok(invocations.size === 0)
  await check("/connection", drive(), 200, "ok")
  await check("/redacted", drive(), 200, "ok")
  await check("/connection", drive("postgresql://u:p@localhost/db"), 200, "ok")
  await check("/connection", drive("mysql://u:p@localhost:3306/db"), 200, "ok")
  await check(
    "/connection",
    drive("postgres://user%40name:p%3Ass@[2001:db8::1]:5432/db%20name?sslmode=require"),
    200,
    "ok",
  )
  assert.equal(invocations.size, 0)
  assert.deepEqual(logs, [], "SDK read paths must stay silent")

  // Reading declared Hyperdrive bindings through public Env helpers is blocked,
  // so JSON helpers cannot serialize the binding object or its URL.
  for (const path of ["/plain-json", "/plain-text", "/plain-secret"]) {
    await check(path, drive(), 409, "wrong_type")
  }
  assert.deepEqual(logs, [], "blocked plain reads must stay silent")

  // Each host call reads the binding target and connectionString once.
  {
    let targetReads = 0
    let connectReads = 0
    let connectionReads = 0
    const binding = {
      get connect() {
        connectReads++
        return () => {}
      },
      get connectionString() {
        connectionReads++
        return secret
      },
    }
    const env = {}
    Object.defineProperty(env, "HYPERDRIVE", {
      enumerable: true,
      get() {
        targetReads++
        return binding
      },
    })
    await check("/connection", env, 200, "ok")
    assert.equal(targetReads, 1)
    assert.equal(connectReads, 1)
    assert.equal(connectionReads, 1)
  }

  // A sync Hyperdrive read before an existing async step leaves no connection
  // details in the serialized continuation state across resume.
  {
    const limiterCalls = []
    const env = {
      ...drive(),
      LIMITER: {
        limit(options) {
          limiterCalls.push(options)
          return Promise.resolve({ success: true })
        },
      },
    }
    await check("/resume", env, 200, "resumed")
    assert.deepEqual(limiterCalls, [{ key: "probe", delta: 1 }])
    assert.equal(states.length, 1)
    assert.equal(JSON.parse(states[0]).action, "resume")
    assert.ok(!states[0].includes("postgres://"))
    assert.ok(!states[0].includes("privateuser") && !states[0].includes("privatepass"))
  }

  // Wrong family, absent binding, stale/wrong name and unavailable getters.
  await check("/wrong", { KV: { getWithMetadata() {} } }, 409, "wrong_binding")
  await check("/missing", {}, 404, "missing_binding")
  await check("/empty-name", drive(), 404, "missing_binding")
  await check("/long-name", drive(), 413, "limit_exceeded")
  await check("/named?name=HYPERDRIVE", drive(), 200, "ok")
  await check("/named?name=KV", { KV: { getWithMetadata() {} } }, 409, "wrong_binding")
  for (const bad of [
    null,
    "text",
    42,
    [],
    {},
    { connectionString: secret },
    { connect() {} },
    { connect: 1, connectionString: secret },
    { connect() {}, connectionString: 1 },
  ]) {
    await check("/connection", { HYPERDRIVE: bad }, 409, "wrong_binding")
  }
  {
    const env = {}
    Object.defineProperty(env, "HYPERDRIVE", {
      enumerable: true,
      get() {
        throw connectError("private binding getter")
      },
    })
    await check("/connection", env, 503, "unavailable")
  }
  {
    const env = {
      HYPERDRIVE: {
        connect() {},
        get connectionString() {
          throw connectError("private connection getter")
        },
      },
    }
    await check("/connection", env, 503, "unavailable")
  }
  {
    let touched = false
    const env = {}
    Object.defineProperty(env, "KV", {
      enumerable: true,
      get() {
        touched = true
        throw connectError("private wrong getter")
      },
    })
    await check("/named?name=KV", env, 409, "wrong_binding")
    assert.equal(touched, false)
  }

  // Malformed runtime connection URLs map to Invalid without echoing input.
  for (const bad of [
    "",
    "not-a-url",
    "http://privateuser:privatepass@private-host.invalid/privatedb",
    "postgres://private-host.invalid/privatedb",
    "postgres://privateuser@private-host.invalid/privatedb",
    "postgres://privateuser:@private-host.invalid/privatedb",
    "postgres://:privatepass@private-host.invalid/privatedb",
    "postgres://privateuser:privatepass@/privatedb",
    "postgres://privateuser:privatepass@private-host.invalid",
    "postgres://privateuser:privatepass@private-host.invalid/",
    "postgres://privateuser:privatepass@private-host.invalid:0/privatedb",
    "postgres://privateuser:privatepass@private-host.invalid:65536/privatedb",
    "postgres://privateuser:privatepass@private-host.invalid:abc/privatedb",
    "postgres://privateuser:privatepass@private-host.invalid:5432/private db",
    "postgres://privateuser:p@ss@private-host.invalid/privatedb",
    "postgres://privateuser:privatepass@[2001:db8::1/privatedb",
    "postgres://privateuser:privatepass@[]/privatedb",
    "postgres://privateuser:privatepass@[host]/privatedb",
    "postgres://privateuser:privatepass@[2001:db8::1]x/privatedb",
    "postgres://privateuser:privatepass@[2001:db8::1]:99999/privatedb",
    "postgres://privateuser:privatepass@private-host.invalid/privatedb%ZZ",
    "postgres://privateuser:privatepass@private-host.invalid/privatedb%2",
    "postgres://privateuser:privatepass@private-host.invalid/privatedb#fragment",
    "postgres://privateuser%ZZ:privatepass@private-host.invalid/privatedb",
    "postgres://privateuser:privatepass@private-host.invalid/privatedb?x=%GG",
  ]) {
    await check("/connection", drive(bad), 422, "invalid")
  }
  await check(
    "/connection",
    drive(`postgres://privateuser:privatepass@private-host.invalid/${"x".repeat(70000)}`),
    413,
    "limit_exceeded",
  )
  assert.deepEqual(logs, [], "missing, wrong, invalid and unavailable paths must stay silent")

  await check("/log", drive(), 200, "logged")
  assert.equal(logs.length, 1)
  assert.match(logs[0], /<REDACTED>/)
  assert.ok(!logs[0].includes("privateuser") && !logs[0].includes("privatepass"))
  logs.length = 0
  await check("/connection", drive(), 405, "method_not_allowed", "POST")
  assert.deepEqual(logs, [])
} finally {
  for (const [method, fn] of original) console[method] = fn
  rmSync(root, { recursive: true, force: true })
}
console.log(
  "Offline Hyperdrive accessors, redaction, validation, errors and configuration isolation passed",
)
