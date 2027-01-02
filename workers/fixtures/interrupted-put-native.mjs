// Direct controls: each local Worker has exactly one binding.
export default {
  async fetch(request, env, ctx) {
    const key = "native-reset-control";
    if (request.method === "PUT") {
      let body = request.body ?? new Uint8Array(0);
      const { searchParams } = new URL(request.url);
      if (searchParams.has("guard")) {
        const rawLength = searchParams.get("expect") ?? request.headers.get("content-length");
        if (rawLength === null || !/^[0-9]+$/.test(rawLength)) {
          return new Response("Expected a valid Content-Length", { status: 400 });
        }
        const { readable, writable } = new FixedLengthStream(Number(rawLength));
        // Isolate length validation from explicit request-signal handling.
        ctx.waitUntil(body.pipeTo(writable).catch(() => {}));
        body = readable;
      }
      if (searchParams.has("count")) {
        let consumed = 0;
        try {
          for await (const chunk of body) consumed += chunk.byteLength;
          return Response.json({ consumed });
        } catch (error) {
          return Response.json({ consumed, error: error.name }, { status: 502 });
        }
      }
      try {
        if (env.STORE) await env.STORE.put(key, body);
        else await env.FILES.put(key, body);
      } catch {
        return new Response(null, { status: 502 });
      }
      return new Response(null, { status: 204 });
    }
    const body = env.STORE
      ? await env.STORE.get(key, { type: "stream" })
      : (await env.FILES.get(key))?.body;
    return new Response(body, { status: body ? 200 : 404 });
  },
};
