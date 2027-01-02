# Roadmap

The [feature matrix](README.md#feature-matrix) describes what works today.
The phases below give the order of work and how to verify it. Later phases
are proposals without delivery dates.

## Phase 1 — Project foundations

Document the SDK surface and [compatibility policy](COMPATIBILITY.md),
track missing capabilities and separate [correctness checks](.github/CORRECTNESS.md)
from [benchmark reporting](bench/README.md#pr-comments).

**Exit:** The roadmap links to the open work. A failing correctness check
blocks merging. Verify the benchmark decision and reporter outcome for
the same PR head. Confirm a comment for in-scope changes or a documented
skip for unrelated changes.

## Phase 2 — Stateful and real-time applications

1. [Durable Object namespaces, IDs, classes and instance lifecycle](https://github.com/tobiasfoerg/workers-blood/issues/97).
2. [Durable Object storage, SQLite, transactions and alarms](https://github.com/tobiasfoerg/workers-blood/issues/98).
3. [WebSocket connections, `WebSocketPair` upgrades and hibernation](https://github.com/tobiasfoerg/workers-blood/issues/99).
4. [Service Binding RPC](https://github.com/tobiasfoerg/workers-blood/issues/100) alongside the existing HTTP path.

**Exit:** A local example routes requests by object ID, persists data across
instance restarts, rolls back a failed transaction and handles an alarm.
Exercise socket wake-up, message delivery and close, plus successful and
failed RPC calls. Record any cases the local runtime cannot reproduce.

## Phase 3 — Web standards completeness

1. [`EventTarget` and `Event`](https://github.com/tobiasfoerg/workers-blood/issues/101) dispatch, listener removal and cancellation.
2. [`WritableStream`, `TransformStream`, piping and backpressure](https://github.com/tobiasfoerg/workers-blood/issues/102).
3. [Fetch option enforcement](https://github.com/tobiasfoerg/workers-blood/issues/103) at the host boundary.
4. [Additional Web Platform Tests and differential checks against native JavaScript APIs](https://github.com/tobiasfoerg/workers-blood/issues/104).

**Verification:** The [SDK replay](pkg/web_sys/STANDARDS.md#phase-3-replay)
checks event dispatch, stalled sinks, cancellation, errors and live stream
transfers. The [Fetch matrix](pkg/web_sys/OUTBOUND.md) records each option's
outcome for global Fetch, Service and Assets. See the pinned Bloods
[portable coverage](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/SUPPORT.md),
[stream limits](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/STREAMS.md)
and [selected WPT results and exclusions](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/wpt/README.md).

## Phase 4 — Remaining Cloudflare services

1. [Version Metadata, Rate Limiting and Analytics Engine](https://github.com/tobiasfoerg/workers-blood/issues/105).
2. [Send Email](https://github.com/tobiasfoerg/workers-blood/issues/106), separate from inbound forwarding.
3. [Queue metrics and binary payloads](https://github.com/tobiasfoerg/workers-blood/issues/107).
4. [Workers AI and Vectorize](https://github.com/tobiasfoerg/workers-blood/issues/108).
5. [Hyperdrive](https://github.com/tobiasfoerg/workers-blood/issues/109).
6. [Dynamic Dispatch](https://github.com/tobiasfoerg/workers-blood/issues/110).
7. [Workflows](https://github.com/tobiasfoerg/workers-blood/issues/111).

**Exit:** Each addition has a typed entrypoint or binding, a minimal example,
documented limits and tests for success, unavailable resources and failure.
Identify which cases ran against a local service, used synthetic inputs or
still need hosted verification.

## Phase 5 — Production readiness

1. [Hosted integration tests and native observability verification](https://github.com/tobiasfoerg/workers-blood/issues/112).
2. [Memory profiling, sustained load tests and performance regression budgets](https://github.com/tobiasfoerg/workers-blood/issues/113).
3. [Release automation, versioning, migration guides and compatibility records](https://github.com/tobiasfoerg/workers-blood/issues/114).

**Exit:** Record hosted results for the supported configurations, including
log and span delivery. Publish repeatable workloads and justified regression
thresholds. Rehearse a release, consumer upgrade and rollback using the
documented compatibility and migration steps.
