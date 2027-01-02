import { strict as assert } from "node:assert";
import { test } from "node:test";
import { execFileSync as exec } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { affected, smoke, smokePairs } from "../bench/ci/scope.mjs";
import { summarize } from "../bench/paired.mjs";
import { cases, sampleCount } from "../bench/workload.mjs";
import { decode, report, table } from "../bench/ci/report.mjs";
import { libraryRevision } from "../bench/deltick-pin.mjs";

const json = "pkg/web_sys/src/json_response.blood";
const selected = ["json-c1", "json-c8"];
function execFileSync(file, args, options) {
  return exec(file, args, {
    ...options,
    timeout: 15000,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"],
  });
}
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "benchmark-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("git plan includes earlier changes, renames, deletions and rejects symlinks", (t) => {
  const cwd = scratch(t);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  const commit = () => {
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "test");
    return git("rev-parse", "HEAD");
  };
  mkdirSync(join(cwd, "pkg/web_sys/src"), { recursive: true });
  writeFileSync(join(cwd, json), "source");
  const base = commit();
  renameSync(join(cwd, json), join(cwd, "notes.md"));
  commit();
  writeFileSync(join(cwd, "docs.md"), "docs");
  const rename = commit();
  rmSync(join(cwd, "notes.md"));
  const deletion = commit();
  symlinkSync("docs.md", join(cwd, "link"));
  const link = commit();
  git("checkout", "-q", base);
  const workers = join(cwd, "workers");
  mkdirSync(workers);
  const output = join(cwd, "output");
  for (const head of [rename, deletion, link]) {
    writeFileSync(output, "");
    execFileSync(process.execPath, [resolve("bench/ci/measure.mjs"), "plan"], {
      cwd: workers,
      env: { ...process.env, BENCH_BASE: base, BENCH_HEAD: head, GITHUB_OUTPUT: output },
    });
    if (head === link)
      assert.equal(JSON.parse(readFileSync(join(workers, "benchmark.json"))).status, "unsupported");
    else assert.equal(readFileSync(output, "utf8"), "cases=json-c1,json-c8\npairs=8\n");
  }
});

test("cross-layout renames keep affected scope through the git plan", (t) => {
  const cwd = scratch(t);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  const commit = () => {
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "test");
    return git("rev-parse", "HEAD");
  };
  mkdirSync(join(cwd, "pkg/web_sys/src"), { recursive: true });
  writeFileSync(join(cwd, json), "source");
  const base = commit();
  const moved = "pkg/web/web_sys/src/json_response.blood";
  mkdirSync(join(cwd, "pkg/web/web_sys/src"), { recursive: true });
  renameSync(join(cwd, json), join(cwd, moved));
  const head = commit();
  git("checkout", "-q", base);
  const workers = join(cwd, "workers");
  mkdirSync(workers);
  const output = join(cwd, "output");
  execFileSync(process.execPath, [resolve("bench/ci/measure.mjs"), "plan"], {
    cwd: workers,
    env: { ...process.env, BENCH_BASE: base, BENCH_HEAD: head, GITHUB_OUTPUT: output },
  });
  assert.equal(readFileSync(output, "utf8"), "cases=json-c1,json-c8\npairs=8\n");
});

test("new package roots match existing elements, exclusions and package.lock", () => {
  const movedJson = "pkg/web/web_sys/src/json_response.blood";
  const movedKv = "pkg/worker/worker/src/kv.blood";
  assert.deepEqual(affected([movedJson]), selected);
  assert.equal(affected(["pkg/worker/worker_build/kv.blood.in"]).length, 18);
  assert.deepEqual(
    affected(["pkg/worker/worker_build/templates/kv.blood.in"]),
    affected([movedKv]),
  );
  assert.equal(affected([movedKv]).length, 18);
  assert.equal(affected([movedKv, movedJson]).length, 20);
  assert.equal(affected(["package.lock"]).length, 24);
  for (const path of [
    "pkg/worker/worker/src/worker.blood",
    "pkg/worker/worker_build/entrypoint.mjs",
    "pkg/worker/worker_build/host/adapter.mjs",
    "pkg/web/web_sys/src/body.blood",
    "pkg/web/web_sys/host/index.mjs",
    "pkg/web/router/src/pattern.blood",
  ]) {
    assert.equal(affected([movedJson, path]).length, 24);
  }
  assert.deepEqual(
    affected([
      "pkg/worker/worker/README.md",
      "pkg/worker/worker_build/README.md",
      "pkg/web/web_sys/README.md",
      "pkg/web/router/README.md",
      "pkg/web/web_sys/bench/main.blood",
      "pkg/web/web_sys/fixtures/main.blood",
      "pkg/web/web_sys/tests/scope.test.ts",
      "pkg/web/web_sys/src/stream_tests.blood",
    ]),
    [],
  );
});

