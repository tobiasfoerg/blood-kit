// Maintainer-only: change the two upstream pins, then report drift for review.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../../../../", import.meta.url));
const pins = process.argv.slice(2);
const exact = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
if (pins.length !== 2 || !pins.every((pin) => exact.test(pin))) {
  throw new Error(
    "Usage: node pkg/web/tools/webidl/update.mjs <@webref/idl X.Y.Z> <webidl2 X.Y.Z>",
  );
}
if (execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" }).trim()) {
  throw new Error("Start the WebIDL update in a clean checkout.");
}
const manifest = () =>
  JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url)));
const before = manifest();
const names = ["@webref/idl", "webidl2"];
const packages = names.map((name, i) => {
  console.log(`${name}: ${before.devDependencies[name]} -> ${pins[i]}`);
  return `${name}@${pins[i]}`;
});
const run = (bin, ...args) => execFileSync(bin, args, { cwd, stdio: "inherit" });
run("pnpm", "add", "--save-dev", "--save-exact", "--ignore-scripts", ...packages);
const after = manifest();
for (const [i, name] of names.entries()) {
  if (after.devDependencies[name] !== pins[i]) throw new Error(`Unexpected pin for ${name}`);
}
run("git", "diff", "--", "package.json", "pnpm-lock.yaml");
console.log("Review the upstream sources, licenses and binding changes before regenerating.");
run(process.execPath, "pkg/web/tools/webidl/generate.mjs", "--diff");
