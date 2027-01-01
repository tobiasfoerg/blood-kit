import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inChrome, root } from "../scripts/chrome.mjs";

const file = "out/bench.wasm";
execFileSync(process.execPath, ["scripts/build.mjs", file, "bench/browser.blood.in"], {
  cwd: root,
  stdio: ["ignore", "ignore", "inherit"],
});
const sha256 = createHash("sha256")
  .update(readFileSync(join(root, file)))
  .digest("hex");
const report = await inChrome("bench/entry.mjs", [file, "bench/measure.mjs"]);

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
}

const summary = [];
for (const realm of ["Window", "Worker"]) {
  if (report[realm]?.length !== 5) throw new Error(`${realm} missing results`);
  for (const { name, count, pairs } of report[realm]) {
    const valid = pairs.filter((p) => p.jsMs > 0 && p.wasmMs > 0);
    if (!valid.length || pairs.length !== 12) throw new Error(`${name}: incomplete measurements`);
    const ns = (ms) => (ms * 1e6) / count;
    for (const pair of valid) {
      pair.jsNs = ns(pair.jsMs);
      pair.wasmNs = ns(pair.wasmMs);
    }
    const ratios = valid.map((p) => p.wasmMs / p.jsMs);
    const ratio = median(ratios);
    summary.push({
      realm,
      name,
      count,
      invalid: pairs.length - valid.length,
      jsNs: median(valid.map((p) => ns(p.jsMs))),
      wasmNs: median(valid.map((p) => ns(p.wasmMs))),
      deltaNs: median(valid.map((p) => ns(p.wasmMs - p.jsMs))),
      ratio,
      ratioMAD: median(ratios.map((r) => Math.abs(r - ratio))),
    });
  }
}
if (process.argv.includes("--json"))
  console.log(JSON.stringify({ sha256, ...report, summary }, null, 2));
else {
  console.log(report.browser, sha256);
  console.table(
    summary.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([k, v]) => [k, typeof v === "number" ? Number(v.toFixed(2)) : v]),
      ),
    ),
  );
}
