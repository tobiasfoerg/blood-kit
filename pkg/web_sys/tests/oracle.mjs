// Native WHATWG oracle shared by Node and real browsers (Window and Worker).
// Keep this module free of Node-only imports so it can be imported directly
// from a browser module script or a dedicated Worker.

function urlSnapshot(url) {
  return `href=${url.href}|origin=${url.origin}|protocol=${url.protocol}|hostname=${url.hostname}|host=${url.host}|port=${url.port}|pathname=${url.pathname}|search=${url.search}|hash=${url.hash}`;
}

function paramsEntries(params) {
  return [...params.entries()].map(([name, value]) => `${name}=${value}`).join(" ; ");
}

function headerEntries(headers) {
  return [...headers.entries()].map(([name, value]) => `${name}: ${value}`).join("|");
}

function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function urlError(run) {
  try {
    run();
    return "none";
  } catch (error) {
    if (
      error instanceof TypeError &&
      (/invalid url/i.test(error.message) || /failed to construct 'url'/i.test(error.message))
    ) {
      return "Malformed";
    }
    throw error;
  }
}

function headerError(run) {
  try {
    run();
    return "none";
  } catch (error) {
    const message = String(error?.message ?? "");
    if (error instanceof TypeError && /invalid header name/i.test(message)) {
      return "InvalidName";
    }
    if (error instanceof TypeError && /invalid header value/i.test(message)) {
      return "InvalidValue";
    }
    // Chrome/WebKit use shorter "Invalid name" / "Invalid value" messages.
    if (error instanceof TypeError && /invalid name/i.test(message)) {
      return "InvalidName";
    }
    if (error instanceof TypeError && /invalid value/i.test(message)) {
      return "InvalidValue";
    }
    throw error;
  }
}

function decoderError(error) {
  const message = String(error?.message ?? "");
  if (
    error?.code === "ERR_ENCODING_INVALID_ENCODED_DATA" ||
    (error instanceof TypeError && /encoded data was not valid/i.test(message))
  ) {
    return "InvalidData";
  }
  if (
    error instanceof RangeError &&
    (/encoding is not supported/i.test(message) ||
      /encoding label provided .* is invalid/i.test(message) ||
      /encoding.*not supported/i.test(message))
  ) {
    return "UnsupportedEncoding";
  }
  throw error;
}

function headersNewObservation() {
  const headers = new Headers([
    ["Set-Cookie", "a=1"],
    ["set-cookie", "b=2"],
    ["X-Trace", "  req-42  "],
    ["Accept", "text/plain"],
    ["accept", "application/json"],
  ]);
  const entries = headerEntries(headers);
  const keys = [...headers.keys()].join(",");
  const accept = headers.get("ACCEPT") ?? "missing";
  const setCookie = headers.getSetCookie().join(",");
  return `entries=${entries}|keys=${keys}|get=${accept}|set_cookie=${setCookie}`;
}

