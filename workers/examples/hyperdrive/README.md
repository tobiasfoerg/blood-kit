# Hyperdrive connection configuration

The [handler](src/main.blood) uses a generated
[binding accessor](src/ext/bindings.blood) for a declared Hyperdrive binding.
It reads the runtime connection URL only through
`worker.Hyperdrive.with_connection_string`, checks that interpolation and JSON
encoding redact it, and returns only a status category. The example never
logs, returns or stores the URL.

## Ownership

- **Cloudflare / Wrangler** owns binding configuration and connection
  parameters. In a deployed Worker, Cloudflare supplies the Hyperdrive
  connection URL and manages the Hyperdrive connection pool and query cache.
  Local Wrangler takes the URL from `localConnectionString` or the
  `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` environment
  variable and points local development at that database.
- **The SDK** owns manifest validation, generated accessors, the
  invocation-scoped `worker.Hyperdrive` handle, redaction with
  `std.Redacted<str>`, size limits and error categories. It does not open
  sockets, authenticate, pool connections, execute SQL or implement a
  PostgreSQL or MySQL client. It never calls the host `connect()` method.
- **The application** owns the database client and its lifecycle: choosing a
  driver or ORM, opening and closing connections or clients, TLS and
  `sslmode` behavior, transactions, retries, query parameterization and
  authorization. Expose the redacted URL only at the point where the client
  is constructed.

`env.HYPERDRIVE().with_connection_string<T>() { connection => ... }` runs
synchronously in the current turn. The callback receives
`std.Redacted<str>`; interpolation, `std.Show`, `dbg` and `std.json.encode`
render `<REDACTED>`. Use `connection.expose()` only to construct the
caller-owned database client. Redaction cannot prevent deliberate
`.expose()` or `.into_inner()` use or guarantee erasure of every copy.

## Run offline

Install the workspace from the Bloods root with `pnpm install --frozen-lockfile`.
Then build the example and run the offline test:

```sh
cd workers/examples/hyperdrive
blood run worker_build -- hyperdrive_demo.fetch --tracing --typed
cd ../..
node tests/hyperdrive.mjs
```

`tests/hyperdrive.mjs` builds a temporary fixture and loads its
Wasm with controlled fake bindings. It checks generated accessors, redacted
values, missing and wrong bindings, throwing getters, malformed runtime URLs,
size limits, silent SDK paths, and that changing the configured connection
details produces byte-identical generated source, adapter and Wasm. It also
checks that `Env.text`, `Env.json` and `Env.with_secret` cannot read declared
Hyperdrive names, that one host call reads the binding target and
`connectionString` once, and that an existing async step's serialized
continuation state contains no connection details across resume. It does not
start Wrangler or a database.

For the real local database and Wrangler check, provide disposable PostgreSQL
tools on `PATH` or set `POSTGRES_BIN` to a directory containing `initdb`,
`pg_ctl` and `postgres`. From `workers/`:

```sh
POSTGRES_BIN=/path/to/postgresql/bin node tests/hyperdrive-local.mjs
```

The test creates a fresh trust-authenticated cluster under the system
temporary directory on `127.0.0.1:20190` (loopback only, no Unix socket path
outside the temporary cluster directory), creates a disposable database,
table and row, checks a query failure and table cleanup in `finally`, then
stops PostgreSQL and verifies it is not running before removing the cluster
directory. It starts the built example in local Wrangler on
`127.0.0.1:20191` with the local binding. A generated **test-only** wrapper
Worker imports the built Wasm entrypoint, forwards the example routes to it,
and adds `/probe` and `/probe-fail`: these routes use the real local
`env.HYPERDRIVE.connect()` socket and the binding's actual `connectionString`
user/database to execute one fixed PostgreSQL `SELECT` against the disposable
table, then close the reader, writer and socket in `finally`. The test checks
that `pg_stat_activity` has no wrapper connections after both success and
failure, and that the connection URL and credentials do not appear in
responses or the Wrangler log. A second run repeats `/probe` with
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` overriding a config
without `localConnectionString`. The test's own small Node PostgreSQL client
only prepares and cleans up disposable data and checks failure cleanup; it is
test code, not SDK code. Failed startup connections are also checked to close.
Failure diagnostics contain only fixed messages and never print raw
PostgreSQL logs, Wrangler logs or responses. PostgreSQL must not be installed
globally on a developer machine; the test only locates the supplied binaries.

To run the example manually, supply a local PostgreSQL URL or rely on the
synthetic placeholder in [wrangler.jsonc](wrangler.jsonc). The placeholder has
no real Cloudflare ID or credentials; the route only reads binding
configuration and does not connect to a database.

From `workers/examples/hyperdrive`:

```sh
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 20191 --inspector-port 20192
```

Then:

```sh
curl -i http://127.0.0.1:20191/
```

`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` takes precedence
over `localConnectionString` when both are set.

| Route                | Check                                                                                | Expected                                  |
| -------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------- |
| `GET /`              | reads `env.HYPERDRIVE().with_connection_string` and requires a usable redacted value | `200 configured`                          |
| `GET /redacted`      | requires interpolation and JSON encoding to render `<REDACTED>`                      | `200 redacted`                            |
| `GET /wrong`         | selects the plain variable `NOT_HYPERDRIVE` as a Hyperdrive binding                  | `409 wrong_binding`                       |
| `GET /missing`       | selects an undeclared Hyperdrive name                                                | `404 missing_binding`                     |
| other method or path | rejects non-GET or unknown routes                                                    | `405 method_not_allowed`, `404 not_found` |

## Configuration and generated bindings

Wrangler's pinned schema accepts `hyperdrive` entries with:

| Field                   | Requirement                                                                                                                                                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `binding`               | Required string, 1–256 UTF-8 bytes, unique across binding families.                                                                                                                                                                           |
| `id`                    | Required string, 1–256 printable UTF-8 bytes. It is the Cloudflare Hyperdrive configuration ID.                                                                                                                                               |
| `localConnectionString` | Optional string. Local development only; must be a `postgres://`, `postgresql://` or `mysql://` URL with one user/password `@` separator, a valid host (including bracketed IPv6), a database path and valid `%XX` escapes, with no fragment. |
| `remote`                | Optional boolean. Connect local development to the deployed Hyperdrive configuration instead of a local database.                                                                                                                             |

