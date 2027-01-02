import { expect, test } from "vite-plus/test";
import { affected, smoke, smokePairs } from "../bench/ci/scope.mjs";
import { bloodsDependencies, webNamespace } from "../bench/bloods.mjs";
import { selectLayout } from "../bench/layout.mjs";

test("select exactly one complete layout for each side of the family moves", () => {
  const sdk = ["workers/pkg/worker", "workers/pkg/worker_build"];
  const moved = ["pkg/worker/worker", "pkg/worker/worker_build"];
  const web = ["pkg/web_sys", "pkg/router"];
  const shared = ["pkg/web/web_sys", "pkg/web/router"];
  const legacy = ["worker", "worker_build"];
  const manifests = (paths: string[]) => paths.map((path) => `${path}/package.blood`);
  for (const members of [
    [...sdk, ...web],
    [...sdk, ...shared],
    [...moved, ...shared],
  ]) {
    expect(selectLayout(manifests(members)).members).toEqual(members);
    for (const missing of members) {
      expect(() => selectLayout(manifests(members.filter((p) => p !== missing)))).toThrow();
    }
  }
  for (const invalid of [
    [...moved, ...web],
    [...sdk, ...moved, ...shared],
    [...sdk, ...web, ...shared],
    [sdk[0], moved[1], ...shared],
    [...sdk, web[0], shared[1]],
    [...sdk, ...web, legacy[0]],
  ])
    expect(() => selectLayout(manifests(invalid), true)).toThrow();
  expect(() => selectLayout(manifests(legacy))).toThrow();
  expect(selectLayout(manifests(legacy), true).standalone).toBe(true);
});

test("locked Workers must declare exactly one Git web_sys dependency", () => {
  const old = 'Dep { name: "web_api", caps: [] }';
  const current = 'Dep { name: "web_sys", source: .Git { } }';
  expect(webNamespace(old, false)).toBe("web_api");
  expect(webNamespace(current, true)).toBe("web_sys");
  expect(() => webNamespace(current, false)).toThrow();
  for (const bad of [
    "",
    old,
    "// " + current,
    'Dep { name: "web_sys" }',
    current + current,
    current + old,
  ]) {
    expect(() => webNamespace(bad, true)).toThrow();
  }
});

test("the Blood lock selects all routes and pins both fixture dependencies", () => {
  expect(affected(["package.lock"])).toEqual(affected(["workspace.blood"]));
  const pin = `commit: "${"a".repeat(40)}"`;
  const deps = bloodsDependencies(`${pin}\n${pin}`);
  for (const [index, name] of ["web_sys", "router"].entries()) {
    expect(deps[index]).toContain(
      `url: "https://github.com/tobiasfoerg/bloods.git", rev: "${"a".repeat(40)}", path: "pkg/${name}"`,
    );
    expect(deps[index]).toContain("caps: []");
  }
  for (const lock of [pin, `${pin}\ncommit: "main"`, `${pin}\ncommit: "${"b".repeat(40)}"`]) {
    expect(() => bloodsDependencies(lock)).toThrow(/immutable commit/);
  }
});

test("trusted harness and test-only edits keep the PR benchmark scope empty", () => {
  expect(
    affected([
      "pnpm-lock.yaml",
      "workers/tests/scope.test.ts",
      "workers/bench/fixture/main.blood",
      "pkg/web_sys/tests/scope.test.ts",
      "vite.config.ts",
    ]),
  ).toEqual([]);
});

test("shared SDK, router, builder and host edits select all 24 cases; smoke keeps 7 at eight pairs", () => {
  const all = affected(["workspace.blood"]);
  expect(all).toHaveLength(24);
  expect(smoke(all)).toHaveLength(7);
  expect(smokePairs).toBe(8);
  for (const path of [
    "pkg/web_sys/src/body.blood",
    "pkg/web_sys/host/index.mjs",
    "pkg/router/src/pattern.blood",
    "workers/pkg/worker_build/entrypoint.mjs",
  ]) {
    expect(affected([path])).toEqual(all);
  }
});

test("combining route edits preserves coverage without timing a route twice", () => {
  const paths = ["workers/pkg/worker/src/kv.blood", "pkg/web_sys/src/json_response.blood"];
  const selected = smoke(affected([...paths, ...paths]));
  expect(selected).toEqual(smoke(affected(paths.toReversed())));
  expect(selected).toHaveLength(5);
  expect(new Set(selected).size).toBe(5);
});
