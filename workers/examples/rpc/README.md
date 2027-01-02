# Local Service RPC client example

The [handler](src/main.blood) binds the local Worker in
[`examples/rpc-server`](../rpc-server/README.md) as `API` and calls its RPC
methods with generated typed steps. The binding names `entrypoint: "BloodRpc"`
and stays local with `remote: false`; no Cloudflare account or remote resource
is used.

[`rpc.json`](rpc.json) declares the client methods beside
[`wrangler.jsonc`](wrangler.jsonc):

```json
[
  { "binding": "API", "method": "echo", "input": "str", "output": "str" },
  { "binding": "API", "method": "double", "input": "i32", "output": "i32" },
  { "binding": "API", "method": "reject", "input": "str", "output": "str" },
  { "binding": "API", "method": "open", "input": "str", "output": "capability" }
]
```

The generated typed package provides `rpc_API_echo(env, arg, move state)`,
`rpc_API_double(env, arg, move state)`, `rpc_API_reject(env, arg, move state)` and
`rpc_API_open(env, arg, move state)`. Each returns `worker.Step<State>` and
resumes through `fetch_resume(move event: worker.RpcEvent, state, ctx)` with
`worker.RpcEvent` cases `Text`, `Int`, `Bool`, `Capability`, `Disposed`,
`Error` and `Other`. `worker.RpcError` distinguishes `Remote`, `Invalid`,
`Expired`, `MissingBinding` and `LimitExceeded`.

From each example directory, regenerate and check the typed accessors after a
configuration or `rpc.json` change:

```sh
blood run worker_build -- types
blood run worker_build -- types --check
```

## Routes

All routes accept `GET`; other methods return `405`.

| Route                      | RPC call                                    | Success                                            | Failure                                      |
| -------------------------- | ------------------------------------------- | -------------------------------------------------- | -------------------------------------------- |
| `/health`                  | none                                        | `200` JSON `{ "ok": true, "service": "rpc_demo" }` | —                                            |
| `/echo?value=text`         | `API.echo` (`str` → `str`)                  | `200` text echoed unchanged                        | `400` missing value                          |
| `/double?value=n`          | `API.double` (`i32` → `i32`)                | `200` decimal text of twice `n`                    | `400` invalid `i32` or result outside `i32`  |
| `/fail?value=text`         | `API.reject` (`str` → `str`)                | — (server always returns `None`)                   | `502 Remote RPC error` for `.Error(.Remote)` |
| `/cap?value=seed&arg=text` | `API.open` then capability call and dispose | `200` JSON lifecycle result                        | mapped `worker.RpcError`                     |

The `/cap` route carries a `worker.RpcCapability` in the JSON continuation state
as `Option<worker.RpcCapability>`. It runs the whole capability lifecycle in one
invocation:

1. `API.open(seed)` resumes with `.Capability(cap)` and stores it in state.
2. `cap.call(arg, state)` resumes with `.Text(text)` from the capability target.
3. `cap.dispose(state)` resumes with `.Disposed`.
4. Calling the same disposed capability again resumes with `.Error(.Expired)`.

The client rejects values outside `i32` with `400 Integer out of i32 range`, and
rejects inputs whose double would overflow `i32` (outside
`-1073741824..1073741823`) with `400 Double result out of i32 range`.

The successful capability reply is:

```json
{ "seed": "seed", "call": "seed/ping", "disposed": true, "stale": "expired" }
```

`value` defaults to `seed` and `arg` defaults to `ping`. Other RPC errors map to
`400 Invalid RPC request` (`.Invalid`), `410 Expired RPC capability`
(`.Expired`), `500 Missing RPC binding` (`.MissingBinding`) and `413 RPC limit
exceeded` (`.LimitExceeded`). Unexpected event kinds or result variants return
`502`.

Each HTTP request runs its own invocation: concurrent `/echo`, `/double` and
`/cap` requests have separate continuation state and capability target tables,
so their arguments and tokens never mix.

## Local development

From the Bloods root run `pnpm install --frozen-lockfile`. Then build both
examples:

```sh
cd workers/examples/rpc-server
blood run worker_build -- rpc_server.fetch --typed
cd ../rpc
blood run worker_build -- rpc_demo.fetch --typed
cd ../..
```

Start the server Worker first, then the client Worker, in separate terminals:

```sh
cd workers/examples/rpc-server
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18945 --inspector-port 18946
```

```sh
cd workers/examples/rpc
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18943 --inspector-port 18944
```

Both configuration files name the same local Wrangler service
(`workers-blood-rpc-server`) and the client selects the `BloodRpc` entrypoint,
so Wrangler resolves the binding through its local multi-worker registry. Try
the routes with `curl`:

```sh
BASE=http://127.0.0.1:18943
curl -i "$BASE/health"
curl -i "$BASE/echo?value=hello"
curl -i "$BASE/double?value=21"
curl -i "$BASE/fail?value=boom"
curl -i "$BASE/cap?value=seed&arg=ping"
```

The server also serves regular HTTP at `http://127.0.0.1:18945/health`; RPC
methods and HTTP fetch share the generated `BloodRpc` WorkerEntrypoint.

## Validation script

After building both examples, run from `workers/`:

```sh
node tests/rpc.mjs
```

The script copies both builds and Wrangler configurations into a temporary
directory and starts local `wrangler dev --local` processes for the server and
client on ports 23330 and 23332 (override the client port with `RPC_PORT`). It
checks both health routes, HTTP method and input validation, `str` and `i32`
round trips including boundaries, a real remote thrown error, the complete
capability call/dispose/stale lifecycle, and concurrent calls and capabilities
for cross-invocation isolation.
