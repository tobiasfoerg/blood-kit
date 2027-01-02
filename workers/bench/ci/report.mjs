import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { affected, smoke, smokePairs } from "./scope.mjs";
import { summarize } from "../paired.mjs";
import { cases } from "../workload.mjs";
import { libraryRevision, tool } from "../deltick-pin.mjs";

const marker = "<!-- workers-blood:pr-benchmarks -->";
const limit = 64 * 1024;
const percent = (n) => `${n > 0 ? "+" : ""}${(n * 100).toFixed(2)}%`;

const labels = {
  http: "Plain text",
  json: "JSON",
  stream: "Stream · 128 KiB",
  get: "KV read",
  use: "KV read + edit",
  chain: "Linked KV reads",
};

function summary(rows) {
  const mixed = rows.filter(({ lo, hi }) => lo < 0 && hi > 0).length;
  const count = rows.length;
  if (!mixed) return `Compared main and this PR across ${count} ${count === 1 ? "case" : "cases"}.`;
  let scope = `${mixed} of ${count} cases`;
  if (mixed === count) scope = count === 2 ? "both cases" : `all ${count} cases`;
  if (count === 1) scope = "this case";
  return `In ${scope}, the PR served more responses per second than main in some runs and fewer in others.`;
}

function caseLabel({ route, size }) {
  const label = labels[route];
  if (!size) return label;
  if (size >= 1048576) return `${label} · ${size / 1048576} MiB`;
  if (size >= 1024) return `${label} · ${size / 1024} KiB`;
  return `${label} · ${size} B`;
}

function details(provenance, text) {
  return [
    "<details>",
    text ? "<summary>Ranges, method and run details</summary>" : "<summary>Run details</summary>",
    ...(text ? ["", text] : []),
    "",
    provenance,
    "",
    "</details>",
  ].join("\n");
}

export function table(data, identity, selected, provenance = "") {
  for (const [key, value] of Object.entries(identity)) assert.equal(data[key], value);
  if (data.status === "unsupported")
    return `Unsupported source tree (symlink or submodule).\n\n${details(provenance)}`;
  assert.equal(data.status, "ok");
  assert.equal(data.engine, "deltick");
  assert.equal(data.libraryRevision, libraryRevision);
  assert.equal(typeof data.aligned, "boolean");
  assert(Array.isArray(data.rows) && data.rows.length === selected.length);
  const rows = selected.map((id, i) => summarize(data.rows[i], id, smokePairs));
  const lines = [
    summary(rows),
    "",
    "Median correct responses/s · Change compares paired runs.",
    "",
    "Case | Clients | Main | PR | Change",
    "---|---:|---:|---:|---:",
  ];
  const ranges = ["Case ID | Observed range", "---|---:"];
  for (const [i, id] of selected.entries()) {
    const fixture = cases.get(id);
    const r = rows[i];
    lines.push(
      [
        caseLabel(fixture),
        fixture.clients,
        r.base.toFixed(1),
        r.head.toFixed(1),
        percent(r.estimate),
      ].join(" | "),
    );
    ranges.push(`${id} | ${percent(r.lo)} … ${percent(r.hi)}`);
  }
  const method = [
    ...ranges,
    "",
    `Each case uses ${smokePairs} pairs of runs, alternating which revision goes first. Clients run concurrently.`,
    "Change is the median of the per-pair changes (PR ÷ main − 1). It can differ from comparing the two medians above.",
    "The range shows the smallest and largest observed changes. This small sample gives no confidence interval or verdict.",
    "",
    `Engine: \`${tool}\` at \`${libraryRevision}\`.`,
    ...(data.aligned
      ? ["Blood pins were aligned so both disposable builds used the same compiler."]
      : []),
  ].join("\n");
  lines.push(
    "",
    "Advisory only. PR-supplied results from local Wrangler on shared CI.",
    "",
    details(provenance, method),
  );
  return lines.join("\n");
}

async function* pages(api, path) {
  for (let page = 1; ; page++) {
    const items = await api(`${path}?per_page=100&page=${page}`);
    yield* items;
    if (items.length < 100) return;
  }
}

