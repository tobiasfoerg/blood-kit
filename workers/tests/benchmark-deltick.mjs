import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bloodToolchain } from "../bench/build.mjs";
import { client, compile, extractRelease, normalize } from "../bench/deltick.mjs";
import { tool } from "../bench/deltick-pin.mjs";
import { cases, inputs, sampleCount } from "../bench/workload.mjs";
import { reportOptions } from "../bench/report-options.mjs";

test("reject a changed public archive before attempting extraction", () => {
  assert.throws(() => extractRelease("unused", Buffer.from("changed")), /SHA-256 mismatch/);
});

test("missing Deltick stops both local and hosted runs before compilation", (t) => {
  const root = mkdtempSync(join(tmpdir(), "deltick-unavailable-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "curl"), "#!/bin/sh\nexit 22\n", { mode: 0o755 });
  for (const hosted of [false, true]) {
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import { compile } from "./bench/deltick.mjs"; compile(process.argv[1])',
        join(root, String(hosted)),
      ],
      {
        env: { PATH: root, ...(hosted ? { GITHUB_ACTIONS: "true", DELTICK_DIR: root } : {}) },
        encoding: "utf8",
      },
    );
    assert.equal(child.status, 1);
    assert.match(child.stderr, /Cannot stage required Deltick .*Command failed: curl/);
  }
});

test("report policy is opt-in and cannot redirect Wrangler or overwrite a baseline", () => {
  const all = [...cases.keys()];
  assert.deepEqual(reportOptions([], all), {
    paired: true,
    save: undefined,
    formats: [],
    args: ["--filter", "wrangler/"],
  });
  const paired = reportOptions(
    ["--", "--markdown", "--junit", "--max-regression-pct", "0"],
    ["http-c1"],
  );
  assert.deepEqual(paired.formats, ["markdown", "junit"]);
  assert.deepEqual(paired.args, ["--filter", "wrangler/http-c1", "--max-regression-pct", "0"]);
  assert.equal(reportOptions(["--baseline", "package.json"], all).paired, false);
  for (const argv of [
    ["--head", "remote"],
    ["--base", "remote"],
    ["--save-baseline", "package.json"],
    ["--baseline", ""],
    ["--baseline", "no-such-baseline.json"],
    ["--markdown", "--markdown"],
    ["--save-baseline", "a", "--baseline", "b"],
    ["--save-baseline", "a", "--max-regression-pct", "10"],
    ["--max-regression-pct", "10001"],
    ["--max-regression-pct", "0.5"],
  ]) {
    assert.throws(() => reportOptions(argv, all));
  }
  assert.throws(() => reportOptions([], all.slice(0, 2)));
});

test("only complete, correctly ordered observations with matching latencies become pairs", () => {
  const report = {
    ok: true,
    error: "",
    warmup: 0,
    repeats: 2,
    schedule: "ABBA",
    base: "127.0.0.1:1",
    head: "127.0.0.1:2",
    results: [
      {
        id: "wrangler/http-c1",
        kind: "http",
        keep_alive: true,
        warmup_requests: 16,
        concurrency: 1,
        operations_per_sample: 72,
        failed_samples: 0,
        excluded_rounds: 0,
        observations: ["base", "head", "head", "base"].map((side, i) => ({
          side,
          round: Math.floor(i / 2),
          included: true,
          warmup: false,
          correct_per_second: 72 / (i + 1),
          p50_ns: 36,
          p95_ns: 69,
          p99_ns: 72,
          ttfb_p50_ns: 18,
          ttfb_p95_ns: 35,
          ttfb_p99_ns: 36,
          sample: {
            error: "",
            operations: 72,
            errors: 0,
            ns: (i + 1) * 1e9,
            connections: 0,
            reused_requests: 72,
            ttfb_ns: Array.from({ length: 72 }, (_, j) => 36 - Math.floor(j / 2)),
            latency_ns: Array.from({ length: 72 }, (_, j) => 72 - j),
          },
        })),
      },
    ],
  };
  const read = (data) => normalize(data, "http-c1", { port: 1 }, { port: 2 }, 2);
  const row = read(report);
  assert.deepEqual(
    row.pairs.map((p) => [p.base.rps, p.head.rps]),
    [
      [72, 36],
      [18, 24],
    ],
  );
  assert.equal(row.pairs[1].head.p95_ms, 69 / 1e6);
  for (const change of [
    { ok: false },
    { head: report.base },
    { repeats: 4 },
    { warmup: 1 },
    { schedule: "single" },
  ]) {
    assert.throws(() => read({ ...report, ...change }));
  }
  for (const change of [
    { keep_alive: false },
    { id: "wrangler/json-c1" },
    { warmup_requests: 0 },
    { observations: [] },
    { concurrency: 8 },
    { failed_samples: 1 },
    { excluded_rounds: 1 },
  ]) {
    assert.throws(() => read({ ...report, results: [{ ...report.results[0], ...change }] }));
  }
  for (const change of [
    { included: false },
    { warmup: true },
    { side: "base" },
    { round: 0 },
    { p50_ns: 37 },
    { p95_ns: 70 },
    { p99_ns: 71 },
    { correct_per_second: 23 },
    { ttfb_p50_ns: 37 },
    { ttfb_p95_ns: null },
    { ttfb_p99_ns: 40 },
  ]) {
    const bad = structuredClone(report);
    Object.assign(bad.results[0].observations[2], change);
    assert.throws(() => read(bad));
  }
  const missing = structuredClone(report);
  missing.results[0].observations[1].sample.ttfb_ns = [];
  for (const p of [50, 95, 99]) missing.results[0].observations[1][`ttfb_p${p}_ns`] = null;
  assert.deepEqual(read(missing), row);
  for (const change of [
    { errors: 1 },
    { error: "bad" },
    { operations: 71 },
    { ns: 0 },
    { latency_ns: [] },
    { reused_requests: 71 },
    { connections: -1 },
  ]) {
    const bad = structuredClone(report);
    Object.assign(bad.results[0].observations[2].sample, change);
    assert.throws(() => read(bad));
  }
});

