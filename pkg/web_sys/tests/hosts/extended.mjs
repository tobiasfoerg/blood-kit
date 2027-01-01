import { createHost } from "../../host/index.mjs";
import { symbols } from "../../host/generated.mjs";
import { createExtendedHost, extraOperations, extraSymbols } from "../../host/extended.mjs";

const grants = ["URL", "URLSearchParams", "Headers", "TextEncoder"];
const extensions = [
  "URL",
  "URLSearchParams",
  "Headers",
  "TextEncoder",
  "TextDecoder",
  "Event",
  "AbortController",
  "AbortSignal",
  "Request",
  "Response",
];
const cases = [
  "compiled import surface",
  "extended example and native instrumentation",
  "explicit extensions",
  "extension removal",
  "corrupt output",
  "imposter grants and baseline",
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

function symbolFor(type, member) {
  const operation = extraOperations.find(([, kind, name]) => kind === type && name === member);
  check(operation !== undefined, `missing extra operation ${type}.${member}`);
  return operation[0];
}

async function load() {
  const module = await WebAssembly.compileStreaming(fetch("/out/extended.wasm"));
  const imports = WebAssembly.Module.imports(module);
  const allowed = new Set([...symbols, ...extraSymbols]);
  check(extraSymbols.length > 0, "extended: no extra symbols");
  check(
    new Set(extraSymbols).size === extraSymbols.length &&
      extraSymbols.every((name) => !symbols.includes(name)),
    "extended: extraSymbols must name only new symbols",
  );
  for (const operation of extraOperations) {
    check(
      Array.isArray(operation) &&
        operation.length === 6 &&
        typeof operation[0] === "string" &&
        extraSymbols.includes(operation[0]),
      "extended: unexpected extra operation tuple",
    );
  }
  check(
    imports.length > 0 &&
      imports.every(
        (item) => item.module === "env" && item.kind === "function" && allowed.has(item.name),
      ),
    "extended: unexpected Wasm import surface",
  );
  check(
    new Set(imports.map((item) => item.name)).size === imports.length,
    "extended: duplicate Wasm imports",
  );
  for (const name of extraSymbols)
    check(
      imports.some((item) => item.name === name),
      `extended: missing extra import ${name}`,
    );
  return module;
}

function instance(module, options = {}, wrap) {
  let wasm;
  const memory = () => wasm.memory;
  const host = createExtendedHost({
    memory,
    capabilities: grants,
    extensions,
    ...options,
  });
  const calls = new Set();
  const env = {};
  for (const name of new Set([...symbols, ...extraSymbols])) {
    check(typeof host.imports[name] === "function", `missing host import ${name}`);
    env[name] = (...args) => {
      calls.add(name);
      return host.imports[name](...args);
    };
  }
  wrap?.(env, host, memory);
  wasm = new WebAssembly.Instance(module, { env }).exports;
  return { host, wasm, calls };
}

// Patch every extended native member, including constructor arities. The
// bridge's internal TextEncoder conversion uses encode with one argument,
// while encode_empty uses none.
function instrument(restore) {
  const seen = new Set();
  const patched = new Set();
  for (const [, type, member] of extraOperations) {
    const pair = `${type}.${member}`;
    if (patched.has(pair)) continue;
    patched.add(pair);
    if (member === "constructor") {
      const original = globalThis[type];
      check(typeof original === "function", `missing native ${pair}`);
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, type);
      const proxy = new Proxy(original, {
        construct(target, args) {
          seen.add(`${pair}:${args.length}`);
          return Reflect.construct(target, args);
        },
      });
      Object.defineProperty(globalThis, type, { ...descriptor, value: proxy });
      restore.push(() => Object.defineProperty(globalThis, type, descriptor));
      continue;
    }
    const target = globalThis[type].prototype;
    const original = Object.getOwnPropertyDescriptor(target, member);
    check(original, `missing native ${pair}`);
    const key = original.get ? "get" : "value";
    Object.defineProperty(target, member, {
      ...original,
      [key](...args) {
        seen.add(`${pair}:${original.get ? "get" : args.length}`);
        return Reflect.apply(original[key], this, args);
      },
    });
    restore.push(() => Object.defineProperty(target, member, original));
  }
  return seen;
}

