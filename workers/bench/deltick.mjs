import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { cases, sampleCount } from "./workload.mjs";
import { archiveSha256, libraryRevision, tool } from "./deltick-pin.mjs";

const archiveUrl = `https://codeload.github.com/tobiasfoerg/deltick/tar.gz/${libraryRevision}`;
const timeout = 30000;
const authority = (server) => `127.0.0.1:${server.port}`;

export function extractRelease(cwd, archive) {
  const digest = createHash("sha256").update(archive).digest("hex");
  assert.equal(
    digest,
    archiveSha256,
    `Deltick ${libraryRevision} archive SHA-256 mismatch: ${digest}`,
  );
  execFileSync("tar", ["-xzf", "-", "--strip-components=1", `deltick-${libraryRevision}/lib`], {
    input: archive,
    cwd,
  });
}

function stageLibrary(cwd) {
  const options = { maxBuffer: 16 << 20, timeout: 45000 };
  const local = process.env.GITHUB_ACTIONS === "true" ? undefined : process.env.DELTICK_DIR;
  if (local) {
    const archive = execFileSync(
      "git",
      ["--no-replace-objects", "-C", local, "archive", libraryRevision, "lib"],
      options,
    );
    execFileSync("tar", ["-xf", "-"], { input: archive, cwd });
    return;
  }
  // Ignore ~/.curlrc. Check the compressed bytes before tar sees any paths.
  const archive = execFileSync(
    "curl",
    ["-q", "-fsS", "--proto", "=https", "--max-time", "40", archiveUrl],
    options,
  );
  extractRelease(cwd, archive);
}

export function compile(root, toolchain) {
  const cwd = join(root, "client");
  mkdirSync(cwd, { recursive: true });
  try {
    stageLibrary(cwd);
  } catch (cause) {
    throw new Error(`Cannot stage required Deltick ${libraryRevision}: ${cause.message}`, {
      cause,
    });
  }
  cpSync("bench/pilot", join(cwd, "pilot"), { recursive: true });
  for (const path of ["package.blood", "src"])
    cpSync(join(toolchain.pilotWeb, path), join(cwd, "web_sys", path), { recursive: true });
  writeFileSync(
    join(cwd, "workspace.blood"),
    `Workspace { toolchain: "${toolchain.version}", members: ["lib", "pilot", "web_sys"] }\n`,
  );
  execFileSync(toolchain.compiler, ["pkg", "lock", "--offline"], { cwd, env: toolchain.env });
  const cli = join(cwd, "deltick");
  execFileSync(toolchain.compiler, ["build", "--frozen", "pilot.main", "--release", "-o", cli], {
    cwd,
    env: toolchain.env,
    stdio: "inherit",
  });
  const ids = JSON.parse(execFileSync(cli, ["check", "--json"], { cwd, encoding: "utf8" }));
  assert.deepEqual(ids, [
    "native/search-params",
    ...Array.from(cases.keys(), (id) => `wrangler/${id}`),
  ]);
  return cli;
}

function metrics(o, count) {
  const s = o.sample;
  assert.equal(o.included, true);
  assert.equal(o.warmup, false);
  assert.equal(s.error, "");
  assert.equal(s.errors, 0);
  assert.equal(s.operations, count);
  assert(Number.isSafeInteger(s.ns) && s.ns > 0);
  assert.equal(o.correct_per_second, (count * 1e9) / s.ns);
  for (const n of [s.connections, s.reused_requests]) assert(Number.isSafeInteger(n) && n >= 0);
  assert.equal(s.connections + s.reused_requests, count);
  assert.equal(s.latency_ns.length, count);
  const times = s.latency_ns.toSorted((a, b) => a - b);
  assert(times.every((n) => Number.isSafeInteger(n) && n > 0));
  for (const p of [50, 95, 99])
    assert.equal(o[`p${p}_ns`], times[Math.ceil((count * p) / 100) - 1]);
  // These workloads are smaller than the CLI's raw sample retention limit.
  const first = s.ttfb_ns.toSorted((a, b) => a - b);
  assert(first.length === 0 || first.length === count);
  assert(first.every((n, i) => Number.isSafeInteger(n) && n >= 0 && n <= times[i]));
  for (const p of [50, 95, 99]) {
    assert.equal(o[`ttfb_p${p}_ns`], first.length ? first[Math.ceil((count * p) / 100) - 1] : null);
  }
  // Keep the existing paired artifact schema. Raw nanoseconds, p99, CPU, peak
  // memory and connection counts stay in the local CLI report.
  return {
    correct: count,
    errors: 0,
    rps: o.correct_per_second,
    p50_ms: o.p50_ns / 1e6,
    p95_ms: o.p95_ns / 1e6,
  };
}

