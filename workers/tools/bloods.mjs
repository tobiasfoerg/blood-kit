// Test-only workspace staging. Production builds resolve the root workspace directly.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const skipped = new Set(["node_modules", "build", "out", ".blood", ".wrangler"]);
const packages = [
  "pkg/web/web_sys",
  "pkg/web/router",
  "workers/pkg/worker",
  "workers/pkg/worker_build",
];

export const webPath = join(root, "pkg/web/web_sys");

export function dependency(name) {
  return `Dep { name: "${name}", caps: [] }`;
}

export function stageWorkspace(destination) {
  const pin = readFileSync(join(root, "workspace.blood"), "utf8").match(
    /toolchain:\s*"([\d.]+)"/,
  )?.[1];
  if (!pin) throw new Error("workspace.blood is missing a Blood toolchain pin");
  for (const path of packages) {
    const source = join(root, path);
    cpSync(source, join(destination, path), {
      recursive: true,
      filter: (entry) =>
        !relative(source, entry)
          .split(/[\\/]/)
          .some((part) => skipped.has(part)),
    });
  }
  writeFileSync(
    join(destination, "workspace.blood"),
    `Workspace {
    toolchain: "${pin}"
    members: [
        "pkg/web/web_sys", "pkg/web/router",
        "workers/pkg/worker", "workers/pkg/worker_build",
        "examples/*"
    ]
}
`,
  );
}
