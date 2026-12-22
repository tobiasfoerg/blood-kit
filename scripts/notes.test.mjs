import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = resolve(fileURLToPath(new URL(".", import.meta.url)), "notes.mjs");

function repo(t, commits, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "notes-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (args, opts = {}) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", ...opts });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  run(["init", "-q"]);
  run(["config", "user.name", "Test User"]);
  run(["config", "user.email", "test@example.invalid"]);
  run(["remote", "add", "origin", "https://github.com/example/notes-fixture.git"]);
  for (const [index, commit] of commits.entries()) {
    writeFileSync(join(dir, "history.txt"), `${index}\n`);
    run(["add", "history.txt"]);
    run(["commit", "-qm", commit.subject, ...(commit.body ? ["-m", commit.body] : [])]);
  }
  for (const tag of options.tags ?? []) run(["tag", tag.name, tag.ref ?? "HEAD"]);
  return { dir, run };
}

function cli(dir, ...args) {
  return spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8" });
}

test("first release includes all legacy history and safely groups conventional changes", (t) => {
  const r = repo(t, [
    {
      subject: "feat(menu)!: add chooser",
      body: "BREAKING CHANGE: old\ninterface removed\n\nReviewed-by: someone",
    },
    { subject: "ci: add checks" },
    { subject: "Update helper <img src=x onerror=alert(1)> [x](javascript:bad)" },
  ]);
  const result = cli(r.dir, "v0.1.0");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /### Breaking Changes/);
  assert.match(result.stdout, /### Features/);
  assert.match(result.stdout, /### CI/);
  assert.match(result.stdout, /### Other Changes/);
  assert.match(result.stdout, /interface removed/);
  assert.doesNotMatch(result.stdout, /<img|\]\(javascript:|onerror=alert\(1\)/);
  assert.match(
    result.stdout,
    /https:\/\/github\.com\/example\/notes-fixture\/commit\/[a-f0-9]{40}/,
  );
  assert.doesNotMatch(result.stdout, /compare\//);
});

test("subsequent release chooses the newest reachable stable tag and check/write are idempotent", (t) => {
  const r = repo(
    t,
    [{ subject: "feat: base" }, { subject: "fix: released" }, { subject: "perf(core): speed up" }],
    {
      tags: [
        { name: "v0.1.0", ref: "HEAD~1" },
        { name: "v0.0.9", ref: "HEAD~2" },
      ],
    },
  );
  const result = cli(r.dir, "v0.2.0");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /compare\/v0\.1\.0\.\.\.v0\.2\.0/);
  assert.match(result.stdout, /### Performance/);
  assert.doesNotMatch(result.stdout, /released/);
  assert.equal(cli(r.dir, "v0.2.0", "--write").status, 0);
  const first = readFileSync(join(r.dir, "CHANGELOG.md"), "utf8");
  assert.equal(cli(r.dir, "v0.2.0", "--write").status, 0);
  assert.equal(readFileSync(join(r.dir, "CHANGELOG.md"), "utf8"), first);
  assert.equal(cli(r.dir, "v0.2.0", "--check").status, 0);
  writeFileSync(join(r.dir, "CHANGELOG.md"), first.replace("speed up", "wrong"));
  assert.notEqual(cli(r.dir, "v0.2.0", "--check").status, 0);
});

test("invalid versions, existing tags, downgrades, empty ranges, and dirty trees fail closed", (t) => {
  const r = repo(t, [{ subject: "feat: initial" }, { subject: "fix: follow-up" }], {
    tags: [{ name: "v1.0.0", ref: "HEAD~1" }],
  });
  for (const bad of ["1.1.0", "v1.0", "v1.0.0-rc.1", "v01.2.3"]) {
    assert.notEqual(cli(r.dir, bad).status, 0, bad);
  }
  assert.notEqual(cli(r.dir, "v1.0.0").status, 0);
  assert.notEqual(cli(r.dir, "v0.9.9").status, 0);
  assert.notEqual(cli(r.dir, "v1.1.0", "--unknown").status, 0);
  writeFileSync(join(r.dir, "dirty"), "x");
  assert.notEqual(cli(r.dir, "v1.1.0").status, 0);
});

test("no commits after the latest release and shallow repositories are rejected", (t) => {
  const r = repo(t, [{ subject: "feat: released" }], { tags: [{ name: "v1.0.0" }] });
  assert.notEqual(cli(r.dir, "v1.1.0").status, 0);
  const shallow = join(r.dir, ".git", "shallow");
  writeFileSync(shallow, "deadbeef\n");
  assert.notEqual(cli(r.dir, "v1.1.0").status, 0);
});

test("write preserves earlier changelog versions", (t) => {
  const r = repo(t, [{ subject: "feat: add thing" }]);
  writeFileSync(join(r.dir, "CHANGELOG.md"), "## v0.0.1\n\n- old release\n");
  assert.equal(cli(r.dir, "v0.1.0", "--write").status, 0);
  const content = readFileSync(join(r.dir, "CHANGELOG.md"), "utf8");
  assert.match(content, /^## \[v0\.1\.0\]/m);
  assert.match(content, /^## v0\.0\.1/m);
  assert.match(content, /old release/);
});

test("release-prep commit leaves --check and draft notes identical at the release SHA", (t) => {
  const r = repo(t, [
    {
      subject: "feat(api)!: introduce the new flow",
      body: "BREAKING-CHANGE: callers must migrate",
    },
  ]);
  const before = cli(r.dir, "v0.1.0");
  assert.equal(before.status, 0, before.stderr);
  writeFileSync(
    join(r.dir, "CHANGELOG.md"),
    "# Changelog\n\n## Unreleased\n\nNo published versions yet.\n",
  );
  assert.equal(cli(r.dir, "v0.1.0", "--write").status, 0);
  const sectionBefore = readFileSync(join(r.dir, "CHANGELOG.md"), "utf8");
  r.run(["add", "CHANGELOG.md"]);
  writeFileSync(join(r.dir, "release-marker"), "release\n");
  r.run(["add", "release-marker"]);
  r.run(["commit", "-qm", "chore(release): prepare v0.1.0 (#12)"]);

  const after = cli(r.dir, "v0.1.0");
  assert.equal(after.status, 0, after.stderr);
  assert.equal(after.stdout, before.stdout);
  assert.equal(readFileSync(join(r.dir, "CHANGELOG.md"), "utf8"), sectionBefore);
  assert.equal(cli(r.dir, "v0.1.0", "--check").status, 0);
  assert.match(
    after.stdout,
    /^## \[v0\.1\.0\]\(https:\/\/github\.com\/example\/notes-fixture\/commits\/main\)/,
  );
  assert.doesNotMatch(after.stdout, /release\): prepare/);
});
