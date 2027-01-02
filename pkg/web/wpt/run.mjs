// Portable URL/Fetch conformance differential harness.
//
// Runs checked-in selected WPT cases through web_sys (native Blood) and
// native JavaScript (Node), compares values, errors and state transitions,
// checks recorded WPT expectations and prints pass/fail/skip counts by
// surface. It only needs this package (package.blood + src), Node and an
// active Blood 0.0.30 toolchain supplied by the caller.

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const fixtures = fileURLToPath(new URL(".", import.meta.url));
const defaultPackageDir = resolve(fixtures, "../web_sys");
const defaultCasesPath = join(fixtures, "cases.json");
const defaultProbeTemplate = join(fixtures, "probe.blood.in");
const defaultProvenancePath = join(fixtures, "provenance.json");

const hexBytes = (hex) =>
  Uint8Array.from(hex.match(/../g)?.map((byte) => parseInt(byte, 16)) ?? []);
const byteArray = (bytes) => [...bytes];

function headersSnapshot(headers) {
  return {
    entries: [...headers.entries()].map(([name, value]) => [name, value]),
    keys: [...headers.keys()],
    values: [...headers.values()],
    setCookie: headers.getSetCookie(),
  };
}

function urlSnapshot(url) {
  return {
    href: url.href,
    origin: url.origin,
    protocol: url.protocol,
    username: url.username,
    password: url.password,
    host: url.host,
    hostname: url.hostname,
    port: url.port,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    searchParams: url.searchParams.toString(),
  };
}

function urlParamsSnapshot(url) {
  return {
    href: url.href,
    search: url.search,
    string: url.searchParams.toString(),
    entries: [...url.searchParams.entries()].map(([name, value]) => [name, value]),
  };
}

function uspSnapshot(params) {
  return {
    string: params.toString(),
    size: params.size,
    entries: [...params.entries()].map(([name, value]) => [name, value]),
  };
}

function requestSnapshot(request) {
  return {
    method: request.method,
    url: request.url,
    mode: request.mode,
    credentials: request.credentials,
    cache: request.cache,
    redirect: request.redirect,
    referrer: request.referrer,
    body_used: request.bodyUsed,
    body_null: request.body === null,
    headers: headersSnapshot(request.headers),
  };
}

function responseSnapshot(response) {
  return {
    status: response.status,
    status_text: response.statusText,
    ok: response.ok,
    type: response.type,
    url: response.url,
    redirected: response.redirected,
    body_used: response.bodyUsed,
    body_null: response.body === null,
    headers: headersSnapshot(response.headers),
  };
}

function headersOp(headers, action, name, value) {
  if (action === "snapshot") return headersSnapshot(headers);
  if (action === "get") return headers.get(name);
  if (action === "has") return headers.has(name);
  if (action === "append") {
    headers.append(name, value);
    return null;
  }
  if (action === "set") {
    headers.set(name, value);
    return null;
  }
  if (action === "delete") {
    headers.delete(name);
    return null;
  }
  return { error: "UnsupportedOperation" };
}

function bodyInit(kind, value, extra) {
  if (kind === "text") return value;
  if (kind === "bytes") return hexBytes(value);
  if (kind === "blob") return new Blob([hexBytes(value)], { type: extra });
  if (kind === "usp") return new URLSearchParams(value);
  return null;
}

async function bodyRead(target, kind) {
  try {
    if (kind === "text") return await target.text();
    if (kind === "bytes") return byteArray(new Uint8Array(await target.arrayBuffer()));
    if (kind === "json") return await target.json();
    if (kind === "blob") {
      const blob = await target.blob();
      return {
        type: blob.type,
        size: blob.size,
        bytes: byteArray(new Uint8Array(await blob.arrayBuffer())),
      };
    }
    if (kind === "used") return target.bodyUsed;
    if (kind === "null") return target.body === null;
    return { error: "UnsupportedOperation" };
  } catch (error) {
    return { error: error.name };
  }
}

