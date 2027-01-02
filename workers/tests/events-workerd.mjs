// After `vp run events#build`. No sockets, external services or accounts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(
  import.meta.resolve("../examples/events/node_modules/wrangler/package.json"),
);
const workerd = require.resolve("workerd/bin/workerd");
const root = mkdtempSync(join(tmpdir(), "blood-event-test-"));
try {
  cpSync("examples/events/build", root, { recursive: true });
  writeFileSync(
    join(root, "producer.mjs"),
    `
    export default {
      async test(controller, env) {
        const result = await env.SOURCE.fetch("https://synthetic.invalid/")
        if (result.status !== 202) throw new Error("local producer failed")
      },
      fetch() { console.log("synthetic event"); return new Response(null, { status: 202 }) },
    }
  `,
  );
  writeFileSync(
    join(root, "events.capnp"),
    `
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (services = [
  (name = "events", worker = (compatibilityDate = "2026-12-17",
    modules = [(name = "entrypoint.mjs", esModule = embed "entrypoint.mjs"),
               (name = "worker.wasm", wasm = embed "worker.wasm")])),
  (name = "driver", worker = (compatibilityDate = "2026-12-17",
    modules = [(name = "producer.mjs", esModule = embed "producer.mjs")],
    bindings = [(name = "SOURCE", service = "source")])),
  (name = "source", worker = (compatibilityDate = "2026-12-17",
    modules = [(name = "producer.mjs", esModule = embed "producer.mjs")],
    tails = ["events"], streamingTails = ["events"]))
]);`,
  );
  for (const [service, marker] of [
    ["events", "events test scoped"],
    ["driver", "tail events=1 logs=1 exceptions=0"],
  ]) {
    const result = spawnSync(workerd, ["test", "events.capnp", service, "--verbose"], {
      cwd: root,
      encoding: "utf8",
      timeout: 15000,
    });
    const logs = result.stdout + result.stderr;
    assert.equal(result.status, 0, logs);
    assert(logs.includes(marker), logs);
    if (service === "driver") {
      for (const phase of ["started", "log received", "finished"])
        assert(logs.includes(`stream ${phase}`), logs);
    }
    console.log(marker);
  }
} finally {
  rmSync(root, { force: true, recursive: true });
}
