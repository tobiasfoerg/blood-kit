# Tail batches

The [Tail handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/tail/)
receives completed invocations from another Worker. Configure `tail_consumers`
on the **producer** for each environment. Cloudflare offers
[Tail Workers](https://developers.cloudflare.com/workers/observability/logs/tail-workers/)
on Workers Paid and Enterprise. The local example needs no producer or account.

[`fetch_tail`](src/tail.blood) receives a `worker.TailBatch`, `worker.Env`
and `worker.Context`. It counts log and exception records and returns `.Done`.
Build the events example from `workers/examples/events` with
`blood run worker_build -- events_demo.fetch --typed --strict`, then run the
generated handler with synthetic data from `workers/`:

```sh
node tests/tail.mjs
node tests/events-workerd.mjs
```

The second check uses `workerd test` and a local service binding to produce
an actual Fetch trace for the generated Tail handler. It also runs the
module's `test` callback and verifies that Queue and Cron decisions are
unavailable there.

`batch.events` preserves delivery order. Each `TailEvent` includes the
producer outcome, optional script name and event timestamp, optional HTTP
method and status, Cloudflare's `truncated` flag, logs and exceptions. Times
are Unix milliseconds. The outcome can be `exception` even after a successful
HTTP response.

`TailLog.message` holds one string per console argument. Strings pass through,
numbers, booleans and null become text, and other values become `[omitted]`.
`TailException` includes the name and message. Treat both as sensitive. The
adapter skips URLs, headers, `cf`, stack traces and arbitrary object fields.

The adapter rejects malformed batches and projected JSON over 64 KiB before
calling Blood. It accepts at most 16 events, 256 logs and 256 exceptions per
event, 64 arguments per log, and 2,048 array entries summed across the batch.
These are SDK limits. A rejected batch produces no partial counts.

## Streaming

`fetch_tail_stream` opts in to the experimental `tailStream()` protocol.
Configure `streaming_tail_consumers` separately on the producer. This API
follows the pinned Workers types and workerd runtime; it can change.
The adapter awaits onset, then returns a callback tied to that source
invocation until outcome. Each frame has a fresh SDK scope. Use the opaque
`invocation_id` and `sequence` for correlation. No mutable Blood state
survives between frames. The bounded metadata includes time, event kind,
onset source type, log level and final outcome when applicable. It omits
payloads, request fields, span attributes and trace IDs.

The workerd check verifies onset, a log and outcome through `streamingTails`.
`fetch_trace` is also available as the runtime's legacy alias for `fetch_tail`;
choose one batch callback. This is separate from application instrumentation.
