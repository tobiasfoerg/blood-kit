# Persistent state and alarms

The [Counter example](src/main.blood) uses one SQLite-backed namespace.
`state.count` lives only in the current instance. The database and alarm
belong to the object ID and survive instance replacement. Every object starts
with its own empty database. The Wrangler migration creates the namespace;
the application creates its own tables.

Build the example from `workers/examples/objects` with
`blood run worker_build -- objects_demo.fetch --tracing --typed`, then run
`node tests/objects.mjs` from `workers/`.
The test starts local Wrangler twice in the same temporary directory. It
checks the stored value and alarm receipt after restart while the in-memory
counter starts over. It removes the temporary directory on completion.

## Try it locally

Start `pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18939 --inspector-port 18940`
from `workers/examples/objects`. In another terminal:

```sh
BASE=http://127.0.0.1:18939/objects
curl -fsS -X POST "$BASE/storage?name=alpha&action=commit&value=first"
curl -fsS -X POST "$BASE/storage?name=alpha&action=rollback&value=second"
curl -fsS -X POST "$BASE/storage?name=alpha&action=fail&value=third"
curl -fsS -X POST "$BASE/storage?name=alpha&action=read"
```

The final read should return `{"value":"first"}`. Use another name to
access a different database. The SQL text stays fixed; the application
binds the supplied value as a parameter.

`worker.ObjectStorage.transaction` first calls a synchronous Blood callback
to stage SQL statements and KV mutations. Returning `.Err` (`fail` above)
discards the batch before it reaches storage. Returning `.Ok` runs the
batch once inside `ctx.storage.transactionSync`. A duplicate primary key
(`rollback` above) aborts both the SQLite update and its KV mirror. The
test also checks rollback when the combined reply exceeds 4 MiB.

Only operations on the supplied batch participate. Direct calls such as
`worker.ObjectStorage.sql` run immediately, outside the batch. Staging
cannot read its own pending writes. The SDK does not retry the callback.
The host runs the statements synchronously without yielding to another
turn. A larger Wasm output buffer retrieves the same pending result without
executing the statements a second time.

## Schedule an alarm

```sh
curl -fsS -X POST "$BASE/alarm?name=alpha&action=set&delay=60000"
curl -fsS -X POST "$BASE/alarm?name=alpha&action=set&delay=2000"
curl -fsS -X POST "$BASE/alarm?name=alpha&action=read"
```

The second request replaces the first deadline. Read again after delivery
to see the serialized ID in `delivered`. The receipt records the last
delivery, so scheduling another alarm leaves the old receipt visible.
`action=cancel` removes a pending alarm. An already running callback can
still finish.

The test schedules through the binding and observes the receipt written
by the runtime callback. It also checks a second object whose alarm was
cancelled before its deadline. Delivery is at least once. The handler
overwrites the receipt with the same ID so retries are idempotent.

The SDK serializes Fetch and alarm turns per instance. A handler can stage
one `worker.ObjectAlarms.set(ctx, unix_ms)` or `cancel(ctx)` per turn.
The host awaits that operation before committing the in-memory snapshot.
Returning `false` from `fetch_object_alarm` discards the snapshot and any
staged alarm change and asks the runtime to retry. The callback can run
again on a new instance. Storage writes that have already committed remain
visible, even when the handler requests a retry or the alarm operation fails.
