# Interrupted streaming PUTs in local Wrangler

Install the workspace from the Bloods root with `pnpm install --frozen-lockfile`,
then run from `workers/` with Node and the pinned Blood toolchain:

```sh
node tests/interrupted-put.mjs
```

The script builds disposable copies of the KV and R2 examples, then starts
four local Wrangler servers in turn. Each gets fresh local storage and a
loopback HTTP and inspector port pair. Leave ports 23250–23257 free or
set `INTERRUPTED_PUT_PORT` to the first of eight consecutive free ports.
Use a POSIX host with process group support. The test uses synthetic bytes
and local placeholder bindings. No account or deployed Worker is needed.

## What it checks

- Each variant first stores an entire 8 MiB value and checks every byte.
  Before each interruption it writes and reads back a distinct 2 MiB value.
- A TCP client advertises the 8 MiB replacement, then resets after 64 KiB,
  1 MiB or all but the last 64 KiB. A fourth case half-closes after 1 MiB.
  `sent` is the client-side cut. A reset can discard bytes in transit.
- The script reads immediately and again 400 ms later, then checks a fresh
  1 MiB recovery PUT and GET byte for byte. It compares the stored bytes,
  not just the size or HTTP status.
- Both the Blood KV example and a direct `env.STORE.put` Worker run with
  the original stream and with an explicit length. The
  [Blood fixture](../fixtures/interrupted-put-length-guard.blood.in) adds a
  `with_length` branch only in the temporary copy. The
  [native control](../fixtures/interrupted-put-native.mjs) uses
  `FixedLengthStream`. R2 runs the original Blood stream and both native
  variants. No SDK code is modified.
- Guarded variants also send complete HTTP requests whose bodies are
  shorter or longer than the length declared to the stream. These are
  separate from TCP interruptions. A direct drain without storage checks
  that a length mismatch errors and a matching length reaches EOF.

## Read the results

Standard output is JSON Lines. In `immediate` and `delayed`, `previous`
means the seed survived, `submitted` means exactly the bytes the client
sent, and `shorter-prefix` means a nonempty strict prefix of those bytes.
`empty` and `other` identify the remaining results. The summary counts
delayed results and reports how many attempts changed at either read.

By default, the diagnostic reports the storage observations and exits
successfully if the controls, rejection statuses and recovery checks pass.
Use `--strict` to additionally require every interrupted or rejected write
to leave the previous value visible at both reads. This is a diagnostic
expectation, not a Cloudflare guarantee.

With local Wrangler 4.177.0, interrupted KV uploads could change the visible
value through both the SDK and the direct binding. Explicit lengths did not
reliably preserve the old value. R2 retained the old value in the local
control runs. A matching native result means the behavior can occur without
the Blood adapter. The test cannot distinguish a Wrangler proxy effect from
storage emulation, establish production behavior, or prove durability
beyond the observation window.

## Migration replay

With Blood 0.0.30, Wrangler 4.177.0 and workerd 1.20261217.1, the SDK and
direct KV binding gave the same storage results immediately and after 400 ms:

| Deliberate fault | Visible value in both KV paths |
| --- | --- |
| TCP reset or half-close, raw or length-guarded (16 attempts total) | All bytes sent before the cut, replacing the seed |
| Complete HTTP request, 1 MiB sent to a stream expecting 2 MiB | All 1 MiB despite rejection |
| Complete HTTP request, 2 MiB sent to a stream expecting 1 MiB | First 1,007,248 bytes despite rejection |

Only the last case produced `shorter-prefix`, once per KV path. The SDK
returned 400 and the native control returned 502 for both mismatches.
The prefix length is an observation from this run and can vary. All 14 R2
fault attempts retained the seed. All seven valid 8 MiB controls and all
34 subsequent 1 MiB recovery writes read back byte for byte. Recovery
requires a fresh write; it does not mean the failed PUT rolled back.

Treat the target KV value as uncertain after an interrupted or rejected
streaming PUT. If readers must never see a partial replacement, upload to
a separate key and verify the complete contents before publishing that key
to readers. A length guard alone did not preserve the previous value here.
