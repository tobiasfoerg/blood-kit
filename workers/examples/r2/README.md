# Local R2 example

The [handler](src/main.blood) uses [env.FILES()](src/ext/bindings.blood)
with a local bucket. Use disposable data: logs and traces can reveal URLs,
keys, ETags and upload IDs. See [R2 limits](../../pkg/worker/README.md#r2).

From the Bloods root run `pnpm install --frozen-lockfile`. Then from
`workers/examples/r2` start Wrangler:

```sh
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18933 --inspector-port 18934
```

Slots 1–8 map to `demo/slot-1` through `demo/slot-8`. Uploads need a known
content length. In another terminal:

```sh
BASE=http://127.0.0.1:18933
```

Store three text objects and an empty one, then inspect the first and read a range:

```sh
printf 'hello from Blood R2\n' | curl -i -X PUT --data-binary @- "$BASE/r2/object?slot=1"
printf 'second object\n' | curl -i -X PUT --data-binary @- "$BASE/r2/object?slot=2"
printf 'third object\n' | curl -i -X PUT --data-binary @- "$BASE/r2/object?slot=3"
curl -i -X PUT "$BASE/r2/object?slot=4"
curl -i "$BASE/r2/object?slot=1"
curl -I "$BASE/r2/object?slot=1"
curl -i "$BASE/r2/range?slot=1&offset=6&length=4"
```

List under the fixed prefix, then continue with the returned cursor:

```sh
curl -sG "$BASE/r2/list" --data-urlencode 'prefix=demo/' --data-urlencode 'limit=2'
curl -sG "$BASE/r2/list" --data-urlencode 'prefix=demo/' --data-urlencode 'limit=2' --data-urlencode 'cursor=<cursor>'
```

Capture the unquoted ETag (the excluded-ETag read returns `412`), try a conditional write, and upload with a verified SHA-256:

```sh
ETAG=$(curl -sI "$BASE/r2/object?slot=1" | tr -d '\r' | awk -F': ' 'tolower($1) == "etag" { gsub(/"/, "", $2); print $2 }')
curl -i "$BASE/r2/conditional?slot=1&etag_matches=$ETAG"
curl -i "$BASE/r2/conditional?slot=1&etag_does_not_match=$ETAG"
curl -i -X PUT --data-binary 'conditional update' "$BASE/r2/conditional?slot=1&etag_matches=$ETAG"
SHA256=$(printf 'checksum payload' | shasum -a 256 | cut -d ' ' -f 1)
curl -i -X PUT --data-binary 'checksum payload' "$BASE/r2/checksum?slot=2&sha256=$SHA256"
```

Multipart flow (`jq` extracts the upload ID and ETags), then clean up:

```sh
UPLOAD_ID=$(curl -fsS -X POST "$BASE/r2/multipart/create?slot=5" | jq -r .upload_id)
PART1=$(dd if=/dev/zero bs=1048576 count=5 2>/dev/null | curl -fsS -X PUT --data-binary @- --url-query "upload_id=$UPLOAD_ID" "$BASE/r2/multipart/part?slot=5&part=1" | jq -r .etag)
PART2=$(curl -fsS -X PUT --data-binary 'multipart tail' --url-query "upload_id=$UPLOAD_ID" "$BASE/r2/multipart/part?slot=5&part=2" | jq -r .etag)
curl -i -X POST --url-query "upload_id=$UPLOAD_ID" --url-query "part1=$PART1" --url-query "part2=$PART2" "$BASE/r2/multipart/complete?slot=5"
curl -fsS "$BASE/r2/object?slot=5" | tail -c 14
ABORT_ID=$(curl -fsS -X POST "$BASE/r2/multipart/create?slot=6" | jq -r .upload_id)
curl -i -X DELETE --url-query "upload_id=$ABORT_ID" "$BASE/r2/multipart/abort?slot=6"
for slot in 1 2 3 4 5; do curl -i -X DELETE "$BASE/r2/object?slot=$slot"; done
```

To reset the bucket, stop Wrangler and remove `workers/examples/r2/.wrangler/state`.

### Verify streamed downloads

The stock `r2#dev` script builds with `--tracing`, which keeps the traced
adapter and rebuilds automatically. To exercise the untraced download path
locally, build without `--tracing` and start Wrangler with a copy of the
config that has no custom build step:

```sh
cd workers/examples/r2
blood run worker_build -- r2_demo.fetch --stream --typed
mkdir -p .wrangler/untraced
cp build/entrypoint.mjs build/worker.wasm .wrangler/untraced/
jq 'del(."$schema", .build) | .main = "entrypoint.mjs"' wrangler.jsonc > .wrangler/untraced/wrangler.jsonc
pnpm exec wrangler dev --config .wrangler/untraced/wrangler.jsonc --persist-to .wrangler/untraced/state --local --ip 127.0.0.1 --port 18933 --inspector-port 18934
```

Then set `BASE=http://127.0.0.1:18933` in another terminal. With either local
Worker running, use disposable slots 7 and 8 to compare the full response and
a nonzero-offset range byte for byte. The full response and HEAD advertise
the object length; the `206` advertises the slice length.

```sh
scratch=$(mktemp -d)
dd if=/dev/urandom of="$scratch/object" bs=1048576 count=8 2>/dev/null
curl -fsS -X PUT --data-binary @"$scratch/object" "$BASE/r2/object?slot=7"
curl -fsS -D "$scratch/full.headers" -o "$scratch/full" "$BASE/r2/object?slot=7"
cmp "$scratch/object" "$scratch/full"
tr -d '\r' < "$scratch/full.headers" | grep -ix 'content-length: 8388608'
curl -fsSI "$BASE/r2/object?slot=7" | tr -d '\r' | grep -ix 'content-length: 8388608'

dd if="$scratch/object" of="$scratch/slice" bs=1048576 skip=1 count=2 2>/dev/null
curl -fsS -D "$scratch/range.headers" -o "$scratch/range" \
  "$BASE/r2/range?slot=7&offset=1048576&length=2097152"
cmp "$scratch/slice" "$scratch/range"
tr -d '\r' < "$scratch/range.headers" > "$scratch/range.http"
grep -Ei '^HTTP/[^ ]+ 206\b' "$scratch/range.http"
grep -ix 'content-length: 2097152' "$scratch/range.http"
grep -ix 'content-range: bytes 1048576-3145727/8388608' "$scratch/range.http"

curl -fsS -X PUT --data-binary '' "$BASE/r2/object?slot=8"
curl -fsS -D "$scratch/empty.headers" -o "$scratch/empty" "$BASE/r2/object?slot=8"
test ! -s "$scratch/empty"
tr -d '\r' < "$scratch/empty.headers" | grep -ix 'content-length: 0'
curl -fsS -X DELETE "$BASE/r2/object?slot=7"
curl -fsS -X DELETE "$BASE/r2/object?slot=8"
```