export async function executeNode(caseDef) {
  const state = {};
  const observations = [];
  for (const step of caseDef.steps) {
    const args = step.args ?? [];
    const op = step.op;
    try {
      let result;
      if (op === "url_new") {
        const base = args[1] ?? undefined;
        state.url = base === undefined ? new URL(args[0]) : new URL(args[0], base);
        result = urlSnapshot(state.url);
      } else if (op === "url_snapshot") {
        result = urlSnapshot(state.url);
      } else if (op === "url_set") {
        state.url[args[0]] = args[1];
        result = urlSnapshot(state.url);
      } else if (op === "url_params_op") {
        const [action, name, value] = args;
        if (action === "append") state.url.searchParams.append(name, value ?? "");
        else if (action === "set") state.url.searchParams.set(name, value ?? "");
        else if (action === "delete") {
          if (value === null || value === undefined) state.url.searchParams.delete(name);
          else state.url.searchParams.delete(name, value);
        }
        result = urlParamsSnapshot(state.url);
      } else if (op === "url_params_sort") {
        state.url.searchParams.sort();
        result = urlParamsSnapshot(state.url);
      } else if (op === "url_params_snapshot") {
        result = urlParamsSnapshot(state.url);
      } else if (op === "usp_new") {
        state.usp = new URLSearchParams(args[0]);
        result = uspSnapshot(state.usp);
      } else if (op === "usp_append") {
        state.usp.append(args[0], args[1]);
        result = null;
      } else if (op === "usp_set") {
        state.usp.set(args[0], args[1]);
        result = null;
      } else if (op === "usp_delete") {
        const value = args[1];
        if (value === null || value === undefined) state.usp.delete(args[0]);
        else state.usp.delete(args[0], value);
        result = null;
      } else if (op === "usp_sort") {
        state.usp.sort();
        result = null;
      } else if (op === "usp_get") {
        result = state.usp.get(args[0]);
      } else if (op === "usp_get_all") {
        result = state.usp.getAll(args[0]);
      } else if (op === "usp_has") {
        const value = args[1];
        result =
          value === null || value === undefined
            ? state.usp.has(args[0])
            : state.usp.has(args[0], value);
      } else if (op === "usp_snapshot") {
        result = uspSnapshot(state.usp);
      } else if (op === "headers_new") {
        state.headers = new Headers(args[0] ?? []);
        result = headersSnapshot(state.headers);
      } else if (op === "headers_from_record") {
        const record = {};
        for (const [name, value] of args[0] ?? []) record[name] = value;
        state.headers = new Headers(record);
        result = headersSnapshot(state.headers);
      } else if (op === "headers_request") {
        const options = { headers: args[2] ?? [] };
        if (args[1] !== null && args[1] !== undefined) options.mode = args[1];
        const request = new Request(args[0], options);
        state.headers = request.headers;
        result = headersSnapshot(state.headers);
      } else if (op === "headers_response") {
        const response = new Response(null, { status: args[1] ?? 200, headers: args[0] ?? [] });
        state.headers = response.headers;
        result = headersSnapshot(state.headers);
      } else if (op === "headers_redirect") {
        const status = args[1];
        const response =
          status === null || status === undefined
            ? Response.redirect(args[0])
            : Response.redirect(args[0], status);
        state.headers = response.headers;
        result = headersSnapshot(state.headers);
      } else if (op === "headers_error") {
        state.headers = Response.error().headers;
        result = headersSnapshot(state.headers);
      } else if (op === "headers_op") {
        result = headersOp(state.headers, args[0], args[1], args[2]);
      } else if (op === "holder_headers_op") {
        const target = args[0];
        const holder =
          target === "req"
            ? state.request
            : target === "req_clone"
              ? state.requestClone
              : target === "resp"
                ? state.response
                : target === "resp_clone"
                  ? state.responseClone
                  : null;
        if (!holder) throw new TypeError("UnsupportedOperation");
        result = headersOp(holder.headers, args[1], args[2], args[3]);
      } else if (op === "request_new") {
        const [target, method, kind, value, extra, mode, pairs] = args;
        const options = { headers: pairs ?? [], body: bodyInit(kind, value, extra) };
        if (method !== null && method !== undefined) options.method = method;
        if (mode !== null && mode !== undefined) options.mode = mode;
        state.request = new Request(target, options);
        result = requestSnapshot(state.request);
      } else if (op === "request_snapshot") {
        result = requestSnapshot(state.request);
      } else if (op === "response_new") {
        const [kind, value, extra, status, statusText, pairs] = args;
        const options = {
          status: status ?? 200,
          statusText: statusText ?? "",
          headers: pairs ?? [],
        };
        state.response = new Response(bodyInit(kind, value, extra), options);
        result = responseSnapshot(state.response);
      } else if (op === "response_snapshot") {
        result = responseSnapshot(state.response);
      } else if (op === "response_redirect") {
        const status = args[1];
        state.response =
          status === null || status === undefined
            ? Response.redirect(args[0])
            : Response.redirect(args[0], status);
        result = responseSnapshot(state.response);
      } else if (op === "response_error") {
        state.response = Response.error();
        result = responseSnapshot(state.response);
      } else if (op === "response_json") {
        const [text, status, statusText, pairs] = args;
        state.response = Response.json(JSON.parse(text), {
          status: status ?? 200,
          statusText: statusText ?? "",
          headers: pairs ?? [],
        });
        result = responseSnapshot(state.response);
      } else if (op === "clone_state") {
        if (args[0] === "req") state.requestClone = state.request.clone();
        else if (args[0] === "resp") state.responseClone = state.response.clone();
        else throw new TypeError("UnsupportedOperation");
        result = null;
      } else if (op === "body_read") {
        const target = args[0];
        const holder =
          target === "req"
            ? state.request
            : target === "req_clone"
              ? state.requestClone
              : target === "resp"
                ? state.response
                : target === "resp_clone"
                  ? state.responseClone
                  : null;
        result = await bodyRead(holder, args[1]);
      } else if (op === "state_snapshot") {
        const target = args[0];
        if (target === "req") result = requestSnapshot(state.request);
        else if (target === "req_clone") result = requestSnapshot(state.requestClone);
        else if (target === "resp") result = responseSnapshot(state.response);
        else if (target === "resp_clone") result = responseSnapshot(state.responseClone);
        else result = { error: "UnsupportedOperation" };
      } else {
        result = { error: "UnsupportedOperation" };
      }
      observations.push(result === undefined ? null : result);
    } catch (error) {
      observations.push({ error: error.name });
    }
  }
  return observations;
}

