// Deterministic offline AI and Vectorize checks. No Wrangler, account,
// network, inference or billable service call is started.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { dependency, stageWorkspace } from "../tools/bloods.mjs";

const root = mkdtempSync(join(tmpdir(), "blood-ai-vectorize-"));
const app = join(root, "examples/probe");
const originalConsole = new Map();
const logs = [];
const calls = [];
const resumeStates = [];

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const activeTimers = new Set();
const tick = () => new Promise((resolveTick) => setImmediate(resolveTick));

async function load(dir, name) {
  const entry = join(root, `${name}.mjs`);
  const source = readFileSync(join(dir, "build/entrypoint.mjs"), "utf8");
  const wasm = join(dir, "build/worker.wasm");
  writeFileSync(
    entry,
    `${source
      .replace(
        'import module from "./worker.wasm";',
        () => `import { readFileSync } from "node:fs"
const module = new WebAssembly.Module(readFileSync(${JSON.stringify(wasm)}))`,
      )
      .replace(
        "      const state = packet.subarray(4, 4 + n)",
        "      const state = packet.subarray(4, 4 + n)\n      globalThis.__bloodResumeState?.(state)",
      )}\nexport { invocations }\n`,
  );
  const { default: worker, invocations } = await import(pathToFileURL(entry));
  assert.equal(worker.AI, undefined);
  assert.equal(worker.VECTORS, undefined);
  async function call(path, env, init = {}) {
    const method = init.method ?? "POST";
    const response = await worker.fetch(
      new Request(`https://test.invalid${path}`, { method }),
      env,
      {
        waitUntil() {},
      },
    );
    return { status: response.status, text: await response.text() };
  }
  return { worker, invocations, call };
}

