# Fetch, Queues and Cron

The same module handles [synthetic inbound email](EMAIL.md). Build the events
example from `workers/examples/events` with
`blood run worker_build -- events_demo.fetch --typed --strict`, then run
`node tests/events-local.mjs` from `workers/` (override `EVENTS_PORT` when
needed) for a local Wrangler check with disposable state. For binary queues
and metrics, run `node tests/queues-local.mjs` on its default local port range
20170–20179 (default 20172, override `QUEUES_PORT`). See
[Tail and workerd tests](tail.md) for a local producer and consumer.

The HTTP and scheduled handlers send jobs through `env.JOBS()`. Both wait for
the producer result in `fetch_resume`. HTTP returns `202 queued` when the send
succeeds. The scheduled handler calls `no_retry()` before sending and finishes
with `.Done` or `.Fail`.

`fetch_resume` uses `worker.QueueMetricsEvent`. Its `.Queue` arm handles the
existing text/JSON and scheduled sends, `.QueueMetrics` returns the metrics
JSON below, and `.Stream`/`.Email` keep the inbound email forwarding path.

Install the workspace from the Bloods root with `pnpm install --frozen-lockfile`.
Then from `workers/examples/events` start Wrangler:

```sh
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18937 --inspector-port 18938
```

In another terminal:

```sh
curl -i -X POST http://127.0.0.1:18937/send
curl -i -X POST http://127.0.0.1:18937/batch
curl -i -X POST http://127.0.0.1:18937/bytes
curl -i -X POST http://127.0.0.1:18937/bytes/empty
curl -i -X POST http://127.0.0.1:18937/mixed
curl -i http://127.0.0.1:18937/metrics
curl 'http://127.0.0.1:18937/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*'
```

Watch the Wrangler terminal for `events ack send attempt=1`, acknowledgments
for `batch-text` and `batch-json`, binary logs such as
`events ack bytes attempt=1 len=9 hex=0001027f80fffe4100` and
`events ack mixed-text attempt=1`, followed by `events scheduled no-retry` and
`events scheduled sent` and `events ack cron attempt=1`.

To exercise delivery decisions, POST to each path separately. Wait for the
queue to drain between requests: the runtime can combine messages from several
sends. The consumer uses batch-wide decisions only for homogeneous text and
JSON batches.

| Path               | First delivery                                                                                | Redelivery                                   |
| ------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `/ack-all`         | `events ack-all count=2` if delivered together                                                | None                                         |
| `/retry`           | `events retry retry attempt=1`                                                                | `events ack retry attempt=2`                 |
| `/delay`           | `events retry delay attempt=1` (one-second delay)                                             | `events ack delay attempt=2`                 |
| `/retry-all`       | `events retry-all count=2` if delivered together (one-second delay)                           | `events ack retry-all attempt=2` per message |
| `/fail`            | `events fail attempt=1` and an intentional handler failure                                    | `events ack fail attempt=2`                  |
| `/bytes/decisions` | Binary batch acks `ack-bytes` and `done-bytes`, retries `retry-bytes` with a one-second delay | Only `events ack retry-bytes attempt=2`      |
| `/bytes/fail`      | `events fail fail-bytes attempt=1` and an intentional handler failure                         | `events ack fail-bytes attempt=2`            |

The `/fail` job stays undecided on the first attempt. Pinned local Wrangler
retries the whole batch after a thrown handler, including messages
acknowledged earlier in that batch (observed with both this example and a
plain JavaScript Worker). Do not rely on an acknowledgement surviving a
handler failure locally; `/bytes/decisions` verifies explicit ack/retry
preservation with a successful handler. This local example uses fixed jobs;
keep the failure and retry routes out of public deployments.

## Binary payloads and limits

`/bytes` sends the fixed bytes `00 01 02 7f 80 ff fe 41 00`, `/bytes/empty`
sends an empty binary body, and `/mixed` sends a batch containing text JSON
and binary bodies together, including an empty binary body. The consumer
checks `Message.is_binary` and `Message.bytes`, and logs a bounded hex digest
for small payloads so the local test can assert exact round trips. Text and
JSON messages keep their previous `body`/`is_text` layout and routes.

