import { createHost } from "../../host/index.mjs";
import { symbols } from "../../host/generated.mjs";

const grants = ["URL", "URLSearchParams", "Headers", "TextEncoder"];
const cases = [
  "URL and live params",
  "Headers",
  "TextEncoder",
  "byte transfers and limits",
  "invalid handles",
  "expired handle",
  ...grants.map((name) => `denied ${name}`),
  "EventTarget",
  "Streams",
];

function check(ok, label) {
  if (!ok) throw new Error(label);
}

function throws(callback, pattern) {
  try {
    callback();
  } catch (error) {
    if (pattern.test(error.message)) return;
    throw error;
  }
  throw new Error(`expected ${pattern}`);
}

async function load(file) {
  const module = await WebAssembly.compileStreaming(fetch(`/out/${file}.wasm`));
  const imports = WebAssembly.Module.imports(module);
  check(
    imports.length === symbols.length &&
      symbols.every((name) =>
        imports.some(
          (item) => item.module === "env" && item.kind === "function" && item.name === name,
        ),
      ),
    `${file}: unexpected Wasm import surface`,
  );
  return module;
}

function instance(module, capabilities = grants) {
  const host = createHost({ memory: () => wasm.memory, capabilities });
  const calls = new Set();
  const env = Object.fromEntries(
    symbols.map((name) => [
      name,
      (...args) => {
        calls.add(name);
        return host.imports[name](...args);
      },
    ]),
  );
  const wasm = new WebAssembly.Instance(module, { env }).exports;
  return { host, wasm, calls };
}

// Require actual calls inside the example, independent of the JS oracle.
function example(module) {
  const { host, wasm, calls } = instance(module);
  const seen = new Set();
  const restore = [];
  try {
    for (const [type, key] of [
      [URL, "origin"],
      [URLSearchParams, "append"],
      [Headers, "get"],
      [TextEncoder, "encode"],
    ]) {
      const target = type.prototype;
      const original = Object.getOwnPropertyDescriptor(target, key);
      const field = original.get ? "get" : "value";
      Object.defineProperty(target, key, {
        ...original,
        [field](...args) {
          // Ignore the bridge's internal UTF-8 conversion of string results.
          if (type !== TextEncoder || args[0] === "a😀") seen.add(type.name);
          return Reflect.apply(original[field], this, args);
        },
      });
      restore.push(() => Object.defineProperty(target, key, original));
    }
    check(host.run(wasm.web_example) === 1, "web_example failed");
    for (const name of grants) check(seen.has(name), `no native ${name} call`);
    for (const name of symbols) check(calls.has(name), `unused import ${name}`);
  } finally {
    for (const reset of restore) reset();
  }
}

// Compare the listener order, cancellation and separately reported error.
// The browser reports exceptions during dispatch; Blood returns them at the end.
function eventTrace() {
  const target = new EventTarget();
  const event = new Event("x", { cancelable: true });
  const raised = new Error("raised");
  let errors = 0;
  const report = (e) => {
    if (e.error === raised) {
      e.preventDefault();
      errors++;
    }
  };
  let trace = "";
  target.addEventListener(
    "x",
    () => {
      trace += "1";
      try {
        target.dispatchEvent(event);
      } catch (error) {
        if (error.name !== "InvalidStateError") throw error;
        trace += "2";
      }
      if (target.dispatchEvent(new Event("x"))) trace += "5";
      throw raised;
    },
    { once: true },
  );
  function stop(e) {
    trace += "3";
    e.stopPropagation();
    e.preventDefault();
  }
  target.addEventListener("x", stop);
  target.addEventListener("x", stop);
  target.addEventListener("x", (e) => {
    trace += "4";
    e.stopImmediatePropagation();
  });
  target.addEventListener("x", (e) => stop(e));
  self.addEventListener("error", report);
  try {
    if (!target.dispatchEvent(event) && event.defaultPrevented) trace += "6";
    if (errors === 1) trace += "7";
    return Number(trace);
  } finally {
    self.removeEventListener("error", report);
  }
}

