// Stage just the portable package and example. No enclosing workspace required.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), "web-sys-native-"));
try {
  for (const path of ["package.blood", "src", "examples/native/src"]) {
    cpSync(join(root, path), join(cwd, path), { recursive: true });
  }
  const manifest = "examples/native/package.blood";
  cpSync(join(root, `${manifest}.in`), join(cwd, manifest));
  writeFileSync(
    join(cwd, "workspace.blood"),
    'Workspace { toolchain: "0.0.30", members: [".", "examples/native"] }\n',
  );
  const env = { ...process.env };
  delete env.BLOOD_DB;
  const testMode = process.argv.includes("--test");
  const args = testMode
    ? ["test", "examples/native", "--offline", "--engine", "native", "--dev"]
    : ["run", "example", "--", ...process.argv.slice(2)];
  const result = spawnSync("blood", args, {
    cwd,
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