test("full path union, including deleted sources and conservative fallback", () => {
  assert.deepEqual(
    affected(["docs/setup.mdx", "README.md", "pkg/web_sys/src/stream_tests.blood"]),
    [],
  );
  assert.deepEqual(
    affected([
      ".github/workflows/workers-benchmark.yml",
      ".github/workflows/benchmark.yml",
      "apps/glass-starter/main.blood",
      "package.json",
      "bench/browser-rust/run.mjs",
      "pkg/web_sys/bench/main.blood",
      "pnpm-lock.yaml",
      "workers/tests/scope.test.ts",
      "workers/bench/fixture/main.blood",
    ]),
    [],
  );
  assert.deepEqual(affected([json, "README.md"]), selected);
  assert.equal(affected(["workers/pkg/worker_build/kv.blood.in"]).length, 18);
  assert.equal(affected(["workers/pkg/worker/src/kv.blood", json]).length, 20);
  for (const path of [
    "workers/pkg/worker_build/entrypoint.mjs",
    "pkg/web_sys/src/body.blood",
    "pkg/web_sys/host/index.mjs",
    "pkg/router/src/pattern.blood",
    "workers/pkg/worker/new\nsource",
    "workspace.blood",
  ]) {
    assert.equal(affected([json, path]).length, 24);
  }
});

const repo = { id: 1, full_name: "owner/repo" };
const pull = {
  number: 7,
  state: "open",
  changed_files: 101,
  base: { repo, ref: "main", sha: "a".repeat(40) },
  head: { repo, ref: "topic", sha: "b".repeat(40) },
};
const run = {
  id: 42,
  run_number: 3,
  run_attempt: 1,
  path: ".github/workflows/workers-benchmark.yml",
  repository: repo,
  event: "pull_request",
  status: "completed",
  conclusion: "success",
  head_repository: repo,
  head_branch: "topic",
  head_sha: pull.head.sha,
  pull_requests: [pull],
};
const identity = { base: pull.base.sha, head: pull.head.sha, pr: 7, run: 42, attempt: 1 };
const metrics = (rps, correct = 72) => ({ rps, correct, errors: 0, p50_ms: 1, p95_ms: 2 });
const data = {
  ...identity,
  status: "ok",
  engine: "deltick",
  libraryRevision,
  aligned: false,
  rows: selected.map((id, i) => ({
    id,
    pairs: Array.from({ length: 8 }, () => ({
      base: metrics(100, i ? 128 : 72),
      head: metrics(101, i ? 128 : 72),
    })),
  })),
};

test("smoke keeps each affected route and both JSON cases, without widening scope", () => {
  const kv = "workers/pkg/worker/src/kv.blood";
  assert.deepEqual(smoke(affected(["README.md"])), []);
  assert.deepEqual(smoke(affected([json])), selected);
  assert.deepEqual(smoke(affected([kv])), ["get-64-c1", "use-131072-c8", "chain-2097152-c8"]);
  assert.deepEqual(smoke(affected([json, kv])), [
    "json-c1",
    "get-64-c1",
    "json-c8",
    "use-131072-c8",
    "chain-2097152-c8",
  ]);
  assert.equal(affected(["workspace.blood"]).length, 24);
  assert.equal(smokePairs, 8);
  assert.deepEqual(smoke(affected(["workspace.blood"])), [
    "http-c1",
    "json-c1",
    "get-64-c1",
    "json-c8",
    "stream-c8",
    "use-131072-c8",
    "chain-2097152-c8",
  ]);
});

