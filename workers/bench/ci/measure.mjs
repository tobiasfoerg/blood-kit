import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { affected, smoke, smokePairs } from "./scope.mjs";
import { summarize } from "../paired.mjs";
import { libraryRevision } from "../deltick-pin.mjs";

const {
  BENCH_BASE: base,
  BENCH_HEAD: head,
  GITHUB_OUTPUT,
  GITHUB_RUN_ID,
  GITHUB_RUN_ATTEMPT,
  PR,
} = process.env;
const identity = {
  base,
  head,
  run: Number(GITHUB_RUN_ID),
  attempt: Number(GITHUB_RUN_ATTEMPT),
  pr: Number(PR),
};
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 << 20 });
assert.equal(git("rev-parse", "HEAD").trim(), base);
const save = (data) => writeFileSync("benchmark.json", JSON.stringify({ ...identity, ...data }));

if (process.argv[2] === "plan") {
  const paths = git("diff", "--no-renames", "--name-only", "-z", `${base}...${head}`)
    .split("\0")
    .filter(Boolean);
  const scope = affected(paths);
  const selected = smoke(scope);
  console.log(
    `PR smoke: ${selected.length}/${scope.length} affected cases, ${smokePairs} pairs each: ${selected.join(", ")}`,
  );
  if (!selected.length) save({ status: "skipped" });
  else if (
    git("ls-tree", "--full-tree", "-r", "-z", head)
      .split("\0")
      .some((entry) => /^(120000|160000) /.test(entry))
  ) {
    save({ status: "unsupported" });
  } else {
    appendFileSync(GITHUB_OUTPUT, `cases=${selected.join(",")}\npairs=${smokePairs}\n`);
  }
} else {
  const dirs = readdirSync("bench/out").filter((name) => name.startsWith("pr-"));
  assert.equal(dirs.length, 1);
  const read = (file) => readFileSync(`bench/out/${dirs[0]}/${file}`, "utf8").trim();
  const versions = JSON.parse(read("versions.json"));
  assert.equal(versions.baseCommit, base);
  assert.equal(versions.head, head);
  assert.equal(versions.mode, "pr");
  assert.equal(versions.engine, "deltick");
  assert.equal(versions.libraryRevision, libraryRevision);
  assert.equal(versions.pairs, smokePairs);
  assert.deepEqual(versions.selected, process.env.BENCH_CASES.split(","));
  const rows = read("summary.jsonl")
    .split("\n")
    .map((line, i) => {
      const row = JSON.parse(line);
      assert.equal(row.base, "base");
      assert.equal(row.head, "blood");
      assert.deepEqual(row.summary, summarize(row, versions.selected[i], smokePairs));
      return { id: row.id, pairs: row.pairs };
    });
  assert.equal(rows.length, versions.selected.length);
  save({
    status: "ok",
    engine: "deltick",
    libraryRevision,
    aligned: versions.blood.pins.aligned || versions.base.pins.aligned,
    rows,
  });
}