export async function report({ repository, workflow_run: event }, api, download) {
  const repo = repository.id;
  const run = await api(`actions/runs/${event.id}`);
  const [link] = run.pull_requests;
  if (
    run.id !== event.id ||
    run.run_attempt !== event.run_attempt ||
    run.status !== "completed" ||
    run.path !== ".github/workflows/workers-benchmark.yml" ||
    run.event !== "pull_request" ||
    link?.base?.sha === "e771ef73be1bd21f41006431857fc04dca7814f5" ||
    run.repository.id !== repo ||
    run.head_repository?.id !== repo ||
    run.head_sha !== event.head_sha ||
    run.pull_requests.length !== 1 ||
    link.number !== event.pull_requests[0]?.number ||
    link.base.repo.id !== repo ||
    link.head.repo.id !== repo ||
    link.base.ref !== "main" ||
    link.head.sha !== run.head_sha ||
    link.base.sha !== event.pull_requests[0].base.sha
  )
    return;

  const {
    number: pr,
    head: { sha: head },
    base: { sha: base },
  } = link;
  const current = (p) =>
    p.state === "open" &&
    p.number === pr &&
    p.base.repo.id === repo &&
    p.base.ref === "main" &&
    p.head.repo?.id === repo &&
    p.head.ref === run.head_branch &&
    p.head.sha === head;
  const pull = await api(`pulls/${pr}`);
  if (!current(pull)) return;
  const comments = [];
  for await (const c of pages(api, `issues/${pr}/comments`)) {
    if (
      c.user?.id === 41898282 &&
      c.user.login === "github-actions[bot]" &&
      c.body?.startsWith(marker)
    )
      comments.push(c);
  }
  const identity = { base, head, pr, run: run.id, attempt: run.run_attempt };
  const previous = comments[0]?.body.match(/<!-- run: (\d+)\.(\d+) -->/);
  if (
    previous &&
    (Number(previous[1]) > run.run_number ||
      (Number(previous[1]) === run.run_number && Number(previous[2]) > run.run_attempt))
  )
    return;
  const files = [];
  for await (const file of pages(api, `pulls/${pr}/files`)) files.push(file);
  const complete = files.length === pull.changed_files;
  const scope = affected(files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)));
  const selected = smoke(scope);
  const provenance = [
    `Smoke scope: ${complete ? `${selected.length} of ${scope.length} affected cases` : "unknown"}.`,
    ...(pull.base.sha !== base ? [`Current main: \`${pull.base.sha}\`.`] : []),
    `Main \`${base}\` → PR \`${head}\` · [Run](https://github.com/${repository.full_name}/actions/runs/${run.id}/attempts/${run.run_attempt})`,
  ].join("\n");
  let result, comparison;
  if (pull.base.sha !== base) result = "Main advanced since this run. No current comparison.";
  else if (!complete) result = "Unsupported: incomplete GitHub file list.";
  else if (!selected.length) {
    if (!comments.length) return;
    result = "Skipped: no affected benchmarks remain.";
  } else if (run.conclusion !== "success")
    result = "Benchmark failed or cancelled. No measurements.";
  else {
    try {
      comparison = table(await download(identity), identity, selected, provenance);
    } catch {
      result = "Unavailable: missing, invalid or mismatched benchmark data.";
    }
  }
  const body = [
    marker,
    `<!-- run: ${run.run_number}.${run.run_attempt} -->`,
    "### Worker benchmarks",
    "",
    comparison ?? `${result}\n\n${details(provenance)}`,
  ].join("\n");
  const live = await api(`pulls/${pr}`);
  if (!current(live) || live.base.sha !== pull.base.sha) return;
  const [first, ...duplicates] = comments;
  if (!first) await api(`issues/${pr}/comments`, "POST", { body });
  else if (first.body !== body) await api(`issues/comments/${first.id}`, "PATCH", { body });
  for (const c of duplicates) await api(`issues/comments/${c.id}`, "DELETE");
}

// Never extract artifact paths, load PR modules or pass the token to unzip.
export function decode(bytes) {
  assert(bytes.length <= limit);
  const dir = mkdtempSync(join(tmpdir(), "report-"));
  try {
    const path = join(dir, "data.zip");
    writeFileSync(path, bytes);
    return JSON.parse(
      execFileSync("/usr/bin/unzip", ["-p", path, "benchmark.json"], {
        env: {},
        maxBuffer: limit,
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GH_TOKEN } = process.env;
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH));
  assert.equal(event.repository.full_name, GITHUB_REPOSITORY);
  const root = `https://api.github.com/repos/${GITHUB_REPOSITORY}/`;
  const headers = { Authorization: `Bearer ${GH_TOKEN}`, "Content-Type": "application/json" };
  async function api(path, method = "GET", data) {
    const res = await fetch(root + path, {
      method,
      headers,
      body: JSON.stringify(data),
      redirect: "error",
    });
    if (!res.ok) throw new Error(`GitHub API: ${res.status}`);
    if (method === "GET") return res.json();
  }
  await report(event, api, async ({ run, attempt }) => {
    const { artifacts } = await api(`actions/runs/${run}/artifacts?name=benchmark-${attempt}`);
    assert.equal(artifacts.length, 1);
    const [item] = artifacts;
    assert(item.name === `benchmark-${attempt}` && item.size_in_bytes <= limit && !item.expired);
    const res = await fetch(root + `actions/artifacts/${item.id}/zip`, { headers });
    assert(res.ok);
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      assert(size <= limit);
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    assert.equal(item.digest, `sha256:${createHash("sha256").update(bytes).digest("hex")}`);
    return decode(bytes);
  });
}
