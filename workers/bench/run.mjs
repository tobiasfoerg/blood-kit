import { spawn } from "node:child_process";
import { createServer } from "node:net";
import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  closeSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { bloodToolchain, build, command, populate, runtimeEnv, wrangler } from "./build.mjs";
import { cases, read, verify } from "./workload.mjs";
import { summarize } from "./paired.mjs";
import { client, compile } from "./deltick.mjs";
import { libraryRevision } from "./deltick-pin.mjs";
import { reportOptions } from "./report-options.mjs";

const mode = process.argv[2];
const check = mode === "check";
const pr = mode === "pr";
if (pr && process.env.GITHUB_ACTIONS === "true") {
  console.log(`Workers benchmark runtime: ${process.version}`);
  if (!process.version.startsWith("v24.")) throw new Error("Workers CI requires Node 24");
}
const pairs = Number(process.env.BENCH_PAIRS ?? (mode === "report" ? 12 : 8));
if (!check && (pairs % 2 || pairs > 1000))
  throw new Error("Deltick requires an even BENCH_PAIRS in 2..1000");
const caseTimeout = Number(process.env.BENCH_CASE_TIMEOUT_MS ?? 0);
if (!Number.isInteger(caseTimeout) || caseTimeout < 0 || caseTimeout > 2147483647) {
  throw new Error("Expected BENCH_CASE_TIMEOUT_MS in 0..2147483647");
}
const selected = [
  ...new Set(process.env.BENCH_CASES?.split(",") ?? (check ? ["get-64-c8"] : cases.keys())),
];
if (!Number.isInteger(pairs) || pairs < 2 || selected.some((id) => !cases.has(id))) {
  throw new Error(`Expected BENCH_PAIRS >= 2 and BENCH_CASES from ${[...cases.keys()]}`);
}
const base = pr
  ? command("git", [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${process.env.BENCH_BASE || "origin/main"}^{commit}`,
    ])
  : null;
// CI keeps the driver, fixture and dependencies at the base revision.
const revision =
  pr && process.env.BENCH_HEAD
    ? command("git", [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${process.env.BENCH_HEAD}^{commit}`,
      ])
    : null;
const report = mode === "report" ? reportOptions(process.argv.slice(3), selected) : null;
if (report && caseTimeout)
  throw new Error("BENCH_CASE_TIMEOUT_MS applies to individual comparisons, not grouped reports");
const names = pr
  ? ["blood", "base"]
  : report && !report.paired
    ? ["blood"]
    : mode === "deltick" || report
      ? ["blood", "ts"]
      : ["blood", "rust", "ts"];
const firstPort = Number(process.env.BENCH_PORT ?? 19700);
if (!Number.isInteger(firstPort) || firstPort < 1 || firstPort + 2 * names.length > 65536)
  throw new Error("Invalid BENCH_PORT");
const require = createRequire(
  import.meta.resolve("../examples/kv/node_modules/wrangler/package.json"),
);
const versions = {
  mode,
  baseCommit: base,
  head: revision ?? command("git", ["rev-parse", "HEAD"]),
  status: command("git", ["status", "--short"]),
  node: process.version,
  engine: "deltick",
  libraryRevision,
  wrangler: require("./package.json").version,
  workerd: require("workerd/package.json").version,
  selected,
  pairs: check || report?.paired === false ? null : pairs,
  repeats: report ? pairs : undefined,
};
mkdirSync("bench/out", { recursive: true });
const output = mkdtempSync(resolve("bench/out", `${mode}-${Date.now()}-`));
console.log(`Deltick: ${libraryRevision}\nResults: ${output}`);
const root = mkdtempSync(join(tmpdir(), "workers-bench-"));
const servers = [];
let suite;
function stop(signal) {
  suite?.stop(signal);
  for (const { child } of servers) {
    if (!child.pid) continue;
    try {
      process.kill(-child.pid, signal);
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
  }
}
// Wrangler groups are detached. Reap them even when validation fails or a case stalls.
let closing = false;
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  stop("SIGKILL");
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  cleaned = true;
}
process.once("exit", cleanup);
async function close(code) {
  if (closing) return;
  closing = true;
  stop("SIGTERM");
  if (servers.length) await wait(500);
  cleanup();
  process.exit(code);
}
process.once("SIGINT", () => close(130));
process.once("SIGTERM", () => close(143));

