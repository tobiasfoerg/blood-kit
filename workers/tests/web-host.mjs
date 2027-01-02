// Standalone consumer of the locked dependency. No package generation.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { dependency, webPath } from "../../../tools/bloods.mjs"
import { pathToFileURL } from "node:url"

const host = join(webPath, "host")
const { symbols } = await import(pathToFileURL(join(host, "generated.mjs")))

const root = mkdtempSync(join(tmpdir(), "blood-web-host-"))
const app = join(root, "examples/probe")
const port = Number(process.env.WEB_HOST_PORT ?? 23348)
const wrangler = resolve("examples/basic/node_modules/.bin/wrangler")
const env = { ...process.env }
delete env.BLOOD_DB
const linker = join(
  homedir(),
  ".rustup/toolchains/stable-aarch64-apple-darwin/lib/rustlib/aarch64-apple-darwin/bin/gcc-ld/wasm-ld",
)
if (process.platform === "darwin" && !env.BLOOD_WASM_LD && existsSync(linker))
  env.BLOOD_WASM_LD = linker
const required = [
  "web_url_new",
  "web_url_href",
  "web_url_origin",
  "web_url_search_params",
  "web_url_search_params_get",
  "web_url_search_params_append",
  "web_headers_new",
  "web_headers_get",
  "web_headers_append",
  "web_headers_set",
  "web_text_encoder_new",
  "web_text_encoder_encode",
  "web_length",
  "web_read",
]
let child
let log = ""
function stop(signal) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  try {
    process.kill(-child.pid, signal)
  } catch (error) {
    if (error.code !== "ESRCH") throw error
  }
}
process.on("exit", () => stop("SIGKILL"))
process.on("SIGTERM", () => process.exit(143))
process.on("SIGINT", () => process.exit(130))
async function routed(origin) {
  await Promise.all(
    ["", "a + b", "🚀", "é", "a&b=c", "%", "\u0000"].map(async (value) => {
      const url = new URL("/inspect/a%2Fb", origin)
      url.searchParams.append("value", value)
      const response = await fetch(url, { signal: AbortSignal.timeout(10000) })
      url.searchParams.append("copy", value)
      assert.equal(response.status, 200)
      assert.equal(
        await response.text(),
        `a/b\n${origin}\n${url.href}\none, two\n${Buffer.byteLength(value)}`,
      )
    }),
  )
  assert.equal((await fetch(`${origin}/missing`)).status, 404)
  assert.equal((await fetch(`${origin}/inspect/item`, { method: "POST" })).status, 405)
  console.log("Wrangler: router, URL, URLSearchParams, Headers and TextEncoder imports passed")
}

async function standalone(origin) {
  for (let request = 1; request <= 2; request++) {
    const response = await fetch(origin, { signal: AbortSignal.timeout(10000) })
    const text = await response.text()
    assert.equal(response.status, 200, text)
    const { native, runs, denied, corrupt } = JSON.parse(text)
    assert.deepEqual(native, {
      missing: null,
      tag: "one",
      origin: "https://example.org",
      href: "https://example.org/a?tag=one&name=a+b",
      header: "first, second",
      bytes: [97, 240, 159, 152, 128],
    })
    assert.equal(runs.length, 2)
    for (const run of runs) {
      assert.equal(run.status, 1)
      for (const symbol of required) assert(run.calls[symbol] > 0, symbol)
      for (const symbol of [
        "web_url_href",
        "web_url_search_params_get",
        "web_headers_get",
        "web_text_encoder_encode",
      ]) {
        assert(run.observed[symbol] > 0, `no native call from ${symbol}`)
      }
    }
    for (const [name, symbol] of Object.entries({
      URL: "web_url_new",
      URLSearchParams: "web_url_search_params",
      Headers: "web_headers_new",
      TextEncoder: "web_text_encoder_new",
    })) {
      assert(denied[name].calls[symbol] > 0, `did not reach denied ${symbol}`)
      assert.equal(denied[name].status, 0, name)
    }
    assert(corrupt.observed.web_url_href > 0)
    assert.equal(corrupt.status, 0, "Blood accepted the wrong href")
    console.log(
      `Wrangler request ${request}: full runs, denied grants and corrupt href passed`,
      runs.map((run) => Object.values(run.calls).reduce((a, b) => a + b, 0)),
    )
  }
}

