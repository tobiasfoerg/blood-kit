// Stage only the checked-in bindings and package. No IDL tooling is needed.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { symbols } from "../host/generated.mjs";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const output = resolve(process.argv[2] ?? join(root, "out/example.wasm"));
// On macOS the caller may use /var while import.meta.url uses /private/var.
const source = realpathSync(process.argv[3] ?? join(root, "examples/wasm/main.blood.in"));
const entry =
  new Map([
    ["tests/browser.blood.in", "web_test"],
    ["bench/browser.blood.in", "web_bench"],
    ["examples/extended/main.blood.in", "web_extended"],
  ]).get(relative(root, source)) ?? "web_example";
const extended = entry === "web_extended";
const allowed = extended
  ? [...symbols, ...(await import("../host/extended.mjs")).extraSymbols]
  : symbols;
const cwd = mkdtempSync(join(tmpdir(), "blood-web-sys-"));
try {
  const env = { ...process.env };
  delete env.BLOOD_DB;
  const linker = join(
    homedir(),
    ".rustup/toolchains/stable-aarch64-apple-darwin/lib/rustlib/aarch64-apple-darwin/bin/gcc-ld/wasm-ld",
  );
  if (process.platform === "darwin" && !env.BLOOD_WASM_LD && existsSync(linker))
    env.BLOOD_WASM_LD = linker;
  const read = (file) => readFileSync(file, "utf8");
  for (const p of ["package.blood", "src"])
    cpSync(join(root, p), join(cwd, "lib", p), { recursive: true });
  const pin = "0.0.30";
  writeFileSync(
    join(cwd, "workspace.blood"),
    `Workspace { toolchain: "${pin}", members: ["lib", "browser"] }\n`,
  );
  mkdirSync(join(cwd, "browser"));
  writeFileSync(
    join(cwd, "browser/package.blood"),
    `Package {
    name: "browser"
    src: "."
    deps: [Dep { name: "web_sys", caps: [] }]
    caps: []
    ffi: Ffi {
        symbols: ${JSON.stringify([entry, ...allowed])}
        common: Link { ld_flags: ["--allow-undefined"] }
    }
}\n`,
  );
  writeFileSync(
    join(cwd, "browser/main.blood"),
    read(source) +
      "\n" +
      read(join(root, "host/wasm.blood.in")) +
      (extended ? "\n" + read(join(root, "host/extended.blood.in")) : ""),
  );
  const file = join(cwd, "example.wasm");
  execFileSync(
    "blood",
    ["build", "browser", "--target", "wasm32-unknown-unknown", "--emit", "cdylib", "-o", file],
    { cwd, env, stdio: "inherit" },
  );
  const module = new WebAssembly.Module(readFileSync(file));
  for (const entry of WebAssembly.Module.imports(module)) {
    if (entry.module !== "env" || entry.kind !== "function" || !allowed.includes(entry.name))
      throw new Error(`Unknown import ${entry.name}`);
  }
  cpSync(file, output);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
