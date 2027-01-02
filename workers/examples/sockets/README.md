# WebSocket echo and Durable Object room example

The [handler](src/main.blood) upgrades two routes to WebSockets:

- `GET /echo` (with `Upgrade: websocket`) accepts an ordinary Worker WebSocket
  through `worker.Upgrade.Pair`. Its connection attachment ID is `echo`.
- `GET /room?name=<name>` validates the name and returns
  `worker.Upgrade.Forward(stub)` from the Worker. The request reaches the named
  `Room` Durable Object, whose `fetch_upgrade` sees the serialized object ID and
  returns `worker.Upgrade.Pair`. The attachment ID and the ID passed to
  `fetch_socket` are both that 64-character lowercase hex object ID.

Other upgrade paths return `404`, and a missing, empty or oversized room name
returns `400`. The adapter rejects non-`GET` or body-bearing upgrade requests
with `400` before calling the handler, so authentication and routing belong in
`fetch_upgrade` itself.

Normal HTTP requests use the same module:

- `GET /health` returns `{ "ok": true, "service": "sockets_demo" }`.
- `GET /room?name=<name>` forwards to the object's `/health` route through
  `DurableObjectStub.fetch` and `fetch_resume` and returns
  `{ "ok": true, "id": "...", "state_id": "..." }`. `fetch_object_init`
  receives the serialized object ID and `fetch_object` returns it again, so the
  two IDs always match.
- `GET /echo` without an upgrade returns `426`.
- Other methods return `405` and unknown paths return `404`.

## Protocol

The attachment is a UTF-8 JSON string, for example `{"id":"echo","seq":3}`.
Each received text or binary message mutates it. The host restores the saved
attachment for the next message, including for a Durable Object WebSocket.
`seq` is per connection, not per room, and `@reset` restores it to zero. A new
connection starts with `seq` zero.

| Message                        | Reply                                                              |
| ------------------------------ | ------------------------------------------------------------------ |
| Any text not starting with `@` | The same text, echoed unchanged                                    |
| Any binary message             | The same bytes, echoed as a binary message                         |
| `@ping`                        | Text `pong seq=<seq> id=<id>`                                      |
| `@id`                          | Text `id=<id> seq=<seq>`                                           |
| `@state`                       | Text `state id=<id> seq=<seq> object=<object ID or ->`             |
| `@reset`                       | Restores `seq` to `0`; text `reset seq=0 id=<id>`                  |
| `@quiet`                       | No message (`worker.SocketAction.None`); still increments `seq`    |
| `@close`                       | Closes with code `4000` and reason `application close`             |
| `@fail`                        | Returns `worker.SocketAction.Fail`; the adapter closes with `1011` |
| Any other `@...`               | Text `error unknown command seq=<seq> id=<id>`                     |

`@state` exposes both the attachment ID and the `object_id` argument passed to
`fetch_socket`. For `/room`, both match the HTTP `/room` health ID. Two sockets
in the same room share the object ID but have independent attachments.

Messages are limited to 64 KiB in each direction. A text message over 65536
UTF-8 bytes (for example 65537 ASCII bytes) or a binary message over 65536 bytes
closes the connection with `1009` before reaching `fetch_socket`. Buffered sends
are capped at 1 MiB, charging 16 bytes per message plus the payload; exceeding
that budget also closes with `1009`. A handler failure or exception closes with
`1011`.

To try it manually, run
`pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18941 --inspector-port 18942`
from `workers/examples/sockets` and point a WebSocket client at
`ws://127.0.0.1:18941/echo` or `ws://127.0.0.1:18941/room?name=alpha`.

## Configuration and migration

[`wrangler.jsonc`](wrangler.jsonc) binds `ROOM` to the local class `Room` and
registers it with a SQLite-backed migration:

```jsonc
"durable_objects": {
  "bindings": [{ "name": "ROOM", "class_name": "Room" }]
},
"migrations": [
  { "tag": "v1", "new_sqlite_classes": ["Room"] }
]
```

The migration tag is stable once local state exists. Everything here is local:
no Cloudflare account or remote resource is used. The generated accessor
[`src/ext/bindings.blood`](src/ext/bindings.blood) derives `env.ROOM()` from this
configuration. Regenerate and check it from the example directory with:

```sh
blood run worker_build -- types
blood run worker_build -- types --check
```

## Hibernation limitations

The `Room` class uses the Durable Object WebSocket hibernation API:
`ctx.acceptWebSocket` in the adapter, serialized attachments, and
`webSocketMessage`, `webSocketClose` and `webSocketError` callbacks. A
hibernating object can be evicted between events, so the example keeps no
connection state in object fields and no Wasm state survives a call.

- Only the per-connection attachment string, up to 4 KiB of mutable UTF-8,
  survives hibernation. The JSON attachment here is much smaller. Losing or
  manually corrupting it falls back to a fresh `seq` of zero.
- `fetch_socket` is synchronous. There is no resume callback for socket events,
  so it cannot await storage, network requests or timers. Use `fetch` and
  `fetch_resume` for asynchronous work.
- Attachments belong to one WebSocket, not to the room or object instance.
  They cannot coordinate multiple connections; use Durable Object storage for
  shared state.
- Ordinary `/echo` sockets are not hibernated by the Durable Object runtime.
  Their JavaScript listener and attachment live in the Worker isolate.
- The local Wrangler test cannot force hibernation or eviction.
  The validation script proves real local upgrades,
  message delivery, attachment updates between messages and close behavior, but
  not an actual platform eviction. A separate wake simulation recreates the
  generated class and Wasm between callbacks.
- WebSocket messages are not replayed. A close code or reason is not restored on
  a new connection, and peer close callbacks are terminal: their returned action
  is ignored.

## Validation script

Build the example from `workers/examples/sockets` with
`blood run worker_build -- sockets_demo.fetch --typed`, then run from
`workers/`:

```sh
node tests/sockets.mjs
node tests/socket-wake.mjs
```

The script starts local Wrangler in a temporary directory on ports 23326 and
23327 (override the first with `SOCKETS_PORT`). It checks normal health and room
routes, rejected upgrades (`404`, `400` and non-`GET`), ordinary and Durable
Object text and binary echo, attachment mutation and reset across messages,
object ID delivery, independent attachments, application close `4000`, `Fail`
close `1011`, oversized message close `1009` for text and binary, and a peer
close.