The local parser validates these fields, rejects unknown or duplicate fields,
duplicate binding names, malformed URLs and non-boolean `remote`, and never
echoes `id`, `localConnectionString` or unknown field keys in diagnostics or
generated source. Connection values, IDs and `remote` are omitted from
`src/ext/bindings.blood` and compiled artifacts. Named environments do not
inherit `hyperdrive` declarations; declare the binding in the selected
environment and pass the same `--config` and `--env` to `worker_build types`,
builds and Wrangler. `hyperdrive` is reserved only for the `worker.Env`
accessor method; binding names on `Env` that collide with it or contain
punctuation need a stable alias in `bindings.aliases.jsonc`. `Vars` and
`Secrets` may still use the name `hyperdrive`.

Regenerate the checked-in accessors after editing the configuration:

```sh
cd workers/examples/hyperdrive
blood run worker_build -- types --strict
blood run worker_build -- types --check --strict
```

## Errors and limits

`worker.Env.hyperdrive(env, name)` and the generated accessor only create a
lazy handle; reading needs `worker.Environment`. `with_connection_string`
fails with `worker.HyperdriveError`:

| Error            | Meaning                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `MissingBinding` | The name is empty, undeclared or absent from the environment.                                   |
| `WrongBinding`   | The selected binding is not a Hyperdrive object with `connect` and a string `connectionString`. |
| `Invalid`        | The runtime value is not a PostgreSQL or MySQL connection URL.                                  |
| `LimitExceeded`  | The name is longer than 256 bytes or the URL longer than 64 KiB.                                |
| `Unavailable`    | Reading the binding or its `connectionString` threw or failed.                                  |

Only categories cross back to Blood. Native exception text, binding values,
credentials and connection URLs are not logged, put in errors or included in
results. Declared Hyperdrive names are blocked from generic `Env.text`,
`Env.json` and `Env.with_secret` reads, so public JSON helpers cannot
serialize the binding object or its URL. Each host call reads the target and
`connectionString` once. `with_connection_string` is synchronous, so there is
no Hyperdrive continuation state or resume event; the handle and URL must not
be retained across turns. `std.Redacted` prevents accidental connection
details in logs, JSON or serialized state if an application keeps the wrapped
value. The SDK never stores the exposed URL in state; tests also verify an
existing async resume state contains no connection details.

## Local versus hosted behavior

| Surface                         | Local Wrangler 4.177.0 and this repository                                                                                                                                               | Hosted deployment                                                                                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Binding configuration           | Declared `hyperdrive` entries, placeholder ID and local connection string or env override are accepted.                                                                                  | Requires a real Cloudflare Hyperdrive configuration ID, account access and permissions.                                                                |
| Connection parameters           | The local binding exposes the configured local PostgreSQL/MySQL URL as `connectionString`; the test uses a trust-authenticated loopback PostgreSQL 17.12 cluster.                        | Cloudflare provides credentials and the Hyperdrive endpoint. Rotation, SSL/TLS modes, remote bindings and MySQL hosted behavior are not verified here. |
| Database client and access      | A test-only Wrangler wrapper uses the real local Hyperdrive `connect()` socket and `connectionString` for a fixed `SELECT`; the Node test client prepares and cleans up disposable data. | A real application must use a database driver compatible with Workers; in this Blood SDK that client is application-owned and not bundled.             |
| Pooling, query caching, regions | Local Wrangler does not reproduce Hyperdrive's edge pooling, cache or regional routing.                                                                                                  | Connection pooling, query caching, cold starts, cross-region latency and failover require hosted verification.                                         |
| `remote: true`                  | Parsed locally but not exercised; no remote tunnel or Cloudflare credentials are used.                                                                                                   | Needs a deployed Hyperdrive configuration and account authentication.                                                                                  |

The test verifies local manifest validation, generated bindings, runtime
redaction, blocked plain reads and errors, a real disposable loopback
PostgreSQL database, cleanup after a database failure, socket cleanup after
success and failure, failed startup socket cleanup, and the local Wrangler
binding including environment override through the real Hyperdrive socket.
Hosted Hyperdrive pooling, caching, credentials, TLS and remote mode remain
unverified locally.
