import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const repo = git("rev-parse", "--show-toplevel");
const prefix = git("rev-parse", "--show-prefix").replace(/\/$/, "");
const subdir = prefix ? `, path: ${JSON.stringify(prefix)}` : "";
const rev = git("rev-parse", "HEAD");
const temp = mkdtempSync(join(tmpdir(), "web-sys-consumer-"));
const cwd = join(temp, "app");
try {
  mkdirSync(cwd);
  const env = {
    ...process.env,
    BLOOD_PKG_CACHE: join(temp, "cache"),
    BLOOD_DB: join(temp, "store"),
    GIT_ALLOW_PROTOCOL: "file",
    GIT_TERMINAL_PROMPT: "0",
  };
  // Allow the initial local Git fetch only. The rest must work frozen.
  delete env.BLOOD_OFFLINE;
  const blood = (...args) => execFileSync("blood", args, { cwd, env, stdio: "inherit" });
  mkdirSync(join(cwd, "src"));
  writeFileSync(
    join(cwd, "package.blood"),
    `Package {
    name: "consumer"
    entry: "consumer.main"
    deps: [Dep { name: "web_sys", source: .Git { url: ${JSON.stringify(pathToFileURL(repo).href)}, rev: "${rev}"${subdir} }, caps: [] }]
    caps: []
}
`,
  );
  writeFileSync(
    join(cwd, "src/main.blood"),
    `namespace consumer

pub fn main() -> u8 {
    let .Ok(url) = try web_sys.URL.new("https://example.org/path") else { return 1 }
    if url.origin() != "https://example.org" { return 2 }
    0
}

test "portable and transport values from Git" {
    assert main() == 0
    let req = web_sys.Request.new("https://example.org/")?
    assert req.method == "GET"
    let (body, _) = web_sys.BufferedBody.empty().into_host()
    assert body.is_none()
}
`,
  );
  blood("pkg", "lock");
  assert.ok(readFileSync(join(cwd, "package.lock"), "utf8").includes(rev));
  const cached = globSync("**/host/wasm.blood.in", { cwd: env.BLOOD_PKG_CACHE });
  assert.equal(cached.length, 1);
  const pkg = join(env.BLOOD_PKG_CACHE, cached[0], "../..");
  const files = git("ls-tree", "-r", "--name-only", "-z", rev, "--", ".")
    .split("\0")
    .filter(Boolean);
  for (const file of files) {
    assert.deepEqual(readFileSync(join(pkg, file)), readFileSync(join(root, file)), file);
  }
  console.log(`Verified all ${files.length} package files in the dependency cache`);
  env.BLOOD_OFFLINE = "1";
  blood("check", "--frozen");
  blood("run", "--frozen");
  blood("test", "--frozen", "--engine", "native", "--dev");
  blood("test", "--frozen", "--engine", "native", "--release");
  console.log(`Verified clean Git consumer at ${rev}`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
