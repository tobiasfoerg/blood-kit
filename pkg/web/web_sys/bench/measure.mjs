import { createHost } from "../host/index.mjs";
import { symbols } from "../host/generated.mjs";

const capabilities = ["URL", "URLSearchParams", "Headers", "TextEncoder"];
export const cases = [
  ["Scope", []],
  ["URL", ["url_new", "url_origin", "length", "read", "url_href", "length", "read"]],
  [
    "URLSearchParams",
    [
      "url_new",
      "url_search_params",
      "url_search_params_get",
      "length",
      "read",
      "url_search_params_append",
      "url_href",
      "length",
      "read",
    ],
  ],
  ["Headers", ["headers_new", "headers_set", "headers_append", "headers_get", "length", "read"]],
  ["TextEncoder", ["text_encoder_new", "text_encoder_encode", "length", "read"]],
];

export function direct(which, variant) {
  const second = variant === 1;
  const ok = variant + 1;
  switch (which) {
    case 0:
      return ok;
    case 1: {
      const url = new URL(second ? "https://EXAMPLE.org:443/b" : "https://EXAMPLE.org:443/a");
      const origin = url.origin;
      const href = url.href;
      return origin === "https://example.org" &&
        href === (second ? "https://example.org/b" : "https://example.org/a")
        ? ok
        : 0;
    }
    case 2: {
      const url = new URL("https://example.org/?tag=one");
      const params = url.searchParams;
      const tag = params.get("tag");
      params.append("name", second ? "c d" : "a b");
      const href = url.href;
      return tag === "one" &&
        href ===
          (second
            ? "https://example.org/?tag=one&name=c+d"
            : "https://example.org/?tag=one&name=a+b")
        ? ok
        : 0;
    }
    case 3: {
      const headers = new Headers();
      headers.set("X-Example", "  first  ");
      headers.append("x-example", second ? "third" : "second");
      const value = headers.get("X-EXAMPLE");
      return value === (second ? "first, third" : "first, second") ? ok : 0;
    }
    case 4: {
      const bytes = new TextEncoder().encode(second ? "b😀" : "a😀");
      return bytes.length === 5 &&
        bytes[0] === (second ? 98 : 97) &&
        bytes[1] === 240 &&
        bytes[2] === 159 &&
        bytes[3] === 152 &&
        bytes[4] === 128
        ? ok
        : 0;
    }
    default:
      throw new Error("unknown operation");
  }
}

export function instantiate(module, trace) {
  const host = createHost({ memory: () => wasm.memory, capabilities });
  const env = trace
    ? Object.fromEntries(
        symbols.map((name) => [
          name,
          (...args) => {
            trace.push(name);
            return host.imports[name](...args);
          },
        ]),
      )
    : host.imports;
  const wasm = new WebAssembly.Instance(module, { env }).exports;
  return (which, variant) => host.run(() => wasm.web_bench(which, variant));
}

export function preflight(module) {
  const trace = [];
  const bound = instantiate(module, trace);
  for (const [which, [name, operations]] of cases.entries()) {
    for (const variant of [0, 1]) {
      trace.length = 0;
      if (direct(which, variant) !== variant + 1 || bound(which, variant) !== variant + 1)
        throw new Error(`${name} variant ${variant}: output mismatch`);
      if (
        trace.length !== operations.length ||
        !operations.every((op, i) => trace[i] === `web_${op}`)
      )
        throw new Error(`${name}: unexpected imports ${[...trace]}`);
    }
  }
}

export function batch(fn, which, count) {
  let sum = 0;
  const start = performance.now();
  for (let i = 0; i < count; i++) sum += fn(which, i & 1);
  const ms = performance.now() - start;
  if (sum !== count * 1.5) throw new Error(`${cases[which][0]} checksum ${sum}`);
  return ms;
}

export async function measure() {
  const module = await WebAssembly.compileStreaming(fetch("/out/bench.wasm"));
  preflight(module);
  const bound = instantiate(module);
  const results = [];
  for (const [which, [name]] of cases.entries()) {
    let count = which === 0 ? 65536 : 2048;
    // Pilot until even the faster path spans multiple timer ticks.
    while (Math.min(batch(direct, which, count), batch(bound, which, count)) < 2 && count < 524288)
      count *= 2;
    const pairs = [];
    for (let i = -4; i < 12; i++) {
      const jsFirst = i % 2 === 0;
      const first = batch(jsFirst ? direct : bound, which, count);
      const second = batch(jsFirst ? bound : direct, which, count);
      if (i >= 0)
        pairs.push({
          pair: i + 1,
          order: jsFirst ? "AB" : "BA",
          jsMs: jsFirst ? first : second,
          wasmMs: jsFirst ? second : first,
        });
    }
    results.push({ name, count, pairs });
  }
  return results;
}

export async function run(entry, measure) {
  if (typeof document === "undefined") {
    try {
      self.postMessage(await measure());
    } catch (error) {
      self.postMessage({ error: error.stack ?? String(error) });
    }
  } else {
    let report;
    try {
      const windowResults = await measure();
      const worker = new Worker(entry, { type: "module" });
      try {
        const workerResults = await new Promise((resolve, reject) => {
          worker.onmessage = (event) => resolve(event.data);
          worker.onerror = (event) => reject(new Error(event.message));
          worker.onmessageerror = () => reject(new Error("worker report unreadable"));
        });
        if (workerResults.error) throw new Error(workerResults.error);
        report = { browser: navigator.userAgent, Window: windowResults, Worker: workerResults };
      } finally {
        worker.terminate();
      }
    } catch (error) {
      report = { error: error.stack ?? String(error) };
    }
    await fetch("/result", { method: "POST", body: JSON.stringify(report) });
  }
}