test("summarize the median of paired changes", () => {
  const row = {
    id: selected[0],
    pairs: [
      { base: metrics(100), head: metrics(50) },
      { base: metrics(200), head: metrics(400) },
    ],
  };
  assert.deepEqual(summarize(row, selected[0], 2), {
    base: 150,
    head: 225,
    estimate: 0.25,
    lo: -0.5,
    hi: 1,
    n: 2,
  });
});

test("collect accepts only the planned, complete comparison and verifies the summary", (t) => {
  const cwd = scratch(t);
  const dir = join(cwd, "bench/out/pr-test");
  mkdirSync(dir, { recursive: true });
  const { head, run, attempt, pr } = identity;
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "base",
      "--allow-empty",
    ],
    { cwd },
  );
  const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
  const pins = { aligned: false };
  const versions = (engine, revision) =>
    writeFileSync(
      join(dir, "versions.json"),
      JSON.stringify({
        baseCommit: base,
        head,
        engine,
        libraryRevision: revision,
        mode: "pr",
        pairs: smokePairs,
        selected,
        blood: { pins },
        base: { pins },
      }),
    );
  const collect = (rows) => {
    writeFileSync(join(dir, "summary.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n"));
    execFileSync(process.execPath, [resolve("bench/ci/measure.mjs"), "collect"], {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        BENCH_BASE: base,
        BENCH_HEAD: head,
        BENCH_CASES: selected.join(","),
        GITHUB_RUN_ID: run,
        GITHUB_RUN_ATTEMPT: attempt,
        PR: pr,
      },
    });
  };
  const rows = data.rows.map((row) => ({
    ...row,
    base: "base",
    head: "blood",
    summary: summarize(row, row.id, smokePairs),
  }));
  versions("deltick", libraryRevision);
  collect(rows);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, "benchmark.json"))), { ...data, base });
  const reject = (input) =>
    assert.throws(() => collect(input), { status: 1, signal: null, stderr: /ERR_ASSERTION/ });
  reject(rows.slice(1));
  reject(rows.slice(0, 1));
  reject([{ ...rows[0], summary: {} }, rows[1]]);
  versions("node", libraryRevision);
  reject(rows);
  versions("deltick", "0".repeat(40));
  reject(rows);
});
const bot = {
  id: 23,
  user: { id: 41898282, login: "github-actions[bot]" },
  body: "<!-- workers-blood:pr-benchmarks -->",
};

async function simulate({
  changes,
  live = pull,
  final = live,
  comments = [bot],
  docs,
  filename = "README.md",
  previousFilename = docs ? undefined : json,
  artifact = data,
} = {}) {
  const writes = [];
  let reads = 0;
  await report(
    { repository: repo, workflow_run: run },
    async (path, method, payload) => {
      if (method) return writes.push({ path, method, body: payload?.body });
      switch (path) {
        case "actions/runs/42":
          return { ...run, ...changes };
        case "pulls/7":
          return reads++ ? final : live;
        case "issues/7/comments?per_page=100&page=1":
          return Array(100).fill({ ...bot, user: { id: 2 } });
        case "issues/7/comments?per_page=100&page=2":
          return comments;
        case "pulls/7/files?per_page=100&page=1":
          return Array(100).fill({ filename: "docs/a.md" });
        case "pulls/7/files?per_page=100&page=2":
          return [{ filename, previous_filename: previousFilename }];
        default:
          assert.fail(path);
      }
    },
    async () => artifact,
  );
  return writes;
}

