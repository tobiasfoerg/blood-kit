# Local service and asset fetchers

The [handler](src/main.blood) uses generated [binding
accessors](src/ext/bindings.blood) for a linked local Worker and local static
assets. Both handles return [`worker.Step<State>`](../../pkg/worker/README.md#typed-steps)
and resume through `worker.Event`.

- [`examples/basic`](../basic/README.md) is the linked service worker
  (`workers-blood-basic`). The Wrangler service binding is named `origin`;
  [`bindings.aliases.jsonc`](bindings.aliases.jsonc) gives it the stable
  generated accessor `ORIGIN`.
- Local files under [`public/`](public) are bound as `ASSETS`. `run_worker_first`
  is `true`, so every request reaches this Worker and asset reads go through
  `env.ASSETS().fetch(...)`. The handler serves only fixed routes.

Everything stays local. The service binding has `remote: false`, and no
account or remote resources are used.

From the Bloods root run `pnpm install --frozen-lockfile`. Then start the
basic Worker from `workers/examples/basic` in one terminal:

```sh
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18929 --inspector-port 18928
```

Wait for the basic Worker to report ready, then from
`workers/examples/fetchers` start this example in another terminal:

```sh
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18937 --inspector-port 18938
```

Wrangler connects the service binding through its local multi-worker registry
by Worker name. Check that `origin` reports `[connected]`. From the Bloods
root in a third terminal:

```sh
BASE=http://127.0.0.1:18937
```

## Routes

All routes accept `GET`; other methods return `405`.

| Route | Upstream fetch | Expected result |
|---|---|---|
| `/service/hello` | `ORIGIN().fetch` to basic `/` | `200 Hello from Blood!` forwarded from the service |
| `/service/missing` | `ORIGIN().fetch` to basic `/missing` | basic's `404` HTTP error forwarded unchanged as `.Fetched` |
| `/service/stream` | `ORIGIN().fetch` to basic `/json` with `stream_response: true` | `200` live streamed JSON response forwarded unchanged |
| `/assets/hello` | `ASSETS().fetch` to local `/hello.txt` | `200 hello from local assets` from the local file |
| `/assets/missing` | `ASSETS().fetch` to `/missing.txt` | asset handler's `404` HTTP error forwarded as `.Fetched` |
| `/assets/stream` | `ASSETS().fetch` to local `/hello.txt` with `stream_response: true` | `200` live file forwarded unchanged |
| `/chain` | service `/` then assets `/hello.txt` | JSON with both statuses and the asset text after two `.Fetched` turns |
| `/dynamic/cross-family` | `env.service("ASSETS").fetch(...)` | `400` proving rejection as `.Failed(.Invalid(_))` (wrong binding family) |
| `/dynamic/missing` | `env.service("MISSING").fetch(...)` | `400` proving rejection as `.Failed(.Invalid(_))` (missing binding) |

Successes and HTTP errors such as the basic Worker's `/missing` `404` arrive
as `.Fetched(response)`. Missing, wrong-family, or stale binding handles arrive
as `.Failed(.Invalid(_))`; the two dynamic routes turn that specific failure
into an explicit `400` body. Any unexpected `.Fetched` on those routes returns
`500`.

Inspect success and HTTP error forwarding:

```sh
curl -i "$BASE/service/hello"
curl -i "$BASE/service/missing"
curl -i "$BASE/assets/hello"
curl -i "$BASE/assets/missing"
```

Streamed responses set `request.stream_response = true` and forward the
returned live response without buffering it in Blood:

```sh
curl -i "$BASE/service/stream"
curl -fsS "$BASE/assets/stream" | cmp - workers/examples/fetchers/public/hello.txt
```

The `/chain` route starts with the service, reacquires `ctx.env().ASSETS()` on
resume, then fetches the local asset with state carried as owned JSON:

```sh
curl -i "$BASE/chain"
```

Dynamic handles check the requested family against the environment. `ASSETS`
is an asset binding, not a service, and `MISSING` is absent, so both fetches
reject with `.Failed(.Invalid(_))`:

```sh
curl -i "$BASE/dynamic/cross-family"
curl -i "$BASE/dynamic/missing"
```

Run `node tests/fetchers.mjs` from `workers/` for deterministic dispatch,
deadline, stream cancellation and limit tests with the Wasm adapter.
