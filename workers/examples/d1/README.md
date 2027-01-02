# Local D1 example

The [handler](src/main.blood) uses [env.DB()](src/ext/bindings.blood)
with a local placeholder database. Use disposable data: URLs, SQL and
bookmarks can appear in logs and traces. See [D1 safety](../../pkg/worker/README.md#d1).

From the Bloods root run `pnpm install --frozen-lockfile`. Then from
`workers/examples/d1` start Wrangler:

```sh
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18935 --inspector-port 18936
```

The demo reuses fixed names. For a fresh database, stop Wrangler and remove
`workers/examples/d1/.wrangler/state`. In another terminal:

```sh
BASE=http://127.0.0.1:18935
```

Initialize (idempotent), insert typed rows including a five-byte BLOB, then read typed, raw and first-column views:

```sh
curl -i -X POST "$BASE/d1/init"
curl -i -X POST "$BASE/d1/init"
curl -i -X POST --data '{"name":"alpha","qty":3,"score":null,"note":null,"payload":null}' "$BASE/d1/items"
curl -i -X POST --data '{"name":"blob-demo","qty":7,"score":1.5,"note":"has blob","payload":[0,255,16,65,66]}' "$BASE/d1/items"
curl -i "$BASE/d1/items"
curl -i "$BASE/d1/raw"
curl -i "$BASE/d1/first"
curl -i -X POST "$BASE/d1/index"
```

Bound parameters keep an injection-shaped name from matching rows (`404`):

```sh
curl -i "$BASE/d1/item?name=alpha"
curl -i -G "$BASE/d1/item" --data-urlencode "name=x' OR 1=1 --"
```

Run an atomic batch, then verify the rollback demo leaves no first insert:

```sh
curl -i -X POST "$BASE/d1/batch"
curl -i -X POST "$BASE/d1/rollback"
curl -i "$BASE/d1/item?name=rollback-temp"
```

Write via a `first-primary` session, capture the bookmark with `jq`, then read through a new session anchored at it:

```sh
BOOKMARK=$(curl -fsS -X POST "$BASE/d1/session" | jq -er .bookmark)
curl -i -G "$BASE/d1/session" --data-urlencode "bookmark=$BOOKMARK"
```

When forwarding consistency, copy each response's updated token into the next request; local execution does not verify replica behavior.

If a 500 reports `executed: true` and `results_available: false`, check the
stored rows before retrying. The write may already have committed.
