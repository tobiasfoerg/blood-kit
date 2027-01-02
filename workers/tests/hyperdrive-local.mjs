// Real disposable PostgreSQL, generated example Wasm and local Wrangler.
// Locates initdb, pg_ctl and postgres from POSTGRES_BIN or PATH. No psql or
// password is required because the cluster uses host/local trust auth.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const dbPort = 20190;
const workerPort = 20191;
const inspectorPort = 20192;
const failedStartupPort = 20193;
for (const port of [dbPort, workerPort, inspectorPort, failedStartupPort]) {
  assert(Number.isInteger(port) && port >= 20190 && port <= 20199);
}

function findPostgresBin() {
  const dirs = [];
  if (process.env.POSTGRES_BIN) dirs.push(process.env.POSTGRES_BIN);
  for (const dir of (process.env.PATH ?? "").split(delimiter)) if (dir) dirs.push(dir);
  for (const dir of dirs) {
    if (["initdb", "pg_ctl", "postgres"].every((name) => existsSync(join(dir, name)))) return dir;
  }
  throw new Error(
    "PostgreSQL tools not found; set POSTGRES_BIN or PATH to a directory containing initdb, pg_ctl and postgres",
  );
}

const pgBin = findPostgresBin();
const initdb = join(pgBin, "initdb");
const pgCtl = join(pgBin, "pg_ctl");
const postgres = join(pgBin, "postgres");
const root = mkdtempSync(join(tmpdir(), "bwhd-"));
const dataDir = join(root, "data");
const socketDir = join(root, "sock");
const logFile = join(root, "postgres.log");
const userName = "workers_blood";
const password = "workers_blood";
const database = "workers_blood_hyperdrive";
const dsn = `postgres://${userName}:${password}@127.0.0.1:${dbPort}/${database}`;
const adminDsn = `postgres://${userName}:${password}@127.0.0.1:${dbPort}/postgres`;
mkdirSync(socketDir);

class PostgresClient {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.messages = [];
    this.waiters = [];
    this.closed = false;
    this.error = null;
    socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.parse();
    });
    socket.on("error", (error) => {
      this.error = error;
      this.flush();
    });
    socket.on("close", () => {
      this.closed = true;
      this.flush();
    });
  }

  parse() {
    while (this.buffer.length >= 5) {
      const type = String.fromCharCode(this.buffer[0]);
      const length = this.buffer.readInt32BE(1);
      if (length < 4) throw new Error("Invalid PostgreSQL message length");
      const total = 1 + length;
      if (this.buffer.length < total) return;
      const payload = this.buffer.subarray(5, total);
      this.buffer = this.buffer.subarray(total);
      const waiter = this.waiters.shift();
      if (waiter) waiter.resolve({ type, payload });
      else this.messages.push({ type, payload });
    }
  }

  flush() {
    const failure = this.error ?? new Error("PostgreSQL connection closed");
    while (this.waiters.length) this.waiters.shift().reject(failure);
  }

  next() {
    if (this.messages.length) return Promise.resolve(this.messages.shift());
    if (this.closed || this.error)
      return Promise.reject(this.error ?? new Error("Connection closed"));
    return new Promise((resolveMessage, reject) => {
      this.waiters.push({ resolve: resolveMessage, reject });
    });
  }

  send(type, payload) {
    const header = Buffer.alloc(5);
    header[0] = type.charCodeAt(0);
    header.writeInt32BE(payload.length + 4, 1);
    this.socket.write(Buffer.concat([header, payload]));
  }

  errorFrom() {
    // Keep server diagnostics out of test failures and logs.
    return new Error("PostgreSQL protocol error");
  }

  async startup() {
    const params = Buffer.from(
      [
        ["user", userName],
        ["database", this.database],
        ["client_encoding", "UTF8"],
        ["application_name", "workers-blood-hyperdrive-probe"],
      ]
        .flatMap(([key, value]) => [key, value])
        .join("\0") + "\0\0",
      "utf8",
    );
    const header = Buffer.alloc(8);
    header.writeInt32BE(params.length + 8, 0);
    header.writeInt32BE(196608, 4);
    this.socket.write(Buffer.concat([header, params]));
    for (;;) {
      const message = await this.next();
      if (message.type === "R") {
        const code = message.payload.readInt32BE(0);
        if (code !== 0) throw new Error("PostgreSQL startup failed");
      } else if (message.type === "E") {
        throw this.errorFrom(message.payload);
      } else if (message.type === "Z") {
        return;
      }
    }
  }

  async query(sql) {
    this.send("Q", Buffer.from(sql + "\0", "utf8"));
    const fields = [];
    const rows = [];
    let command = "";
    let error;
    for (;;) {
      const message = await this.next();
      if (message.type === "T") {
        const payload = message.payload;
        const count = payload.readInt16BE(0);
        let at = 2;
        fields.length = 0;
        for (let i = 0; i < count; i++) {
          const end = payload.indexOf(0, at);
          fields.push(payload.subarray(at, end).toString("utf8"));
          at = end + 1 + 18;
        }
      } else if (message.type === "D") {
        const payload = message.payload;
        const count = payload.readInt16BE(0);
        let at = 2;
        const row = [];
        for (let i = 0; i < count; i++) {
          const length = payload.readInt32BE(at);
          at += 4;
          if (length < 0) row.push(null);
          else {
            row.push(payload.subarray(at, at + length).toString("utf8"));
            at += length;
          }
        }
        rows.push(row);
      } else if (message.type === "C") {
        command = message.payload.subarray(0, message.payload.indexOf(0)).toString("utf8");
      } else if (message.type === "E") {
        error ??= this.errorFrom(message.payload);
      } else if (message.type === "Z") {
        break;
      }
    }
    if (error) throw error;
    return { fields, rows, command };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.end();
    } catch {}
    try {
      this.socket.destroy();
    } catch {}
    this.flush();
  }
}

