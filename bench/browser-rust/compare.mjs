import init, { web_bench } from "./browser_rust.js";
import { batch, cases, direct, instantiate, preflight, run } from "./bench/measure.mjs";

// Trace the actual browser operations, including constructor inputs. Ignore
// internal encoders created by the bridges before instrumentation starts.
function verify(paths) {
  const restore = [];
  const trace = [];
  const encoders = new WeakSet();
  let corrupt;
  try {
    for (const [type, keys] of [
      [URL, ["origin", "href", "searchParams"]],
      [URLSearchParams, ["get", "append"]],
      [Headers, ["set", "append", "get"]],
      [TextEncoder, ["encode"]],
    ]) {
      const name = type.name;
      globalThis[name] = new Proxy(type, {
        construct(target, args) {
          trace.push([name, ...args]);
          const value = Reflect.construct(target, args);
          if (name === "TextEncoder") encoders.add(value);
          return value;
        },
      });
      restore.push(() => {
        globalThis[name] = type;
      });
      for (const key of keys) {
        const desc = Object.getOwnPropertyDescriptor(type.prototype, key);
        const field = desc.get ? "get" : "value";
        const op = `${name}.${key}`;
        Object.defineProperty(type.prototype, key, {
          ...desc,
          [field](...args) {
            const result = Reflect.apply(desc[field], this, args);
            if (name === "TextEncoder" && !encoders.has(this)) return result;
            trace.push([op, ...args]);
            if (op !== corrupt) return result;
            if (result instanceof Uint8Array) {
              result[result.length - 1] ^= 1;
              return result;
            }
            return `${result}!`;
          },
        });
        restore.push(() => Object.defineProperty(type.prototype, key, desc));
      }
    }
    const expected = [
      [],
      ["URL", "URL.origin", "URL.href"],
      ["URL", "URL.searchParams", "URLSearchParams.get", "URLSearchParams.append", "URL.href"],
      ["Headers", "Headers.set", "Headers.append", "Headers.get"],
      ["TextEncoder", "TextEncoder.encode"],
    ];
    const evidence = [];
    for (const [which, [name]] of cases.entries()) {
      for (const variant of [0, 1]) {
        let reference;
        const rejected = [];
        for (const [label, fn] of Object.entries(paths)) {
          trace.length = 0;
          corrupt = undefined;
          const context = `${label} ${name} variant ${variant}`;
          if (fn(which, variant) !== variant + 1) throw new Error(`${context}: wrong output`);
          const calls = JSON.stringify(trace);
          reference ??= calls;
          if (calls !== reference || trace.map(([op]) => op).join() !== expected[which].join())
            throw new Error(`${context}: native calls ${calls}, expected ${reference}`);
          // Every distinct read must affect the result, including the final byte.
          for (const op of expected[which].filter((op) => /\.(origin|href|get|encode)$/.test(op))) {
            corrupt = op;
            if (fn(which, variant) !== 0) throw new Error(`${context}: ignored corrupt ${op}`);
            rejected.push(`${label}:${op}`);
          }
        }
        evidence.push({ name, variant, calls: JSON.parse(reference), rejected });
      }
    }
    return evidence;
  } finally {
    for (const reset of restore.reverse()) reset();
  }
}

async function compare() {
  const [module, rust] = await Promise.all([
    WebAssembly.compileStreaming(fetch("/out/bench.wasm")),
    init(),
  ]);
  if (typeof rust.web_bench !== "function") throw new Error("Missing Rust Wasm export");
  preflight(module);
  const paths = { A: direct, B: instantiate(module), C: web_bench };
  const evidence = verify(paths);
  const orders = ["ABC", "CBA", "BCA", "ACB", "CAB", "BAC"];
  const results = [];
  for (const [which, [name]] of cases.entries()) {
    let count = which === 0 ? 65536 : 2048;
    while (
      Math.min(...Object.values(paths).map((fn) => batch(fn, which, count))) < 2 &&
      count < 524288
    )
      count *= 2;
    const rounds = [];
    for (let i = 0; i < 18; i++) {
      const order = orders[i % orders.length];
      const ms = {};
      for (const key of order) ms[key] = batch(paths[key], which, count);
      if (i >= 6) rounds.push({ round: i - 5, order, ms });
    }
    results.push({ name, count, rounds });
  }
  return { evidence, results };
}

await run(import.meta.url, compare);
