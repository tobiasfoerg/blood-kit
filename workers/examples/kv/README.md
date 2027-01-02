# Local KV example

The [handler](src/main.blood) uses [env.STORE()](src/ext/bindings.blood)
with local `demo:*` keys. Use disposable data: logs and traces can include
URLs, keys and prefixes. See [KV limits](../../pkg/worker/README.md#kv).

From the Bloods root run `pnpm install --frozen-lockfile`. Then from
`workers/examples/kv` start Wrangler:

```sh
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18931 --inspector-port 18932
```

State persists under `workers/examples/kv/.wrangler/state`. In another terminal:

```sh
BASE=http://127.0.0.1:18931
```

Store text, binary and JSON, then read them back (`xxd` shows `00 ff 10 41 42`):

```sh
curl -i -X PUT --data 'hello from Blood' "$BASE/kv/text"
printf '\x00\xff\x10AB' | curl -i -X PUT --data-binary @- "$BASE/kv/binary"
curl -i -X PUT --data '{"ok":true,"name":"blood"}' "$BASE/kv/json"
curl -i "$BASE/kv/text"
curl -s "$BASE/kv/binary" | xxd
curl -i "$BASE/kv/json"
curl -i "$BASE/kv/metadata"
curl -i "$BASE/kv/many"
```

TTL and streaming (second TTL PUT returns `400`; minimum TTL is 60 seconds):

```sh
curl -i -X PUT --data 'expires soon' "$BASE/kv/ttl?seconds=60"
curl -i "$BASE/kv/ttl"
curl -i -X PUT --data 'rejected' "$BASE/kv/ttl?seconds=59"
curl -i -X PUT --data 'streamed text' "$BASE/kv/stream"
curl -i "$BASE/kv/stream"
curl -i "$BASE/kv/stream?metadata"
```

List two keys at a time, then copy the returned cursor into the next request:

```sh
curl -sG "$BASE/kv/list" --data-urlencode 'prefix=demo:' --data-urlencode 'limit=2'
curl -sG "$BASE/kv/list" --data-urlencode 'prefix=demo:' --data-urlencode 'limit=2' --data-urlencode 'cursor=<cursor>'
```

Clean up (`demo:ttl` expires on its own):

```sh
curl -i -X DELETE "$BASE/kv/text"
curl -i -X DELETE "$BASE/kv/binary"
curl -i -X DELETE "$BASE/kv/json"
curl -i -X DELETE "$BASE/kv/stream"
```

To reset the namespace, stop Wrangler and remove `workers/examples/kv/.wrangler/state`.
