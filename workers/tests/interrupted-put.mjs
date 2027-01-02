// From the root: node pkg/web_sys/tests/interrupted-put.mjs
// Local Wrangler diagnostic. See interrupted-put.md for interpretation.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { bloodToolchain, wrangler } from "../../../bench/build.mjs"

const require = createRequire(
  import.meta.resolve("../../../examples/kv/node_modules/wrangler/package.json"),
)
const { compiler, env, tool } = bloodToolchain()
const firstPort = Number(process.env.INTERRUPTED_PUT_PORT ?? 23250)
assert(Number.isInteger(firstPort) && firstPort > 0 && firstPort + 7 <= 65535)
const root = mkdtempSync(join(tmpdir(), "interrupted-put-"))
const emit = (row) => console.log(JSON.stringify(row))
const MiB = 1024 * 1024,
  chunk = 64 * 1024
const prior = Buffer.alloc(2 * MiB, 0x31)
const recovery = Buffer.alloc(MiB, 0x77)
const replacement = Buffer.alloc(8 * MiB)
// Distinct chunks make reordering and duplication visible.
for (let i = 0; i < replacement.length; i += chunk) replacement.fill(128 + i / chunk, i, i + chunk)
const counts = {}
let changed = 0

function build() {
  for (const path of ["workspace.blood", "worker", "worker_build", "package.lock"]) {
    cpSync(path, join(root, path), { recursive: true })
  }
  for (const name of ["kv", "r2"]) {
    const cwd = join(root, "examples", name)
    for (const file of ["package.blood", "src", "wrangler.jsonc"]) {
      cpSync(join("examples", name, file), join(cwd, file), { recursive: true })
    }
    if (name === "kv") {
      const file = join(cwd, "src/main.blood")
      const source = readFileSync(file, "utf8")
      const point = "                return .Kv(kv.put_stream(STREAM_KEY, move source, options)"
      assert.equal(source.split(point).length, 2, "KV example insertion point changed")
      const guard = readFileSync(
        "pkg/web_sys/fixtures/interrupted-put-length-guard.blood.in",
        "utf8",
      )
      writeFileSync(file, source.replace(point, guard + point))
    }
    const flags = name === "kv" ? [] : ["--stream"]
    execFileSync(
      compiler,
      ["run", "worker_build", "--", `${name}_demo.fetch`, ...flags, "--tracing", "--typed"],
      { cwd, env, stdio: ["ignore", 2, 2] },
    )
  }
}

// Send an incomplete *fixed-length* request; a clean HTTP client would
// otherwise finish framing it or detect the mismatch before transmission.
async function interrupt(url, cut, fin) {
  const socket = connect(Number(url.port), "127.0.0.1")
  const closed = once(socket, "close")
  closed.catch(() => {}) // The error is checked below, after writing.
  socket.setTimeout(10000, () => socket.destroy(new Error("PUT timeout")))
  try {
    await once(socket, "connect")
    socket.write(
      `PUT ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\n` +
        `Content-Length: ${replacement.length}\r\nConnection: close\r\n\r\n`,
    )
    for (let i = 0; i < cut; i += chunk) {
      if (!socket.write(replacement.subarray(i, i + chunk))) await once(socket, "drain")
      await wait(4)
    }
    assert(!socket.destroyed && !socket.readableLength, "connection ended before interruption")
    if (fin) {
      socket.resume()
      socket.end()
    } else socket.resetAndDestroy()
    await closed
  } finally {
    socket.destroy()
  }
}

async function request(url, body) {
  const response = await fetch(url, {
    method: body ? "PUT" : "GET",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    duplex: body ? "half" : undefined,
  })
  return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) }
}

async function read(url) {
  const { status, bytes } = await request(url)
  assert.equal(status, 200, `GET ${url.pathname}`)
  return bytes
}

async function roundtrip(url, data, get = url) {
  const { status } = await request(url, data)
  assert([200, 204].includes(status), `PUT ${url.pathname}: ${status}`)
  assert((await read(get)).equals(data), `GET mismatch after successful ${data.length}-byte PUT`)
}

function classify(data, sent) {
  if (data.equals(prior)) return "previous"
  if (!data.length) return "empty"
  if (data.equals(replacement.subarray(0, sent))) return "submitted"
  if (data.length < sent && data.equals(replacement.subarray(0, data.length)))
    return "shorter-prefix"
  return "other"
}

