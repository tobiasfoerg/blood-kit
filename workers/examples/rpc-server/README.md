# Local Service RPC server example

The [handler](src/main.blood) is the remote Worker for
[`examples/rpc`](../rpc/README.md). It keeps a regular HTTP `fetch` handler for
`GET /health` and declares Blood RPC methods in [`rpc.json`](rpc.json) beside
[`wrangler.jsonc`](wrangler.jsonc):

```json
[
  { "binding": "$self", "method": "echo", "input": "str", "output": "str" },
  { "binding": "$self", "method": "double", "input": "i32", "output": "i32" },
  { "binding": "$self", "method": "reject", "input": "str", "output": "str" },
  { "binding": "$self", "method": "open", "input": "str", "output": "capability" }
]
```

The `$self` binding marks methods exposed by this Worker. The builder emits the
`BloodRpc` WorkerEntrypoint named by the client's service binding, with methods
`echo`, `double`, `reject` and `open`. Each method calls the matching public
Blood function and expects an `Option` result; `None` throws to the RPC caller.

| Function              | Signature                     | Behavior                                                                     |
| --------------------- | ----------------------------- | ---------------------------------------------------------------------------- |
| `fetch_rpc_echo`      | `fn(str) -> Option<str>`      | Returns the argument unchanged.                                              |
| `fetch_rpc_double`    | `fn(i32) -> Option<i32>`      | Returns twice the argument, or `.None` when the result would overflow `i32`. |
| `fetch_rpc_reject`    | `fn(str) -> Option<str>`      | Returns `.None`, making the RPC method throw.                                |
| `fetch_rpc_open`      | `fn(str) -> Option<str>`      | Returns the argument as the capability's saved initial value.                |
| `fetch_rpc_open_call` | `fn(str, str) -> Option<str>` | Joins the saved capability value and call argument with `/`.                 |

A capability returned by `open` is a remote target tied to the caller's
invocation. Calls reach `fetch_rpc_open_call(saved, arg)`; explicit disposal
invalidates the target, and a later call receives `.Error(.Expired)` on the
client. The regular HTTP handler only serves `GET /health`, returning
`{ "ok": true, "service": "rpc_server" }`; other methods return `405` and other
paths return `404`.

Everything is local: the Worker has no remote bindings, storage or credentials.
The generated accessor file can be regenerated and checked from this directory:

```sh
blood run worker_build -- types
blood run worker_build -- types --check
```

From the Bloods root run `pnpm install --frozen-lockfile`. Then from
`workers/examples/rpc-server` build and start the example:

```sh
blood run worker_build -- rpc_server.fetch --typed
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18945 --inspector-port 18946
```

Run `node tests/rpc.mjs` from `workers/` after building both examples to
validate the local Worker pair through Wrangler.
