// From workers/: node --unhandled-rejections=strict tests/outbound.mjs
// Real local Wrangler service, assets and global Fetch outbound options.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { dependency, stageWorkspace } from "../tools/bloods.mjs";

const ports = {
  service: 26340,
  serviceInspector: 26341,
  lab: 26342,
  origin: 26343,
  labInspector: 26344,
  origin2: 26345,
};
const LAB = `http://127.0.0.1:${ports.lab}`;
const ORIGIN = `http://127.0.0.1:${ports.origin}`;
const ORIGIN2 = `http://127.0.0.1:${ports.origin2}`;
const root = mkdtempSync(join(tmpdir(), "blood-outbound-"));
const wrangler = resolve("examples/fetchers/node_modules/.bin/wrangler");
const children = [];
const servers = [];

function json(res, value, status = 200, extra = {}) {
  res.writeHead(status, { "content-type": "application/json", ...extra });
  res.end(JSON.stringify(value));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function startOrigin(port, handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      res.on("error", () => {});
      handler(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        if (!res.writableEnded) res.end();
      });
    });
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

function redirect(res, status, location) {
  const headers = location === null ? {} : { location };
  res.writeHead(status, headers);
  res.end("redirect");
}

function originHandler(stats) {
  return async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/stats") return json(res, stats);
    stats.requests++;
    if (url.pathname === "/echo") {
      const body = await readBody(req);
      return json(res, { method: req.method, url: req.url, headers: req.headers, body });
    }
    if (url.pathname === "/redirect-same" || url.pathname === "/redirect-302") {
      return redirect(res, 302, "/echo?from=302");
    }
    const status = /^\/redirect-(\d{3})$/.exec(url.pathname);
    if (status) {
      const code = Number(status[1]);
      return redirect(res, code, `/echo?from=${code}`);
    }
    if (url.pathname === "/redirect-cross") return redirect(res, 302, `${ORIGIN2}/echo`);
    if (url.pathname === "/redirect-noloc") return redirect(res, 302, null);
    if (url.pathname === "/status-304") {
      res.writeHead(304, { etag: '"probe"' });
      res.end();
      return;
    }
    if (url.pathname === "/slowheaders") {
      const timer = setTimeout(() => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(200, { "cache-control": "max-age=60" });
        res.end("slow");
      }, 400);
      res.on("close", () => clearTimeout(timer));
      return;
    }
    if (url.pathname === "/stream") {
      stats.streams++;
      let finished = false;
      res.writeHead(200, { "content-type": "text/plain", "cache-control": "max-age=60" });
      res.write("first");
      const timer = setTimeout(() => {
        if (res.destroyed || res.writableEnded) return;
        finished = true;
        res.end("second");
      }, 600);
      res.on("close", () => {
        clearTimeout(timer);
        if (!finished) stats.streamAborted++;
      });
      return;
    }
    res.writeHead(200, { "cache-control": "max-age=60" });
    res.end("origin:" + req.method + ":" + url.pathname);
  };
}

function origin2Handler() {
  return async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/echo") {
      const body = await readBody(req);
      return json(res, { origin: 2, method: req.method, url: req.url, headers: req.headers, body });
    }
    res.writeHead(200);
    res.end("origin2");
  };
}

function writeApp(name, packageName, fixture, config) {
  const dir = join(root, "examples", name);
  mkdirSync(join(dir, "src"), { recursive: true });
  cpSync(join("fixtures", fixture), join(dir, "src/main.blood"));
  writeFileSync(
    join(dir, "package.blood"),
    `Package {
    name: "${packageName}"
    deps: [Dep { name: "worker", caps: [] }, ${dependency("web_sys")}]
    caps: []
    src: "src"
}`,
  );
  writeFileSync(join(dir, "wrangler.json"), JSON.stringify(config));
  return dir;
}