async function observe(url, target, failure, sent, action) {
  await roundtrip(url, prior)
  const status = await action()
  const first = await read(url)
  await wait(400)
  const last = await read(url)
  const immediate = classify(first, sent),
    delayed = classify(last, sent)
  if (immediate !== "previous" || delayed !== "previous") changed++
  const totals = (counts[target] ??= {})
  totals[delayed] = (totals[delayed] ?? 0) + 1
  emit({
    target,
    failure,
    sent,
    status,
    immediate,
    firstBytes: first.length,
    delayed,
    lastBytes: last.length,
  })
  await roundtrip(url, recovery)
}

async function exercise(url, name, guarded) {
  const put = new URL(url)
  if (guarded) put.searchParams.set("guard", "1")
  const target = `${name}/${guarded ? "length" : "raw"}`
  await roundtrip(put, replacement, url)
  for (const [failure, cut] of [
    ["rst", chunk],
    ["rst", MiB],
    ["rst", replacement.length - chunk],
    ["fin", MiB],
  ]) {
    await observe(url, target, failure, cut, () => interrupt(put, cut, failure === "fin"))
  }
  if (!guarded) return
  for (const [failure, expected, actual] of [
    ["short", 2 * MiB, MiB],
    ["long", MiB, 2 * MiB],
  ]) {
    const mismatch = new URL(put)
    mismatch.searchParams.set("expect", expected)
    const data = replacement.subarray(0, actual)
    await observe(url, target, failure, actual, async () => {
      const { status } = await request(mismatch, data)
      assert([400, 502].includes(status), `expected length rejection, got ${status}`)
      return status
    })
  }
}

let server
function stop() {
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    try {
      process.kill(-server.pid, "SIGTERM")
    } catch (e) {
      if (e.code !== "ESRCH") throw e
    }
  }
}
process.on("exit", stop)
process.on("SIGINT", () => process.exit(130))
process.on("SIGTERM", () => process.exit(143))

async function run(kind, native, port) {
  const kv = kind === "kv"
  const name = `${kind}-${native ? "native" : "sdk"}`
  const dir = join(root, name)
  if (native) cpSync("pkg/web_sys/fixtures/interrupted-put-native.mjs", join(dir, "entrypoint.mjs"))
  else cpSync(join(root, "examples", kind, "build"), dir, { recursive: true })
  // Do not load a project's build command, credentials, or binding targets.
  const config = {
    name: `interrupted-${name}`,
    main: "entrypoint.mjs",
    compatibility_date: "2026-12-29",
    kv_namespaces: kv ? [{ binding: "STORE", id: "local-only-kv", remote: false }] : [],
    r2_buckets: kv ? [] : [{ binding: "FILES", bucket_name: "local-only-r2", remote: false }],
  }
  writeFileSync(join(dir, "wrangler.json"), JSON.stringify(config))
  const url = new URL(kv ? "/kv/stream" : "/r2/object?slot=7", `http://127.0.0.1:${port}`)
  server = spawn(
    wrangler,
    [
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(port + 1),
      "--persist-to",
      join(dir, "state"),
    ],
    {
      cwd: dir,
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        CI: "1",
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_CHECK_FOR_UPDATES: "false",
        WRANGLER_WRITE_LOGS: "false",
        NO_COLOR: "1",
      },
    },
  )
  const exit = once(server, "exit")
  try {
    let output = ""
    server.stdout.setEncoding("utf8").on("data", (text) => {
      output = (output + text).slice(-4096)
    })
    const deadline = Date.now() + 30000
    while (!output.includes(`Ready on ${url.origin}`)) {
      assert(
        server.exitCode === null && Date.now() < deadline,
        `Wrangler startup failed: ${output}`,
      )
      await wait(100)
    }
    assert.equal((await request(url)).status, 404, "expected fresh local storage")
    await exercise(url, name, false)
    if (kv || native) await exercise(url, name, true)
    if (kv && native) {
      for (const expected of [MiB, 2 * MiB, MiB / 2]) {
        const sink = new URL(`?guard=1&count=1&expect=${expected}`, url)
        const { status, bytes } = await request(sink, recovery)
        assert.equal(status, expected === MiB ? 200 : 502)
        const { consumed, error } = JSON.parse(bytes.toString())
        if (status === 200) assert.equal(consumed, MiB)
        else assert(error)
        emit({ target: "native-drain", expected, consumed, status })
      }
    }
  } finally {
    stop()
    await exit
    server = undefined
  }
}

try {
  emit({
    blood: tool,
    wrangler: require("./package.json").version,
    workerd: require("workerd/package.json").version,
  })
  build()
  await run("kv", false, firstPort)
  await run("kv", true, firstPort + 2)
  await run("r2", false, firstPort + 4)
  await run("r2", true, firstPort + 6)
  emit({ counts, changed, recovery: "all exact" })
  if (changed && process.argv.includes("--strict")) process.exitCode = 1
} finally {
  rmSync(root, { recursive: true, force: true })
}