function full(module) {
  const { host, wasm, calls } = instance(module);
  const restore = [];
  try {
    const seen = instrument(restore);
    check(host.run(() => wasm.web_extended()) === 1, "web_extended failed");
    for (const name of extraSymbols) check(calls.has(name), `unused extra import ${name}`);
    for (const [symbol, type, member, , arity, getter] of extraOperations) {
      const key = `${type}.${member}:${getter ? "get" : arity}`;
      check(seen.has(key), `no native ${key} for ${symbol}`);
    }
  } finally {
    for (const reset of restore) reset();
  }
}

function accepts(module, setup) {
  const { host, wasm } = instance(module, {}, setup);
  try {
    return host.run(() => wasm.web_extended()) === 1;
  } catch (error) {
    if (!(error instanceof WebAssembly.RuntimeError)) throw error;
    return false;
  }
}

function corruptString(module) {
  for (const [type, member] of [
    ["URL", "hostname"],
    ["Request", "url"],
    ["Request", "mode"],
    ["Response", "type"],
  ]) {
    const target = symbolFor(type, member);
    check(
      !accepts(module, (env, host, memory) => {
        const poisoned = new Set();
        const read = env.web_read;
        env[target] = (...args) => {
          const id = host.imports[target](...args);
          if (id > 0) poisoned.add(id);
          return id;
        };
        env.web_read = (id, address, length) => {
          const result = read(id, address, length);
          if (result > 0 && poisoned.has(id)) {
            const bytes = new Uint8Array(memory().buffer, address >>> 0, Number(length));
            bytes[0] = bytes[0] === 101 ? 120 : 101;
          }
          return result;
        };
      }),
      `corrupted ${type}.${member} output was accepted`,
    );
  }
}

function corruptValue(module, rows) {
  for (const [type, member, value] of rows) {
    const target = symbolFor(type, member);
    check(
      !accepts(module, (env) => {
        env[target] = () => value;
      }),
      `corrupted ${type}.${member} output was accepted`,
    );
  }
}

function corruptResults(module) {
  corruptValue(module, [
    ["AbortSignal", "aborted", 1],
    ["Request", "keepalive", 2],
    ["Response", "ok", 0],
    ["URLSearchParams", "size", 99],
    ["Response", "status", 404],
    ["Response", "status", 65536 + 200],
    ["Request", "constructor", 0],
    ["Response", "headers", -2],
  ]);
}

export async function extended() {
  const module = await load();
  full(module);
  full(module);

  const sample = instance(module);
  const memory = () => sample.wasm.memory;

  const empty = instance(module, { extensions: undefined });
  check(empty.host.run(() => empty.wasm.web_extended()) === 0, "implicit extensions");

  // Removing any single extension must fail closed without trapping.
  for (const name of extensions) {
    const remaining = extensions.filter((extension) => extension !== name);
    const denied = instance(module, { extensions: remaining });
    let value;
    try {
      value = denied.host.run(() => denied.wasm.web_extended());
    } catch (error) {
      throw new Error(`extended without ${name} trapped: ${error}`);
    }
    check(value === 0, `extended succeeded without ${name}`);
  }

  corruptString(module);
  corruptResults(module);

  // Unknown grants and import symbols are impostors. The baseline host only
  // knows its four capabilities and ignores an extensions field instead of
  // opting in.
  const imposter = extraSymbols[0];
  throws(() => createHost({ memory, capabilities: [...grants, imposter] }), /Unknown/);
  throws(
    () => createExtendedHost({ memory, capabilities: [...grants, imposter], extensions }),
    /.+/,
  );
  throws(
    () =>
      createExtendedHost({
        memory,
        capabilities: grants,
        extensions: [...extensions, imposter],
      }),
    /.+/,
  );
  const baseline = createHost({ memory, capabilities: grants, extensions });
  for (const name of extraSymbols)
    check(typeof baseline.imports[name] === "undefined", `baseline opted into ${name}`);
  for (const name of extensions.filter((extension) => !grants.includes(extension)))
    throws(() => createHost({ memory, capabilities: [name] }), /Unknown/);

  return { cases: cases.length, imports: extraSymbols.length };
}
