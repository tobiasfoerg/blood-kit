interface Env {
  STORE: {
    get(key: string, options: { type: "arrayBuffer" }): Promise<ArrayBuffer | null>;
  };
}

const limit = 4 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const binary = { "content-type": "application/octet-stream" };

function stream(): Response {
  let remaining = 8;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(16_384).fill(0x78));
      if (--remaining === 0) controller.close();
    },
  });
  return new Response(body, { headers: binary });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "GET") return new Response(null, { status: 404 });
    const path = new URL(request.url).pathname;
    if (path === "/http")
      return new Response("hello", { headers: { "content-type": "text/plain" } });
    if (path === "/json") return Response.json({ ok: true, message: "hello", count: 42 });
    if (path === "/stream") return stream();

    const parts = path.split("/");
    const [, route, key] = parts;
    if (parts.length !== 3 || (route !== "get" && route !== "use" && route !== "chain")) {
      return new Response(null, { status: 404 });
    }

    try {
      let body = await env.STORE.get(key === "fail" ? "" : key, { type: "arrayBuffer" });
      if (body === null) return new Response(null, { status: 404 });
      if (body.byteLength > limit) return new Response(null, { status: 502 });

      if (route === "chain") {
        body = await env.STORE.get(utf8.decode(body), { type: "arrayBuffer" });
        if (body === null) return new Response(null, { status: 404 });
        if (body.byteLength > limit) return new Response(null, { status: 502 });
      } else if (route === "use" && body.byteLength) {
        const bytes = new Uint8Array(body);
        bytes[0] ^= 255;
      }

      return new Response(body, { headers: binary });
    } catch {
      return new Response(null, { status: 502 });
    }
  },
};