try {
  const buildEnv = { ...process.env };
  delete buildEnv.BLOOD_DB;
  stageWorkspace(root);
  rmSync(join(root, "workers/pkg/worker_build/build"), { recursive: true, force: true });
  mkdirSync(join(app, "src"), { recursive: true });
  cpSync("fixtures/ai_vectorize.blood.in", join(app, "src/main.blood"));
  writeFileSync(
    join(app, "package.blood"),
    `Package {
    name: "ai_vectorize_probe"
    deps: [Dep { name: "worker", caps: [] }, ${dependency("web_sys")}]
    caps: []
    src: "src"
}`,
  );
  writeFileSync(
    join(app, "wrangler.json"),
    JSON.stringify({
      ai: { binding: "AI" },
      vectorize: [{ binding: "VECTORS", index_name: "probe-index" }],
    }),
  );
  for (const args of [
    ["types", "--strict"],
    ["ai_vectorize_probe.fetch", "--typed", "--strict"],
  ])
    execFileSync("blood", ["run", "worker_build", "--", ...args], {
      cwd: app,
      stdio: "inherit",
      env: buildEnv,
    });
  assert.doesNotMatch(readFileSync(join(app, "src/ext/bindings.blood"), "utf8"), /probe-index/);

  for (const method of ["debug", "log", "info", "warn", "error"]) {
    originalConsole.set(method, console[method]);
    console[method] = (...args) => logs.push(args);
  }
  globalThis.setTimeout = (fn, ms, ...args) => {
    let id;
    const wrapped = (...callArgs) => {
      activeTimers.delete(id);
      return fn(...callArgs);
    };
    id = realSetTimeout(wrapped, ms, ...args);
    activeTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    activeTimers.delete(id);
    return realClearTimeout(id);
  };

  const probe = await load(app, "probe");
  const assertClean = () => {
    assert.equal(probe.invocations.size, 0, "invocation state must be cleaned up");
    assert.equal(activeTimers.size, 0, "operation timers must be cleared");
  };
  async function check(path, env, status, text, init) {
    const result = await probe.call(path, env, init);
    assert.equal(result.status, status, `${path}: ${result.text}`);
    assert.equal(result.text, text, path);
    assertClean();
    return result;
  }
  function aiBinding(run) {
    return { run };
  }
  function vectorizeBinding(handlers = {}) {
    return {
      query: handlers.query ?? (() => Promise.resolve({ matches: [], count: 0 })),
      upsert: handlers.upsert ?? (() => Promise.resolve({ mutationId: "m-1" })),
      deleteByIds: handlers.deleteByIds ?? (() => Promise.resolve({ mutationId: "m-2" })),
    };
  }
  function recordingAI(handler) {
    return aiBinding(async (...args) => {
      calls.push(["ai", ...args]);
      return await handler(...args);
    });
  }
  function recordingVectorize(handlers) {
    return vectorizeBinding({
      query: handlers.query
        ? async (...args) => {
            calls.push(["query", ...args]);
            return await handlers.query(...args);
          }
        : undefined,
      upsert: handlers.upsert
        ? async (...args) => {
            calls.push(["upsert", ...args]);
            return await handlers.upsert(...args);
          }
        : undefined,
      deleteByIds: handlers.deleteByIds
        ? async (...args) => {
            calls.push(["delete", ...args]);
            return await handlers.deleteByIds(...args);
          }
        : undefined,
    });
  }

  // Successful, bounded AI calls and normalized arguments.
  const chatEnv = {
    AI: recordingAI(() => Promise.resolve({ response: "private output" })),
  };
  await check("/chat", chatEnv, 200, "text:private output");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], "@cf/meta/llama-3.1-8b-instruct");
  assert.deepEqual(calls[0][2], { messages: [{ role: "user", content: "private prompt" }] });
  assert.ok(calls[0][3].signal instanceof AbortSignal);
  calls.length = 0;

  const embedding = Array.from({ length: 768 }, (_, i) => (i % 3) * 0.25);
  const embedEnv = {
    AI: recordingAI(() =>
      Promise.resolve({
        shape: [2, 768],
        pooling: "mean",
        data: [embedding, embedding.map((v) => v + 1)],
      }),
    ),
  };
  await check("/embed", embedEnv, 200, "embeddings:2:768");
  assert.equal(calls[0][1], "@cf/baai/bge-base-en-v1.5");
  assert.deepEqual(calls[0][2], { text: ["private text one", "private text two"] });
  assert.ok(calls[0][3].signal instanceof AbortSignal);
  calls.length = 0;

  const vector = [0.25, 0.5, 0.75, 1];
  const upsertEnv = {
    VECTORS: recordingVectorize({
      upsert: () => Promise.resolve({ mutationId: "mutation-1" }),
    }),
  };
  await check("/upsert", upsertEnv, 200, "mutation:mutation-1");
  assert.deepEqual(calls[0], [
    "upsert",
    [
      {
        id: "vec-a",
        values: [0.5, 0.5, 0.5, 0.5],
        namespace: "demo",
        metadata: { tag: "example" },
      },
    ],
  ]);
  calls.length = 0;

  const queryEnv = {
    VECTORS: recordingVectorize({
      query: () =>
        Promise.resolve({
          count: 2,
          matches: [
            {
              id: "vec-a",
              score: 0.75,
              namespace: "demo",
              metadata: { tag: "example" },
              values: [0.1, 0.2, 0.3, 0.4],
            },
            {
              id: "vec-b",
              score: 0.5,
              namespace: "demo",
              metadata: { tag: "other", count: 2, ok: false, labels: ["a", "b"] },
              values: [0.4, 0.3, 0.2, 0.1],
            },
          ],
        }),
    }),
  };
  await check("/query", queryEnv, 200, 'query:2:vec-a:0.75:demo:{"tag":"example"}:4');
  assert.deepEqual(calls[0][0], "query");
  assert.deepEqual(calls[0][1], vector);
  assert.deepEqual(calls[0][2], {
    topK: 2,
    returnValues: true,
    returnMetadata: "all",
    namespace: "demo",
    filter: { tag: "example" },
  });
  calls.length = 0;

  const deleteEnv = {
    VECTORS: recordingVectorize({
      deleteByIds: () => Promise.resolve({ mutationId: "mutation-2" }),
    }),
  };
  await check("/delete", deleteEnv, 200, "mutation:mutation-2");
  assert.deepEqual(calls[0], ["delete", ["vec-a", "vec-b"]]);
  calls.length = 0;

  // Bindings are independent: neither service requires the other.
  await check("/chat", { AI: chatEnv.AI }, 200, "text:private output");
  calls.length = 0;
  await check("/upsert", { VECTORS: upsertEnv.VECTORS }, 200, "mutation:mutation-1");
  calls.length = 0;

  // Missing, wrong-family, inaccessible and malformed binding objects.
  await check("/chat", {}, 404, "missing");
  await check("/upsert", {}, 404, "missing");
  await check("/chat", { AI: vectorizeBinding() }, 409, "wrong");
  await check("/upsert", { VECTORS: aiBinding(() => Promise.resolve({})) }, 409, "wrong");
  await check("/missing-ai", { AI: chatEnv.AI, VECTORS: vectorizeBinding() }, 404, "missing");
  await check(
    "/missing-vectorize",
    { AI: chatEnv.AI, VECTORS: vectorizeBinding() },
    404,
    "missing",
  );
  await check("/chat", Object.create({ AI: chatEnv.AI }), 404, "missing");
  await check("/chat", { AI: { run: 1 } }, 409, "wrong");
  await check("/upsert", { VECTORS: { query() {}, upsert() {} } }, 409, "wrong");
  await check("/upsert", { VECTORS: "not-an-index" }, 409, "wrong");
  {
    const env = {};
    Object.defineProperty(env, "AI", {
      enumerable: true,
      get() {
        throw new Error("private getter failure");
      },
    });
    await check("/chat", env, 503, "unavailable");
  }
  {
    const env = {};
    Object.defineProperty(env, "VECTORS", {
      enumerable: true,
      get() {
        throw new Error("private vector getter failure");
      },
    });
    await check("/upsert", env, 503, "unavailable");
  }
  await check(
    "/chat",
    new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error("private descriptor failure");
        },
      },
    ),
    503,
    "unavailable",
  );

  // Local validation fails before touching any binding or recording input.
  for (const [path, status, text] of [
    ["/invalid/chat-empty", 400, "invalid"],
    ["/invalid/chat-role", 400, "invalid"],
    ["/invalid/chat-long", 413, "limit"],
    ["/invalid/timeout-zero", 400, "invalid"],
    ["/invalid/embed-empty", 400, "invalid"],
    ["/invalid/embed-many", 413, "limit"],
    ["/invalid/upsert-empty", 400, "invalid"],
    ["/invalid/upsert-dims", 413, "limit"],
    ["/invalid/upsert-mismatch", 400, "invalid"],
    ["/invalid/upsert-nonfinite", 400, "invalid"],
    ["/invalid/upsert-metadata", 400, "invalid"],
    ["/invalid/upsert-metadata-size", 413, "limit"],
    ["/invalid/upsert-metadata-duplicate", 400, "invalid"],
    ["/invalid/query-dim", 400, "invalid"],
    ["/invalid/query-topk", 413, "limit"],
    ["/invalid/query-topk-indexed", 413, "limit"],
    ["/invalid/query-filter", 400, "invalid"],
    ["/invalid/query-filter-duplicate", 400, "invalid"],
    ["/invalid/query-filter-op-duplicate", 400, "invalid"],
    ["/invalid/delete-empty", 400, "invalid"],
  ]) {
    const touched = {
      get AI() {
        throw new Error("should not inspect AI");
      },
      get VECTORS() {
        throw new Error("should not inspect VECTORS");
      },
    };
    await check(path, touched, status, text);
  }
  assert.equal(calls.length, 0);

  // Service errors and malformed AI outputs map to categories without logs.
  for (const run of [
    () => {
      throw new Error("private sync failure");
    },
    () => Promise.reject(new Error("private async failure")),
  ]) {
    await check("/chat", { AI: aiBinding(run) }, 503, "unavailable");
    await check("/embed", { AI: aiBinding(run) }, 503, "unavailable");
  }
  for (const result of [
    undefined,
    null,
    "text",
    [],
    {},
    { response: 1 },
    { response: null },
    { data: [] },
    { data: [embedding] },
    { data: [embedding, Array.from({ length: 767 }, () => 0.5)] },
    { data: [embedding, Array.from({ length: 769 }, () => 0.5)] },
    { data: [embedding, Array.from({ length: 768 }, () => Number.NaN)] },
    { data: [embedding, Array.from({ length: 768 }, () => Number.POSITIVE_INFINITY)] },
    { data: [embedding, Array.from({ length: 768 }, () => "0.5")] },
    { data: [embedding, embedding], shape: [1, 768] },
    { data: [embedding, embedding], shape: [2, 767] },
    { data: [embedding, embedding], shape: [2] },
    { data: [embedding, embedding], shape: "2x768" },
    { data: [embedding, embedding], shape: [2, 768], pooling: "max" },
    { shape: [2, 768] },
  ]) {
    await check("/chat", { AI: aiBinding(() => Promise.resolve(result)) }, 400, "invalid");
    await check("/embed", { AI: aiBinding(() => Promise.resolve(result)) }, 400, "invalid");
  }
  await check(
    "/chat",
    { AI: aiBinding(() => Promise.resolve({ response: "x".repeat(32769) })) },
    413,
    "limit",
  );
  await check(
    "/chat",
    { AI: aiBinding(() => Promise.resolve({ response: "x".repeat(32768) })) },
    200,
    `text:${"x".repeat(32768)}`,
  );
  await check(
    "/embed",
    {
      AI: aiBinding(() =>
        Promise.resolve({
          shape: [2, 768],
          data: [embedding, embedding.map(() => 0.5)],
        }),
      ),
    },
    200,
    "embeddings:2:768",
  );

  // Vectorize service errors and malformed mutation/query results.
  for (const handler of [
    () => {
      throw new Error("private upsert throw");
    },
    () => Promise.reject(new Error("private upsert reject")),
  ]) {
    await check("/upsert", { VECTORS: vectorizeBinding({ upsert: handler }) }, 503, "unavailable");
    await check(
      "/delete",
      { VECTORS: vectorizeBinding({ deleteByIds: handler }) },
      503,
      "unavailable",
    );
  }
  for (const result of [
    undefined,
    null,
    {},
    { mutationId: "" },
    { mutationId: 1 },
    { mutationId: "m".repeat(257) },
    { ids: ["vec-a"], count: 1 },
  ]) {
    await check(
      "/upsert",
      { VECTORS: vectorizeBinding({ upsert: () => Promise.resolve(result) }) },
      400,
      "invalid",
    );
    await check(
      "/delete",
      { VECTORS: vectorizeBinding({ deleteByIds: () => Promise.resolve(result) }) },
      400,
      "invalid",
    );
  }

  for (const handler of [
    () => {
      throw new Error("private query throw");
    },
    () => Promise.reject(new Error("private query reject")),
  ])
    await check("/query", { VECTORS: vectorizeBinding({ query: handler }) }, 503, "unavailable");
  await check(
    "/query",
    { VECTORS: vectorizeBinding({ query: () => Promise.resolve(undefined) }) },
    400,
    "invalid",
  );
  for (const result of [
    {},
    { matches: [], count: 1 },
    { matches: [{ id: "a", score: 1, values: [1, 2, 3, 4] }], count: 3 },
    {
      count: 2,
      matches: [
        { id: "a", score: 1, values: [1, 2, 3, 4] },
        { id: "", score: 1, values: [1, 2, 3, 4] },
      ],
    },
    {
      count: 2,
      matches: [
        { id: "a", score: 1, values: [1, 2, 3, 4] },
        { id: "b", score: "high", values: [1, 2, 3, 4] },
      ],
    },
    {
      count: 2,
      matches: [
        { id: "a", score: 1, values: [1, 2, 3, 4] },
        { id: "b", score: Number.NaN, values: [1, 2, 3, 4] },
      ],
    },
    {
      count: 2,
      matches: [
        { id: "a", score: 1, values: [1, 2, 3, 4] },
        { id: "b", score: 1, values: [1, 2, 3, 4], metadata: [] },
      ],
    },
    {
      count: 2,
      matches: [
        { id: "a", score: 1, values: [1, 2, 3, 4] },
        { id: "b", score: 1, values: [1, 2, 3] },
      ],
    },
    {
      count: 2,
      matches: [
        { id: "a", score: 1, values: [1, 2, 3, 4] },
        { id: "b", score: 1, values: [1, 2, 3, Number.POSITIVE_INFINITY] },
      ],
    },
    {
      count: 2,
      matches: [
        { id: "a", score: 1, values: [1, 2, 3, 4] },
        { id: "b", score: 1 },
      ],
    },
    {
      count: 2,
      matches: [
        { id: "a", score: 1, values: [1, 2, 3, 4] },
        { id: "b", score: 1, values: [1, 2, 3, 4], namespace: "n".repeat(65) },
      ],
    },
    {
      count: 1,
      matches: [{ id: "a", score: 1, values: [1, 2, 3, 4], metadata: {} }],
    },
    {
      count: 1,
      matches: [{ id: "a", score: 1, values: [1, 2, 3, 4], metadata: { tag: Number.NaN } }],
    },
    {
      count: 1,
      matches: [
        {
          id: "a",
          score: 1,
          values: [1, 2, 3, 4],
          metadata: { tag: Number.POSITIVE_INFINITY },
        },
      ],
    },
    {
      count: 1,
      matches: [{ id: "a", score: 1, values: [1, 2, 3, 4], metadata: { tag: [Number.NaN] } }],
    },
    {
      count: 1,
      matches: [{ id: "a", score: 1, values: [1, 2, 3, 4], metadata: { tag: null } }],
    },
    {
      count: 1,
      matches: [{ id: "a", score: 1, values: [1, 2, 3, 4], metadata: { tag: { nested: true } } }],
    },
    {
      count: 1,
      matches: [{ id: "a", score: 1, values: [1, 2, 3, 4], metadata: { tag: [1] } }],
    },
    {
      count: 1,
      matches: [{ id: "a", score: 1, values: [1, 2, 3, 4], metadata: { tag: "s".repeat(1025) } }],
    },
    {
      count: 1,
      matches: [
        {
          id: "a",
          score: 1,
          values: [1, 2, 3, 4],
          metadata: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, "v"])),
        },
      ],
    },
  ]) {
    await check(
      "/query",
      { VECTORS: vectorizeBinding({ query: () => Promise.resolve(result) }) },
      400,
      "invalid",
    );
  }
  await check(
    "/query",
    {
      VECTORS: vectorizeBinding({
        query: () =>
          Promise.resolve({
            count: 2,
            matches: [
              { id: "a", score: 1, values: [1, 2, 3, 4] },
              {
                id: "b",
                score: 1,
                values: [1, 2, 3, 4],
                metadata: Object.fromEntries(
                  Array.from({ length: 11 }, (_, i) => [`k${i}`, "m".repeat(1000)]),
                ),
              },
            ],
          }),
      }),
    },
    413,
    "limit",
  );
  await check(
    "/query",
    {
      VECTORS: vectorizeBinding({
        query: () => Promise.resolve({ matches: [], count: 0 }),
      }),
    },
    200,
    "query:0",
  );

  // Deferred resolution stays pending; short timeouts abort AI and clear timers.
  {
    const gate = Promise.withResolvers();
    const pending = probe.call("/chat", { AI: aiBinding(() => gate.promise) });
    await tick();
    assert.equal(activeTimers.size, 1);
    gate.resolve({ response: "later" });
    const result = await pending;
    assert.equal(result.status, 200);
    assert.equal(result.text, "text:later");
    assertClean();
  }
  {
    let signal;
    const gate = Promise.withResolvers();
    const pending = probe.call("/chat-timeout", {
      AI: aiBinding((model, input, options) => {
        signal = options.signal;
        return gate.promise;
      }),
    });
    await tick();
    const result = await pending;
    assert.equal(result.status, 504);
    assert.equal(result.text, "timeout");
    assert.ok(signal instanceof AbortSignal && signal.aborted);
    assertClean();
    gate.reject(new Error("private late rejection"));
    await tick();
    assertClean();
  }
  {
    const gate = Promise.withResolvers();
    const pending = probe.call("/chat-timeout", { AI: aiBinding(() => gate.promise) });
    await tick();
    const result = await pending;
    assert.equal(result.status, 504);
    assert.equal(result.text, "timeout");
    assertClean();
    gate.resolve({ response: "late success" });
    await tick();
    assertClean();
  }
  {
    const gate = Promise.withResolvers();
    const pending = probe.call("/query-timeout", {
      VECTORS: vectorizeBinding({ query: () => gate.promise }),
    });
    await tick();
    const result = await pending;
    assert.equal(result.status, 504);
    assert.equal(result.text, "timeout");
    assertClean();
    gate.reject(new Error("private late vector rejection"));
    await tick();
    assertClean();
  }

  // The checked-in opt-in example compiles and uses both bindings separately.
  const exampleDir = resolve("examples/ai-vectorize");
  assert.ok(
    existsSync(join(exampleDir, "build/entrypoint.mjs")),
    "Build examples/ai-vectorize first",
  );
  const example = await load(exampleDir, "example");
  const exampleCalls = [];
  const searchEmbedding = Array.from({ length: 768 }, (_, i) =>
    i === 0 ? 0.375 : i === 767 ? -0.625 : i % 4 === 0 ? 0.125 : -0.25,
  );
  const exampleAI = {
    run: async (model, input, options) => {
      exampleCalls.push(["ai", model, input]);
      assert.ok(options.signal instanceof AbortSignal);
      if (model === "@cf/baai/bge-base-en-v1.5") {
        if (input.text[0] === "first example text" && input.text.length === 1)
          return { shape: [1, 768], pooling: "mean", data: [searchEmbedding] };
        return {
          shape: [2, 768],
          pooling: "mean",
          data: input.text.map(() => Array.from({ length: 768 }, () => 0.125)),
        };
      }
      return { response: "example output" };
    },
  };
  const exampleVectors = {
    upsert: async (vectors) => {
      exampleCalls.push(["upsert", vectors]);
      return { mutationId: "example-mutation" };
    },
    query: async (vector, options) => {
      exampleCalls.push(["query", vector, options]);
      return {
        count: 1,
        matches: [
          {
            id: "example-a",
            score: 0.5,
            metadata: { kind: "example" },
            values: Array.from({ length: 768 }, () => 0.125),
          },
        ],
      };
    },
    deleteByIds: async (ids) => {
      exampleCalls.push(["delete", ids]);
      return { mutationId: "example-delete" };
    },
  };
  async function checkExample(path, env, status, text, method = "POST") {
    const result = await example.call(path, env, { method });
    assert.equal(result.status, status, `${path}: ${result.text}`);
    assert.equal(result.text, text, path);
    assert.equal(example.invocations.size, 0);
  }
  await checkExample("/infer", { AI: exampleAI }, 200, "inferred");
  assert.deepEqual(exampleCalls.splice(0), [
    [
      "ai",
      "@cf/meta/llama-3.1-8b-instruct",
      { messages: [{ role: "user", content: "Reply with a short confirmation." }] },
    ],
  ]);
  await checkExample("/embed", { AI: exampleAI }, 200, "embedded:2");
  assert.deepEqual(exampleCalls.splice(0)[0][1], "@cf/baai/bge-base-en-v1.5");
  await checkExample("/vectors/upsert", { VECTORS: exampleVectors }, 200, "mutated");
  assert.deepEqual(exampleCalls.splice(0)[0][1], [
    {
      id: "example-a",
      values: Array.from({ length: 768 }, () => 0.125),
      metadata: { kind: "example" },
    },
  ]);
  await checkExample("/vectors/query", { VECTORS: exampleVectors }, 200, "matches:1");
  assert.deepEqual(exampleCalls.splice(0), [
    [
      "query",
      Array.from({ length: 768 }, () => 0.125),
      {
        topK: 3,
        returnValues: true,
        returnMetadata: "all",
      },
    ],
  ]);
  await checkExample("/vectors/delete", { VECTORS: exampleVectors }, 200, "mutated");
  assert.deepEqual(exampleCalls.splice(0), [["delete", ["example-a"]]]);

  // Inference -> vector query forwards the exact returned embedding across
  // resumes while keeping inputs and embeddings out of continuation state.
  globalThis.__bloodResumeState = (state) => resumeStates.push(new TextDecoder().decode(state));
  resumeStates.length = 0;
  await checkExample("/search", { AI: exampleAI, VECTORS: exampleVectors }, 200, "matches:1");
  assert.equal(resumeStates.length, 2);
  assert.equal(resumeStates[0], '{"stage":"search","ticket":6}');
  assert.equal(resumeStates[1], '{"stage":"search-reply","ticket":6}');
  for (const state of resumeStates) {
    assert.ok(state.length < 64);
    assert.ok(!state.includes("first example text"));
    assert.ok(!state.includes("0.375"));
    assert.ok(!state.includes("0.125"));
    assert.ok(!state.includes("-0.625"));
  }
  const searchCalls = exampleCalls.splice(0);
  assert.equal(searchCalls.length, 2);
  assert.equal(searchCalls[0][0], "ai");
  assert.equal(searchCalls[0][1], "@cf/baai/bge-base-en-v1.5");
  assert.deepEqual(searchCalls[0][2], { text: ["first example text"] });
  assert.equal(searchCalls[1][0], "query");
  assert.deepEqual(searchCalls[1][1], searchEmbedding);
  assert.deepEqual(searchCalls[1][2], { topK: 3, returnValues: false, returnMetadata: "all" });
  await checkExample("/search", { AI: exampleAI }, 404, "missing_binding");
  assert.deepEqual(
    exampleCalls.splice(0).map((entry) => entry[0]),
    ["ai"],
  );
  globalThis.__bloodResumeState = undefined;
  await checkExample("/infer", {}, 404, "missing_binding");
  await checkExample("/infer", { AI: { run: 1 } }, 409, "wrong_binding");
  await checkExample("/infer", { AI: exampleAI }, 405, "POST required", "GET");
  await checkExample("/unknown", { AI: exampleAI }, 404, "not_found");

  assert.equal(calls.length, 0);
  assert.equal(logs.length, 0, "AI and Vectorize paths must stay silent");
} finally {
  globalThis.__bloodResumeState = undefined;
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  for (const [method, fn] of originalConsole) console[method] = fn;
  rmSync(root, { recursive: true, force: true });
}
console.log(
  "Offline AI and Vectorize bounds, timeouts, malformed outputs, cleanup and redaction passed",
);