async function connectPostgres(connectionString) {
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("PostgreSQL URL required");
  }
  const socket = net.createConnection({
    host: url.hostname,
    port: Number(url.port || 5432),
  });
  const client = new PostgresClient(socket);
  try {
    await once(socket, "connect");
    socket.setNoDelay(true);
    client.database = decodeURIComponent(url.pathname.replace(/^\//, ""));
    await client.startup();
    return client;
  } catch {
    client.close();
    throw new Error("PostgreSQL connection failed");
  }
}

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

let pgStarted = false;
let cleaned = false;
function postgresRunning() {
  try {
    execFileSync(pgCtl, ["-D", dataDir, "status"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
function stopCluster() {
  if (cleaned) return;
  if (pgStarted) {
    try {
      execFileSync(pgCtl, ["-D", dataDir, "-m", "immediate", "stop", "-w"], {
        stdio: "ignore",
      });
    } catch {}
    if (postgresRunning()) throw new Error("PostgreSQL is still running");
    pgStarted = false;
  }
  // Remove the cluster only after PostgreSQL has stopped.
  rmSync(root, { recursive: true, force: true });
  cleaned = true;
}

const spawned = new Set();
function stopWrangler(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}
process.on("exit", () => {
  for (const child of spawned) stopWrangler(child);
  try {
    stopCluster();
  } catch {}
});
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

async function stopChild(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, "exit");
  stopWrangler(child);
  const timer = setTimeout(() => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
  }, 3000);
  try {
    await exit;
  } finally {
    clearTimeout(timer);
    spawned.delete(child);
  }
}

function wrapperSource(table, missingTable) {
  return `import generated from "./build/entrypoint.mjs"

const PROBE_TABLE = ${JSON.stringify(table)}
const MISSING_TABLE = ${JSON.stringify(missingTable)}
const PROBE_APPLICATION = "workers-blood-hyperdrive-wrapper-probe"
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function text(status, body) {
  return new Response(body, { status })
}

// Test-only Worker database client: uses the real local Hyperdrive binding
// socket and runs one fixed SELECT. No URL or diagnostic is logged or returned.
async function probe(env, fail) {
  let socket
  let reader
  let writer
  try {
    const connectionString = env.HYPERDRIVE.connectionString
    const url = new URL(connectionString)
    const user = decodeURIComponent(url.username)
    const database = decodeURIComponent(
      url.pathname.startsWith("/") ? url.pathname.slice(1) : url.pathname,
    )
    socket = env.HYPERDRIVE.connect()
    await socket.opened
    writer = socket.writable.getWriter()
    reader = socket.readable.getReader()
    let buffer = new Uint8Array(0)
    async function nextMessage() {
      for (;;) {
        if (buffer.length >= 5) {
          const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
          const type = String.fromCharCode(buffer[0])
          const length = view.getInt32(1)
          if (length < 4) throw new Error("protocol")
          const total = 1 + length
          if (buffer.length >= total) {
            const payload = buffer.slice(5, total)
            buffer = buffer.slice(total)
            return { type, payload }
          }
        }
        const { done, value } = await reader.read()
        if (done) throw new Error("closed")
        const next = new Uint8Array(buffer.length + value.length)
        next.set(buffer)
        next.set(value, buffer.length)
        buffer = next
      }
    }
    async function send(chunk) {
      await writer.write(chunk)
    }
    async function query(sql) {
      const sqlBytes = encoder.encode(sql + "\\0")
      const message = new Uint8Array(5 + sqlBytes.length)
      message[0] = 0x51
      new DataView(message.buffer).setInt32(1, 4 + sqlBytes.length)
      message.set(sqlBytes, 5)
      await send(message)
      let error = false
      let row = null
      for (;;) {
        const message = await nextMessage()
        if (message.type === "D") {
          const payload = message.payload
          const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
          const count = view.getInt16(0)
          let at = 2
          const values = []
          for (let i = 0; i < count; i++) {
            const length = view.getInt32(at)
            at += 4
            if (length < 0) values.push(null)
            else {
              values.push(decoder.decode(payload.subarray(at, at + length)))
              at += length
            }
          }
          row = values[0] || null
        } else if (message.type === "E") {
          error = true
        } else if (message.type === "Z") {
          break
        }
      }
      if (error) throw new Error("query")
      return row
    }
    const params = encoder.encode(
      [
        "user",
        user,
        "database",
        database,
        "client_encoding",
        "UTF8",
        "application_name",
        PROBE_APPLICATION,
      ].join("\\0") + "\\0\\0",
    )
    const startup = new Uint8Array(8 + params.length)
    new DataView(startup.buffer).setInt32(0, 8 + params.length)
    new DataView(startup.buffer).setInt32(4, 196608)
    startup.set(params, 8)
    await send(startup)
    for (;;) {
      const message = await nextMessage()
      if (message.type === "R") {
        const view = new DataView(
          message.payload.buffer,
          message.payload.byteOffset,
          message.payload.byteLength,
        )
        if (view.getInt32(0) !== 0) throw new Error("auth")
      } else if (message.type === "E") {
        throw new Error("startup")
      } else if (message.type === "Z") {
        break
      }
    }
    const sql = fail
      ? "SELECT note FROM " + MISSING_TABLE
      : "SELECT note FROM " + PROBE_TABLE + " WHERE id = 1"
    const row = await query(sql)
    if (typeof row !== "string") return text(502, "probe_failed")
    return text(200, fail ? "unexpected" : row)
  } catch {
    return text(502, "probe_failed")
  } finally {
    try {
      await reader?.cancel()
    } catch {}
    try {
      await writer?.close()
    } catch {}
    try {
      await socket?.close()
    } catch {}
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === "/probe") return probe(env, false)
    if (url.pathname === "/probe-fail") return probe(env, true)
    return generated.fetch(request, env, ctx)
  },
}
`;
}

async function startWrangler(runDir, config, extraEnv = {}, probeTable) {
  mkdirSync(runDir, { recursive: true });
  cpSync(resolve("examples/hyperdrive/build"), join(runDir, "build"), { recursive: true });
  const source = JSON.parse(
    readFileSync(resolve("examples/hyperdrive/wrangler.jsonc"), "utf8").replace(
      /,\s*(?=[}\]])/g,
      "",
    ),
  );
  const { $schema: _schema, build: _build, ...base } = source;
  writeFileSync(
    join(runDir, "wrangler.json"),
    JSON.stringify({ ...base, ...config, main: "wrapper.mjs" }),
  );
  writeFileSync(
    join(runDir, "wrapper.mjs"),
    wrapperSource(probeTable, `hyperdrive_missing_${Date.now()}`),
  );
  let log = "";
  const child = spawn(
    resolve("examples/hyperdrive/node_modules/.bin/wrangler"),
    [
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(workerPort),
      "--inspector-port",
      String(inspectorPort),
    ],
    {
      cwd: runDir,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: runDir,
        CI: "1",
        NO_COLOR: "1",
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_CHECK_FOR_UPDATES: "false",
        WRANGLER_WRITE_LOGS: "false",
        ...extraEnv,
      },
    },
  );
  spawned.add(child);
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (chunk) => {
      log += chunk;
    });
  const origin = `http://127.0.0.1:${workerPort}`;
  const deadline = Date.now() + 30000;
  while (!log.includes(`Ready on ${origin}`)) {
    if (child.exitCode !== null || Date.now() >= deadline) await stopChild(child);
    assert.equal(child.exitCode, null, "Wrangler exited before becoming ready");
    assert(Date.now() < deadline, "Wrangler startup timed out");
    await wait(50);
  }
  return {
    child,
    origin,
    log: () => log,
    async request(path, init) {
      const response = await fetch(origin + path, {
        signal: AbortSignal.timeout(10000),
        redirect: "error",
        ...init,
      });
      const text = await response.text();
      return { status: response.status, text };
    },
    async expect(path, status, text, init) {
      const result = await this.request(path, init);
      if (result.status !== status) throw new Error(`${path}: unexpected status ${result.status}`);
      if (result.text !== text) throw new Error(`${path}: unexpected response`);
      if (result.text.includes(dsn) || result.text.includes("workers_blood")) {
        throw new Error(`${path}: response leaked connection details`);
      }
    },
  };
}

