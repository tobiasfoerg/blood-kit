# Durable Workflows

The [handler](src/main.blood) exports the generated `OrderWorkflow` class
extending `WorkflowEntrypoint` from `workflows` in [wrangler.jsonc](wrangler.jsonc)
and calls the typed `env.ORDERS()` binding to create, look up, inspect, cancel
and restart instances. Workflow steps use the platform's real `step.do` and
`step.sleep` with configured retries and timeouts. Step bodies use the ordinary
typed `Step` continuations against a local KV namespace, so the example proves
KV side effects across retries and replay.

## Declare a Workflow

```jsonc
"workflows": [
  {
    "binding": "ORDERS",
    "name": "orders",
    "class_name": "OrderWorkflow",
    "limits": { "steps": 20 }
  }
]
```

`types` generates `env.ORDERS()` with return type `worker.Workflow`. The builder
exports a `WorkflowEntrypoint` subclass as `OrderWorkflow` and closes its `run`
method over these required module callbacks:

- `workflow_run(event: worker.WorkflowRunEvent, env, ctx) -> worker.WorkflowAction<State>`
- `workflow_resume(result: worker.WorkflowStepOutcome, state: State, env, ctx) -> worker.WorkflowAction<State>`
- `workflow_step(input: worker.WorkflowStepInput, env, ctx) -> worker.Step<State>`

An optional `workflow_step_resume(event: worker.WorkflowEvent, state, ctx)`
continues asynchronous bindings inside `workflow_step`. The generated class
translates `WorkflowAction.Do` to `step.do(name, config, callback)`,
`WorkflowAction.Sleep` to `step.sleep(name, ms)`, and returns the parsed JSON of
`WorkflowAction.Complete`. Step bodies return `.Value(json)` to persist a
result, `.Retry(message)` to apply the platform retry policy, or `.Fatal(message)`
to mark the instance errored immediately. `workflow_step_resume` must use
`worker.WorkflowEvent`, which includes every `AiEvent` result and adds
`.Workflow`.

Only one local Workflow entry per Worker build is supported. `script_name`,
unsupported fields and multiple declarations are rejected by `worker_build`;
declarative `exports` Workflow entries are not parsed by this generator. Named
environments do not inherit `workflows`; generate types and build with the same
`--config` and `--env`. Regenerate accessors after configuration changes:

```sh
blood run worker_build -- types
blood run worker_build -- types --check --strict
```

## Routes and local run

From the Bloods root run `pnpm install --frozen-lockfile`. Then from
`workers/examples/workflows` build the example and start Wrangler:

```sh
blood run worker_build -- workflows_demo.fetch --typed --strict
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 20210 --inspector-port 20211
```

`GET /health` returns `ok`. Every route below uses reserved local names only;
`order` is at most 64 bytes.

| Route                                                                   | Behavior                                                                                                                        |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `POST /workflows/create?order=<n>&mode=<m>&sleep_ms=<ms>&id=<optional>` | Creates an instance with JSON params and returns `202` `{ "id": ... }`. Modes: `success`, `retry`, `exhaust`, `fail`, `cancel`. |
| `GET /workflows/get?id=<id>`                                            | Typed `Workflow.get` existence check, returning `{ "id": ... }`.                                                                |
| `GET /workflows/status?id=<id>`                                         | Gets the instance, then calls typed `instance.status()` and returns state, bounded error fields and typed output when present.  |
| `GET /workflows/status-direct?id=<id>`                                  | Calls `env.ORDERS().instance(id).status()` without a separate lookup step.                                                      |
| `POST /workflows/cancel?id=<id>`                                        | Gets and terminates the instance.                                                                                               |
| `POST /workflows/restart?id=<id>[&from=<step>&count=<n>]`               | Full restart or platform restart from a step, preserving earlier cached results when `from` is supplied.                        |
| `GET /workflows/counters?order=<n>`                                     | Reads the local KV side-effect counters for `prepare` and `finish` for that order.                                              |
| `GET /workflows/missing?id=<id>`                                        | Uses an undeclared dynamic workflow binding; returns `404 missing_binding`.                                                     |
| `GET /workflows/wrong?id=<id>`                                          | Points the workflow family at the KV binding; returns `409 wrong_binding`.                                                      |

