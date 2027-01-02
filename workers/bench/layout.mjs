import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The driver always comes from the checkout. Only fixed package paths are
// selected from the measured revision, never its workspace members or scripts.
export const root = fileURLToPath(new URL("../../", import.meta.url));
const oldSDK = ["workers/pkg/worker", "workers/pkg/worker_build"];
const newSDK = ["pkg/worker/worker", "pkg/worker/worker_build"];
const oldWeb = ["pkg/web_sys", "pkg/router"];
const newWeb = ["pkg/web/web_sys", "pkg/web/router"];
const legacy = ["worker", "worker_build"];
const layouts = [
  {
    sdk: "workers/pkg",
    web: "pkg",
    example: "workers/examples/kv",
    members: [...oldSDK, ...oldWeb],
  },
  {
    sdk: "workers/pkg",
    web: "pkg/web",
    example: "workers/examples/kv",
    members: [...oldSDK, ...newWeb],
  },
  {
    sdk: "pkg/worker",
    web: "pkg/web",
    example: "pkg/worker/examples/kv",
    members: [...newSDK, ...newWeb],
  },
];
const manifest = (path) => `${path}/package.blood`;
const candidates = [...oldSDK, ...newSDK, ...oldWeb, ...newWeb, ...legacy].map(manifest);

export function selectLayout(files, allowLegacy = false) {
  const found = new Set(files);
  const has = (path) => found.has(manifest(path));
  // Pre-cutover Workers also had revisions with in-tree Web packages.
  if (allowLegacy && legacy.every(has) && ![...oldSDK, ...newSDK, ...newWeb].some(has)) {
    return { sdk: "", example: "examples/kv", members: [...legacy, "pkg"], standalone: true };
  }
  const match = layouts.find(({ members }) => members.every(has) && members.length === found.size);
  if (!match) throw new Error("Missing, mixed or unsupported Worker and Web package layout");
  return match;
}

export function layout(revision, allowLegacy = false) {
  if (!revision) return selectLayout(candidates.filter((file) => existsSync(join(root, file))));
  const files = execFileSync(
    "git",
    ["ls-tree", "-z", "--name-only", revision, "--", ...candidates],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  return selectLayout(
    files.split("\0").filter(Boolean),
    allowLegacy && process.env.GITHUB_ACTIONS !== "true",
  );
}