export function normalize(report, id, base, head, repeats) {
  assert.equal(report.ok, true);
  assert.equal(report.error, "");
  assert.equal(report.warmup, 0);
  assert.equal(report.repeats, repeats);
  assert.equal(report.schedule, head ? "ABBA" : "single");
  assert.equal(report.base, authority(base));
  assert.equal(report.head, head ? authority(head) : null);
  assert.equal(report.results.length, 1);
  const [r] = report.results;
  const test = cases.get(id);
  const count = sampleCount(test);
  assert.equal(r.id, `wrangler/${id}`);
  assert.equal(r.kind, "http");
  assert.equal(r.keep_alive, true);
  assert.equal(r.warmup_requests, 16);
  assert.equal(r.concurrency, test.clients);
  assert.equal(r.operations_per_sample, count);
  assert.equal(r.failed_samples, 0);
  assert.equal(r.excluded_rounds, 0);
  const width = head ? 2 : 1;
  assert.equal(r.observations.length, repeats * width);
  const pairs = Array.from({ length: repeats }, () => ({}));
  for (const [i, o] of r.observations.entries()) {
    const round = Math.floor(i / width);
    const side = head && i % 2 !== round % 2 ? "head" : "base";
    assert.equal(o.round, round);
    assert.equal(o.side, side);
    pairs[round][side] = metrics(o, count);
  }
  return { id, pairs };
}

export function client(cli, output) {
  let active;
  async function run(label, args, warmup, repeats, formats = []) {
    const file = join(output, `${label}.json`);
    const fd = openSync(file, "w");
    try {
      active = spawn(
        cli,
        [
          ...args,
          "--warmup",
          String(warmup),
          "--repeats",
          String(repeats),
          "--timeout-ms",
          String(timeout),
          "--json",
        ],
        { detached: true, stdio: ["ignore", fd, "inherit"] },
      );
      const code = await new Promise((ok, fail) => active.once("error", fail).once("exit", ok));
      assert(code === 0 || code === 1, `Deltick exited ${code}; check CLI options and input files`);
      const report = JSON.parse(readFileSync(file, "utf8"));
      assert.equal(report.tool, tool);
      assert(Array.isArray(report.warnings) && Array.isArray(report.gate_errors));
      for (const message of report.warnings) console.warn(`${label}: ${message}`);
      for (const error of report.gate_errors) console.error(`${label}: ${error}`);
      for (const format of formats) {
        const path = join(output, `${label}.${format === "markdown" ? "md" : "xml"}`);
        const out = openSync(path, "w");
        try {
          execFileSync(cli, ["render", file, `--${format}`], { stdio: ["ignore", out, "inherit"] });
        } finally {
          closeSync(out);
        }
      }
      assert(
        code === 0 && report.ok === true && !report.gate_errors.length,
        `Deltick failed; inspect ${file}`,
      );
      return report;
    } finally {
      active = undefined;
      closeSync(fd);
    }
  }
  return {
    stop(signal) {
      if (!active?.pid) return;
      try {
        process.kill(-active.pid, signal);
      } catch (e) {
        if (e.code !== "ESRCH") throw e;
      }
    },
    async http(label, id, base, head, repeats = 1) {
      const args = head ? ["compare", "--head", authority(head)] : [];
      args.push("--filter", `wrangler/${id}`, "--base", authority(base));
      return normalize(await run(label, args, 0, repeats), id, base, head, repeats);
    },
    async report(options, selected, control, blood, repeats) {
      // One invocation defines the family of comparisons for an optional gate.
      const base = options.paired ? control : blood;
      const head = options.paired ? blood : null;
      const args = head ? ["compare", "--head", authority(head)] : [];
      const temporary = join(dirname(cli), "baseline.json");
      args.push("--base", authority(base), ...options.args);
      if (options.save) args.push("--save-baseline", temporary);
      const report = await run("report", args, 0, repeats, options.formats);
      assert.equal(report.results.length, selected.length);
      for (const [i, result] of report.results.entries()) {
        normalize({ ...report, results: [result] }, selected[i], base, head, repeats);
      }
      if (options.save) copyFileSync(temporary, options.save, constants.COPYFILE_EXCL);
    },
    async native() {
      const report = await run("native", ["--filter", "native/"], 1, 8);
      assert.equal(report.ok, true);
      const [r] = report.results;
      assert.equal(r.id, "native/search-params");
      assert.equal(r.base_ns.count, 8);
      assert.equal(r.operations_per_sample, 128);
      console.log(`${r.id}: ${(r.base_ns.median / 128).toFixed(1)} ns/op`);
    },
  };
}
