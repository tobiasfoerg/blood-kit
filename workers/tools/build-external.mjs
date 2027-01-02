// Build an already locked, capability-free app with the matching checkout's CLI.
// The CLI provides std.sys.Host and cannot be a fetched library in Blood 0.0.30.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

const checkout = resolve(import.meta.dirname, "../..");
const args = process.argv.slice(2);
const app = args[0]?.split(".")[0];
assert.match(args[0] ?? "", /^[A-Za-z_]\w*\.[A-Za-z_]\w*$/, "Expected namespace.handler");
assert(!args.includes("--config"), "Use wrangler.json or wrangler.jsonc in the app directory");
const git = (...argv) => execFileSync("git", argv, { cwd: checkout });
const rev = git("rev-parse", "HEAD").toString().trim();
const env = { ...process.env, BLOOD_DB: undefined, BLOOD_OFFLINE: "1" };
const blood = (argv, cwd = ".", stdio = "pipe") =>
  execFileSync("blood", argv, { cwd, env, stdio, encoding: "utf8" });
const info = (name) => {
  const pkg = JSON.parse(blood(["pkg", "info", "--json", name]));
  assert.equal(pkg.name, name);
  assert.deepEqual(pkg.caps, []);
  assert.equal(pkg.allow_ffi, false);
  return pkg;
};

assert.match(blood(["--version"]), /^blood 0\.0\.30 /);
blood(["check", "--frozen"], ".", "inherit");
const consumer = info(app);
assert.equal(consumer.source.kind, "workspace");
assert.equal(consumer.source.path, ".", "Run in the standalone package directory");
assert.equal(consumer.src, "src", 'Declare src: "src" explicitly in package.blood');
const packages = new Map([
  ["worker", "workers/pkg/worker"],
  ["router", "pkg/web/router"],
  ["web_sys", "pkg/web/web_sys"],
]);
assert(consumer.deps.includes("worker") && consumer.deps.every((name) => packages.has(name)));
for (const [name, path] of packages) {
  const { source, cached } = info(name);
  assert(cached, "Run blood pkg fetch first");
  assert.equal(source.kind, "git");
  assert.equal(source.commit, rev, "Check out the same Bloods revision as the app lock");
  assert.equal(source.path, path);
  const local =
    process.env.BLOOD_PKG_ALLOW_LOCAL === "1" &&
    (isAbsolute(source.url) || source.url.startsWith("file://"));
  assert(local || source.url === "https://github.com/tobiasfoerg/bloods.git");
}

const root = mkdtempSync(join(tmpdir(), "bloods-worker-"));
try {
  const members = [...packages.values(), "workers/pkg/worker_build"];
  const archive = join(root, "sdk.tar");
  git("archive", "-o", archive, rev, "--", ...members);
  execFileSync("tar", ["-xf", archive, "-C", root]);
  writeFileSync(
    join(root, "workspace.blood"),
    `Workspace { toolchain: "0.0.30", members: ${JSON.stringify([...members, "consumer"])} }\n`,
  );
  const dir = join(root, "consumer");
  mkdirSync(dir);
  const deps = consumer.deps.map((name) => `Dep { name: "${name}", caps: [] }`);
  writeFileSync(
    join(dir, "package.blood"),
    `Package { name: "${app}", src: "src", caps: [], deps: [${deps.join(", ")}] }\n`,
  );
  for (const file of [
    "src",
    "wrangler.jsonc",
    "wrangler.json",
    "bindings.aliases.jsonc",
    "bindings.aliases.json",
    "rpc.json",
  ]) {
    if (existsSync(file))
      cpSync(file, join(dir, file), {
        recursive: true,
        filter(path) {
          assert(!lstatSync(path).isSymbolicLink(), "Symlinked app inputs are unsupported");
          return true;
        },
      });
  }
  blood(["run", "worker_build", "--", ...args], dir, "inherit");
  // Publish only the builder's artifacts. Never copy a manifest or lock back.
  mkdirSync("build", { recursive: true });
  assert(lstatSync("build").isDirectory());
  const pending = mkdtempSync("build/.external-");
  try {
    cpSync(join(dir, "build"), pending, { recursive: true });
    const files = ["worker.wasm", "entrypoint.mjs"];
    if (args.includes("--web-host")) {
      mkdirSync("build/web_sys", { recursive: true });
      assert(lstatSync("build/web_sys").isDirectory());
      files.unshift("web_sys/index.mjs", "web_sys/generated.mjs");
    }
    for (const file of files) renameSync(join(pending, file), join("build", file));
  } finally {
    rmSync(pending, { recursive: true, force: true });
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