// An independent Node responder checks the actual wire schedule. Its response
// oracle is the same one used for Wrangler preflight, including binary KV.
test("typed suite verifies every lane and rejects wrong bytes, MIME and status", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "deltick-client-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const suite = client(compile(root, bloodToolchain()), root);
  t.after(() => suite.stop("SIGKILL"));
  const traffic = new Map();
  let responses, fault;
  let delay = 0;
  let requests = 0;
  const server = createServer((req, res) => {
    if (req.url === "/http") {
      const reply = () => res.writeHead(200, { "Content-Type": "text/plain" }).end("hello");
      if (delay) setTimeout(reply, delay);
      else reply();
      return;
    }
    if (!traffic.has(req.socket)) traffic.set(req.socket, []);
    traffic.get(req.socket).push(req.url);
    const item = responses.find(([path]) => path === req.url);
    if (!item) return res.writeHead(404).end();
    const [, type, bytes] = item;
    // Inject faults after the sixteen warmups to exercise measured errors.
    const corrupt = ++requests > 16 ? fault : undefined;
    res.writeHead(corrupt === "status" ? 201 : 200, {
      "Content-Type": corrupt === "mime" ? `${type}; charset=utf-8` : type,
      "Content-Length": bytes.length,
    });
    res.end(corrupt === "bytes" ? responses[1][2] : bytes);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  for (const [id, spec] of cases) {
    traffic.clear();
    responses = inputs(spec);
    await suite.http(id, id, server.address());
    if (!spec.size) continue;
    const lanes = [...traffic.values()];
    assert.equal(lanes.length, spec.clients, id);
    const expected = Array.from({ length: spec.clients }, (_, lane) =>
      Array.from(
        { length: (16 + sampleCount(spec)) / spec.clients },
        (_, i) => responses[(lane + i * spec.clients) % 8][0],
      ),
    );
    assert.deepEqual(lanes.sort(), expected.sort(), id);
  }
  const id = "get-64-c8";
  responses = inputs(cases.get(id));
  for (fault of ["bytes", "mime", "status"]) {
    requests = 0;
    await assert.rejects(suite.http(fault, id, server.address()), /Deltick failed/);
    const report = JSON.parse(readFileSync(join(root, `${fault}.json`)));
    assert.equal(report.ok, false);
    assert.equal(report.results[0].failed_samples, 1);
    assert.equal(report.results[0].observations[0].included, false);
    assert(report.results[0].observations[0].sample.errors > 0);
  }
  await t.test(
    "saved runs use independent evidence; a deliberate slowdown fails the gate",
    async () => {
      const selected = ["http-c8"];
      const path = join(root, "reference.json");
      const run = (...args) =>
        suite.report(reportOptions(args, selected), selected, null, server.address(), 12);
      const data = () => JSON.parse(readFileSync(join(root, "report.json")));
      await run("--save-baseline", path);
      assert.equal(data().tool, tool);
      assert.equal(JSON.parse(readFileSync(path)).schema, "deltick.baseline.v1");
      assert.equal(data().ok, true);
      delay = 12;
      await assert.rejects(
        run("--baseline", path, "--max-regression-pct", "5", "--markdown", "--junit"),
        /Deltick failed/,
      );
      assert(data().gate_errors.length > 0);
      assert.equal(data().results[0].failed_samples, 0);
      assert.match(readFileSync(join(root, "report.md"), "utf8"), /http-c8/);
      assert.match(readFileSync(join(root, "report.xml"), "utf8"), /<failure/);
      delay = 0;
      writeFileSync(path, "{broken");
      await assert.rejects(run("--baseline", path), /Deltick exited 2/);
    },
  );
  await t.test(
    "tight upper latency and lower throughput limits reject otherwise correct samples",
    async () => {
      const path = join(root, "budgets.json");
      const selected = ["http-c8"];
      const peer = createServer((req, res) =>
        res.writeHead(200, { "Content-Type": "text/plain" }).end("hello"),
      );
      peer.listen(0, "127.0.0.1");
      await once(peer, "listening");
      try {
        for (const [max_p95_ns, min_correct_per_second] of [
          [1, 0],
          [0, 10000000],
          [1000000000, 1],
        ]) {
          writeFileSync(
            path,
            JSON.stringify([{ id: "wrangler/http-c8", max_p95_ns, min_correct_per_second }]),
          );
          const options = reportOptions(["--budgets", path], selected);
          const run = suite.report(options, selected, server.address(), peer.address(), 2);
          if (min_correct_per_second === 1) await run;
          else await assert.rejects(run, /Deltick failed/);
          const report = JSON.parse(readFileSync(join(root, "report.json")));
          assert.equal(report.gate_errors.length === 0, min_correct_per_second === 1);
          assert.equal(report.results[0].failed_samples, 0);
        }
      } finally {
        peer.closeAllConnections();
        peer.close();
      }
    },
  );
});