async function tableRemoved(table) {
  const client = await connectPostgres(dsn);
  try {
    const remaining = await client.query(
      `SELECT to_regclass(${sqlString(`public.${table}`)}) IS NULL AS cleaned`,
    );
    return remaining.rows[0]?.[0] === "t";
  } finally {
    client.close();
  }
}

async function prepareProbeTable(table) {
  const client = await connectPostgres(dsn);
  try {
    await client.query(`CREATE TABLE ${table} (id integer PRIMARY KEY, note text)`);
    await client.query(
      `INSERT INTO ${table} (id, note) VALUES (1, ${sqlString("ephemeral wrapper row")})`,
    );
  } finally {
    client.close();
  }
}

async function dropProbeTable(table) {
  const client = await connectPostgres(dsn);
  try {
    await client.query(`DROP TABLE IF EXISTS ${table}`);
  } finally {
    client.close();
  }
}

async function expectNoWrapperConnections() {
  const deadline = Date.now() + 5000;
  for (;;) {
    const client = await connectPostgres(adminDsn);
    let count = 0;
    try {
      const result = await client.query(
        "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'workers-blood-hyperdrive-wrapper-probe'",
      );
      count = Number(result.rows[0]?.[0] ?? "0");
    } finally {
      client.close();
    }
    if (count === 0) return;
    if (Date.now() >= deadline) throw new Error("Hyperdrive socket was not closed");
    await wait(50);
  }
}

