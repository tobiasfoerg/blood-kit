// From the repository root: node pkg/web_sys/tests/background-cache.mjs
import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { dependency } from "../../../tools/bloods.mjs"

const root = mkdtempSync(join(tmpdir(), "blood-background-"))
const app = join(root, "examples/background")
const { caches, scheduler } = globalThis
const info = console.info
const traced = process.argv.includes("--tracing")
try {
  for (const path of ["workspace.blood", "worker", "worker_build", "package.lock"]) {
    cpSync(path, join(root, path), { recursive: true })
  }
  mkdirSync(join(app, "src"), { recursive: true })
  cpSync("pkg/web_sys/fixtures/background_cache.blood.in", join(app, "src/main.blood"))
  writeFileSync(
    join(app, "package.blood"),
    `Package {
    name: "background_cache"
    deps: [Dep { name: "worker", caps: [] }, ${dependency("web_sys")}]
    caps: []
    src: "src"
}`,
  )
  execFileSync(
    "blood",
    ["run", "worker_build", "--", "background_cache.fetch", ...(traced ? ["--tracing"] : [])],
    { cwd: app, stdio: "inherit" },
  )
  const entry = join(app, "build/test.mjs")
  const js = readFileSync(join(app, "build/entrypoint.mjs"), "utf8")
  writeFileSync(
    entry,
    js.replace(
      'import module from "./worker.wasm";',
      `
    import { readFileSync } from "node:fs"
    const module = new WebAssembly.Module(readFileSync(new URL("./worker.wasm", import.meta.url)))
  `,
    ),
  )
  const worker = (await import(pathToFileURL(entry))).default
  const pending = []
  const active = new AsyncLocalStorage()
  const spans = [],
    callbacks = [],
    records = []
  function platform(owner) {
    return {
      enterSpan(name, call) {
        callbacks.push({ name, owner, parent: active.getStore() })
        return active.run(owner, call)
      },
      startSpan(name) {
        const traceId = owner.repeat(32),
          spanId = "fedcba9876543210"
        const span = {
          owner,
          name,
          ended: 0,
          traceId,
          spanId,
          spanContext: () => ({ traceId, spanId }),
          setAttributes(fields) {
            this.fields = fields
          },
          setAttribute() {
            throw Error("attribute failure")
          },
          end() {
            this.ended++
            throw Error("end failure")
          },
        }
        spans.push(span)
        return span
      },
    }
  }
  const call = (path, context) =>
    worker.fetch(
      new Request(`https://test.invalid/${path}`),
      {},
      {
        ...context,
        waitUntil(task) {
          pending.push(task)
        },
      },
    )
  const validated = await call("validation")
  assert.equal(validated.status, 299)
  assert.equal(validated.statusText, "Ready")

  // Keep the callbacks pending while another invocation reuses the Wasm memory.
  const gate = Promise.withResolvers()
  globalThis.scheduler = { wait: () => gate.promise }
  const messages = []
  console.info = (message) => {
    records.push({ owner: active.getStore(), message })
    messages.push(traced ? message.name : message)
  }
  const expected = []
  for (const [path, letter] of [
    ["first", "x"],
    ["second", "y"],
  ]) {
    const response = await call(path, { tracing: platform(letter) })
    assert.equal(response.status, 200)
    assert.equal(await response.text(), "done")
    expected.push(
      letter,
      ...Array.from({ length: 15 }, (_, i) => JSON.stringify(`/${path}:${i + 1}`)),
    )
    assert.equal(pending.length, expected.length)
  }
  assert.deepEqual(messages, [])
  gate.resolve()
  await Promise.all(pending.splice(0))
  assert.deepEqual(messages.sort(), expected.sort())
  if (traced) {
    assert.equal(
      callbacks.filter((c) => c.name === "blood.wait_until" && c.parent === c.owner).length,
      32,
    )
    for (const { owner, message } of records) {
      assert.equal(owner, message.name === "x" || message.name.startsWith('"/first:') ? "x" : "y")
    }
  }
  records.length = 0

  const stored = new Map()
  let matches = 0
  globalThis.caches = {
    async open(name) {
      assert.equal(name, "background-test")
      return {
        async put(key, response) {
          stored.set(key.url, await response.arrayBuffer())
        },
        async match(key, options) {
          matches++
          assert.equal(key.url, "https://example.org/shared")
          assert.equal(key.body, null)
          assert.equal(options.ignoreMethod, key.method === "POST")
          if (stored.has(key.url)) return new Response(stored.get(key.url))
        },
      }
    },
  }
  assert.equal((await call("buffered")).status, 404)
  for (const path of ["partial", "vary"]) {
    assert.equal((await call(path)).status, 400)
    assert.equal(stored.size, 0)
  }
  // Both invocations suspend on the same cache key with different metadata.
  const contexts = [
    { props: '"α\n'.repeat(256), version: "one" },
    { props: "β", version: null },
  ]
  await Promise.all(
    contexts.map(async (context, index) => {
      const response = await call("identity", { ...context, tracing: platform(index ? "e" : "f") })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), context)
    }),
  )
  if (traced) {
    assert.equal(records.length, 2)
    assert.equal(spans.length, 2)
    for (const { owner, message } of records) {
      const span = spans.find((s) => s.owner === owner)
      assert.equal(span.ended, 1)
      assert.deepEqual(span.fields, { versioned: owner === "f" })
      assert.deepEqual(message, {
        kind: "event",
        level: "info",
        name: "resume",
        target: "cache",
        fields: { count: 1 },
        trace_id: span.traceId,
        span_id: span.spanId,
      })
    }
    const fail = () => {
      throw Error("synthetic telemetry failure")
    }
    for (const tracing of [
      undefined,
      { enterSpan: fail },
      {
        get enterSpan() {
          fail()
        },
      },
      {
        enterSpan(_, run) {
          run()
          run()
          fail()
        },
        startSpan: fail,
      },
      {
        async enterSpan(_, run) {
          await run()
          fail()
        },
        startSpan: () => ({ spanContext: fail, end: fail }),
      },
      platform("0"),
    ]) {
      const before = matches
      const response = await call("identity", { ...contexts[0], tracing })
      assert.equal(response.status, 200)
      assert.equal(matches, before + 1)
      assert.equal(records.at(-1).message.trace_id, undefined)
    }
    console.info = fail
    assert.equal((await call("identity", contexts[0])).status, 200)
  }
  console.info = info
  const bytes = Buffer.alloc(1048576, 120)
  for (const path of ["store", "buffered", "stream", "url-key", "request-key"]) {
    const response = await call(path, { tracing: platform("a") })
    assert.equal(response.status, 200, path)
    assert.ok(bytes.equals(Buffer.from(await response.arrayBuffer())), path)
    await Promise.all(pending.splice(0))
  }
  if (traced) {
    const response = await call("stream", { tracing: platform("b") })
    await response.body.cancel()
    const streams = spans.filter((s) => s.name === "blood.stream")
    assert.equal(streams.length, 2)
    assert(streams.every((s) => s.ended === 1))
  }
  console.log("Background task limits, payload ownership and cache round trips passed")
} finally {
  console.info = info
  globalThis.caches = caches
  globalThis.scheduler = scheduler
  rmSync(root, { recursive: true, force: true })
}
