import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inChrome, root } from "../scripts/chrome.mjs";
import { symbols } from "../host/generated.mjs";
import { extraSymbols } from "../host/extended.mjs";

const node = (...args) => execFileSync(process.execPath, args, { cwd: root, stdio: "inherit" });
// Exercise the real entry selection and import checks through an aliased checkout.
const tempRoot = mkdtempSync(join(tmpdir(), "web-sys-build-"));
try {
  const alias = join(tempRoot, "checkout");
  symlinkSync(root, alias, "dir");
  node("scripts/build.mjs", "out/example.wasm", join(alias, "examples/wasm/main.blood.in"));
  node("scripts/build.mjs", "out/browser.wasm", join(alias, "tests/browser.blood.in"));
  node("scripts/build.mjs", "out/extended.wasm", join(alias, "examples/extended/main.blood.in"));
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
const results = await inChrome("tests/hosts/realm.mjs", [
  "tests/hosts/bindings.mjs",
  "tests/hosts/extended.mjs",
  "tests/oracle.mjs",
  "host/extended.mjs",
  "out/example.wasm",
  "out/browser.wasm",
  "out/extended.wasm",
]);
const temp = mkdtempSync(join(tmpdir(), "web-sys-observations-"));
try {
  for (const name of ["Window", "Worker"]) {
    const result = results[name];
    if (
      result?.cases !== 12 ||
      result.imports !== symbols.length ||
      result.observations?.length !== 22
    )
      throw new Error(`${name}: incomplete browser report`);
    const extended = result.extended;
    if (extended?.cases !== 6 || extended.imports !== extraSymbols.length)
      throw new Error(`${name}: incomplete extended browser report`);
    console.log(
      `${name}: ${result.cases} Blood cases, ${result.imports} Wasm imports, 4 bound APIs + EventTarget and Streams; extended ${extended.cases} checks and ${extended.imports} extra imports`,
    );
    const path = join(temp, `${name}.json`);
    writeFileSync(path, JSON.stringify(result.observations));
    node("tests/compare.mjs", path);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
