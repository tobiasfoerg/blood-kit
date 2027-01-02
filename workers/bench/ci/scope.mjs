import { cases } from "../workload.mjs";

export const smokePairs = 8;
const representatives = new Set([
  "http-c1",
  "json-c1",
  "get-64-c1",
  "json-c8",
  "stream-c8",
  "use-131072-c8",
  "chain-2097152-c8",
]);

export function smoke(affectedCases) {
  return affectedCases.filter((id) => representatives.has(id));
}

export function affected(paths) {
  const routes = new Set();
  for (const file of paths) {
    // Both the Git planner and the reporter classify both sides of a rename.
    const path = file
      .replace(/^pkg\/worker\/(?=worker(?:_build)?\/)/, "workers/pkg/")
      .replace(/^pkg\/web\/(?=(?:web_sys|router)\/)/, "pkg/");
    // Match bloodBuild's archive roots. CI always takes its harness, fixture
    // binding seed and JS dependency graph from main.
    if (
      path !== "workspace.blood" &&
      path !== "package.lock" &&
      !/^(pkg\/(router|web_sys)|workers\/pkg\/(worker|worker_build))\//.test(path)
    )
      continue;
    if (
      path.endsWith(".md") ||
      /^pkg\/web_sys\/(bench|fixtures|tests)\//.test(path) ||
      /^pkg\/web_sys\/src\/\w+_tests\.blood$/.test(path)
    )
      continue;
    if (
      path === "workers/pkg/worker/src/kv.blood" ||
      path === "workers/pkg/worker_build/kv.blood.in" ||
      path === "workers/pkg/worker_build/templates/kv.blood.in"
    ) {
      for (const route of ["get", "use", "chain"]) routes.add(route);
    } else if (path === "pkg/web_sys/src/json_response.blood") {
      routes.add("json");
    } else {
      return [...cases.keys()];
    }
  }
  return [...cases.keys()].filter((id) => routes.has(cases.get(id).route));
}
