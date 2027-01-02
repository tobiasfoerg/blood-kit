// Local host contract, with no Worker deployment or mail delivery.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const adapter = readFileSync(
  new URL("../pkg/worker_build/entrypoint.mjs", import.meta.url),
  "utf8",
);
const source = adapter.slice(
  adapter.indexOf("function emailInput"),
  adapter.indexOf("function queueInput"),
);
const js = `const encoder = new TextEncoder();\n${source}\nexport { emailInput, forwardEmail, rejectEmail }`;
const { emailInput, forwardEmail, rejectEmail } = await import(
  `data:text/javascript;base64,${Buffer.from(js).toString("base64")}`
);
const registry = { nextSource: 1, downloads: new Map() };
const input = (message) => JSON.parse(new TextDecoder().decode(emailInput(message, registry)));
const envelope = { from: "sender@example.invalid", to: "test@example.invalid" };
const headers = new Headers({ Subject: "test" });
const raw = new Blob([Uint8Array.of(0, 255, 13, 10)]).stream();
assert.deepEqual(input({ ...envelope, headers, rawSize: 4, raw }), {
  ...envelope,
  headers: [["subject", "test"]],
  raw_size: 4,
  source: 1,
  can_be_forwarded: null,
});
assert.equal(raw.locked, false);
assert.equal(registry.downloads.get(1), raw);
for (const rawSize of [-1, 25 * 1024 * 1024 + 1])
  assert.throws(() => input({ ...envelope, headers, rawSize }));
assert.throws(() =>
  input({ ...envelope, headers: [["subject", "a".repeat(65536)]], rawSize: 65537 }),
);
assert.equal(registry.downloads.size, 1);

// Check the generated handler opens the host source and reads through EOF.
const dir = "examples/events/build";
const code = readFileSync(`${dir}/entrypoint.mjs`, "utf8").replace(
  'import module from "./worker.wasm";',
  `
  import { readFileSync } from "node:fs"
  const module = new WebAssembly.Module(readFileSync("${dir}/worker.wasm"))
`,
);
const worker = (await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`))
  .default;
const read = (size, stream) =>
  worker.email(
    {
      ...envelope,
      headers: new Headers({ Subject: "read" }),
      rawSize: size,
      raw: stream,
    },
    {},
    {
      waitUntil(task) {
        task.catch(() => {});
      },
    },
  );
await read(4, raw);
assert.equal(raw.locked, false);
assert.equal((await raw.getReader().read()).done, true);
await read(131073, new Blob([new Uint8Array(131073)]).stream());
await assert.rejects(read(3, new Blob(["a"]).stream()), /handler failed/);
await assert.rejects(read(0, new Blob(["a"]).stream()), /handler failed/);

const calls = [];
const trigger = {
  setReject(reason) {
    calls.push(reason);
  },
  async forward(to) {
    calls.push(to);
  },
};
const scope = { kind: "email", trigger };
const op = { to: "verified@example.invalid", error: 0 };
assert.equal(rejectEmail({ kind: "fetch", trigger }, "test"), 15);
assert.deepEqual(await forwardEmail({ kind: "queue", trigger }, op), { code: 15 });
assert.deepEqual(await forwardEmail(scope, { error: 15 }), { code: 15 });
for (const reason of ["", " ", "a\r\nb", "a".repeat(257)])
  assert.equal(rejectEmail(scope, reason), 8);
for (const to of ["", "not-mail", "a@b,c@d", "a@b\n", "a@b\r\nBcc:c@d"]) {
  assert.deepEqual(await forwardEmail(scope, { to }), { code: 8 });
}
const failed = {
  kind: "email",
  trigger: {
    async forward() {
      throw Error("private detail");
    },
  },
};
assert.deepEqual(await forwardEmail(failed, op), { code: 9 });
const rejected = { ...scope };
assert.equal(rejectEmail(rejected, "test"), 0);
assert.deepEqual(await forwardEmail(rejected, op), { code: 16 });
assert.deepEqual(await forwardEmail(scope, op), { code: 0 });
assert.equal(rejectEmail(scope, "test"), 16);
assert.deepEqual(calls, ["test", op.to]);