async function failedStartupClosesClient() {
  let accepted = false;
  let acceptedSocket;
  const closed = Promise.withResolvers();
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    accepted = true;
    acceptedSocket = socket;
    const markClosed = () => closed.resolve();
    socket.once("end", markClosed);
    socket.once("close", markClosed);
    socket.once("error", markClosed);
    socket.once("data", () => {
      const payload = Buffer.from([0, 0, 0, 0]);
      const header = Buffer.alloc(5);
      header[0] = "E".charCodeAt(0);
      header.writeInt32BE(payload.length + 4, 1);
      socket.write(Buffer.concat([header, payload]));
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(failedStartupPort, "127.0.0.1", resolve);
  });
  try {
    await assert.rejects(
      connectPostgres(
        `postgres://${userName}:${password}@127.0.0.1:${failedStartupPort}/${database}`,
      ),
      /PostgreSQL connection failed/,
    );
    assert.equal(accepted, true);
    await Promise.race([
      closed.promise,
      wait(1000).then(() => {
        throw new Error("Failed startup did not close the PostgreSQL client socket");
      }),
    ]);
  } finally {
    acceptedSocket?.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function exerciseDisposableDatabase() {
  const table = `hyperdrive_probe_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  let client = await connectPostgres(dsn);
  let failureCaught = false;
  try {
    await client.query(`CREATE TABLE ${table} (id integer PRIMARY KEY, note text)`);
    await client.query(
      `INSERT INTO ${table} (id, note) VALUES (1, ${sqlString("ephemeral local row")})`,
    );
    const inserted = await client.query(`SELECT id, note FROM ${table} ORDER BY id`);
    assert.deepEqual(inserted.rows, [["1", "ephemeral local row"]]);
    // Simulate a failing operation and clean the disposable table up in finally.
    try {
      await client.query(`SELECT id FROM ${table} WHERE note = 'missing row'`);
      await client.query("SELECT * FROM table_that_does_not_exist");
    } catch {
      failureCaught = true;
    }
    assert.ok(failureCaught);
  } finally {
    try {
      await client.query(`DROP TABLE IF EXISTS ${table}`);
    } finally {
      client.close();
    }
  }
  assert.ok(await tableRemoved(table));
}

try {
  await failedStartupClosesClient();
  execFileSync(
    initdb,
    [
      "-D",
      dataDir,
      "--no-locale",
      "--encoding=UTF8",
      "--auth-local=trust",
      "--auth-host=trust",
      "--username",
      userName,
    ],
    { stdio: "pipe" },
  );
  execFileSync(
    pgCtl,
    [
      "-D",
      dataDir,
      "-l",
      logFile,
      "-o",
      `-p ${dbPort} -h 127.0.0.1 -k ${socketDir}`,
      "start",
      "-w",
    ],
    { stdio: "pipe" },
  );
  pgStarted = true;
  assert.ok(existsSync(postgres));
  for (let i = 0; i < 100; i++) {
    try {
      const probe = await connectPostgres(adminDsn);
      await probe.close();
      break;
    } catch (error) {
      if (i === 99) throw error;
      await wait(50);
    }
  }
  const admin = await connectPostgres(adminDsn);
  try {
    await admin.query(`CREATE DATABASE ${database}`);
  } finally {
    await admin.close();
  }

  // Real local database access with disposable data and failure cleanup.
  await exerciseDisposableDatabase();
  const probeTable = `hyperdrive_wrapper_probe_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  await prepareProbeTable(probeTable);
  let probeCleaned = false;
  try {
    // Config-provided localConnectionString through real local Wrangler.
    const run1 = join(root, "wrangler-config");
    const source = JSON.parse(
      readFileSync(resolve("examples/hyperdrive/wrangler.jsonc"), "utf8").replace(
        /,\s*(?=[}\]])/g,
        "",
      ),
    );
    const hyperdrive = source.hyperdrive.map((entry) =>
      entry.binding === "HYPERDRIVE" ? { ...entry, localConnectionString: dsn } : entry,
    );
    const first = await startWrangler(run1, { hyperdrive }, {}, probeTable);
    try {
      // The test-only wrapper runs a fixed SELECT through the real local
      // Hyperdrive socket in Workerd, then the SDK routes run in the generated
      // Wasm through the same binding.
      await first.expect("/probe", 200, "ephemeral wrapper row");
      await expectNoWrapperConnections();
      await first.expect("/probe-fail", 502, "probe_failed");
      await expectNoWrapperConnections();
      await first.expect("/", 200, "configured");
      await first.expect("/redacted", 200, "redacted");
      await first.expect("/wrong", 409, "wrong_binding");
      await first.expect("/missing", 404, "missing_binding");
      await first.expect("/", 405, "method_not_allowed", { method: "POST" });
      await first.expect("/unknown", 404, "not_found");
      await exerciseDisposableDatabase();
    } finally {
      await stopChild(first.child);
    }
    assert.ok(!first.log().includes(dsn), "Wrangler log leaked the connection string");
    assert.ok(!first.log().includes(`${userName}:${password}`), "Wrangler log leaked credentials");

    // Environment-specific localConnectionString override with no config value.
    const run2 = join(root, "wrangler-env");
    const withoutLocal = source.hyperdrive.map((entry) => {
      if (entry.binding !== "HYPERDRIVE") return entry;
      const copy = { ...entry };
      delete copy.localConnectionString;
      return copy;
    });
    const second = await startWrangler(
      run2,
      { hyperdrive: withoutLocal },
      { CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: dsn },
      probeTable,
    );
    try {
      await second.expect("/probe", 200, "ephemeral wrapper row");
      await expectNoWrapperConnections();
      await second.expect("/", 200, "configured");
      await second.expect("/redacted", 200, "redacted");
    } finally {
      await stopChild(second.child);
    }
    assert.ok(!second.log().includes(dsn), "Wrangler log leaked the connection string");
    await dropProbeTable(probeTable);
    probeCleaned = true;
    assert.ok(await tableRemoved(probeTable), "Probe table was not removed");
  } finally {
    if (!probeCleaned) {
      try {
        await dropProbeTable(probeTable);
      } catch {}
    }
  }

  stopCluster();
  assert.ok(!existsSync(dataDir), "PostgreSQL data directory was not removed");
  assert.ok(!existsSync(root), "Temporary cluster directory was not removed");
} finally {
  stopCluster();
}
console.log(
  "Local PostgreSQL access, Worker Hyperdrive SELECT, failure cleanup, socket cleanup and environment override passed",
);
