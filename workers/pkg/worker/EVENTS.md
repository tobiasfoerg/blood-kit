# Worker events

Build `app.fetch` with a `@derive(worker.Start)` startup function and any
combination of these public callbacks. The builder discovers exact sibling
names with `blood map` and compiles direct calls in the staged entrypoint.
The [mixed example](../../examples/events/src/main.blood) uses one `State`
and one `fetch_resume` across HTTP and scheduled sends.

| Callback                                           | First argument                                     | Successful completion |
| -------------------------------------------------- | -------------------------------------------------- | --------------------- |
| `fetch` (derive `worker.Fetch`)                    | `worker.Request`                                   | HTTP response         |
| `fetch_scheduled`                                  | `worker.ScheduledEvent`                            | `.Done`               |
| `fetch_queue`                                      | `worker.MessageBatch`                              | `.Done`               |
| `fetch_email`                                      | [`worker.EmailEvent`](../../examples/events/EMAIL.md) | `.Done`               |
| `fetch_tail`                                       | [`worker.TailBatch`](../../examples/events/tail.md)   | `.Done`               |
| `fetch_trace` (legacy alternative to `fetch_tail`) | `worker.TailBatch`                                 | `.Done`               |
| `fetch_tail_stream` (experimental `tailStream`)    | `worker.TailFrame`                                 | `.Done` per callback  |
| `fetch_test`                                       | `worker.TestController` (empty, `workerd test`)    | `.Done`               |

Non-HTTP callbacks borrow `env: worker.Env` and `ctx: worker.Context`
and return `worker.Step<State>`. Borrow the input except for Email, which
takes `move message: worker.EmailEvent` to own its `web_sys.ReadableStream`.
`.Fail`, a trap, invalid input, an HTTP reply
or an unhandled operation rejects the event. An async operation needs a
`fetch_resume` callback. Use `worker.QueueEvent` as its first parameter for
producer and Email forwarding results; it includes the earlier storage, stream, Fetch and Cache
results. Workers AI and Vectorize use `worker.AiEvent`, which includes every
`worker.QueueMetricsEvent` case. A failed operation resumes with an error: return
`.Fail` if the event should fail. Avoid returning `.Done` on an error path.

Only the owned JSON state (64 KiB maximum) crosses a wait in Blood. Store
the action and any needed message indices there. Reacquire bindings through
`ctx.env()` on resume. The host scopes controllers, timers, readers, native
event objects and decisions to the invocation. Operations share the Fetch
continuation budget. Use `ctx.wait_until` for independent work; the runtime
observes rejection of those promises too.