async function streamStates() {
  let states = 0;
  const gate = Promise.withResolvers();
  let received;
  let closed = false;
  const sink = new WritableStream(
    {
      write(chunk) {
        received = chunk;
        return gate.promise;
      },
      close() {
        closed = true;
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 2 }),
  );
  const writer = sink.getWriter();
  if (sink.locked && writer.desiredSize === 2) states += 1;
  const pending = writer.write(Uint8Array.of(1, 2));
  let ready = false;
  const resumed = writer.ready.then(() => {
    ready = true;
  });
  await Promise.resolve();
  if (!ready && writer.desiredSize === 0) states += 2;
  gate.resolve();
  await Promise.all([pending, resumed]);
  if (
    ready &&
    writer.desiredSize === 2 &&
    received.length === 2 &&
    received[0] === 1 &&
    received[1] === 2
  )
    states += 4;
  await writer.close();
  writer.releaseLock();
  if (closed && !sink.locked) states += 8;

  const failure = new Error("transform failed");
  const source = new ReadableStream({
    start(c) {
      c.enqueue(Uint8Array.of(3));
      c.close();
    },
  });
  const transform = new TransformStream({
    transform() {
      throw failure;
    },
  });
  let reason;
  const failed = new WritableStream({
    abort(error) {
      reason = error;
    },
  });
  try {
    await source.pipeThrough(transform).pipeTo(failed);
  } catch (error) {
    if (error !== failure) throw error;
    if (reason === failure && !failed.locked) states += 16;
  }

  let cancelled = false;
  const upstream = new ReadableStream({
    start(c) {
      c.enqueue(Uint8Array.of(4));
    },
    cancel() {
      cancelled = true;
    },
  });
  const stopped = new WritableStream();
  await stopped.abort("sink stop");
  try {
    await upstream.pipeTo(stopped);
  } catch (error) {
    if (error !== "sink stop") throw error;
    if (cancelled && !upstream.locked && !stopped.locked) states += 32;
  }
  return states;
}

function run({ host, wasm }, which, id = 0) {
  const label = cases[which];
  try {
    check(host.run(() => wasm.web_test(which, id)) === 1, "unexpected HostError");
  } catch (error) {
    throw new Error(`${label}: ${error}`);
  }
}

function stringTransfers() {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const host = createHost({ memory: () => memory, capabilities: ["URL", "URLSearchParams"] });
  const api = host.imports;
  const encoder = new TextEncoder();
  const values = ["", "\0\x7f", "a".repeat(128), "a".repeat(129), "a".repeat(127) + "é", "😀"];
  for (const text of values) {
    host.run(() => {
      const input = encoder.encode(`https://example.org/?q=${encodeURIComponent(text)}`);
      const bytes = new Uint8Array(memory.buffer);
      bytes.set(input);
      const params = api.web_url_search_params(api.web_url_new(0, input.length));
      bytes[0] = "q".charCodeAt(0);
      const id = api.web_url_search_params_get(params, 0, 1);
      const expected = encoder.encode(text);
      const n = expected.length;
      check(api.web_length(id) === n, "wrong UTF-8 length");
      check(api.web_read(id, 0, n + 1) === -5, "wrong length accepted");
      check(api.web_read(id, bytes.length + 1, n) === -5, "bad destination accepted");
      memory.grow(1);
      const out = new Uint8Array(memory.buffer, 0, n + 2);
      out.fill(255);
      check(api.web_read(id, 1, n) === n, "retry after memory growth failed");
      check(out[0] === 255 && out[n + 1] === 255, "write outside destination");
      check(
        expected.every((byte, i) => byte === out[i + 1]),
        "wrong UTF-8 bytes",
      );
      check(api.web_read(id, 1, n) === -2, "transfer reused");
    });
  }
}

export async function bindings() {
  stringTransfers();
  const [demo, suite] = await Promise.all([load("example"), load("browser")]);
  example(demo);
  example(demo);
  const first = instance(suite);
  const second = instance(suite);
  for (let which = 0; which < 5; which++) run(first, which);
  run(first, 10, eventTrace());
  run(first, 11, await streamStates());
  for (const [i, name] of grants.entries()) {
    const allowed = grants.filter((g) => g !== name);
    const { host, wasm, calls } = instance(demo, allowed);
    const denied = [
      "web_url_new",
      "web_url_search_params",
      "web_headers_new",
      "web_text_encoder_new",
    ][i];
    check(host.run(wasm.web_example) === 0 && calls.has(denied), `example without ${name}`);
    run(instance(suite, allowed), 6 + i);
  }
  const { host, wasm } = first;
  const api = host.imports;
  throws(() => createHost({ capabilities: ["unknown"] }), /Unknown/);
  const id = host.run(() => {
    const live = api.web_headers_new();
    run(second, 5, live);
    return live;
  });
  check(api.web_headers_new() === -2, "unscoped import");
  run(first, 5, id);
  let abandoned;
  throws(
    () =>
      host.run(() => {
        abandoned = api.web_headers_new();
        host.run(() => 0);
      }),
    /Nested/,
  );
  run(first, 5, abandoned);
  throws(() => host.run(async () => 1), /synchronous/);
  // Only the embedder can supply an out-of-bounds address or a forged length.
  host.run(() => {
    check(api.web_url_new(wasm.memory.buffer.byteLength, 1) === -5, "bad address accepted");
    check(api.web_url_new(0, 1048577) === -4, "oversized argument accepted");
  });
  return { cases: cases.length, imports: symbols.length };
}