function startWorker(name, cwd, port, inspector) {
  let output = "";
  const child = spawn(
    wrangler,
    [
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(inspector),
    ],
    {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: root,
        CI: "1",
        NO_COLOR: "1",
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_CHECK_FOR_UPDATES: "false",
        WRANGLER_WRITE_LOGS: "false",
      },
    },
  );
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
  }
  children.push({ name, child });
  return {
    name,
    child,
    output: () => output,
    async ready(marker) {
      const end = Date.now() + 45000;
      while (!output.includes(marker)) {
        assert(
          child.exitCode === null && Date.now() < end,
          `${name}: missing ${marker}\n${output.slice(-4000)}`,
        );
        await wait(50);
      }
    },
  };
}

async function stopWorker(entry) {
  const { child } = entry;
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    await Promise.race([exit, wait(5000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
  }
}

function stopAll() {
  for (const entry of children) {
    const { child } = entry;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
  }
  for (const server of servers) server.close();
}
process.on("exit", stopAll);
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

async function lab(path, init = {}) {
  const signals = [AbortSignal.timeout(15000)];
  if (init.signal) signals.push(init.signal);
  return await fetch(LAB + path, {
    redirect: "manual",
    ...init,
    signal: AbortSignal.any(signals),
  });
}

async function callText(path, init) {
  const response = await lab(path, init);
  return { status: response.status, headers: response.headers, text: await response.text() };
}

async function stats() {
  return await (await fetch(`${ORIGIN}/stats`)).json();
}

async function originRequests() {
  return (await stats()).requests;
}

try {
  stageWorkspace(root);
  const serviceConfig = {
    name: "outbound-service",
    main: "build/entrypoint.mjs",
    compatibility_date: "2026-12-29",
    vars: { ORIGIN_URL: ORIGIN, ORIGIN2_URL: ORIGIN2 },
  };
  const labConfig = {
    name: "outbound-lab",
    main: "build/entrypoint.mjs",
    compatibility_date: "2026-12-29",
    services: [{ binding: "SVC", service: "outbound-service", remote: false }],
    assets: { directory: "./public", binding: "ASSETS", run_worker_first: true },
    vars: { ORIGIN_URL: ORIGIN, ORIGIN2_URL: ORIGIN2 },
  };
  const serviceDir = writeApp(
    "service",
    "outbound_service",
    "outbound_service.blood.in",
    serviceConfig,
  );
  const labDir = writeApp("lab", "outbound_lab", "outbound_lab.blood.in", labConfig);
  mkdirSync(join(labDir, "public/sub"), { recursive: true });
  writeFileSync(join(labDir, "public/hello.txt"), "hello from assets\n");
  writeFileSync(join(labDir, "public/sub/index.html"), "sub index\n");
  writeFileSync(join(labDir, "public/large.bin"), Buffer.alloc(3 * 1024 * 1024, 65));
  for (const [dir, handler] of [
    [serviceDir, ["outbound_service.fetch"]],
    [labDir, ["outbound_lab.fetch"]],
  ]) {
    execFileSync("blood", ["run", "worker_build", "--", ...handler], {
      cwd: dir,
      stdio: "inherit",
    });
  }

  const originStats = { requests: 0, streams: 0, streamAborted: 0 };
  servers.push(await startOrigin(ports.origin, originHandler(originStats)));
  servers.push(await startOrigin(ports.origin2, origin2Handler()));
  const service = startWorker("service", serviceDir, ports.service, ports.serviceInspector);
  const labWorker = startWorker("lab", labDir, ports.lab, ports.labInspector);
  await service.ready(`Ready on http://127.0.0.1:${ports.service}`);
  await labWorker.ready(`Ready on http://127.0.0.1:${ports.lab}`);
  let warm = false;
  for (let i = 0; i < 100; i++) {
    try {
      const probe = await callText("/run/service/echo");
      if (probe.status === 200 && JSON.parse(probe.text).method === "GET") {
        warm = true;
        break;
      }
    } catch {}
    await wait(100);
  }
  assert.ok(warm, "temporary Workers did not become reachable");

  // Baseline through all three targets.
  {
    const global = await callText("/run/global/echo?meta=1");
    assert.equal(global.status, 200);
    const meta = JSON.parse(global.text);
    assert.equal(meta.status, 200);
    assert.equal(meta.redirected, false);
    assert.equal(meta.url, `${ORIGIN}/echo`);
    assert.equal(JSON.parse(meta.text).method, "GET");
    const serviceEcho = await callText("/run/service/echo");
    assert.equal(serviceEcho.status, 200);
    assert.equal(JSON.parse(serviceEcho.text).method, "GET");
    const asset = await callText("/run/assets/hello.txt");
    assert.equal(asset.status, 200);
    assert.equal(asset.text, "hello from assets\n");
    for (const target of ["global", "service"]) {
      const post = await callText(`/run/${target}/echo?method=post&body=hello%20world`);
      assert.equal(post.status, 200);
      const echoed = JSON.parse(post.text);
      assert.equal(echoed.method, "POST");
      assert.equal(echoed.body, "hello world");
    }
  }

  // Redirects: follow, manual, error (including statuses without Location) and
  // cross-origin credential handling across all targets.
  {
    const globalFollow = await callText("/run/global/redirect-same?redirect=follow&meta=1");
    assert.equal(globalFollow.status, 200);
    const globalMeta = JSON.parse(globalFollow.text);
    assert.equal(globalMeta.redirected, true);
    assert.equal(globalMeta.url, `${ORIGIN}/echo?from=302`);
    assert.equal(JSON.parse(globalMeta.text).method, "GET");
    const globalManual = await callText("/run/global/redirect-same?redirect=manual");
    assert.equal(globalManual.status, 302);
    assert.equal(globalManual.headers.get("location"), "/echo?from=302");
    for (const status of [301, 302, 303, 307, 308]) {
      const rejected = await callText(`/run/global/redirect-${status}?redirect=error`);
      assert.equal(rejected.status, 502, `global ${status}`);
      assert.equal(rejected.text, "network:HTTP request failed");
      assert.equal(
        (await callText(`/run/global/redirect-${status}?redirect=manual`)).status,
        status,
      );
    }
    assert.equal((await callText("/run/global/redirect-noloc?redirect=error")).status, 502);
    assert.equal((await callText("/run/global/status-304?redirect=error")).status, 304);

    for (const status of [301, 302, 303, 307, 308]) {
      const follow = await callText(`/run/service/redirect-${status}?redirect=follow&meta=1`);
      assert.equal(follow.status, 200, `service ${status}`);
      const meta = JSON.parse(follow.text);
      assert.equal(meta.redirected, true);
      assert.equal(meta.url, "https://lab.invalid/echo");
      const manual = await callText(`/run/service/redirect-${status}?redirect=manual`);
      assert.equal(manual.status, status);
      const rejected = await callText(`/run/service/redirect-${status}?redirect=error`);
      assert.equal(rejected.status, 502);
    }
    assert.equal((await callText("/run/service/redirect-noloc?redirect=error")).status, 502);

    const assetsFollow = await callText("/run/assets/sub?redirect=follow&meta=1");
    assert.equal(assetsFollow.status, 200);
    const assetsMeta = JSON.parse(assetsFollow.text);
    assert.equal(assetsMeta.redirected, true);
    assert.equal(assetsMeta.url, "https://lab.invalid/sub/");
    assert.equal(assetsMeta.text, "sub index\n");
    const assetsManual = await callText("/run/assets/sub?redirect=manual");
    assert.equal(assetsManual.status, 307);
    assert.equal(assetsManual.headers.get("location"), "/sub/");
    assert.equal((await callText("/run/assets/sub?redirect=error")).status, 502);
    assert.equal((await callText("/run/assets/sub/index.html?redirect=error")).status, 502);
    assert.equal((await callText("/run/assets/sub/?redirect=error")).status, 200);

    const credentials = {
      Cookie: "session=explicit",
      Authorization: "Bearer explicit",
      "X-Test": "yes",
    };
    const globalCross = await callText("/run/global/redirect-cross?redirect=follow&cred=explicit", {
      headers: credentials,
    });
    assert.equal(globalCross.status, 200);
    const globalOrigin = JSON.parse(globalCross.text);
    assert.equal(globalOrigin.origin, 2);
    assert.equal(globalOrigin.headers.authorization, undefined);
    assert.equal(globalOrigin.headers.cookie, "session=explicit");
    assert.equal(globalOrigin.headers["x-test"], "yes");

    const serviceCross = await callText(
      "/run/service/redirect-cross?redirect=follow&cred=explicit",
      { headers: credentials },
    );
    assert.equal(serviceCross.status, 200);
    const serviceOrigin = JSON.parse(serviceCross.text);
    assert.equal(serviceOrigin.url, `${ORIGIN2}/echo`);
    const serviceCrossHeaders = Object.fromEntries(serviceOrigin.headers);
    assert.equal(serviceCrossHeaders.authorization, undefined);
    assert.equal(serviceCrossHeaders.cookie, "session=explicit");
    assert.equal(serviceCrossHeaders["x-test"], "yes");

    const sameOrigin = await callText("/run/service/redirect-same?redirect=follow&cred=explicit", {
      headers: credentials,
    });
    assert.equal(sameOrigin.status, 200);
    const sameEcho = JSON.parse(sameOrigin.text);
    const sameHeaders = Object.fromEntries(sameEcho.headers);
    assert.equal(sameHeaders.authorization, "Bearer explicit");
    assert.equal(sameHeaders.cookie, "session=explicit");
  }

  // Cache modes: actual host inputs differ by target; unsupported modes reject
  // before any upstream request is made.
  {
    const globalDefault = JSON.parse((await callText("/run/global/echo")).text);
    assert.equal(globalDefault.headers["cache-control"], undefined);
    assert.equal(globalDefault.headers.pragma, undefined);
    for (const mode of ["no-store", "no-cache"]) {
      const echo = JSON.parse((await callText(`/run/global/echo?cache=${mode}`)).text);
      assert.equal(echo.headers["cache-control"], "no-cache", `global ${mode}`);
      assert.equal(echo.headers.pragma, "no-cache", `global ${mode}`);
    }
    const serviceDefault = JSON.parse((await callText("/run/service/echo")).text);
    assert.equal(serviceDefault.cf.includes("cacheTtl"), false);
    assert.equal(serviceDefault.cf.includes("cacheForceRevalidate"), false);
    const serviceStore = JSON.parse((await callText("/run/service/echo?cache=no-store")).text);
    assert.match(serviceStore.cf, /"cacheTtl":-1/);
    assert.match(serviceStore.cf, /"cacheLevel":"bypass"/);
    const serviceNoCache = JSON.parse((await callText("/run/service/echo?cache=no-cache")).text);
    assert.match(serviceNoCache.cf, /"cacheForceRevalidate":true/);
    for (const mode of ["no-store", "no-cache"]) {
      const asset = await callText(`/run/assets/hello.txt?cache=${mode}`);
      assert.equal(asset.status, 200);
      assert.equal(asset.text, "hello from assets\n");
    }
    for (const target of ["global", "service", "assets"]) {
      for (const mode of ["reload", "force-cache", "only-if-cached"]) {
        const before = await originRequests();
        const rejected = await callText(
          `/run/${target}/${target === "assets" ? "hello.txt" : "echo"}?cache=${mode}&method=POST&body=payload`,
        );
        assert.equal(rejected.status, 400, `${target} ${mode}`);
        assert.equal(rejected.text, "invalid:Unsupported request cache mode");
        assert.equal(await originRequests(), before, `${target} ${mode} dispatched`);
      }
    }
  }

  // Header and credential filtering against real host inputs.
  {
    const headers = {
      Cookie: "session=inherited",
      Authorization: "Bearer inherited",
      "Proxy-Authorization": "Basic inherited",
      "X-Test": "kept",
    };
    const globalInherited = JSON.parse(
      (await callText("/run/global/echo?cred=inherit", { headers })).text,
    );
    assert.equal(globalInherited.headers.cookie, undefined);
    assert.equal(globalInherited.headers.authorization, undefined);
    assert.equal(globalInherited.headers["proxy-authorization"], undefined);
    assert.equal(globalInherited.headers["x-test"], "kept");
    const serviceInherited = JSON.parse(
      (await callText("/run/service/echo?cred=inherit", { headers })).text,
    );
    const inheritedMap = Object.fromEntries(serviceInherited.headers);
    assert.equal(inheritedMap.cookie, undefined);
    assert.equal(inheritedMap.authorization, undefined);
    assert.equal(inheritedMap["proxy-authorization"], undefined);
    assert.equal(inheritedMap.host, undefined);
    assert.equal(inheritedMap["content-length"], undefined);
    assert.equal(inheritedMap.connection, undefined);
    assert.equal(inheritedMap["transfer-encoding"], undefined);
    assert.equal(inheritedMap.upgrade, undefined);
    assert.equal(inheritedMap["x-test"], "kept");
    for (const target of ["global", "service"]) {
      const explicit = JSON.parse(
        (await callText(`/run/${target}/echo?cred=explicit`, { headers })).text,
      );
      const map = target === "global" ? explicit.headers : Object.fromEntries(explicit.headers);
      assert.equal(map.cookie, "session=inherited", `${target} explicit cookie`);
      assert.equal(map.authorization, "Bearer inherited", `${target} explicit authorization`);
      assert.equal(map["x-test"], "kept", `${target} explicit custom`);
      assert.equal(map["proxy-authorization"], undefined, `${target} proxy authorization`);
      assert.equal(map.host, target === "global" ? new URL(ORIGIN).host : undefined);
    }
    assert.equal((await callText("/run/assets/hello.txt?cred=explicit", { headers })).status, 200);
  }

  // Portable-only options remain accepted without changing host headers.
  {
    const query =
      "credentials=include&mode=no-cors&keepalive=1&priority=high&referrer=https%3A%2F%2Fref.example%2F&referrer_policy=no-referrer&duplex=half";
    for (const target of ["global", "service"]) {
      const reply = await callText(`/run/${target}/echo?${query}`);
      assert.equal(reply.status, 200, target);
      const echo = JSON.parse(reply.text);
      const map = target === "global" ? echo.headers : Object.fromEntries(echo.headers);
      assert.equal(map.referer, undefined, `${target} referrer`);
      assert.equal(map.cookie, undefined, `${target} credentials`);
    }
    assert.equal((await callText(`/run/assets/hello.txt?${query}`)).status, 200);
  }

  // Integrity rejection remains before binding lookup, upload and dispatch.
  {
    for (const target of ["global", "service", "assets"]) {
      const path = target === "assets" ? "hello.txt" : "echo";
      const before = await originRequests();
      const bad = await callText(`/run/${target}/${path}?integrity=bad&method=POST&body=payload`);
      assert.equal(bad.status, 400);
      assert.equal(bad.text, "invalid:Unsupported request integrity");
      assert.equal(await originRequests(), before);
      const space = await callText(`/run/${target}/${path}?integrity=space`);
      assert.equal(space.status, 400);
      assert.equal(space.text, "invalid:Unsupported request integrity");
      const empty = await callText(`/run/${target}/${path}?integrity=empty`);
      assert.equal(empty.status, 200);
    }
  }

  // Deadlines and cancellation before and after response headers.
  {
    const aborted = "/run/global/echo?abort=1";
    assert.equal((await callText(aborted)).status, 499);
    assert.equal((await callText("/run/service/echo?abort=1")).status, 499);
    assert.equal((await callText("/run/assets/hello.txt?abort=1")).status, 499);
    assert.equal((await callText("/run/global/slowheaders?timeout=50")).status, 504);
    assert.equal((await callText("/run/service/slowheaders?timeout=50")).status, 504);

    const badCacheIntegrity = await callText("/run/global/echo?integrity=bad&cache=reload");
    assert.equal(badCacheIntegrity.text, "invalid:Unsupported request integrity");

    // Buffered responses wait for the body; a deadline after headers fails them
    // and cancels the streaming upstream.
    for (const target of ["global", "service"]) {
      const prior = await stats();
      const result = await callText(`/run/${target}/stream?timeout=100`);
      assert.equal(result.status, 504, `${target} buffered deadline`);
      assert.equal(result.text, "timeout");
      for (let i = 0; i < 40; i++) {
        if ((await stats()).streamAborted > prior.streamAborted) break;
        await wait(50);
      }
      assert.ok(
        (await stats()).streamAborted > prior.streamAborted,
        `${target} upstream cancellation`,
      );
    }

    // Streamed responses fail the body after headers and release deadlines.
    for (const target of ["global", "service"]) {
      const prior = await stats();
      const response = await lab(`/run/${target}/stream?stream=1&timeout=100`);
      assert.equal(response.status, 200, `${target} streamed headers`);
      await assert.rejects(response.text(), `${target} streamed body`);
      for (let i = 0; i < 40; i++) {
        if ((await stats()).streamAborted > prior.streamAborted) break;
        await wait(50);
      }
      assert.ok((await stats()).streamAborted > prior.streamAborted, `${target} streamed cancel`);
    }

    // A real static asset may finish before a timer fires. Check its bytes
    // here; fetchers.mjs stalls the Assets body to prove deadline handling.
    const assetResponse = await lab("/run/assets/large.bin?stream=1");
    assert.equal(assetResponse.status, 200);
    assert(
      Buffer.from(await assetResponse.arrayBuffer()).equals(Buffer.alloc(3 * 1024 * 1024, 65)),
    );

    // A received stream can be cancelled after headers without breaking the
    // invocation or the next request. Local Wrangler's dev proxy does not
    // propagate that client cancellation to the upstream worker response.
    for (const [target, path] of [
      ["global", "stream"],
      ["service", "stream"],
      ["assets", "large.bin"],
    ]) {
      const response = await lab(`/run/${target}/${path}?stream=1`);
      assert.equal(response.status, 200, `${target} cancel headers`);
      const reader = response.body.getReader();
      await reader.read();
      await reader.cancel("client-cancel");
      assert.equal(
        (await callText(`/run/${target}/${path === "stream" ? "echo" : "hello.txt"}`)).status,
        200,
      );
    }
  }

  // Unsupported assets combinations: only GET and HEAD are served; body-bearing
  // methods answer 405 from the host binding.
  {
    const post = await callText("/run/assets/hello.txt?method=POST&body=payload");
    assert.equal(post.status, 405);
    const remove = await callText("/run/assets/hello.txt?method=DELETE");
    assert.equal(remove.status, 405);
    const head = await callText("/run/assets/hello.txt?method=HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.text, "");
    for (const target of ["global", "service", "assets"]) {
      for (const method of ["GET", "HEAD"]) {
        const invalid = await callText(`/run/${target}/echo?method=${method}&body=payload`);
        assert.equal(invalid.status, 400);
        assert.equal(invalid.text, "request");
      }
    }
  }

  for (const entry of children) await stopWorker(entry);
  children.length = 0;
  console.log("Outbound Fetch host inputs across global Fetch, Service and Assets passed");
} finally {
  await Promise.all(children.map(stopWorker));
  await Promise.all(
    servers.map(
      (server) =>
        new Promise((resolve) => {
          if (!server.listening) return resolve();
          server.close(() => resolve());
        }),
    ),
  );
  rmSync(root, { recursive: true, force: true });
}