The SDK checks 1..100 messages per batch, delays up to 86,400 seconds,
128,000 bytes per message and 256,000 bytes per batch before dispatch. Binary
sizes count raw bytes, not JSON wire encoding. `/bytes/oversize`,
`/bytes/batch-oversize`, `/bytes/batch-empty` and `/bytes/invalid-delay`
return the corresponding error without calling a queue binding. The local
test verifies rejection by checking the `BACKLOG` metrics stay unchanged.
The pinned local runtime accepts a larger raw batch than the documented
256,000-byte SDK limit; the SDK deliberately enforces the documented limit.
Consumer batches reject arbitrary structured clones (`v8`), cycles, shared
JSON subtrees, messages over 128 KiB and encoded records over 4 MiB.

## Queue metrics

`GET /metrics` calls `env.JOBS().metrics()` and returns
`{ "backlog_count": ..., "backlog_bytes": ..., "oldest_message_timestamp_ms": ... }`
from `worker.QueueMetrics`. `GET /metrics/backlog` reads the separate
`BACKLOG` queue configured with a three-second local consumer batch timeout so
the test can observe a backlog before it drains. `GET /metrics/missing` and
`GET /metrics/wrong` prove absent and wrong-family binding errors without
returning native exception text.

| Field                         | Unit and meaning                                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `backlog_count`               | Number of unacknowledged messages in the queue visible to the call.                                                                       |
| `backlog_bytes`               | Runtime-reported total message size in raw bytes, not KiB. Local Miniflare counts stored body bytes, so an empty binary message adds `0`. |
| `oldest_message_timestamp_ms` | UTC Unix epoch milliseconds of the oldest message, or `null` (Blood `.None`) when the queue is empty.                                     |

Metrics are point-in-time snapshots returned fresh by each call, not cached
historical or delivery statistics. Pinned workerd (`1.20261217.1`) notes that
metrics belong to a queue shard rather than the whole queue. Local Miniflare
keeps the queue in memory per Wrangler process and resets it when the process
stops; the test observes empty `0/0/null`, then count/bytes growth and the
same oldest timestamp after a second send, then `0/0/null` after the consumer
drains. Hosted sharded metrics, retention or cross-shard freshness have not
been verified locally. The runtime metadata returned by `send`/`sendBatch` is
not exposed; `QueueResult` remains `.Sent` or `.Error(...)`.

The adapter accepts `oldestMessageTimestamp` as a `Date` or numeric
milliseconds and normalizes `undefined`, `null` and `0` to `.None`. Malformed
or non-object responses, negative/non-integer/unsafe counts or bytes, and
invalid oldest timestamps return `.Error(.Invalid)`. A rejected `metrics()`
call or throwing getter returns `.Error(.Failed)`, absent bindings return
`.MissingBinding`, and bindings without queue methods return `.WrongBinding`.
`queues.mjs` tests these mocked cases and should not be mistaken for real
runtime coverage.

## Tests and runtime coverage

Run these checks from `workers/`:

- `node tests/queues.mjs` builds a disposable fixture with
  controlled in-memory bindings and mocks. It checks binary single/batch
  framing, empty and arbitrary bytes, validation before dispatch, send
  failures, consumer byte preservation and view offsets, and mocked metrics
  normalization/errors. It does not start Wrangler.
- `node tests/queues-local.mjs` runs the built example in local
  Wrangler with fresh temporary state on ports 20170–20179 (default 20172).
  It checks real local empty/arbitrary binary single/batch round trips, mixed
  text/JSON/binary delivery, mixed retry/ack preservation, failure retry,
  bounded validation via unchanged backlog metrics, and real local metrics
  units/freshness/empty/drain/missing/wrong. It needs no account, credentials,
  deployment or billable call.
- `node tests/events-local.mjs` checks the preserved text/JSON
  routes, inbound email, retries and Cron against local Wrangler. Set
  `EVENTS_PORT=20176` if running it alongside the queues test port range.
- `fixtures/queue_tests.blood.in` covers packet validation, stale
  scope redaction, binary limits, metrics packets/results and `Message`
  compatibility through the native suite in `events.mjs`.