test("pagination, rename source, create/update, remove duplicate bot comments", async () => {
  const [created] = await simulate({ comments: [] });
  assert.equal(created.method, "POST");
  assert(created.body.startsWith(`${bot.body}\n<!-- run: ${run.run_number}.1 -->\n`));
  const [visible, details] = created.body.split("<details>");
  assert.match(visible, /JSON \| 1 \| 100\.0 \| 101\.0 \| \+1\.00%/);
  assert.match(visible, /JSON \| 8 \|/);
  assert.match(visible, /Advisory only.*PR-supplied.*local Wrangler/);
  assert.doesNotMatch(visible, /json-c|[a-f0-9]{40}|Engine:|Observed range|Pairs/);
  assert.match(details, /json-c1 \| \+1\.00% … \+1\.00%/);
  assert.match(details, /8 pairs of runs/);
  assert(details.includes(libraryRevision));
  assert(details.endsWith("</details>"));
  assert.match(created.body, /Observed range/);
  assert.doesNotMatch(created.body, /Higher|Lower|Signal/);
  assert.match(created.body, /runs\/42\/attempts\/1/);
  assert(created.body.includes(`Main \`${identity.base}\` → PR \`${identity.head}\``));
  assert(created.body.includes("https://github.com/owner/repo/actions/runs/42/attempts/1"));
  const [updated, removed] = await simulate({ comments: [bot, { ...bot, id: 24 }] });
  assert.equal(updated.path, "issues/comments/23");
  assert.equal(updated.method, "PATCH");
  assert.equal(removed.method, "DELETE");
  assert.deepEqual(await simulate({ comments: [{ ...bot, body: created.body }] }), []);
});

test("describe only cases with observations strictly on both sides of zero", () => {
  const render = (...rates) => {
    const rows = rates.map((values, i) => ({
      ...data.rows[i],
      pairs: data.rows[i].pairs.map(({ base }, j) => ({
        base,
        head: { ...base, rps: values[j % values.length] },
      })),
    }));
    return table({ ...data, rows }, identity, selected.slice(0, rows.length));
  };
  assert.match(render([99, 101]), /^In this case,/);
  assert.match(render([99, 101], [101, 100]), /^In 1 of 2 cases,/);
  assert.match(render([99, 101], [101, 99]), /^In both cases,/);
  for (const rates of [[100], [100, 99], [101], [99]]) {
    assert.doesNotMatch(render(rates), /fewer in others/);
  }
  assert.match(render([99]), /100\.0 \| 99\.0 \| -1\.00%/);
  assert.match(render([100]), /100\.0 \| 100\.0 \| 0\.00%/);
});

test("label all smoke fixtures from trusted cases and retain every raw ID", () => {
  const ids = smoke(affected(["workspace.blood"]));
  const rows = ids.map((id) => {
    const correct = sampleCount(cases.get(id));
    return {
      id,
      label: "@everyone",
      pairs: Array.from({ length: smokePairs }, (_, i) => ({
        base: metrics(100, correct),
        head: metrics(i % 2 ? 99 : 101, correct),
      })),
    };
  });
  const body = table({ ...data, rows }, identity, ids);
  assert.doesNotMatch(body, /@everyone/);
  const [visible, details] = body.split("<details>");
  assert.match(visible, /^In all 7 cases,/);
  assert.deepEqual(
    visible
      .split("\n")
      .filter((line) => line.includes(" | 100.0 | "))
      .map((line) => line.split(" | ").slice(0, 2)),
    [
      ["Plain text", "1"],
      ["JSON", "1"],
      ["KV read · 64 B", "1"],
      ["JSON", "8"],
      ["Stream · 128 KiB", "8"],
      ["KV read + edit · 128 KiB", "8"],
      ["Linked KV reads · 2 MiB", "8"],
    ],
  );
  for (const id of ids) assert(details.includes(`${id} | -1.00% … +1.00%`));
});

test("new layout paths and cross-layout GitHub rename sources affect report scope", async () => {
  const moved = "pkg/web/web_sys/src/json_response.blood";
  const [direct] = await simulate({ docs: true, filename: moved, comments: [] });
  assert.match(direct.body, /Smoke scope: 2 of 2 affected cases/);
  assert.match(direct.body, /json-c1/);
  const [renamed] = await simulate({ filename: moved, previousFilename: json, comments: [] });
  assert.match(renamed.body, /Smoke scope: 2 of 2 affected cases/);
  assert.match(renamed.body, /json-c1/);
});

test("never report bootstrap runs without a trusted base driver", async () => {
  const base = { ...pull.base, sha: "e771ef73be1bd21f41006431857fc04dca7814f5" };
  const event = { ...run, pull_requests: [{ ...pull, base }] };
  await report(
    { repository: repo, workflow_run: event },
    async (path) => {
      assert.equal(path, "actions/runs/42");
      return event;
    },
    assert.fail,
  );
});

