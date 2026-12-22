import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("the squash message follows the same convention as release history", () => {
  for (const [input, valid] of [
    ["fix(search): retain focus", true],
    ["feat(menu)!: replace picker\n\nBREAKING CHANGE: use choice instead", true],
    ["refactor: rename option\n\nBREAKING-CHANGE: migrate to choice", true],
    ["update picker", false],
    ["other(ui): change", false],
    ["Merge branch 'main'", false],
    ["v1.0.0", false],
    ["fix: ", false],
    ["feat: " + "x".repeat(95), false],
    ["feat: " + "x".repeat(94) + " (#12)", false],
  ]) {
    const result = spawnSync("node_modules/.bin/commitlint", [], { input, encoding: "utf8" });
    assert.equal(result.status, valid ? 0 : 1, `${input}: ${result.stdout} ${result.stderr}`);
  }
});
