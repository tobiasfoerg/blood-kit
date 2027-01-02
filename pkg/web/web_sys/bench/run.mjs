import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { archiveSha256, libraryRevision, tool, toolchain } from "./pin.mjs";

const benchDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(benchDir);
const archiveUrl = `https://codeload.github.com/tobiasfoerg/deltick/tar.gz/${libraryRevision}`;
const expectedIds = [
  "native/headers/init-entries",
  "native/text-decoder/utf8",
  "native/url/idna-canonicalize",
  "native/url-search-params/append-encode",
  "native/url-search-params/parse-serialize",
];
const usage = `Usage: node bench/run.mjs [--check] [--help] [Deltick options]

  (no options)   Build in a temporary workspace and run all native cases.
  --check        Validate registrations and run one checked sample per case.
  --help         Show this message.
  -- <options>   Forward options such as --filter, --repeats, --warmup or --json
                 to the compiled suite (for example: node bench/run.mjs --json).
`;

function sourceFingerprint(root) {
  const files = ["package.blood"];
  const walk = (rel) => {
    const entries = readdirSync(join(root, rel), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) files.push(child);
    }
  };
  walk("src");
  files.sort();
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(join(root, file)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function stageLibrary(cwd) {
  const options = { maxBuffer: 32 << 20, timeout: 45000, stdio: ["ignore", "pipe", "pipe"] };
  const local = process.env.GITHUB_ACTIONS === "true" ? undefined : process.env.DELTICK_DIR;
  if (local) {
    let commit;
    try {
      commit = execFileSync(
        "git",
        [
          "--no-replace-objects",
          "-C",
          local,
          "rev-parse",
          "--verify",
          `${libraryRevision}^{commit}`,
        ],
        options,
      )
        .toString("utf8")
        .trim();
    } catch (cause) {
      throw new Error(`DELTICK_DIR does not contain pinned Deltick commit ${libraryRevision}`, {
        cause,
      });
    }
    assert.equal(
      commit,
      libraryRevision,
      `DELTICK_DIR resolved ${commit} instead of ${libraryRevision}`,
    );
    const archive = execFileSync(
      "git",
      ["--no-replace-objects", "-C", local, "archive", libraryRevision, "lib"],
      options,
    );
    execFileSync("tar", ["-xf", "-"], { input: archive, cwd });
    return "local commit";
  }
  let archive;
  try {
    archive = execFileSync(
      "curl",
      ["-q", "-fsS", "--proto", "=https", "--max-time", "40", archiveUrl],
      options,
    );
  } catch (cause) {
    throw new Error(
      `cannot download Deltick ${libraryRevision}; set DELTICK_DIR to a local checkout containing that commit`,
      { cause },
    );
  }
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
  return "codeload archive";
}

function verifyLibrary(cwd) {
  const manifest = readFileSync(join(cwd, "lib", "package.blood"), "utf8");
  const report = readFileSync(join(cwd, "lib", "src", "report.blood"), "utf8");
  const version = tool.split("/")[1];
  assert.ok(
    manifest.includes('name: "deltick"'),
    "staged Deltick manifest has the wrong package name",
  );
  assert.ok(
    manifest.includes(`version: "${version}"`),
    "staged Deltick manifest has the wrong version",
  );
  assert.ok(
    report.includes(`priv const TOOL: str = "${tool}"`),
    "staged Deltick report has the wrong tool identity",
  );
}

function stageWorkspace() {
  const workdir = mkdtempSync(join(tmpdir(), "blood-web-sys-bench-"));
  const webSys = join(workdir, "web_sys");
  const suite = join(workdir, "suite");
  mkdirSync(webSys, { recursive: true });
  mkdirSync(suite, { recursive: true });
  const stagedFrom = stageLibrary(workdir);
  verifyLibrary(workdir);
  cpSync(join(repoRoot, "package.blood"), join(webSys, "package.blood"));
  cpSync(join(repoRoot, "src"), join(webSys, "src"), { recursive: true });
  cpSync(join(benchDir, "suite", "package.blood.in"), join(suite, "package.blood"));
  cpSync(join(benchDir, "suite", "src"), join(suite, "src"), { recursive: true });
  writeFileSync(
    join(workdir, "workspace.blood"),
    `Workspace {\n    toolchain: "${toolchain}"\n    members: ["lib", "web_sys", "suite"]\n}\n`,
  );
  return { workdir, stagedFrom };
}

function bloodCompiler() {
  const blood = process.env.BLOOD_BIN || "blood";
  const result = spawnSync(blood, ["--version"], { env: process.env, encoding: "utf8" });
  if (result.error)
    throw new Error(`cannot run Blood compiler: ${result.error.message}`, { cause: result.error });
  const version = (result.stdout || "").trim();
  if (result.status !== 0 || !/^blood 0\.0\.30(?:\s|$)/.test(version)) {
    throw new Error(`Blood 0.0.30 required, found: ${version || `exit ${result.status}`}`);
  }
  return { blood, version };
}

function runBuild(workdir, compiler, cli) {
  const env = { ...process.env };
  delete env.BLOOD_DB;
  const build = spawnSync(compiler.blood, ["build", "web_sys_bench.main", "--release", "-o", cli], {
    cwd: workdir,
    env,
    encoding: "utf8",
    maxBuffer: 32 << 20,
  });
  if (build.error)
    throw new Error(`blood build failed to start: ${build.error.message}`, { cause: build.error });
  if (build.stderr) process.stderr.write(build.stderr);
  if (build.status !== 0) {
    if (build.stdout) process.stderr.write(build.stdout);
    throw new Error(`blood build failed with exit code ${build.status}`);
  }
}

function checkSuite(cli) {
  const listed = spawnSync(cli, ["check", "--json"], {
    env: process.env,
    encoding: "utf8",
    maxBuffer: 16 << 20,
  });
  if (listed.status !== 0) {
    if (listed.stderr) process.stderr.write(listed.stderr);
    throw new Error(`suite check failed with exit code ${listed.status}`);
  }
  let ids;
  try {
    ids = JSON.parse(listed.stdout);
  } catch (cause) {
    throw new Error("suite check did not return JSON IDs", { cause });
  }
  assert.deepEqual(ids, expectedIds);
  const smoke = spawnSync(
    cli,
    ["--warmup", "0", "--repeats", "1", "--timeout-ms", "30000", "--json"],
    { env: process.env, encoding: "utf8", maxBuffer: 16 << 20 },
  );
  if (smoke.stderr) process.stderr.write(smoke.stderr);
  if (smoke.status !== 0) {
    if (smoke.stdout) process.stderr.write(smoke.stdout);
    throw new Error(`suite validation sample failed with exit code ${smoke.status}`);
  }
  let report;
  try {
    report = JSON.parse(smoke.stdout);
  } catch (cause) {
    throw new Error("suite validation did not return a JSON report", { cause });
  }
  assert.equal(report.tool, tool);
  assert.equal(report.ok, true);
  assert.equal(report.error, "");
  assert.deepEqual(
    report.results.map((result) => result.id),
    expectedIds,
  );
  for (const result of report.results) {
    assert.equal(result.kind, "native");
    assert.equal(result.failed_samples, 0);
    assert.equal(result.excluded_rounds, 0);
    const included = result.observations.filter((row) => row.included && !row.warmup);
    assert.equal(included.length, 1, `${result.id}: expected one included sample`);
    for (const row of included) {
      assert.equal(row.sample.error, "");
      assert.equal(row.sample.errors, 0);
      assert.equal(row.sample.operations, result.operations_per_sample);
      assert.ok(Number.isSafeInteger(row.sample.ns) && row.sample.ns > 0);
    }
  }
  process.stdout.write(`${expectedIds.join("\n")}\nok: ${expectedIds.length} cases validated\n`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(usage);
    return 0;
  }
  const check = args[0] === "--check";
  if (check && args.length !== 1) {
    process.stderr.write(usage);
    return 2;
  }
  const forward = args[0] === "--" ? args.slice(1) : args;
  const compiler = bloodCompiler();
  const fingerprint = sourceFingerprint(repoRoot);
  let workdir;
  try {
    const staged = stageWorkspace();
    workdir = staged.workdir;
    const cli = join(workdir, "suite-cli");
    runBuild(workdir, compiler, cli);
    process.stderr.write(
      `bench: ${compiler.version}; ${tool} ${libraryRevision} (${staged.stagedFrom}); ` +
        `web_sys source sha256 ${fingerprint}\n`,
    );
    if (check) {
      checkSuite(cli);
      return 0;
    }
    const run = spawnSync(cli, forward, { cwd: workdir, env: process.env, stdio: "inherit" });
    if (run.error)
      throw new Error(`suite failed to start: ${run.error.message}`, { cause: run.error });
    if (run.signal) throw new Error(`suite terminated by ${run.signal}`);
    return run.status ?? 1;
  } finally {
    if (workdir) rmSync(workdir, { recursive: true, force: true });
  }
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`bench: ${error.message}\n`);
  process.exitCode = 1;
}
