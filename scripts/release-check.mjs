import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [version, ...extra] = process.argv.slice(2);
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
if (extra.length || !/^v\d+\.\d+\.\d+$/.test(version)) throw Error("expected vX.Y.Z");
for (const path of ["Cargo.toml", "appkit/Cargo.toml"]) {
  const manifest = readFileSync(path, "utf8");
  if (
    manifest.match(/^version = "([^"]+)"$/m)?.[1] !== version.slice(1) ||
    !/^publish = false$/m.test(manifest)
  )
    throw Error(`check version and publish flag in ${path}`);
}
// Everything after the original three public commits must pass the same lint as PRs.
const baseline = "8a2a70d77cd22d66cf9cfeda02c2234d26374f44";
git("merge-base", "--is-ancestor", baseline, "HEAD");
execFileSync("node_modules/.bin/commitlint", ["--from", baseline, "--to", "HEAD"], {
  stdio: "inherit",
});
execFileSync(process.execPath, ["scripts/notes.mjs", version, "--check"], { stdio: "inherit" });
