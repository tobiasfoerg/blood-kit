import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("builder and benchmarks reject a stale compiler override", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "compiler-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const compiler = join(dir, "blood");
  writeFileSync(compiler, '#!/bin/sh\necho "blood 0.0.1 (fixture)"\n', { mode: 0o755 });
  const env = { ...process.env, BLOOD_BIN: compiler };
  const builder = spawnSync(
    "blood",
    ["run", "worker_build", "--", "types", "--check", "--strict"],
    { cwd: "examples/kv", env, encoding: "utf8" },
  );
  assert.equal(builder.status, 1);
  assert.match(builder.stderr, /worker_build requires Blood 0\.0\.30/);
  const bench = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import { bloodToolchain } from "./bench/build.mjs"; bloodToolchain()',
    ],
    { env, encoding: "utf8" },
  );
  assert.equal(bench.status, 1);
  assert.match(bench.stderr, /Need Blood 0\.0\.30, got blood 0\.0\.1/);
});
