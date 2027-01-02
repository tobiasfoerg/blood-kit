import module from "./example.wasm";
import { createHost } from "./host/index.mjs";

// Keep the direct workerd baseline independent of the Wasm bridge.
function baseline() {
  const url = new URL("https://example.org/a?tag=one");
  const params = url.searchParams;
  const missing = params.get("missing");
  const tag = params.get("tag");
  params.append("name", "a b");
  const headers = new Headers();
  headers.set("X-Example", "  first  ");
  headers.append("x-example", "second");
  return {
    missing,
    tag,
    href: url.href,
    origin: url.origin,
    header: headers.get("X-EXAMPLE"),
    bytes: Array.from(new TextEncoder().encode("a😀")),
  };
}

const probes = {
  URL: "href",
  URLSearchParams: "get",
  Headers: "get",
  TextEncoder: "encode",
};

// No await while workerd prototypes are instrumented. Count only calls
// made inside the corresponding Wasm import, excluding bridge setup.
function run(omit, corrupt = false) {
  let wasm;
  const host = createHost({
    memory: () => wasm.memory,
    capabilities: Object.keys(probes).filter((name) => name !== omit),
  });
  const calls = {};
  const observed = {};
  const env = {};
  let active;
  for (const [symbol, fn] of Object.entries(host.imports)) {
    env[symbol] = (...args) => {
      calls[symbol] = (calls[symbol] ?? 0) + 1;
      active = symbol;
      try {
        return fn(...args);
      } finally {
        active = undefined;
      }
    };
  }
  wasm = new WebAssembly.Instance(module, { env }).exports;
  const restore = [];
  try {
    for (const [name, member] of Object.entries(probes)) {
      const prototype = globalThis[name].prototype;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, member);
      const key = descriptor.get ? "get" : "value";
      Object.defineProperty(prototype, member, {
        ...descriptor,
        [key](...args) {
          const value = Reflect.apply(descriptor[key], this, args);
          if (active) observed[active] = (observed[active] ?? 0) + 1;
          if (corrupt && active === "web_url_href") return "https://wrong.invalid/";
          return value;
        },
      });
      restore.push(() => Object.defineProperty(prototype, member, descriptor));
    }
    return { status: host.run(wasm.web_example), calls, observed };
  } finally {
    for (const reset of restore) reset();
  }
}

export default {
  fetch(request) {
    if (new URL(request.url).pathname !== "/") return new Response(null, { status: 404 });
    return Response.json(
      {
        native: baseline(),
        runs: [run(), run()],
        denied: Object.fromEntries(Object.keys(probes).map((name) => [name, run(name)])),
        corrupt: run(undefined, true),
      },
      { headers: { "cache-control": "no-store" } },
    );
  },
};
