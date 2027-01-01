import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inChrome, root } from "../scripts/chrome.mjs";
import { symbols } from "../host/generated.mjs";

const node = (...args) => execFileSync(process.execPath, args, { cwd: root, stdio: "inherit" });
node("scripts/build.mjs");
node("scripts/build.mjs", "out/browser.wasm", "tests/browser.blood.in");
const results = await inChrome("tests/hosts/realm.mjs", [
  "tests/hosts/bindings.mjs",
  "tests/oracle.mjs",
  "out/example.wasm",
  "out/browser.wasm",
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
    console.log(
      `${name}: ${result.cases} Blood cases, ${result.imports} Wasm imports, 4 bound APIs + EventTarget and Streams`,
    );
    const path = join(temp, `${name}.json`);
    writeFileSync(path, JSON.stringify(result.observations));
    node("tests/compare.mjs", path);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
