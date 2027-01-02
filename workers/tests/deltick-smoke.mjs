// Read-only correctness job on the merge ref. Never publish this self-comparison.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { normalize } from "../bench/deltick.mjs";
import { libraryRevision, tool } from "../bench/deltick-pin.mjs";
import { affected, smoke, smokePairs } from "../bench/ci/scope.mjs";
import { decode, report } from "../bench/ci/report.mjs";

assert(!existsSync("benchmark.json"), "Run in a fresh checkout; benchmark.json already exists");
const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const selected = smoke(affected(["workspace.blood"]));
assert.equal(selected.length, 7);
const env = {
  ...process.env,
  GITHUB_ACTIONS: "true",
  GITHUB_RUN_ID: "42",
  GITHUB_RUN_ATTEMPT: "1",
  PR: "1",
  BENCH_BASE: sha,
  BENCH_HEAD: sha,
  BENCH_CASES: selected.join(","),
  BENCH_PAIRS: String(smokePairs),
  BENCH_CASE_TIMEOUT_MS: "90000",
  BENCH_PORT: "19700",
  // Actions must ignore local source overrides.
  DELTICK_DIR: "/no-local-deltick",
};
const run = (file, args) => execFileSync(file, args, { env, stdio: "inherit" });
// Exercise the public root script, including its delegation to the Workers package.
run("pnpm", ["--dir", "..", "run", "bench:pr"]);
run(process.execPath, ["bench/ci/measure.mjs", "collect"]);
const artifact = decode(execFileSync("zip", ["-q", "-", "benchmark.json"]));
assert.equal(artifact.status, "ok");
assert.equal(artifact.engine, "deltick");
assert.equal(artifact.libraryRevision, libraryRevision);
const [dir] = readdirSync("bench/out").filter((name) => name.startsWith("pr-"));
let responses = 0;
for (const [i, id] of selected.entries()) {
  const raw = JSON.parse(readFileSync(`bench/out/${dir}/base-${id}.json`));
  assert.equal(raw.tool, tool);
  const row = normalize(raw, id, { port: 19702 }, { port: 19700 }, smokePairs);
  assert.deepEqual(artifact.rows[i], row);
  for (const { base, head } of row.pairs) responses += base.correct + head.correct;
}
assert.equal(responses, 10368);
const rss = readFileSync(`bench/out/${dir}/rss-kib.jsonl`, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
assert.deepEqual(
  rss.map((r) => r.name),
  ["blood", "base"],
);
for (const probe of rss) {
  if (probe.unavailable) continue;
  const raw = JSON.parse(readFileSync(`bench/out/${dir}/rss-${probe.name}.json`));
  assert.equal(raw.tool, tool);
  normalize(raw, "get-2097152-c8", { port: probe.name === "blood" ? 19700 : 19702 }, null, 1);
}

// Use a mock GitHub boundary. The privileged reporter only runs on main.
const repository = { id: 1, full_name: "test/repo" };
const pull = {
  number: 1,
  state: "open",
  changed_files: 1,
  base: { repo: repository, ref: "main", sha },
  head: { repo: repository, ref: "test", sha },
};
const event = {
  id: 42,
  run_number: 1,
  run_attempt: 1,
  path: ".github/workflows/workers-benchmark.yml",
  status: "completed",
  conclusion: "success",
  event: "pull_request",
  repository,
  head_repository: repository,
  head_sha: sha,
  head_branch: "test",
  pull_requests: [pull],
};
const comments = [];
await report(
  { repository, workflow_run: event },
  async (path, method, payload) => {
    if (method === "POST") return comments.push(payload.body);
    if (path === "actions/runs/42") return event;
    if (path === "pulls/1") return pull;
    if (path === "issues/1/comments?per_page=100&page=1") return [];
    if (path === "pulls/1/files?per_page=100&page=1") return [{ filename: "workspace.blood" }];
    assert.fail(path);
  },
  async () => artifact,
);
assert.equal(comments.length, 1);
assert(comments[0].includes(libraryRevision));
for (const id of selected) assert(comments[0].includes(`${id} | `));
console.log(
  `Verified ${tool} ${libraryRevision}: ${selected.length * smokePairs} pairs, ${responses} correct responses, artifact and mock comment`,
);