Errors map to `400 invalid`, `404 not_found`/`missing_binding`,
`409 already_exists`/`conflict`/`wrong_binding`/`scope`, `413 limit_exceeded`
and `503 unavailable`. Query values are validated by the SDK before host calls,
and diagnostics contain no raw binding or host exception text.

Creation accepts local run parameters decoded by `WorkflowRunEvent.payload<T>()`:
`{ "order": "alpha", "mode": "success", "sleep_ms": 150 }`. The workflow
prepares and increments `workflow:alpha:prepare` in KV, sleeps through the
platform, then finishes and increments `workflow:alpha:finish`. The `retry`
mode fails the first attempt retryably with `limit: 2`, `delay_ms: 20`,
`backoff: .Constant`, so the platform invokes attempt 2 and only that attempt
writes KV. `exhaust` always retries and errors after the limit. `fail` throws
`NonRetryableError` before the finish KV write. `cancel` enters a five-second
sleep so the instance can be terminated before finishing.

## Limits and serialization

The SDK validates orchestration actions before calling the platform and maps
host failures to bounded categories:

| Boundary                                                 | Limit / behavior                                                                                                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workflow state, step input, step result, workflow output | 64 KiB of JSON text each. Oversized or malformed values fail the run without forwarding their contents.                                                      |
| Workflow run event payload                               | 64 KiB of JSON payload text; event identifiers and workflow names are bounded to 256 bytes.                                                                  |
| Step body and instance statuses                          | Step results and status output are JSON; workflow status error name/message are capped at 1 KiB each.                                                        |
| Step and sleep names                                     | 1–256 bytes without control characters.                                                                                                                      |
| Retry / timeout / sleep durations                        | Retry limit 0–10,000; timeout 1 ms–5 years; sleep 1 ms–5 years; retry delay fits a `u32` millisecond value.                                                  |
| Instance IDs                                             | 1–100 ASCII letters, digits, `_` or `-`, starting with a letter, digit or `_`; reserved `batch`, `terminate`, `terminateAll` and `cf_<64 hex>` are rejected. |
| Binding and continuation state                           | Binding names 1–256 bytes; continuation state and step output cross waits as owned JSON up to 64 KiB.                                                        |
| Wrangler `limits.steps`                                  | Positive integer 1–25,000; the platform enforces the configured step limit.                                                                                  |

`WorkflowAction.Do` passes `retries`, `timeout` and `sensitive: "output"` to the
real platform `step.do`. `.Complete` and `.Fail` are validated for JSON/size
before the adapter returns or throws. Step body failures are translated to an
ordinary `Error` (retryable) or `NonRetryableError` (fatal), so platform step
retries, timeouts and workflow failure states are genuine engine behavior rather
than an in-process loop.

## Verification and local limits

After building the example, run from `workers/`:

```sh
node tests/workflows.mjs
```

The test starts local Wrangler on ports `20210` and `20211` (override with
`WORKFLOWS_PORT` within 20210–20218) with disposable persistence, exercises
success, retry, retry exhaustion, fatal failure, cancellation, typed lookups and
negative binding paths, then restarts Wrangler in the same persistence directory.
It verifies:

- completed and errored statuses, outputs and KV side-effect counters survive a
  Wrangler process restart;
- restarting from the `finish` step preserves the cached `prepare` result, so
  its KV increment is not repeated during replay;
- a full restart re-executes steps from the beginning, matching platform
  semantics, and the typed restart operation works;
- cancelling during `step.sleep` terminates the instance and prevents the finish
  step from running;
- failed instances do not poison subsequent successful workflows.

Local Wrangler implements the platform engine used for the step/retry/sleep/cancel
and restart history, but it is a simulation: hosted placement, account quotas,
retention limits, concurrency queues, rollback handlers, event subscriptions,
`ctx.exports` workflow calls and Workflow deployment APIs are not exercised
here. In the pinned local runtime, stopping Wrangler while an instance is
sleeping does not automatically resume the lost in-process run promise; persisted
state remains queryable and restartable, while the hosted runtime resumes
durable instances automatically. No Cloudflare account, hosted Workers, email
delivery, billable API or secret is used.