async function start(name, dir) {
  const port = firstPort + servers.length * 2;
  for (const candidate of [port, port + 1]) {
    await new Promise((ok, fail) => {
      const probe = createServer().on("error", fail);
      probe.listen(candidate, "127.0.0.1", () => probe.close(ok));
    });
  }
  const db = join(root, `db-${name}`);
  cpSync(join(root, "seed"), db, { recursive: true });
  const fd = openSync(join(output, `${name}.log`), "w");
  const child = spawn(
    wrangler,
    [
      "dev",
      "--local",
      "--config",
      "bench.json",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(port + 1),
      "--persist-to",
      db,
      "--log-level",
      "error",
    ],
    { cwd: dir, detached: true, env: runtimeEnv, stdio: ["ignore", fd, fd] },
  );
  closeSync(fd);
  let launchError;
  child.once("error", (error) => {
    launchError = error;
  });
  child.unref();
  servers.push({ name, child, port });
  for (let i = 0; i < 120 && child.exitCode === null; i++) {
    await wait(125);
    if (launchError) throw launchError;
    try {
      await read(port, "/get/missing", undefined, Buffer.alloc(0), 404);
      return;
    } catch (e) {
      if (e.code !== "ECONNREFUSED") throw e;
    }
  }
  throw launchError ?? new Error(`Cannot start ${name}; see ${output}/${name}.log`);
}

async function compare(id, control, head) {
  const label = `${control.name}-${id}`;
  const timer =
    caseTimeout &&
    setTimeout(() => {
      console.error(`Timed out after ${caseTimeout}ms: ${label}. See ${output} for server logs.`);
      close(1);
    }, caseTimeout);
  try {
    if (check) {
      for (const server of [control, head]) {
        await suite.http(`${label}-${server.name}`, id, server);
      }
      return;
    }
    const row = await suite.http(label, id, control, head, pairs);
    const summary = summarize(row, id, pairs);
    const result = { ...row, base: control.name, head: head.name, summary };
    appendFileSync(join(output, "summary.jsonl"), JSON.stringify(result) + "\n");
    console.log(
      `${label}: ${summary.base.toFixed(1)} → ${summary.head.toFixed(1)} correct/s; median paired change ${(100 * summary.estimate).toFixed(2)}%`,
    );
  } finally {
    clearTimeout(timer);
  }
}

// Wrangler also starts a proxy. Only attribute RSS to the workerd holding this private KV database.
async function memory({ name, port, child }) {
  const id = "get-2097152-c8";
  let pid;
  try {
    const processes = command("ps", ["-axo", "pid=,pgid=,comm="]).split("\n");
    const matches = processes
      .map((line) => line.trim().split(/\s+/))
      .filter(([, group, exe]) => Number(group) === child.pid && exe.endsWith("workerd"))
      .filter(([p]) =>
        command("lsof", ["-nP", "-p", p, "-Fn"])
          .split("\n")
          .some((line) => line.includes(`/db-${name}/v3/kv/`) && line.endsWith(".sqlite")),
      );
    if (matches.length !== 1) throw new Error("ambiguous workerd PID");
    pid = matches[0][0];
  } catch (error) {
    console.warn(`${name}: RSS unavailable: ${error.message}`);
    return { name, unavailable: true };
  }
  const rss = () => Number(command("ps", ["-p", pid, "-o", "rss="]));
  const before = rss();
  let peak = before;
  const timer = setInterval(() => {
    peak = Math.max(peak, rss());
  }, 20);
  try {
    await suite.http(`rss-${name}`, id, { port });
  } finally {
    clearInterval(timer);
  }
  peak = Math.max(peak, rss());
  await wait(2000);
  return { name, id, pid, before, peak, retained: rss() };
}

async function stage(label, run) {
  const start = performance.now();
  console.log(`Starting ${label}`);
  const result = await run();
  console.log(`Finished ${label} in ${((performance.now() - start) / 1000).toFixed(1)}s`);
  return result;
}

try {
  const builds = {};
  const toolchain = bloodToolchain();
  const cli = await stage("build and check Deltick", () => compile(root, toolchain));
  suite = client(cli, output);
  if (mode === "deltick") await stage("native web_sys", () => suite.native());
  for (const name of names) {
    builds[name] = await stage(`build ${name}`, () =>
      build(root, name, name === "base" ? base : revision, toolchain),
    );
  }
  versions.seed = await stage("seed KV", () => populate(root, builds.blood.dir));
  for (const name of names) {
    const { dir, ...info } = builds[name];
    versions[name] = info;
    await stage(`start ${name}`, () => start(name, dir));
  }
  writeFileSync(join(output, "versions.json"), JSON.stringify(versions, null, 2));
  for (const server of servers) {
    await stage(`verify all routes and limits: ${server.name}`, () => verify(server));
  }
  const [head, ...controls] = servers;
  if (report) {
    await stage("grouped HTTP report", () =>
      suite.report(report, selected, controls[0], head, pairs),
    );
  } else {
    for (const [i, id] of selected.entries()) {
      for (const control of controls) {
        await stage(`${i + 1}/${selected.length} ${control.name}-${id}`, () =>
          compare(id, control, head),
        );
      }
      controls.reverse();
    }
  }
  if (!check && !report) {
    for (const server of servers) {
      const result = await stage(`RSS ${server.name}`, () => memory(server));
      appendFileSync(join(output, "rss-kib.jsonl"), JSON.stringify(result) + "\n");
    }
  }
} catch (error) {
  console.error(error);
  await close(1);
}
await close(0);
