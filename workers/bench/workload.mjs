import http from "node:http";

const binary = "application/octet-stream";
const sizes = [64, 131072, 2097152];
const limit = 4 * 1024 * 1024;
const fixed = {
  http: ["text/plain", Buffer.from("hello")],
  json: ["application/json", Buffer.from('{"ok":true,"message":"hello","count":42}')],
  stream: [binary, Buffer.alloc(131072, 120)],
};

export const cases = new Map();
for (const clients of [1, 8]) {
  for (const route of Object.keys(fixed)) cases.set(`${route}-c${clients}`, { route, clients });
  for (const route of ["get", "use", "chain"]) {
    for (const size of sizes) cases.set(`${route}-${size}-c${clients}`, { route, size, clients });
  }
}

// Each concurrent lane owns a different key. Generation and mutation happen before timing.
function payload(size, lane) {
  const bytes = Buffer.alloc(size);
  let x = size * 17 + lane + 1;
  for (let i = 0; i < size; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    bytes[i] = x;
  }
  return bytes;
}

export function seed() {
  const entries = [
    { key: "zero", value: "" },
    { key: "cap", value: "x".repeat(limit) },
    { key: "over", value: "x".repeat(limit + 1) },
  ];
  for (const size of sizes) {
    for (let i = 0; i < 8; i++) {
      const key = `b${size}-${i}`;
      entries.push({ key, value: payload(size, i).toString("base64"), base64: true });
      entries.push({ key: `l${size}-${i}`, value: key });
    }
  }
  return entries;
}

export function inputs({ route, size }) {
  if (fixed[route]) return [[`/${route}`, ...fixed[route]]];
  return Array.from({ length: 8 }, (_, lane) => {
    const bytes = payload(size, lane);
    if (route === "use") bytes[0] ^= 255;
    return [`/${route}/${route === "chain" ? "l" : "b"}${size}-${lane}`, binary, bytes];
  });
}

export function read(port, path, type, body, status = 200) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path, timeout: 15000 }, (res) => {
      let offset = 0;
      let valid = true;
      res.on("data", (chunk) => {
        if (!chunk.equals(body.subarray(offset, offset + chunk.length))) valid = false;
        offset += chunk.length;
      });
      res.on("error", reject);
      res.on("end", () => {
        const mime = res.headers["content-type"];
        if (res.statusCode !== status || mime !== type || !valid || offset !== body.length) {
          reject(
            new Error(
              `${port}${path}: got ${res.statusCode} ${mime} ${offset} bytes; expected ${status} ${type} ${body.length} bytes, matching content=${valid}`,
            ),
          );
        } else resolve();
      });
    });
    req.on("error", reject).on("timeout", () => req.destroy(new Error(`timeout ${path}`)));
  });
}

export async function verify({ name, port }) {
  const empty = Buffer.alloc(0);
  for (const [path, status] of [
    ["/get/missing", 404],
    ["/get/fail", 502],
    ["/chain/b64-0", 502],
    ["/chain/missing", 404],
  ]) {
    await read(port, path, undefined, empty, status);
  }
  await read(port, "/get/zero", binary, empty);
  await read(port, "/use/zero", binary, empty);
  await read(port, "/get/cap", binary, Buffer.alloc(limit, 120));
  if (name === "rust") await read(port, "/get/over", binary, Buffer.alloc(limit + 1, 120));
  else await read(port, "/get/over", undefined, empty, 502);
  for (const entry of cases.values()) {
    if (entry.clients === 8) await Promise.all(inputs(entry).map((args) => read(port, ...args)));
  }
}

export function sampleCount(test) {
  return test.size === 2097152 ? (test.clients === 8 ? 48 : 32) : test.clients * 8 + 64;
}
