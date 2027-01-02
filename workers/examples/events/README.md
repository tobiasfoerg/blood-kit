# Fetch, Queues and Cron

The same module handles [synthetic inbound email](EMAIL.md). Run
`vp run events#build` and `node pkg/web_sys/tests/events-local.mjs` for a
local Wrangler check with disposable state on ports 23320–23321.
See [Tail and workerd tests](tail.md) for a local producer and consumer.

The HTTP and scheduled handlers send jobs through `env.JOBS()`. Both wait for
the producer result in `fetch_resume`. HTTP returns `202 queued` when the send
succeeds. The scheduled handler calls `no_retry()` before sending and finishes
with `.Done` or `.Fail`.

From the repository root, run:

```sh
vp run events#dev --port 18937 --inspector-port 18938
```

In another terminal:

```sh
curl -i -X POST http://127.0.0.1:18937/send
curl -i -X POST http://127.0.0.1:18937/batch
curl 'http://127.0.0.1:18937/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*'
```

Watch the Wrangler terminal for `events ack send attempt=1`, acknowledgments
for `batch-text` and `batch-json`, and `events scheduled no-retry`, followed
by `events scheduled sent` and `events ack cron attempt=1`.

To exercise delivery decisions, POST to each path separately. Wait for the
queue to drain between requests: the runtime can combine messages from several
sends. The consumer uses batch-wide decisions only for homogeneous batches.

| Path | First delivery | Redelivery |
| --- | --- | --- |
| `/ack-all` | `events ack-all count=2` if delivered together | None |
| `/retry` | `events retry retry attempt=1` | `events ack retry attempt=2` |
| `/delay` | `events retry delay attempt=1` (one-second delay) | `events ack delay attempt=2` |
| `/retry-all` | `events retry-all count=2` if delivered together (one-second delay) | `events ack retry-all attempt=2` per message |
| `/fail` | `events fail attempt=1` and an intentional handler failure | `events ack fail attempt=2` |

The `/fail` job stays undecided on the first attempt. Explicit acknowledgments
for other jobs in that batch still stand. This local example uses fixed jobs;
keep the failure and retry routes out of public deployments.
