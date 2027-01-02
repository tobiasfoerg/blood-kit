// From workers/: vp run environment#build && node tests/environment.mjs
// Run the generated adapter with synthetic inputs, including failures that
// cannot be requested from a correctly configured Wrangler binding.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dir = "examples/environment/build";
const source = readFileSync(`${dir}/entrypoint.mjs`, "utf8");
const js = source.replace(
  'import module from "./worker.wasm";',
  `
  import { readFileSync } from "node:fs"
  const module = new WebAssembly.Module(readFileSync("${dir}/worker.wasm"))
`,
);
const marker = readFileSync("examples/fetchers/public/hello.txt", "utf8").trim();
const records = [];
const output = globalThis.console;
try {
  const collect = (...args) => records.push(JSON.stringify(args));
  globalThis.console = {
    log: collect,
    info: collect,
    warn: collect,
    error: collect,
    debug: collect,
  };
  const worker = (await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`))
    .default;
  async function check(path, env, status, category) {
    const spans = [];
    const tracing = {
      enterSpan(name, run) {
        spans.push(name);
        return run();
      },
    };
    const reply = await worker.fetch(new Request(`https://test.invalid/${path}`), env, {
      waitUntil() {},
      tracing,
    });
    assert.deepEqual(spans, ["blood.handler"]);
    assert.equal(reply.status, status, path);
    assert((await reply.text()) === category, `Unexpected result: ${path}`);
  }
  const token = (value) => ({ BLOOD_FIXTURE_TOKEN: value });
  const store = (value) => ({
    STORED: {
      async get() {
        return value;
      },
    },
  });
  await check("vars/string", { BLOOD_FIXTURE_GREETING: "public" }, 200, "ok");
  await check(
    "vars/json",
    { BLOOD_FIXTURE_CONFIG: { enabled: true, label: "fixture" } },
    200,
    "ok",
  );
  await check("vars/json", { BLOOD_FIXTURE_CONFIG: "text" }, 409, "wrong_type");
  await check("vars/json", { BLOOD_FIXTURE_CONFIG: {} }, 422, "invalid_json");
  await check("secrets/token", {}, 404, "missing");
  await check("secrets/token", token({}), 409, "wrong_type");
  await check("secrets/plain", token(marker), 409, "wrong_type");
  await check("stored", {}, 404, "missing_binding");
  await check("stored", { STORED: {} }, 409, "wrong_binding");
  await check("stored", store(42), 409, "wrong_binding");
  await check(
    "stored",
    {
      STORED: {
        async get() {
          throw new Error(marker);
        },
      },
    },
    503,
    "unavailable",
  );
  let called = false;
  await check(
    "stored/wrong",
    {
      BLOOD_FIXTURE_CONFIG: {
        get() {
          called = true;
        },
      },
    },
    409,
    "wrong_binding",
  );
  assert(!called);
  for (const [path, bind] of [
    ["stored", store],
    ["secrets/token", token],
  ]) {
    await check(path, bind("é".repeat(32768)), 200, "redacted");
    await check(path, bind("é".repeat(32769)), 413, "limit_exceeded");
    await check(path, bind(marker), 200, "redacted");
  }
  assert(!records.some((line) => line.includes(marker)));
  assert.deepEqual(records, []);
} finally {
  globalThis.console = output;
}
console.log("Environment types, secret guards, redaction, limits and failure isolation passed");
