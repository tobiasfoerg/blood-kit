import { operations } from "./generated.mjs";

const limit = 1024 * 1024;
const interfaces = new Set(operations.map(([, type]) => type));
const unavailable = -1,
  invalid = -2,
  typeError = -3,
  full = -4,
  badData = -5,
  exception = -6;
let next = 1;

// Neither property names nor constructors are supplied by Wasm. Each
// invocation receives a fresh table. IDs are never recycled by this module.
export function createHost({ memory, capabilities = [] }) {
  const allowed = new Set(capabilities);
  for (const type of allowed)
    if (!interfaces.has(type)) throw new TypeError(`Unknown Web API: ${type}`);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const encoder = new TextEncoder();
  let handles;
  function store(type, value) {
    if (handles.size >= 1024 || next > 0x7fffffff) return full;
    const id = next++;
    handles.set(id, { type, value });
    return id;
  }
  function view(address, length) {
    return new Uint8Array(memory().buffer, address >>> 0, Number(length));
  }
  const imports = {
    web_length(id) {
      const entry = handles?.get(id);
      return entry?.type === "bytes" ? entry.value.length : invalid;
    },
    web_read(id, address, length) {
      const entry = handles?.get(id);
      if (entry?.type !== "bytes") return invalid;
      if (Number(length) !== entry.value.length) return badData;
      try {
        view(address, length).set(entry.value);
        handles.delete(id);
        return entry.value.length;
      } catch {
        return badData;
      }
    },
  };
  for (const [symbol, type, member, result, arity, getter] of operations) {
    imports[symbol] = (...args) => {
      if (!handles) return invalid;
      if (!allowed.has(type) || (interfaces.has(result) && !allowed.has(result)))
        return unavailable;
      const ctor = member === "constructor";
      const entry = ctor ? null : handles.get(args.shift());
      if (!ctor && entry?.type !== type) return invalid;
      if (args.length !== arity * 2) return badData;
      const values = [];
      try {
        for (let i = 0; i < args.length; i += 2) {
          if (args[i + 1] > limit) return full;
          values.push(decoder.decode(view(args[i], args[i + 1])));
        }
      } catch {
        return badData;
      }
      try {
        if (ctor && typeof globalThis[type] !== "function") return unavailable;
        if (!ctor && !(member in entry.value)) return unavailable;
        const value = ctor
          ? new globalThis[type](...values)
          : getter
            ? entry.value[member]
            : entry.value[member](...values);
        if (result === "undefined" || (result.endsWith("?") && value === null)) return 0;
        if (value == null) return unavailable;
        if (interfaces.has(result)) return store(result, value);
        if (value.length > limit) return full;
        const bytes = result === "Uint8Array" ? value : encoder.encode(value);
        return bytes.length > limit ? full : store("bytes", bytes);
      } catch (error) {
        return error instanceof TypeError ? typeError : exception;
      }
    };
  }
  return {
    imports: Object.freeze(imports),
    run(callback) {
      if (handles) throw new Error("Nested host invocation");
      handles = new Map();
      try {
        const value = callback();
        if (typeof value?.then === "function")
          throw new TypeError("Host invocation must be synchronous");
        return value;
      } finally {
        handles = undefined;
      }
    },
  };
}