With `--tracing`, [native handler spans](README.md#observability) cover the
event's full promise, including resumes. Each concurrent batch has its own
context. A logging failure must never cause a second send or delivery decision.
Use static log messages and bounded counts, especially in Tail handlers;
do not forward source logs or message contents into a new log stream.

## Queues

[Cloudflare's Queue API](https://developers.cloudflare.com/queues/configuration/javascript-apis/)
defines the send, batch and delivery operations. The native `Message`,
`MessageBatch`, scheduled controller and inbound email object stay in the
host. Their actions use the current `Context` so a resume can still act on
the original objects without serializing them or retaining Wasm borrows.
The host calls only the matching methods on those objects. Applying a
decision to the wrong event fails.

Use the [producer binding](ENV.md) with `.Queue(jobs.send(message), state)`
or `jobs.send_batch(messages, .Some(30))`. `QueueSend.text` preserves plain
text, `QueueSend.json` encodes a `std.Json` value, and `QueueSend.bytes`
sends raw `Vec<u8>` bytes with the native `bytes` content type. Empty and
arbitrary binary bodies are preserved. Message-level `delay_seconds`
overrides a batch delay; zero explicitly requests immediate delivery. Large
integers round through JavaScript numbers; use strings for exact identifiers.
[Limits](https://developers.cloudflare.com/queues/platform/limits/) also apply
to the native serialization. The SDK checks 1..100 messages per batch,
86,400-second delays, 128,000 bytes per message, and 256,000 bytes per batch
before dispatch, counting raw binary bytes rather than their JSON wire
expansion. Rejected packets omit the binding and message bodies.

`MessageBatch.queue` identifies the source. Each message includes `id`,
`timestamp` (Unix milliseconds), `attempts`, `body`, `is_text`, `is_binary`
and `bytes`. Text and JSON messages keep the earlier layout: `body` and
`is_text` as before, with `is_binary` false and an empty `bytes`. Binary
messages have `is_binary` true, `is_text` false, an empty `body`, and the
exact bytes in `bytes`; empty binary bodies are valid. `message.json<T>()`
decodes JSON or text bodies and fails on binary. Workers delivers deserialized
JSON values: a JSON string and plain text are indistinguishable. Use a tagged
JSON object for mixed protocols. Arbitrary structured clones (`v8`), cycles
and shared JSON subtrees are outside this API and reject delivery. The
adapter accepts JSON trees up to 64 levels deep and limits encoded message
records to 4 MiB per batch; each binary message is capped at 128 KiB. Reduce
`max_batch_size` for queues with large bodies.

Use `Step.QueueMetrics(jobs.metrics(), state)` for a realtime backlog snapshot
and opt in with `worker.QueueMetricsEvent`, which includes every
`worker.SendEmailEvent` result and adds `.QueueMetrics(worker.QueueMetricsResult)`.
`.Metrics(worker.QueueMetrics)` exposes:

- `backlog_count`: number of unacknowledged messages.
- `backlog_bytes`: runtime-reported total message size in raw bytes, not KiB.
- `oldest_message_timestamp_ms`: oldest message timestamp as UTC Unix epoch
  milliseconds, or `.None` when the queue is empty.

The values are a point-in-time snapshot per call, not cached history; local
Miniflare keeps an in-memory queue per Wrangler process and resets it on
restart. Pinned workerd 1.20261217.1 notes that metrics belong to a queue shard
rather than the whole queue; hosted sharded/metrics freshness is not verified
locally. The adapter accepts `Date` or numeric millisecond timestamps, treats
`undefined`, `null` and `0` as empty, and rejects non-object, negative,
non-integer, unsafe or otherwise malformed responses as `.Error(.Invalid)`.
Metrics errors are `.MissingBinding`, `.WrongBinding` (absent producer methods
or `metrics`), `.Scope` (stale handle), `.Invalid`, `.Failed` (rejected host
call) or `.LimitExceeded` for mappings shared with sends. `send`/`sendBatch`
results still expose only `.Sent` / `.Error(QueueError)`; runtime metadata on
send responses is not exposed, preserving existing acknowledgement behavior.

With `needs { worker.Delivery }`, call `ctx.ack(index)`, `ctx.retry(index,
.Some(seconds))`, `ctx.ack_all()` or `ctx.retry_all()` on the original batch.
Indices start at zero. Delay is optional, up to 86,400 seconds. Explicit
decisions take effect immediately. Workers decides precedence and redelivers
undecided work on failure; successful completion acknowledges the rest.
Pinned local Wrangler retried every message in a batch after a thrown handler,
including messages acknowledged earlier in that batch; do not rely on an
acknowledgement surviving a handler failure. Mixed retry/ack tests use a
successful handler. Consumers must tolerate duplicates. See
[delivery rules](https://developers.cloudflare.com/queues/configuration/batching-retries/).

## Cron

[`ScheduledEvent`](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/)
provides `scheduled_time` (UTC Unix milliseconds) and the configured `cron`
expression. `ctx.no_retry()` needs `worker.Delivery`. It suppresses retries
without changing whether the scheduled job succeeded.

## Other entrypoints

The [handler reference](https://developers.cloudflare.com/workers/runtime-apis/handlers/)
includes APIs with different ownership rules. The SDK does not yet implement
the public beta [inbound TCP/UDP `connect`](https://developers.cloudflare.com/workers/runtime-apis/handlers/connect/)
handler. It owns a socket or datagram flow. An HTTP `CONNECT` request or an
outbound `cloudflare:sockets` connection cannot substitute for that event.

The [Durable Object example](../../examples/objects/README.md) exports a local
class with a buffered Fetch handler and an [alarm callback](../../examples/objects/STORAGE.md).
Alarms belong to an object ID and are independent of Cron.
The [socket example](../../examples/sockets/README.md) handles ordinary
WebSocket events and Durable Object hibernation callbacks. The [RPC server](../../examples/rpc-server/)
exports declared methods on a named `WorkerEntrypoint`.
The [Workflow example](../../examples/workflows/README.md) covers the generated
`WorkflowEntrypoint` class, its `workflow_run`, `workflow_resume`,
`workflow_step` and optional `workflow_step_resume` callbacks, and real local
platform `step.do`/`step.sleep` execution. Pipeline transformation classes and
inbound `connect` still need separate capability or state lifetimes; none are
generated by these module callbacks. `worker.Start` initializes Wasm; it is not
an incoming event.

## Verification

Install the workspace from the Bloods root (`pnpm install --frozen-lockfile`),
build the events example from `workers/examples/events`
(`blood run worker_build -- events_demo.fetch --typed --strict`), then run from
`workers/`:

```sh
node tests/events-local.mjs
node tests/events-workerd.mjs
node tests/events.mjs
node tests/email.mjs
node tests/queues.mjs
node tests/queues-local.mjs
node tests/tail.mjs
node tests/workflows.mjs
```

The local Wrangler and workerd tests exercise real delivery; `queues.mjs`,
`email.mjs`, `events.mjs` and `tail.mjs` exercise generated adapters with
synthetic inputs. `queues.mjs` uses mocked metrics and controlled bindings to
check binary framing, validation, errors and consumer bytes; `queues-local.mjs`
uses fresh local Wrangler state on ports 20170–20179 (default 20172) to check
real binary round trips, mixed retry/ack behaviour and real local metrics
units/freshness. `events.mjs` also runs the isolated native fixtures and builds
both synchronous and async event-only Workers. No test needs an account,
hosted telemetry or real mail.

`workflows.mjs` uses local Wrangler Workflows and KV persistence for step,
retry, sleep, failure, cancellation and restart checks on ports 20210–20211.
