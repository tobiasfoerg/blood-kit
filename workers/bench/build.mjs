import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { seed } from "./workload.mjs";
import { resolveBloods, webNamespace } from "./bloods.mjs";

export const wrangler = resolve("examples/kv/node_modules/.bin/wrangler");
export const runtimeEnv = {
  ...process.env,
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_WRITE_LOGS: "false",
  WRANGLER_CHECK_FOR_UPDATES: "false",
  WRANGLER_HIDE_BANNER: "true",
};
export const command = (file, args, options = {}) =>
  execFileSync(file, args, { encoding: "utf8", env: runtimeEnv, ...options }).trim();
export const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function config(dir, main) {
  writeFileSync(
    join(dir, "bench.json"),
    JSON.stringify({
      name: "workers-blood-bench",
      main,
      compatibility_date: "2026-12-29",
      compatibility_flags: ["nodejs_compat"],
      kv_namespaces: [
        { binding: "STORE", id: "local-only-not-a-cloudflare-namespace-id", remote: false },
      ],
    }),
  );
}

const pinPattern = /^([ \t]*toolchain:\s*")(\d+\.\d+\.\d+)"/gm;

function pin(file, alignTo) {
  const source = readFileSync(file, "utf8");
  const matches = [...source.matchAll(pinPattern)];
  if (matches.length !== 1) throw new Error(`Expected one Blood toolchain pin in ${file}`);
  const original = matches[0][2];
  if (alignTo && original !== alignTo) {
    writeFileSync(
      file,
      source.replace(pinPattern, (_, prefix) => `${prefix}${alignTo}"`),
    );
  }
  return original;
}

export function bloodToolchain() {
  const version = pin("../workspace.blood");
  if (version !== "0.0.30" || pin("pkg/worker_build/src/bundle.blood") !== version) {
    throw new Error("Both active SDK pins must select Blood 0.0.30");
  }
  const installed = join(homedir(), ".blood/toolchains", `v${version}`, "blood");
  const compiler = process.env.BLOOD_BIN || (existsSync(installed) ? installed : "blood");
  const env = { ...runtimeEnv, BLOOD_BIN: compiler };
  delete env.BLOOD_DB;
  const tool = command(compiler, ["--version"], { env });
  if (!tool.startsWith(`blood ${version} `)) throw new Error(`Need Blood ${version}, got ${tool}`);
  return { version, compiler, env, tool };
}

function bloodBuild(dir, base, allowLegacy, { version, compiler, env, tool } = bloodToolchain()) {
  const git = (...args) => command("git", ["-C", "..", ...args]);
  // Only an explicit local baseline may use the former standalone SDK layout.
  const standalone =
    allowLegacy &&
    base &&
    process.env.GITHUB_ACTIONS !== "true" &&
    git("ls-tree", "--name-only", base, "--", "worker/package.blood") !== "" &&
    git("ls-tree", "--name-only", base, "--", "workers/pkg/worker/package.blood") === "";
  const members = ["workers/pkg/worker", "workers/pkg/worker_build", "pkg/web_sys", "pkg/router"];
  const paths = standalone
    ? ["workspace.blood", "worker", "worker_build", "pkg"]
    : ["workspace.blood", ...members];
  if (base) {
    if (standalone && git("ls-tree", "--name-only", base, "--", "package.lock"))
      paths.push("package.lock");
    const archive = execFileSync("git", ["-C", "..", "archive", base, "--", ...paths], {
      maxBuffer: 64 << 20,
    });
    execFileSync("tar", ["-xf", "-"], { cwd: dir, input: archive });
  } else {
    // Include local changes, additions and deletions without staging or touching the index.
    const files = git("ls-files", "-z", "-co", "--exclude-standard", "--", ...paths);
    for (const file of files.split("\0")) {
      if (!file || !existsSync(join("..", file)) || !/\.(blood|in|mjs)$/.test(file)) continue;
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      copyFileSync(join("..", file), join(dir, file));
    }
  }
  // Align before entering either workspace, including for binding generation.
  const workspace = pin(join(dir, "workspace.blood"), version);
  const sdk = standalone ? dir : join(dir, "workers/pkg");
  const builder = pin(join(sdk, "worker_build/src/bundle.blood"), version);
  const aligned = workspace !== version || builder !== version;
  const pins = { workspace, builder, effective: version, aligned };
  console.log(
    `${base ?? "working tree"}: ${tool}; source pins ${workspace}/${builder}` +
      (aligned ? ` aligned to ${version} in disposable copy` : " unchanged"),
  );
  const app = join(dir, standalone ? "examples/kv" : "workers/examples/kv");
  mkdirSync(join(app, "src/ext"), { recursive: true });
  if (!standalone) {
    // Compile only the four local packages and the trusted fixture. The root
    // lock also covers unrelated macOS packages outside this workspace.
    writeFileSync(
      join(dir, "workspace.blood"),
      `Workspace { toolchain: "${version}", members: ${JSON.stringify([...members, "workers/examples/kv"])} }\n`,
    );
  }
  // Use only fixed names. Older revisions predate the package rename and
  // some also predate the move of ResponseInit out of worker.
  const manifest = readFileSync(join(sdk, "worker/package.blood"), "utf8");
  const web = standalone
    ? webNamespace(manifest, existsSync(join(dir, "package.lock")))
    : "web_sys";
  const gitWeb = standalone && web === "web_sys";
  if (!standalone || (gitWeb && env.BLOOD_OFFLINE !== "1")) {
    env = { ...env, BLOOD_PKG_CACHE: mkdtempSync(join(dirname(dir), "packages-")) };
  }
  const dependency = gitWeb
    ? resolveBloods(dir, compiler, env)
    : `Dep { name: "${web}", caps: [] }`;
  const legacy = /^pub struct ResponseInit \{/m.test(
    readFileSync(join(sdk, "worker/src/http.blood"), "utf8"),
  );
  const fixture = readFileSync("bench/fixture/main.blood", "utf8");
  writeFileSync(
    join(app, "src/main.blood"),
    fixture
      .replaceAll(/\b(?:web_api|web_sys)\./g, `${web}.`)
      .replaceAll(
        /\b(?:worker|web_api|web_sys)\.ResponseInit\b/g,
        legacy ? "worker.ResponseInit" : `${web}.ResponseInit`,
      ),
  );
  copyFileSync("examples/kv/src/ext/bindings.blood", join(app, "src/ext/bindings.blood"));
  writeFileSync(
    join(app, "package.blood"),
    `Package {
    name: "kv_demo"
    deps: [Dep { name: "worker", caps: [] }, ${dependency}]
    caps: []
    src: "src"
}\n`,
  );
  config(app, "build/entrypoint.mjs");
  const args = ["run", "worker_build", "--"];
  const offline = { ...env, BLOOD_OFFLINE: "1", GIT_ALLOW_PROTOCOL: "none" };
  if (!standalone) command(compiler, ["pkg", "lock", "--offline"], { cwd: dir, env: offline });
  if (gitWeb || !standalone) command(compiler, ["check", "--frozen"], { cwd: dir, env: offline });
  const opts = { cwd: app, env: offline, stdio: "inherit" };
  command(compiler, [...args, "types", "--config", "bench.json"], { cwd: app, env: offline });
  execFileSync(compiler, [...args, "kv_demo.fetch", "--typed", "--config", "bench.json"], opts);
  return {
    dir: app,
    tool,
    pins,
    wasm: hash(join(app, "build/worker.wasm")),
    host: hash(join(app, "build/entrypoint.mjs")),
  };
}

export function build(root, name, base, toolchain) {
  const dir = join(root, name);
  mkdirSync(dir);
  if (name === "rust") {
    for (const file of ["Cargo.toml", "Cargo.lock", "build.sh", "src"]) {
      cpSync(join("bench/rust", file), join(dir, file), { recursive: true });
    }
    execFileSync("bash", ["build.sh"], {
      cwd: dir,
      stdio: "inherit",
      env: {
        ...runtimeEnv,
        CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR || join(root, "target"),
      },
    });
    config(dir, "build/index.js");
    return {
      dir,
      tool: command("rustc", ["--version"]),
      lock: hash(join(dir, "Cargo.lock")),
      wasm: hash(join(dir, "build/index_bg.wasm")),
      host: hash(join(dir, "build/index.js")),
    };
  }
  if (name === "ts") {
    copyFileSync("bench/typescript/worker.ts", join(dir, "worker.ts"));
    config(dir, "worker.ts");
    return { dir, host: hash(join(dir, "worker.ts")) };
  }
  return bloodBuild(dir, base, name === "base", toolchain);
}

export function populate(root, dir) {
  const entries = join(root, "values.json");
  writeFileSync(entries, JSON.stringify(seed()));
  command(
    wrangler,
    [
      "kv",
      "bulk",
      "put",
      entries,
      "--local",
      "--binding",
      "STORE",
      "--config",
      "bench.json",
      "--persist-to",
      join(root, "seed"),
    ],
    { cwd: dir },
  );
  return hash(entries);
}
