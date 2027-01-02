import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function webNamespace(manifest, locked) {
  const declarations = manifest.replace(/^\s*\/\/.*$/gm, "");
  const names = [...declarations.matchAll(/\bname:\s*"(web_api|web_sys)"/g)];
  if (!locked && names.length === 0) return "web_api"; // Before the split from worker.
  const expected = locked ? "web_sys" : "web_api";
  if (
    names.length !== 1 ||
    names[0][1] !== expected ||
    (locked && !/\bDep\s*\{\s*name:\s*"web_sys"\s*,?\s*source:\s*\.Git\b/.test(declarations))
  ) {
    throw new Error(`Expected one ${expected} dependency matching the revision's lock state`);
  }
  return expected;
}

// Only the commit travels from the measured revision into the online resolver.
// The trusted driver fixes the origin, package paths, capabilities and graph.
export function bloodsDependencies(lock) {
  const commits = [...lock.matchAll(/^\s*commit: "([a-f0-9]{40})"$/gm)].map((match) => match[1]);
  if (commits.length !== 2 || commits[0] !== commits[1]) {
    throw new Error("Expected both Bloods packages at one immutable commit");
  }
  const url = "https://github.com/tobiasfoerg/bloods.git";
  return ["web_sys", "router"].map(
    (name) =>
      `Dep { name: "${name}", source: .Git { url: "${url}", rev: "${commits[0]}", path: "pkg/${name}" }, caps: [] }`,
  );
}

export function resolveBloods(dir, compiler, env) {
  const lock = readFileSync(join(dir, "package.lock"), "utf8");
  const deps = bloodsDependencies(lock);
  const cwd = mkdtempSync(join(tmpdir(), "bench-bloods-"));
  try {
    writeFileSync(
      join(cwd, "package.blood"),
      `Package { name: "bench_deps", deps: [${deps.join(", ")}], caps: [] }\n`,
    );
    const fetchEnv = { ...env, GIT_ALLOW_PROTOCOL: "https", GIT_TERMINAL_PROMPT: "0" };
    delete fetchEnv.BLOOD_PKG_ALLOW_LOCAL;
    execFileSync(compiler, ["pkg", "lock"], { cwd, env: fetchEnv, stdio: "inherit" });
    if (readFileSync(join(cwd, "package.lock"), "utf8") !== lock) {
      throw new Error("Bloods lock differs from the trusted resolver");
    }
    return deps[0];
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}
