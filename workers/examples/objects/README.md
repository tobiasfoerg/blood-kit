# Durable Object IDs and instance lifecycle

The [handler](src/main.blood) uses the generated `env.COUNTERS()` binding
(`worker.DurableObjectNamespace`) to derive and parse IDs, then routes requests
through `worker.DurableObjectStub.fetch` to the `Counter` class. The stub call
returns `worker.Step<State>` and resumes as `.Fetched` or `.Failed` through
`worker.Event`.

The class exposes three hooks in the same module:

- `fetch_object_init(id: str) -> ObjectState` initializes one running instance
  and receives its serialized ID.
- `fetch_object(req, env, ctx, id, mut state: ObjectState) -> worker.Response`
  receives the same ID. Counter requests increment `state.count` in
  memory and return `{ id, state_id, count }`.
- `fetch_object_alarm(env, ctx, id, mut state)` persists the ID on delivery.
  See [persistent state and alarms](STORAGE.md) for the SQLite and alarm routes.

The count belongs to the running instance: repeated calls to one ID increment it, but
eviction, an isolate recycle or a Wrangler restart calls
`fetch_object_init(id)` again with the same ID and resets the count to zero
(the next request returns `1`). Different IDs have independent instances and
counts. The state update runs synchronously after request buffering, so
concurrent requests get distinct counts. Arrival order is not guaranteed.

## Configuration and migration

[`wrangler.jsonc`](wrangler.jsonc) binds `COUNTERS` to class name `Counter`:

```jsonc
"durable_objects": {
  "bindings": [{ "name": "COUNTERS", "class_name": "Counter" }]
},
"migrations": [
  { "tag": "v1", "new_sqlite_classes": ["Counter"] }
]
```

The `v1` migration registers `Counter` with the local SQLite-backed Durable
Object namespace. Keep the tag stable once local
state exists, and use a new tag for later class changes. Everything is local:
no Cloudflare account or remote resource is used.

The generated accessor [`src/ext/bindings.blood`](src/ext/bindings.blood) is
produced from this configuration; regenerate and check it from the example
directory with:

```sh
blood run worker_build -- types
blood run worker_build -- types --check
```

## Run locally

From the Bloods root run `pnpm install --frozen-lockfile`. Then from
`workers/examples/objects` build the example and start Wrangler:

```sh
blood run worker_build -- objects_demo.fetch --tracing --typed
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18939 --inspector-port 18940
```

Wait for Wrangler to report ready. In another terminal:

```sh
BASE=http://127.0.0.1:18939
```

All routes accept `GET`; other methods return `405`, missing query parameters
return `400`, and unknown paths return `404`.

| Route                                  | Behavior                                                                                                  |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `/objects/id/name?name=<name>`         | Derives the stable 64-character lowercase hex ID for a name (`1..2048` UTF-8 bytes)                       |
| `/objects/id/unique`                   | Returns a fresh unique 64-character hex ID                                                                |
| `/objects/id/parse?id=<id>`            | Validates a serialized 64-character hex ID and returns its canonical string                               |
| `/objects/id/roundtrip?name=<name>`    | `id_from_name` -> `to_string` -> `id_from_string` -> `to_string`; returns `{ name, first, second, same }` |
| `/objects/counter/by-name?name=<name>` | Derives the ID from the name and calls its stub                                                           |
| `/objects/counter/by-id?id=<id>`       | Parses the serialized ID and calls its stub                                                               |

Counter responses are JSON:

```json
{ "id": "<ID passed to fetch_object>", "state_id": "<ID passed to fetch_object_init>", "count": 1 }
```

Both IDs match the requested ID. `count` starts at `1` for a fresh instance.
Invalid IDs and names return `400`. Blood rejects invalid names, wrong
lengths and non-hex characters before the host call. The runtime validates
well-formed IDs against the namespace.

Inspect IDs, the roundtrip, and counter continuity:

```sh
curl -fsS "$BASE/objects/id/name?name=alpha"
curl -fsS "$BASE/objects/id/unique"
curl -fsS "$BASE/objects/id/roundtrip?name=alpha"
curl -fsS "$BASE/objects/counter/by-name?name=alpha"
curl -fsS "$BASE/objects/counter/by-name?name=alpha"
```

Fetch the ID from the name route, then use it with the serialized-ID route to
reach the same counter instance:

```sh
ID=$(curl -fsS "$BASE/objects/id/name?name=alpha" | jq -r .id)
curl -fsS "$BASE/objects/counter/by-name?name=alpha"
curl -fsS -G "$BASE/objects/counter/by-id" --data-urlencode "id=$ID"
```

Reject malformed and well-shaped invalid IDs:

```sh
curl -i "$BASE/objects/id/parse?id=not-an-id"
curl -i -G "$BASE/objects/id/parse" --data-urlencode "id=$(printf 'g%.0s' {1..64})"
curl -i "$BASE/objects/id/name?name="
```

## Validation script

After building the example as above, run this from `workers/`:

```sh
node tests/objects.mjs
```

The script starts local Wrangler in a temporary directory on ports 23324
and 23325 (override the first with `OBJECTS_PORT`). It checks valid and
invalid IDs, concurrent requests, and isolation across names and unique IDs.
It restarts Wrangler with the same configuration and verifies that the named
ID is unchanged while the in-memory counter starts again at `1`. This
simulates losing the instance; it does not force a platform eviction.
