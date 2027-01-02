// Exercise the committed SDK in a standalone app with a fresh Git cache.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const checkout = resolve(import.meta.dirname, "../..");
const rev = execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" }).trim();
const mode = process.argv[2] ?? "local";
assert(["public", "local"].includes(mode));
const url = mode === "public" ? "https://github.com/tobiasfoerg/bloods.git" : checkout;
const tmp = mkdtempSync(join(tmpdir(), "bloods-external-"));
try {
  const cwd = join(tmp, "app");
  const env = {
    ...process.env,
    BLOOD_DB: undefined,
    BLOOD_PKG_ALLOW_LOCAL: mode === "local" ? "1" : undefined,
    BLOOD_PKG_CACHE: join(tmp, "cache"),
    BLOOD_OFFLINE: undefined,
  };
  const run = (bin, ...args) => execFileSync(bin, args, { cwd, env, stdio: "inherit" });
  mkdirSync(join(cwd, "src"), { recursive: true });
  copyFileSync(
    join(import.meta.dirname, "../fixtures/external.blood.in"),
    join(cwd, "src/main.blood"),
  );
  writeFileSync(
    join(cwd, "package.blood"),
    `Package {
    name: "smoke"
    deps: [Dep {
        name: "worker"
        source: .Git { url: ${JSON.stringify(url)}, rev: "${rev}", path: "workers/pkg/worker" }
        caps: []
    }]
    caps: []
    src: "src"
}
`,
  );
  run("blood", "pkg", "lock");
  env.BLOOD_OFFLINE = "1";
  const inputs = ["package.blood", "package.lock", "src/main.blood"];
  const snapshot = () => inputs.map((file) => readFileSync(join(cwd, file)));
  const before = snapshot();
  for (const flags of [[], ["--release"]])
    run("blood", "test", "--frozen", "--engine", "native", ...flags);
  const build = (...args) =>
    run(
      process.execPath,
      join(checkout, "workers/tools/build-external.mjs"),
      "smoke.fetch",
      ...args,
    );
  build();
  const output = (file) => readFileSync(join(cwd, "build", file));
  const baseline = [output("worker.wasm"), output("entrypoint.mjs")];
  const wasm = new WebAssembly.Module(baseline[0]);
  const imports = WebAssembly.Module.imports(wasm);
  assert(!imports.some(({ name }) => name.startsWith("web_")));
  assert.deepEqual(baseline[1].toString().match(/^import .+$/gm), [
    'import module from "./worker.wasm";',
  ]);
  assert(!baseline[1].includes("./web_sys/"));
  run(process.execPath, "--check", "build/entrypoint.mjs");
  build("--web-host");
  assert(output("entrypoint.mjs").includes("./web_sys/index.mjs"));
  assert(output("web_sys/index.mjs").length > 0);
  writeFileSync(join(cwd, "build/web_sys/unowned.txt"), "preserve");
  build();
  assert.deepEqual([output("worker.wasm"), output("entrypoint.mjs")], baseline);
  assert.equal(output("web_sys/unowned.txt").toString(), "preserve");
  assert.deepEqual(snapshot(), before);
  console.log(`External ${mode} worker-only Git consumer and checkout CLI passed at ${rev}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
