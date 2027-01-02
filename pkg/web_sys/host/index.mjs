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
  return createBridge({ memory, capabilities }, []);
}

// Used by the generated opt-in entry point. Tables are trusted JS code;
// neither the instance nor the createHost options can supply extra operations.
export function createBridge({ memory, capabilities = [], extensions = [] }, extraOperations) {
  const allowed = new Set(capabilities);
  for (const type of allowed)
    if (!interfaces.has(type)) throw new TypeError(`Unknown Web API: ${type}`);
  const extraTypes = new Set(extraOperations.map(([, type]) => type));
  const extended = new Set(extensions);
  for (const type of extended)
    if (!extraTypes.has(type)) throw new TypeError(`Unknown Web API extension: ${type}`);
  const isHandle = (type) => interfaces.has(type) || extraTypes.has(type);
  const granted = (type, extra) =>
    (!interfaces.has(type) || allowed.has(type)) && (!extra || extended.has(type));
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
        const out = view(address, length);
        if (typeof entry.value === "string") {
          for (let i = 0; i < out.length; i++) out[i] = entry.value.charCodeAt(i);
        } else {
          out.set(entry.value);
        }
        handles.delete(id);
        return entry.value.length;
      } catch {
        return badData;
      }
    },
  };
  for (const row of operations.concat(extraOperations)) {
    const [symbol, type, member, result, arity, getter] = row;
    const extra = extraOperations.includes(row);
    imports[symbol] = (...args) => {
      if (!handles) return invalid;
      if (!granted(type, extra) || (isHandle(result) && !granted(result, extra)))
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
        if (isHandle(result)) return store(result, value);
        if (result === "boolean") return typeof value === "boolean" ? Number(value) : badData;
        if (result === "unsigned short") {
          return Number.isInteger(value) && value >= 0 && value <= 65535 ? value : badData;
        }
        if (result === "unsigned long") {
          if (!Number.isInteger(value) || value < 0) return badData;
          return value > 0x7fffffff ? full : value;
        }
        if (value.length > limit) return full;
        if (result === "Uint8Array") return store("bytes", value);
        const text = result.startsWith("sequence<") ? JSON.stringify(value) : value;
        // Short ASCII results already have one UTF-8 byte per code unit. Keep
        // the immutable snapshot until web_read supplies the destination.
        if (typeof text === "string" && text.length <= 128 && !/[\x80-\uffff]/.test(text))
          return store("bytes", text);
        const bytes = encoder.encode(text);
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