try {
  const version = execFileSync(wrangler, ["--version"], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: root,
      CI: "1",
      NO_COLOR: "1",
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_CHECK_FOR_UPDATES: "false",
    },
  })
  assert.equal(version.trim(), "4.177.0")
  for (const path of ["workspace.blood", "worker", "worker_build", "package.lock"]) {
    cpSync(path, join(root, path), { recursive: true })
  }
  mkdirSync(join(app, "src"), { recursive: true })
  writeFileSync(
    join(app, "package.blood"),
    `Package {
    name: "app"
    deps: [Dep { name: "worker", caps: [] }, ${dependency("web_sys")}, ${dependency("router")}]
    caps: []
    src: "src"
}`,
  )
  cpSync("pkg/web_sys/fixtures/web_host.blood.in", join(app, "src/main.blood"))
  execFileSync("blood", ["run", "worker_build", "--", "app.fetch", "--web-host"], {
    cwd: app,
    env,
    stdio: "inherit",
  })
  const module = new WebAssembly.Module(readFileSync(join(app, "build/worker.wasm")))
  const names = WebAssembly.Module.imports(module).map(({ name }) => name)
  for (const name of [
    "web_url_new",
    "web_url_search_params_append",
    "web_headers_get",
    "web_text_encoder_encode",
  ]) {
    assert(names.includes(name), name)
  }
  writeFileSync(
    join(app, "wrangler.json"),
    JSON.stringify({
      name: "blood-web-host",
      main: "build/entrypoint.mjs",
      compatibility_date: "2026-12-29",
    }),
  )
  await serve(app, port, routed)

  const browser = join(root, "examples/browser")
  mkdirSync(browser)
  writeFileSync(
    join(browser, "package.blood"),
    `Package {
    name: "browser"
    src: "."
    deps: [${dependency("web_sys")}]
    caps: []
    ffi: Ffi {
        symbols: ${JSON.stringify(["web_example", ...symbols])}
        common: Link { ld_flags: ["--allow-undefined"] }
    }
}\n`,
  )
  writeFileSync(
    join(browser, "main.blood"),
    readFileSync("pkg/web_sys/fixtures/web_example.blood.in", "utf8") +
      "\n" +
      readFileSync(join(host, "wasm.blood.in"), "utf8"),
  )
  const file = join(browser, "example.wasm")
  execFileSync(
    "blood",
    ["build", "browser", "--target", "wasm32-unknown-unknown", "--emit", "cdylib", "-o", file],
    { cwd: root, env, stdio: "inherit" },
  )
  assert.deepEqual(
    new Set(WebAssembly.Module.imports(new WebAssembly.Module(readFileSync(file)))),
    new Set(symbols.map((name) => ({ module: "env", kind: "function", name }))),
  )
  for (const file of ["index.mjs", "generated.mjs"])
    cpSync(join(host, file), join(browser, "host", file))
  cpSync("pkg/web_sys/fixtures/wrangler-worker.mjs", join(browser, "wrangler-worker.mjs"))
  writeFileSync(
    join(browser, "wrangler.json"),
    JSON.stringify({
      name: "blood-web-sys-hosts-test",
      main: "./wrangler-worker.mjs",
      compatibility_date: "2026-12-29",
    }),
  )
  await serve(browser, port, standalone)
} finally {
  rmSync(root, { recursive: true, force: true })
}

async function serve(cwd, port, verify) {
  const origin = `http://127.0.0.1:${port}`
  log = ""
  try {
    child = spawn(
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
      ],
      {
        cwd,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH,
          HOME: root,
          CI: "1",
          NO_COLOR: "1",
          WRANGLER_SEND_METRICS: "false",
          WRANGLER_CHECK_FOR_UPDATES: "false",
        },
      },
    )
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        log += chunk
      })
    const deadline = Date.now() + 30000
    while (!log.includes(`Ready on ${origin}`)) {
      assert(child.exitCode === null && Date.now() < deadline, "Wrangler failed to start")
      await wait(50)
    }
    await verify(origin)
  } catch (error) {
    console.error(log.slice(-2000))
    throw error
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit")
      stop("SIGTERM")
      const kill = setTimeout(() => stop("SIGKILL"), 3000)
      try {
        await exit
      } finally {
        clearTimeout(kill)
      }
    }
  }
}
