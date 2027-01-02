# Local caching proxy

From the workspace root with the pinned tools installed, run each command in
a separate terminal:

```sh
vp run basic#dev --port 18929 --inspector-port 18928
vp run proxy#dev --port 18921 --inspector-port 18922
```

Request the same resource twice:

```sh
curl -i http://127.0.0.1:18921/json
curl -i http://127.0.0.1:18921/json
```

On a cold cache the basic Worker sees one GET. The proxy logs `origin`, then
`hit`; the second reply includes `CF-Cache-Status: HIT`. Wrangler can retain
local entries across restarts. Wait 60 seconds for this example's TTL if a
previous run warmed the cache. Overlapping cold misses may each fetch.

The origin is the unchanged [basic Worker](../basic/src/main.blood) on
loopback. `/`, `/json`, `/bytes` and `/html` are known public resources.
`/empty` and `/missing` demonstrate uncached 204 and 404 replies. `/redirect`
produces 502 without following the redirect. Requests with credentials, a
query, range or conditional headers are rejected. No client headers are copied
into the upstream request.

This example assigns a short public TTL only to the fixed origin's anonymous
200 responses without cookies, variation or cache directives. Do not apply
that policy to an origin serving personalized data. See [typed Fetch
steps](../../worker/README.md#typed-steps) for the API, failure modes and size limits.
