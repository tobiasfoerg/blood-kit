// Only generated Wasm and controlled in-memory bindings. Never start Wrangler
// or contact a mail service, even when credentials are available.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stageWorkspace } from "../tools/bloods.mjs";

const root = mkdtempSync(join(tmpdir(), "blood-send-email-"));
const app = join(root, "examples/probe");
const from = "private-from@example.invalid";
const to = "private-to@example.invalid";
const message = { from, to, subject: "private-subject", text: "private-text\r\nSecond line." };
const receipt = { messageId: "private-receipt" };
const failure = (code) => Object.assign(new Error("private-exception"), { code });
const logs = [];
const original = new Map();

async function load(dir, name) {
  const entry = join(root, `${name}.mjs`);
  const source = readFileSync(join(dir, "build/entrypoint.mjs"), "utf8");
  const wasm = join(dir, "build/worker.wasm");
  writeFileSync(
    entry,
    source.replace(
      'import module from "./worker.wasm";',
      () => `import { readFileSync } from "node:fs"
    const module = new WebAssembly.Module(readFileSync(${JSON.stringify(wasm)}))`,
    ),
  );
  const worker = (await import(pathToFileURL(entry))).default;
  assert.equal(worker.email, undefined);
  return async (path, env, status, expected, method = "POST") => {
    const request = new Request(`https://test.invalid${path}`, { method });
    const response = await worker.fetch(request, env, { waitUntil() {} });
    assert.equal(response.status, status, path);
    assert.equal(await response.text(), expected, path);
  };
}

try {
  stageWorkspace(root);
  mkdirSync(join(app, "src"), { recursive: true });
  cpSync("examples/send-email/package.blood", join(app, "package.blood"));
  cpSync("fixtures/send_email.blood.in", join(app, "src/main.blood"));
  writeFileSync(
    join(app, "wrangler.json"),
    JSON.stringify({
      send_email: [
        { name: "NOTIFY", destination_address: to },
        { name: "TEAM", allowed_destination_addresses: ["first@example.invalid", to] },
        { name: "SENDER", allowed_sender_addresses: [from] },
        { name: "OPEN" },
      ],
      queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
    }),
  );
  for (const args of [
    ["types", "--strict"],
    ["send_email_demo.fetch", "--typed", "--strict"],
  ])
    execFileSync("blood", ["run", "worker_build", "--", ...args], { cwd: app, stdio: "inherit" });
  assert.doesNotMatch(readFileSync(join(app, "src/ext/bindings.blood"), "utf8"), /@example/);

  const example = await load("examples/send-email", "example");
  const check = await load(app, "probe");
  for (const method of ["debug", "log", "info", "warn", "error"]) {
    original.set(method, console[method]);
    console[method] = (...args) => logs.push(args);
  }

  const calls = [];
  const recording = {
    async send(mail) {
      calls.push(mail);
      return receipt;
    },
  };
  await example("/", { NOTIFY: recording }, 405, "POST required", "GET");
  await example("/", { NOTIFY: recording }, 202, "Accepted ticket 42");
  assert.deepEqual(calls.splice(0), [
    {
      from: "alerts@example.invalid",
      to: "ops@example.invalid",
      subject: "Example alert",
      text: "Ticket 42 is ready.",
    },
  ]);
  const env = {
    NOTIFY: recording,
    TEAM: recording,
    SENDER: recording,
    OPEN: recording,
    JOBS: recording,
    UNKNOWN: recording,
  };
  for (const path of ["/", "/list", "/sender", "/open"]) {
    await check(path, env, 202, "accepted");
    assert.deepEqual(calls.splice(0), [message]);
  }
  await check("/boundary", env, 202, "accepted");
  assert.deepEqual(calls.splice(0), [{ ...message, text: "\t".repeat(65536) }]);
  for (const path of ["/bad-subject", "/bad-from", "/bad-to", "/bad-body"])
    await check(path, env, 400, "invalid");
  await check("/large", env, 413, "limit");
  await check("/denied", env, 403, "recipient");
  await check("/list-denied", env, 403, "recipient");
  await check("/sender-denied", env, 403, "sender");
  await check("/wrong", env, 409, "wrong");
  await check("/undeclared", env, 409, "wrong");
  await check("/", {}, 404, "missing");
  await check("/", Object.create(env), 404, "missing");
  await check("/", { NOTIFY: { send: 1 } }, 409, "wrong");
  await check("/", { NOTIFY: { ...recording, sendBatch() {} } }, 409, "wrong");
  await check("/denied", {}, 403, "recipient");
  const inaccessible = {
    get NOTIFY() {
      throw failure("private-getter");
    },
  };
  await check("/", inaccessible, 503, "unavailable");
  await check("/denied", inaccessible, 403, "recipient");
  assert.equal(calls.length, 0);

  for (const [code, status, text] of [
    ["E_RECIPIENT_NOT_ALLOWED", 403, "recipient"],
    ["E_RECIPIENT_PLAN_RESTRICTED", 403, "recipient"],
    ["E_RECIPIENT_SUPPRESSED", 403, "recipient"],
    ["E_SENDER_NOT_VERIFIED", 403, "sender"],
    ["E_SENDER_DOMAIN_NOT_CONFIGURED", 503, "configuration"],
    ["E_SENDER_DOMAIN_NOT_AVAILABLE", 503, "configuration"],
    ["E_EMAIL_SENDING_NOT_READY", 503, "unavailable"],
    ["E_INTERNAL_SERVER_ERROR", 503, "unavailable"],
    ["E_DAILY_LIMIT_EXCEEDED", 413, "limit"],
    ["E_CONTENT_TOO_LARGE", 413, "limit"],
    ["E_VALIDATION_ERROR", 400, "invalid"],
    ["E_DELIVERY_FAILED", 502, "delivery"],
    ["private-unknown", 502, "delivery"],
  ]) {
    await check(
      "/",
      {
        NOTIFY: {
          async send() {
            throw failure(code);
          },
        },
      },
      status,
      text,
    );
  }
  for (const send of [
    () => {
      throw failure("private-sync");
    },
    async () => {
      throw {
        get code() {
          throw failure("private-code");
        },
      };
    },
    async () => undefined,
    async () => ({ messageId: "" }),
    async () => ({ messageId: 1 }),
  ])
    await check("/", { NOTIFY: { send } }, 502, "delivery");

  // A second binding on resume cannot repeat the side effect, even when
  // the first attempt rejected. Concurrent invocations have separate budgets.
  for (const reject of [false, true]) {
    const gate = Promise.withResolvers();
    const deferred = {
      send(mail) {
        calls.push(mail);
        return gate.promise;
      },
    };
    const pending = check("/repeat", { NOTIFY: deferred, OPEN: recording }, 409, "duplicate");
    await Promise.race([pending, new Promise((resolve) => setImmediate(resolve))]);
    assert.deepEqual(calls.splice(0), [message]);
    await check("/", env, 202, "accepted");
    assert.deepEqual(calls.splice(0), [message]);
    if (reject) gate.reject(failure("E_DELIVERY_FAILED"));
    else gate.resolve(receipt);
    await pending;
    assert.equal(calls.length, 0);
  }
  assert.equal(logs.length, 0, "send paths must stay silent");
} finally {
  for (const [method, fn] of original) console[method] = fn;
  rmSync(root, { recursive: true, force: true });
}
console.log(
  "Offline Send Email framing, policy, errors, redaction and single-attempt resumes passed",
);
