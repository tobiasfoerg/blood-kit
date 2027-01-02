// From workers/: vp run events#build && node tests/tail.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dir = "examples/events/build";
const source = readFileSync(`${dir}/entrypoint.mjs`, "utf8");
// Observe the bytes that actually reach the generated Wasm adapter.
const js = source
  .replace(
    'import module from "./worker.wasm";',
    `
  import { readFileSync } from "node:fs"
  const module = new WebAssembly.Module(readFileSync("${dir}/worker.wasm"))
  export let packet
`,
  )
  .replace(
    "function tailInput(events) {",
    `
  function tailInput(events) { return packet = encodeTail(events) }
  function encodeTail(events) {
`,
  );
const adapter = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
const tail = (events) => adapter.default.tail(events, {}, { waitUntil() {} });
const marker = "synthetic-only";
const opaque = {
  toJSON() {
    throw Error(marker);
  },
  toString() {
    throw Error(marker);
  },
};
const timestamp = 1700000000000;
const empty = {
  event: null,
  eventTimestamp: null,
  scriptName: null,
  outcome: "ok",
  logs: [],
  exceptions: [],
};
const item = {
  scriptName: "example",
  eventTimestamp: timestamp,
  outcome: "exception",
  truncated: true,
  event: {
    request: {
      method: "POST",
      get url() {
        throw Error(marker);
      },
      get headers() {
        throw Error(marker);
      },
      getUnredacted() {
        throw Error(marker);
      },
    },
    response: { status: 202 },
  },
  logs: [{ timestamp, level: "warn", message: [marker, "🌙", 42, true, null, opaque] }],
  exceptions: [
    {
      timestamp,
      name: "Error",
      message: marker,
      get stack() {
        throw Error(marker);
      },
    },
  ],
};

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
  await tail([item, empty]);
  assert(adapter.packet instanceof Uint8Array);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(adapter.packet)), {
    events: [
      {
        script_name: "example",
        event_timestamp: timestamp,
        outcome: "exception",
        truncated: true,
        method: "POST",
        status: 202,
        logs: [
          { timestamp, level: "warn", message: [marker, "🌙", "42", "true", "null", "[omitted]"] },
        ],
        exceptions: [{ timestamp, name: "Error", message: marker }],
      },
      {
        script_name: null,
        event_timestamp: null,
        outcome: "ok",
        truncated: false,
        method: null,
        status: null,
        logs: [],
        exceptions: [],
      },
    ],
  });
  assert(records.some((line) => line.includes("tail events=2 logs=1 exceptions=1")));
  for (const invalid of [
    null,
    [null],
    Array(17).fill(empty),
    [{ ...empty, logs: Array(257) }],
    [{ ...empty, eventTimestamp: 2 ** 53 }],
    [{ ...empty, outcome: "\ud800" }],
    [{ ...empty, logs: [{ timestamp, level: "log", message: Array(65) }] }],
    [
      {
        ...empty,
        get exceptions() {
          throw Error(marker);
        },
      },
    ],
    [{ ...empty, exceptions: [{ timestamp, name: "Error", message: "é".repeat(32768) }] }],
  ]) {
    await assert.rejects(tail(invalid), /^TypeError: Invalid or oversized tail batch$/);
  }
  await tail([]);
  assert(records.some((line) => line.includes("tail events=0 logs=0 exceptions=0")));
  const frame = (type, sequence, invocationId = "one") => ({
    invocationId,
    timestamp: new Date(timestamp),
    sequence,
    event: {
      type,
      info: { type: "fetch" },
      outcome: "ok",
      level: "log",
      get message() {
        throw Error(marker);
      },
    },
  });
  const start = (value) => adapter.default.tailStream(value, {}, {});
  await assert.rejects(start(frame("log", 0)));
  const first = await start(frame("onset", 0));
  const other = await start(frame("onset", 0, "two"));
  await assert.rejects(first(frame("log", 1, "two")));
  await first(frame("log", 1));
  await other(frame("outcome", 1, "two"));
  await first(frame("outcome", 2));
  await assert.rejects(first(frame("log", 3)));
  assert(!records.some((line) => line.includes(marker)));
} finally {
  globalThis.console = output;
}
