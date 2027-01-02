# Queue producers in `worker.Env`

Declare a producer in `wrangler.jsonc`:

```jsonc
{
  "queues": {
    "producers": [{ "binding": "JOBS", "queue": "background-jobs" }],
    "consumers": [{ "queue": "background-jobs" }],
  },
}
```

`ctx.env().queue("JOBS")` returns a `worker.Queue` for the current invocation.
Use the **binding** name here. Wrangler uses `background-jobs` to route messages.
The optional consumer subscribes the Worker to deliveries and adds no Env method.
Reacquire the handle from `ctx.env()` on resume.

Run `blood run worker_build -- types --strict` in the application directory
to generate `ctx.env().JOBS()` in `src/ext/bindings.blood`. Use `--check`
to check for drift. Queue names and consumer settings stay out of generated
source. Named environments declare their own producers; pass the same `--env`
and `--config` when generating types and building with `--typed`.

Binding names must be unique across families. For a binding such as `job-queue`
or `queue` (already an Env method), put `{ "job-queue": "JOBS" }` or
`{ "queue": "JOBS" }` in `bindings.aliases.jsonc` beside the Wrangler config.
The alias must be a distinct Blood method name. Dynamic lookup still uses
the original binding name.

Producer handles support `QueueSend.text`, `QueueSend.json`,
`QueueSend.bytes` (raw binary), `send`, `send_batch` and `Queue.metrics()`
(realtime backlog snapshot, resumed through `worker.QueueMetricsEvent`). See
[queue delivery](EVENTS.md#queues) for binary byte fields, metrics units,
freshness, error categories and limits. The [events example](../../examples/events/README.md)
exercises typed `JOBS` and `BACKLOG` accessors, binary round trips and local
metrics.
