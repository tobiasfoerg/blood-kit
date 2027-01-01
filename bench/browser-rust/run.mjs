import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inChrome, root } from "../../pkg/web_sys/scripts/chrome.mjs";

const cwd = fileURLToPath(new URL(".", import.meta.url));
const cli = process.env.WASM_BINDGEN ? resolve(process.env.WASM_BINDGEN) : "wasm-bindgen";
const version = (cmd) => execFileSync(cmd, ["--version"], { cwd, encoding: "utf8" }).trim();
const rustc = version("rustc");
const bindgen = version(cli);
const blood = version("blood");
if (
  !rustc.startsWith("rustc 1.100.0 ") ||
  bindgen !== "wasm-bindgen 0.2.131" ||
  !blood.startsWith("blood 0.0.30 ")
)
  throw new Error(`Unexpected tools: ${rustc}, ${bindgen}, ${blood}`);
const temp = mkdtempSync(join(tmpdir(), "browser-rust-"));
const target = "wasm32-unknown-unknown";
const paths = {
  "compare.mjs": join(cwd, "compare.mjs"),
  "browser_rust.js": join(temp, "browser_rust.js"),
  "browser_rust_bg.wasm": join(temp, "browser_rust_bg.wasm"),
  "out/bench.wasm": join(temp, "bench.wasm"),
};
let report;
try {
  const build = (cmd, args, dir = cwd) =>
    execFileSync(cmd, args, { cwd: dir, stdio: ["ignore", 2, 2] });
  build("cargo", ["build", "--locked", "--release", "--target", target, "--target-dir", temp]);
  build(cli, [
    "--target",
    "web",
    "--out-dir",
    temp,
    join(temp, target, "release/browser_rust.wasm"),
  ]);
  build(
    process.execPath,
    ["scripts/build.mjs", paths["out/bench.wasm"], "bench/browser.blood.in"],
    root,
  );
  const sha256 = Object.fromEntries(
    Object.entries(paths).map(([name, path]) => [
      name,
      createHash("sha256").update(readFileSync(path)).digest("hex"),
    ]),
  );
  report = {
    rustc,
    bindgen,
    blood,
    sha256,
    paths: { A: "JS", B: "Blood", C: "Rust" },
    ...(await inChrome(
      "compare.mjs",
      ["bench/measure.mjs", "browser_rust.js", "browser_rust_bg.wasm", "out/bench.wasm"],
      paths,
    )),
  };
} finally {
  rmSync(temp, { recursive: true, force: true });
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
}

const summary = [];
for (const realm of ["Window", "Worker"]) {
  const data = report[realm];
  if (
    data?.results?.length !== 5 ||
    data.evidence?.length !== 10 ||
    data.evidence.flatMap((item) => item.rejected).length !== 36
  )
    throw new Error(`${realm}: missing report`);
  for (const { name, count, rounds } of data.results) {
    const orders = ["ABC", "ACB", "BAC", "BCA", "CAB", "CBA"];
    if (
      rounds.length !== 12 ||
      orders.some((order) => rounds.filter((r) => r.order === order).length !== 2)
    )
      throw new Error(`${realm} ${name}: unbalanced orders`);
    const valid = rounds.filter(({ ms }) =>
      [ms.A, ms.B, ms.C].every((x) => Number.isFinite(x) && x > 0),
    );
    if (!valid.length) throw new Error(`${realm} ${name}: no valid rounds`);
    for (const r of valid)
      r.ns = Object.fromEntries(Object.entries(r.ms).map(([key, ms]) => [key, (ms * 1e6) / count]));
    const row = { realm, name, count, invalid: rounds.length - valid.length };
    for (const [k, label] of Object.entries(report.paths))
      row[`${label}Ns`] = median(valid.map((r) => r.ns[k]));
    for (const [a, b] of ["BA", "CA", "BC"]) {
      const ratios = valid.map((r) => r.ms[a] / r.ms[b]);
      const ratio = median(ratios);
      const key = `${report.paths[a]}/${report.paths[b]}`;
      row[key] = ratio;
      row[`${key} MAD`] = median(ratios.map((r) => Math.abs(r - ratio)));
    }
    summary.push(row);
  }
}
if (process.argv.includes("--json")) console.log(JSON.stringify({ ...report, summary }, null, 2));
else {
  console.log(report.browser, rustc, bindgen, blood);
  console.table(
    summary.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([k, v]) => [k, typeof v === "number" ? Number(v.toFixed(2)) : v]),
      ),
    ),
  );
}