export function runBloodProbe({
  packageDir = defaultPackageDir,
  probeTemplate = defaultProbeTemplate,
  cases,
}) {
  const work = mkdtempSync(join(tmpdir(), "blood-wpt-"));
  try {
    mkdirSync(join(work, "pkg"), { recursive: true });
    mkdirSync(join(work, "probe", "src"), { recursive: true });
    cpSync(join(packageDir, "src"), join(work, "pkg/web_sys/src"), { recursive: true });
    cpSync(join(packageDir, "package.blood"), join(work, "pkg/web_sys/package.blood"));
    cpSync(probeTemplate, join(work, "probe/src/main.blood"));
    writeFileSync(
      join(work, "probe/package.blood"),
      `Package {
    name: "wpt_probe"
    entry: "wpt_probe.main"
    deps: [Dep { name: "web_sys", caps: [] }]
    caps: [.Fs, .Env, .Stdio]
    src: "src"
}
`,
    );
    writeFileSync(
      join(work, "workspace.blood"),
      `Workspace {
    toolchain: "0.0.30"
    members: ["pkg/web_sys", "probe"]
}
`,
    );
    const casesPath = join(work, "cases.json");
    writeFileSync(casesPath, JSON.stringify({ cases }));
    const env = { ...process.env, BLOOD_OFFLINE: "1", BLOOD_TOOLCHAIN_AUTO: "0" };
    delete env.BLOOD_DB;
    const run = spawnSync("blood", ["run", "probe", "--", casesPath], {
      env,
      cwd: work,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 180000,
    });
    if (run.error) throw run.error;
    if (run.status !== 0) {
      throw new Error(`blood probe failed (${run.status})\n${run.stdout}\n${run.stderr}`);
    }
    const results = new Map();
    const lengths = new Map(cases.map((c) => [c.id, c.steps.length]));
    for (const line of run.stdout.split("\n")) {
      if (!line.trim()) continue;
      const parsed = JSON.parse(line);
      if (
        !lengths.has(parsed.id) ||
        results.has(parsed.id) ||
        !Array.isArray(parsed.observations) ||
        parsed.observations.length !== lengths.get(parsed.id) ||
        parsed.observations.some((step) => step?.error === "UnsupportedOperation")
      )
        throw new Error(`Unknown, duplicate or incomplete observation: ${parsed.id}`);
      results.set(parsed.id, parsed.observations);
    }
    if (results.size !== cases.length)
      throw new Error(`Incomplete probe: ${results.size}/${cases.length}`);
    return results;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function matchesExpected(actual, expected) {
  if (expected !== null && typeof expected === "object" && !Array.isArray(expected)) {
    if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
    return Object.keys(expected).every(
      (key) => key in actual && matchesExpected(actual[key], expected[key]),
    );
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((value, index) => matchesExpected(actual[index], value));
  }
  return isDeepStrictEqual(actual, expected);
}

// Node 24 accepts some request-header mutations forbidden by Fetch. Permit
// only reads that match replaying those same operations on unguarded Headers.
function knownGuardDifference(entry, node, blood) {
  if (!entry.expectedDifference || entry.surface !== "headers") return false;
  const headers = new Headers();
  for (const [i, { op, args }] of entry.steps.entries()) {
    if (i === 0) {
      if (!isDeepStrictEqual(node[i], blood[i])) return false;
      continue;
    }
    if (op !== "holder_headers_op" && op !== "headers_op") return false;
    const [action, name, value] = op === "holder_headers_op" ? args.slice(1) : args;
    const plain = headersOp(headers, action, name, value);
    if (isDeepStrictEqual(node[i], blood[i])) continue;
    if (
      !["get", "has"].includes(action) ||
      !Object.hasOwn(entry.expected, i) ||
      !isDeepStrictEqual(node[i], plain)
    )
      return false;
  }
  return true;
}

export async function runDifferential({
  packageDir = defaultPackageDir,
  probeTemplate = defaultProbeTemplate,
  cases,
}) {
  const runnable = cases.filter((entry) => !entry.skip);
  const blood = runnable.length
    ? runBloodProbe({ packageDir, probeTemplate, cases: runnable })
    : new Map();
  const counts = {};
  const failures = [];
  const countFor = (surface) => {
    counts[surface] ??= { pass: 0, fail: 0, skip: 0 };
    return counts[surface];
  };
  for (const testCase of cases) {
    const bucket = countFor(testCase.surface ?? "unknown");
    if (testCase.skip) {
      bucket.skip += 1;
      continue;
    }
    const node = await executeNode(testCase);
    if (node.length !== testCase.steps.length)
      throw new Error(`Incomplete JS observation: ${testCase.id}`);
    const bloodObs = blood.get(testCase.id);
    let reason = null;
    let mismatch;
    if (!bloodObs) reason = "missing Blood observation";
    else {
      for (const [indexKey, expected] of Object.entries(testCase.expected ?? {})) {
        const index = Number(indexKey);
        if (!matchesExpected(bloodObs[index], expected)) {
          mismatch = { index, actual: bloodObs[index], native: node[index] };
          reason = `WPT expectation mismatch at step ${index}\n  expected: ${JSON.stringify(expected)}\n  blood:    ${JSON.stringify(bloodObs[index])}`;
          break;
        }
      }
      if (!reason && !isDeepStrictEqual(node, bloodObs)) {
        if (knownGuardDifference(testCase, node, bloodObs)) {
          bucket.skip += 1;
          continue;
        }
        reason = `Blood/JS mismatch\n  node:  ${JSON.stringify(node)}\n  blood: ${JSON.stringify(bloodObs)}`;
      }
    }
    if (reason) {
      bucket.fail += 1;
      failures.push({ id: testCase.id, surface: testCase.surface, reason, mismatch });
    } else {
      bucket.pass += 1;
    }
  }
  return { counts, failures };
}

function loadCases(provenance) {
  const bytes = readFileSync(defaultCasesPath);
  const digest = (data) => createHash("sha256").update(data).digest("hex");
  if (
    digest(bytes) !== provenance.cases_sha256 ||
    digest(readFileSync(join(fixtures, "LICENSE.md"))) !== provenance.upstream.license.sha256
  )
    throw new Error("WPT corpus or license differs from the pinned provenance");
  const { cases } = JSON.parse(bytes);
  if (cases.length !== 1470 || new Set(cases.map((c) => c.id)).size !== cases.length)
    throw new Error("Incomplete or duplicate WPT cases");
  return cases;
}

export function totalCounts(counts) {
  const total = { pass: 0, fail: 0, skip: 0 };
  for (const entry of Object.values(counts)) {
    total.pass += entry.pass;
    total.fail += entry.fail;
    total.skip += entry.skip;
  }
  return total;
}

async function negativeControl(cases) {
  const original = cases.find((c) => c.id === "url-parse-0001");
  const target = structuredClone(original);
  target.expected[0].href = "https://negative.invalid/";
  const { failures, counts } = await runDifferential({ cases: [target] });
  const mismatch = failures[0]?.mismatch;
  if (
    failures.length !== 1 ||
    totalCounts(counts).fail !== 1 ||
    failures[0].id !== target.id ||
    mismatch?.index !== 0 ||
    !isDeepStrictEqual(mismatch.actual, mismatch.native) ||
    !matchesExpected(mismatch.actual, original.expected[0])
  )
    throw new Error(`Unexpected control result: ${JSON.stringify(failures)}`);
  console.log(`negative control passed: ${target.id} rejected the altered href at step 0`);
}

function versionLine(command, args) {
  const run = spawnSync(command, args, { encoding: "utf8" });
  return run.status === 0 ? run.stdout.trim() : "unavailable";
}

async function main() {
  const args = process.argv.slice(2);
  const negative = args.includes("--negative-control");
  if (args.length !== Number(negative))
    throw new Error("Usage: node pkg/web/wpt/run.mjs [--negative-control]");
  const provenance = JSON.parse(readFileSync(defaultProvenancePath, "utf8"));
  const cases = loadCases(provenance);
  console.log(
    `Selected WPT ${provenance.upstream.revision} | ${versionLine("blood", ["--version"])} | Node ${process.version}`,
  );
  const result = await runDifferential({ cases });
  const surfaces = Object.keys(result.counts).sort();
  console.log("surface           pass  fail  skip");
  for (const surface of surfaces) {
    const entry = result.counts[surface];
    console.log(
      `${surface.padEnd(16)} ${String(entry.pass).padStart(5)} ${String(entry.fail).padStart(5)} ${String(entry.skip).padStart(5)}`,
    );
  }
  const total = totalCounts(result.counts);
  console.log(
    `${"total".padEnd(16)} ${String(total.pass).padStart(5)} ${String(total.fail).padStart(5)} ${String(total.skip).padStart(5)}`,
  );
  if (result.failures.length) {
    for (const failure of result.failures) {
      console.log(`\nFAIL ${failure.id} (${failure.surface}): ${failure.reason}`);
    }
    return 1;
  }
  for (const [surface, baseline] of Object.entries(provenance.baseline_counts)) {
    const row = result.counts[surface];
    if (
      !row ||
      row.pass < baseline.pass ||
      row.skip > baseline.skip ||
      row.pass + row.skip !== baseline.pass + baseline.skip
    )
      throw new Error(`Incomplete ${surface} coverage`);
  }
  if (total.pass + total.skip !== cases.length) throw new Error("Incomplete suite");
  if (negative) await negativeControl(cases);
  return 0;
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) process.exitCode = await main();
