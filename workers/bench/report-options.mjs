import assert from "node:assert/strict";
import { accessSync, constants, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cases } from "./workload.mjs";

// Only forward policy and output options. Targets always come from the
// loopback Wrangler processes owned by the runner.
export function reportOptions(argv, selected) {
  const { values, tokens } = parseArgs({
    args: argv[0] === "--" ? argv.slice(1) : argv,
    tokens: true,
    options: {
      markdown: { type: "boolean" },
      junit: { type: "boolean" },
      "save-baseline": { type: "string" },
      baseline: { type: "string" },
      "max-regression-pct": { type: "string" },
      budgets: { type: "string" },
    },
  });
  assert.equal(tokens.length, Object.keys(values).length, "Duplicate report option");
  const save = values["save-baseline"];
  const gate = values["max-regression-pct"];
  for (const key of ["save-baseline", "baseline", "budgets"]) {
    if (key in values) assert(values[key].length, `Missing --${key} path`);
  }
  assert(!(save && values.baseline), "Choose --save-baseline or --baseline");
  if (gate !== undefined) {
    assert(!save, "--max-regression-pct requires a comparison");
    assert(
      /^\d+$/.test(gate) && Number(gate) <= 10000,
      "Expected --max-regression-pct in 0..10000",
    );
  }
  if (save) {
    assert(!existsSync(save), "Choose a new baseline file");
    accessSync(dirname(resolve(save)), constants.W_OK);
  }
  if (selected.length !== 1)
    assert.deepEqual(selected, [...cases.keys()], "Select one case or all 24 in suite order");
  const args = ["--filter", selected.length === 1 ? `wrangler/${selected[0]}` : "wrangler/"];
  for (const key of ["baseline", "budgets"]) {
    if (!values[key]) continue;
    accessSync(values[key], constants.R_OK);
    args.push(`--${key}`, resolve(values[key]));
  }
  if (gate !== undefined) args.push("--max-regression-pct", gate);
  return {
    args,
    save,
    paired: !save && !values.baseline,
    formats: ["markdown", "junit"].filter((key) => values[key]),
  };
}