const cases = {
  url_resolve: () => {
    const url = new URL("../search?q=one+two&lang=en#top", "https://Example.COM:443/a/b/");
    return urlSnapshot(url);
  },
  url_canonical: () => {
    const url = new URL("https://us%20er:p%40ss@[2001:DB8:0:0:0:0:0:1]:8443/root?q=a#top");
    return `username=${url.username}|password=${url.password}|${urlSnapshot(url)}`;
  },
  url_idna: () => {
    const url = new URL("https://bücher.example/café?q=it's#frag");
    return urlSnapshot(url);
  },
  url_setters: () => {
    const url = new URL("https://example.org/a/b?x=1#old");
    url.protocol = "http:";
    url.hostname = "example.com";
    url.port = "8080";
    url.pathname = "/v2/items";
    url.search = "?a=1&b=two+words";
    url.hash = "#new";
    return urlSnapshot(url);
  },
  url_can_parse: () => {
    const absolute = URL.canParse("https://example.org/x");
    const relative = URL.canParse("../x", "https://example.org/a/b/");
    const invalid = URL.canParse("relative/path");
    const parsed = URL.parse("https://example.org/x") !== null;
    const missing = URL.parse("relative/path") !== null;
    return `absolute=${absolute}|relative=${relative}|invalid=${invalid}|parsed=${parsed}|missing=${missing}`;
  },
  url_parse_error: () => urlError(() => new URL("relative/path")),
  url_set_href_error_preserves: () => {
    const url = new URL("https://example.org/keep?x=1#frag");
    const error = urlError(() => {
      url.href = "not a url";
    });
    return `${error}|href=${url.href}`;
  },
  params_parse: () => {
    const params = new URLSearchParams("?a=1&a=2&b=hello+world&empty=&flag&bad=%ZZ&utf=%C3%A9");
    return `size=${params.size}|b=${params.get("b") ?? "missing"}|all_a=${params.getAll("a").join(",")}|string=${params.toString()}|entries=${paramsEntries(params)}`;
  },
  params_live_url: () => {
    const url = new URL("https://example.org/p?b=2&a=1&b=1#frag");
    let out = `initial=${url.href}`;
    url.searchParams.append("a", "3");
    out += ` -> append=${url.href}`;
    url.searchParams.delete("b", "1");
    out += ` -> delete_value=${url.href}`;
    url.searchParams.sort();
    out += ` -> sort=${url.href}`;
    url.searchParams.set("a", "9");
    out += ` -> set=${url.href}`;
    url.searchParams.delete("a");
    out += ` -> delete_all=${url.href}`;
    url.searchParams.append("x", "a b&c=d");
    out += ` -> encoded=${url.href}`;
    return out;
  },
  params_set_search: () => {
    const url = new URL("https://example.org/p?keep=1#frag");
    url.search = "?q=it's&z=%2f&sp=a b";
    const first = `href=${url.href}|search=${url.search}|q=${url.searchParams.get("q") ?? "missing"}`;
    url.search = "";
    return `${first} -> cleared=${url.href}`;
  },
  params_from_entries: () => {
    const params = new URLSearchParams([
      ["b", "2"],
      ["a", "x y"],
      ["a", "1"],
    ]);
    const before = `entries=${paramsEntries(params)}|string=${params.toString()}`;
    params.sort();
    return `${before} -> sorted=${params.toString()}`;
  },
  params_from_record: () => {
    const params = new URLSearchParams({ q: "search", 10: "ten", a: "a", 2: "two" });
    return `string=${params.toString()}|entries=${paramsEntries(params)}`;
  },
  headers_new: headersNewObservation,
  headers_mutations: () => {
    const headers = new Headers([
      ["X-A", " 1 "],
      ["x-a", "2"],
      ["X-B", "b"],
    ]);
    let out = `initial=${headerEntries(headers)}`;
    headers.append("x-a", " 3 ");
    out += ` -> append=${headerEntries(headers)}`;
    headers.set("X-A", "final");
    out += ` -> set=${headerEntries(headers)}`;
    headers.delete("x-b");
    out += ` -> delete=${headerEntries(headers)}|has_missing=${headers.has("x-b")}`;
    return out;
  },
  headers_invalid_name: () => headerError(() => new Headers([["bad name", "x"]])),
  headers_invalid_value: () => headerError(() => new Headers([["x-test", "a\nb"]])),
  encoder_encode: () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode("café 🌍\n");
    return `encoding=${encoder.encoding}|bytes=${hex(bytes)}`;
  },
  encoder_encode_into: () => {
    const encoder = new TextEncoder();
    const destination = new Uint8Array([46, 46, 46, 46]);
    const result = encoder.encodeInto("café 🌍", destination);
    return `read=${result.read}|written=${result.written}|bytes=${hex(destination)}`;
  },
  decoder_stream: () => {
    const decoder = new TextDecoder("utf-8");
    const first = decoder.decode(new Uint8Array([0xf0, 0x9f]), { stream: true });
    const second = decoder.decode(new Uint8Array([0x8c, 0x8d]));
    const pending = new TextDecoder("utf-8");
    const before = pending.decode(new Uint8Array([0xf0, 0x9f]), { stream: true });
    const flushed = pending.decode();
    return `first_len=${first.length}|joined=${first}${second}|pending_len=${before.length}|flushed=${flushed}`;
  },
  decoder_bom_and_legacy: () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]);
    const stripped = new TextDecoder("utf-8").decode(bom);
    const kept = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bom);
    const hasPrefix = kept.startsWith("\uFEFF");
    const body = kept.replace("\uFEFF", "");
    const latin = new TextDecoder("windows-1252").decode(new Uint8Array([0x80, 0xe9]));
    const units = new TextDecoder("utf-16le").decode(new Uint8Array([0x68, 0x00, 0x69, 0x00]));
    return `bom=${stripped}|keep_bom_prefix=${hasPrefix}|keep_bom_body=${body}|win1252=${latin}|utf16le=${units}`;
  },
  decoder_fatal_and_unsupported: () => {
    const fatal = new TextDecoder("utf-8", { fatal: true });
    let first;
    try {
      fatal.decode(new Uint8Array([0xff]));
      first = "none";
    } catch (error) {
      first = decoderError(error);
    }
    let after;
    try {
      after = fatal.decode(new Uint8Array([0x6f, 0x6b]));
    } catch {
      after = "error";
    }
    let unsupported;
    try {
      new TextDecoder("bogus");
      unsupported = "none";
    } catch (error) {
      unsupported = decoderError(error);
    }
    return `fatal=${first}|after=${after}|unsupported=${unsupported}`;
  },
  blob: async () => {
    const blob = new Blob(["café\r\nline 2"], { type: "TEXT/PLAIN; charset=UTF-8" });
    const joined = new Blob(["café\r\n", "line 2", new Uint8Array([33])], { type: "Text/Plain" });
    const sliced = joined.slice(-5, -1, "TEXT/HTML; CHARSET=UTF-8");
    const bom = new Blob([new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69])]);
    const quoted = (text) => JSON.stringify(text);
    return `basic=size:${blob.size},type:${blob.type},text:${quoted(await blob.text())}|parts=size:${joined.size},type:${joined.type},text:${quoted(await joined.text())}|slice=size:${sliced.size},type:${sliced.type},text:${quoted(await sliced.text())}|bom=size:${bom.size},text:${quoted(await bom.text())}`;
  },
};

export async function observations() {
  const result = [];
  for (const [id, compute] of Object.entries(cases)) {
    result.push({ id, value: await compute() });
  }
  return result;
}