test("ignore forks, ambiguous associations, older runs and races", async () => {
  const fork = { ...pull, head: { ...pull.head, repo: { id: 2 } } };
  for (const options of [
    { changes: { path: "other" } },
    { changes: { path: ".github/workflows/benchmark.yml" } },
    { changes: { head_repository: { id: 2 } } },
    { changes: { pull_requests: [] } },
    { changes: { run_attempt: 2 } },
    { live: fork },
    { final: { ...pull, head: { ...pull.head, sha: "c".repeat(40) } } },
    { comments: [{ ...bot, body: bot.body + "\n<!-- run: 4.1 -->" }] },
  ])
    assert.deepEqual(await simulate(options), []);
});

test("replace stale successes; stay silent on unrelated new PRs", async () => {
  assert.deepEqual(await simulate({ docs: true, comments: [] }), []);
  for (const [options, expected] of [
    [{ docs: true }, /Skipped/],
    [{ changes: { conclusion: "failure" } }, /failed/],
    [{ live: { ...pull, changed_files: 3001 } }, /incomplete/],
    [{ live: { ...pull, base: { ...pull.base, sha: "d".repeat(40) } } }, /advanced/],
    [{ artifact: { ...data, status: "unsupported" } }, /Unsupported/],
    [{ artifact: { ...data, run: 43 } }, /Unavailable/],
    [{ artifact: { ...data, engine: undefined } }, /Unavailable/],
    [{ artifact: { ...data, engine: "node" } }, /Unavailable/],
    [{ artifact: { ...data, libraryRevision: undefined } }, /Unavailable/],
    [{ artifact: { ...data, libraryRevision: "0".repeat(40) } }, /Unavailable/],
    [{ artifact: { ...data, rows: [...data.rows, ...data.rows] } }, /Unavailable/],
  ]) {
    const [write] = await simulate(options);
    assert.equal(write.method, "PATCH");
    assert.match(write.body, expected);
    assert.doesNotMatch(write.body, /json-c1|Clients \||pairs of runs|fewer in others/);
    assert.match(write.body, /<summary>Run details<\/summary>/);
    assert(write.body.includes(identity.base));
  }
});

test("explain pin alignment only when needed, without naming a compiler version", () => {
  const note = "Blood pins were aligned so both disposable builds used the same compiler.";
  const unchanged = table(data, identity, selected);
  const aligned = table({ ...data, aligned: true }, identity, selected);
  assert.doesNotMatch(unchanged, /Blood pins/);
  assert(aligned.includes(note));
  assert.equal(aligned.replace(`${note}\n`, ""), unchanged);
});

test("reject missing pairs, unexpected cases and invalid measurements", () => {
  const pairs = data.rows[0].pairs;
  for (const change of [
    { id: "@everyone" },
    { pairs: pairs.slice(1) },
    { pairs: [...pairs, pairs[0]] },
  ]) {
    assert.throws(() =>
      table({ ...data, rows: [{ ...data.rows[0], ...change }, data.rows[1]] }, identity, selected),
    );
  }
  for (const change of [
    { rps: "0" },
    { rps: Infinity },
    { rps: 0 },
    { correct: 1 },
    { errors: 1 },
    { p95_ms: 0 },
  ]) {
    for (const side of ["base", "head"]) {
      const bad = structuredClone(data);
      Object.assign(bad.rows[0].pairs[7][side], change);
      assert.throws(() => table(bad, identity, selected));
    }
  }
});

test("cap compressed and expanded bytes", (t) => {
  assert.throws(() => decode(Buffer.alloc(65537)));
  const cwd = scratch(t);
  const zip = (input) => {
    writeFileSync(join(cwd, "benchmark.json"), JSON.stringify(input));
    return execFileSync("zip", ["-q", "-", "benchmark.json"], { cwd });
  };
  assert.deepEqual(decode(zip(data)), data);
  assert.throws(() => decode(zip("a".repeat(65537))));
});
