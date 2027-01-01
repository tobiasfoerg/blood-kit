# Updater for Blood 0.0.30

Experimental updater for macOS 15+ arm64 applications. **Keep Sparkle in
production.** Blood TLS and cryptography are unaudited. A passing local test
does not establish Developer ID, notarization, Launch Services behavior or a
successful upgrade of a signed product.

## Application contract

Use one worker in the app and one separate helper executable. To try the
[offline client](../../tests/updater_consumer/main.blood) from the Bloods root:

```sh
blood pkg fetch
state="$(mktemp -d)"
blood run consumer.main -- "$(cd "$state" && pwd -P)"
```

Exit 0 means the worker refused an unsigned app and skipped a scheduled
check without opt-in. The fixture continues after refusal to test these
independently. A real app must stop on startup failure.

### Dependencies

Replace `REV` with the reviewed full commit of an `updater-vX.Y.Z` release
that supports schema 3. The shared `v0.1.0` predates this API. Until that
release is available, use a reviewed source snapshot for offline testing.
Keep the client, helper and macOS dependencies at the same Updater revision.
When upgrading across the directory move, prefix all five Git paths with
`updater/`: the `pkg/updater` and `pkg/updatehelper` dependencies and the
`pkg/macarchive`, `pkg/macidentity` and `pkg/macprocess` grants or direct
dependencies. Keep names and permissions unchanged. Update the client and
helper pins together, run `blood pkg lock` in each consumer workspace and
review the new paths before building. Older pins still use the old paths.

Add this dependency to the app and to the separate helper executable:

```blood
Dep {
    name: "updater"
    source: .Git { url: "https://github.com/tobiasfoerg/bloods.git", rev: "REV", path: "updater/pkg/updater" }
    allow_ffi: true
    caps: [.Clock, .Fs, .Net, .Random]
}
```

The client also imports `Dep { name: "tls", source: .Blood, caps: [.Fs] }`
to select its TLS provider. Use `tls.Disabled` for offline checks. The
experimental `tls.Unaudited` backend is for testing only.

These are the standalone helper grants. In the client workspace omit the
`["updater", "tls"]` grant because the app imports `tls` directly. Keep
the `tls.io` grant. A shared workspace uses the client grants and lists
both `"app"` and `"helper"` in `members`.

```blood
Workspace {
    toolchain: "0.0.30"
    members: ["app"]
    grants: [
        Grant { via: ["updater", "macidentity"], source: .Git { url: "https://github.com/tobiasfoerg/bloods.git", path: "updater/pkg/macidentity" }, allow_ffi: true }
        Grant { via: ["updater", "macarchive"], source: .Git { url: "https://github.com/tobiasfoerg/bloods.git", path: "updater/pkg/macarchive" }, allow_ffi: true }
        Grant { via: ["updater", "macprocess"], source: .Git { url: "https://github.com/tobiasfoerg/bloods.git", path: "updater/pkg/macprocess" }, allow_ffi: true, allow_callbacks: ["blood_macprocess_reaper"] }
        Grant { via: ["updater", "tls"], source: .Blood, caps: [.Fs] }
        Grant { via: ["updater", "tls.io"], source: .Blood, caps: [.Fs, .Net] }
    ]
}
```

Only the [helper executable](../../apps/update-helper/main.blood) needs this
additional dependency at the same revision:

```blood
Dep {
    name: "updatehelper"
    source: .Git { url: "https://github.com/tobiasfoerg/bloods.git", rev: "REV", path: "updater/pkg/updatehelper" }
    allow_ffi: true
    caps: [.Clock, .Fs, .Net, .Random]
}
```

### App and worker

Run `blood pkg lock` at the workspace root. Read environment values
and build `App` before the fork. Provide `updater.Mac` alongside `std.sys.Host`
and `std.tasks.PoolTasks` at the root with your TLS provider. Include
`updater.Native` and `tls.Tls` in the effects of
the worker, as in the
[offline consumer](../../tests/updater_consumer/main.blood). Keep `std.sys.Env`
and UI calls out of that worker. Forward progress and decisions over channels.
Serialize startup, Settings changes and updates. Never reenter the updater
from a callback. On lock failure check the directory owner, mode and active
operation before retrying. Leave child reaping to the updater; avoid inheriting
its descriptors in unrelated children. Only the helper provides
`updatehelper.InstalledMac` and calls `updater.run_helper(std.os.args())`.

Use a local `updater.App` per product. `trust` pins `app_id`, a dedicated
32-byte Ed25519 `public_key`, lowercase HTTPS `stable_origin`, required
`stable_feed_url`, `maximum` ZIP bytes and an existing owner-only `0700` directory
`root`. Use absolute, canonical, symlink-free paths on the installation
volume. `bundle` is the installed `.app` path, `team` the ten-character
Apple Team ID, `installed` the numeric bundle build. Set `cli` to a basename
under `Contents/MacOS` and `service_lock` to an existing private lock file
when coordinating a separate service. Default expansion is 1 GiB and health
timeout is 60 seconds. Require a writable installation; no privilege escalation.

### Update flow

`configure`, `poll`, `fetch` and `install` each acquire the store lock.
Keep one worker per app. Use `due` only as a hint; `poll` checks again.

1. On every launch call `startup(app, lifecycle)` once the UI, data migrations
   and bundled components are ready. Keep the service fenced until it
   returns. A health launch uses `--blood-update-health` and inherited fd 3;
   preserve both until this call. If the verified supervisor disconnects,
   startup requires the exclusive lock and a matching terminal receipt.
   Never retry a health socket in the same process. On `NeedsRecovery` or error, keep work
   suspended and show recovery instructions. On `ServicePending`, inspect
   the daemon separately. Never silently enable a stopped service.
2. Call `configure(trust, .Launch, now)` once. `now` is Unix seconds.
   `settings(trust)` reports durable preferences. Use `.Automatic(bool)`
   and `.ChannelChoice(channel, confirmed)` for explicit changes. Default
   is Stable and automatic checks off. Launch, opt-in and channel changes
   restart the `STARTUP_DELAY` (10 seconds). Send `.Scheduled` on the timer
   (`STABLE_INTERVAL`: one hour, `DEV_INTERVAL`: ten minutes), `.Focus` on
   Dev activation (`FOCUS_GAP`: 60 seconds). `.Manual` works after opt-out.
   A due `poll` records the attempt before verification or network access.
   Manual attempts also reset the interval.
3. `poll(app, trigger, .Check, now, timeout_ms)` returns `NotDue`, `Current`,
   `Withheld(reason)` or `Available(offer)`. Reasons are `Skipped`, `Deferred`
   and `Rollout`. Only `Available` carries an actionable `Update`. Display
   signed `version()`, `build()`, `channel()`, `size()` and `required()`;
   `rollout_percent()` describes the published policy. Use `configure` with `.SkipBuild(offer)` or
   `.Later(offer, seconds)` for a single build. Replace the displayed offer
   when a newer one arrives. Discard it on a channel change: Skip and Later
   return `Changed` for an offer from another channel. No automatic download
   or restart.
4. `fetch(app, offer, .Download, now, timeout_ms, progress)` rechecks the
   feed, clears earlier staged downloads under the store lock, streams to
   private storage, and verifies the signed size and SHA-256. A pending
   transaction blocks download and preserves its backup.
   Return false from `progress(received, expected)` to cancel. A timeout is
   per request. The signed helper also runs Blood's synchronous DNS lookup
   in a disposable process. The caller cancels or reaps it on timeout and
   gives the remaining time to TCP and TLS, retaining the original hostname.
   Local signing checks, storage, callbacks and OS process creation can still
   block; run these operations off the UI thread. Keep the app running on
   failure and obtain fresh consent.
5. On a separate deliberate press call
   `install(app, offer, .InstallAndRestart, now, timeout_ms, lifecycle)`.
   Only `QuitNow` authorizes normal UI shutdown. `Busy` requires another
   press. `Changed`, `StaleBuild` or a channel change invalidates the offer.
   Show `TransportError` separately from metadata, identity, archive,
   storage and journal errors. Never retry a failed verification by changing
   TLS policy, accepting a different key or executing an unverified ZIP.

### Gradual release

The first verified poll assigns a uniform random bucket from 0 to 99
under the store lock, including when the app is current or withheld. Keep one private state root per installation. The app's
`0600` bucket file survives preference edits, restarts, builds and channel
changes. No bucket or installation identifier goes into requests. A corrupt
record fails closed. Only a poll can initialize a missing assignment; deleting
it loses cohort continuity. Fetch, install and the offline supervisor require
the acting store's existing assignment and schedule.

An existing owner-readable, owner-only (`0400`) preference file remains
readable and is rewritten as `0600` by the next locked change. Bucket files
must be `0600`; group or other access is rejected.

For an ordinary release, offer the update when `bucket < rollout_percent`.
At 10% buckets 0–9 qualify; at 50% the same ten plus 10–49 qualify.
**To pause, sign `rollout_percent: 0` AND `required: false`.** `required: true`
admits every bucket even at zero. It bypasses only the percentage check.
Skip and Later still apply to that channel/build, including manual checks
and re-signed offers. Automatic opt-out leaves manual checks available.
Neither policy authorizes a download, a restart or installation on quit.

Use `old.same_offer(new)` to retain a staged indication only for the same
authenticated offer, or clear it on every poll. Clear it on errors, withheld
or current results, and store or channel changes. The comparison, staging
directory and journal use SHA-256 of the 32-byte pinned public key, 64-byte
signature and exact JSON concatenated in that order. Equality alone grants
no permission. Fetch and install each recheck local policy and the signed
bytes served at that step. A percentage change, even an increase, or a
`required` change invalidates approval even for the same build and ZIP.
On `Changed`, poll again, get fresh consent and fetch the new offer.
Leave directory cleanup to the updater; a pending backup takes precedence.

A pause takes effect when observed. An identical stale, valid response can
still pass. The build floor does not order same-build policy revisions. There
is no instant recall, cancellation after the final check or network check by
the installer. The supervisor verifies the signed policy again using the
locked local state and the install check's time.

The journal's anti-replay floor also covers policy changes. A same-build
revision never revives a pending transaction. After a rolled-back build, or
an aborted installation that never exchanged bundles, the same build with a
new policy fingerprint is rejected as stale; publish a higher build, then
poll and obtain fresh consent. A fresh poll and consent suffice only when no
journal entry forbids that build and the displayed offer is still eligible.

### Service coordination

`lifecycle(Event) -> ServiceState` handles only product-specific work:

- `CanQuit`: refuse pending work, connected clients, unsaved edits or
  unapproved shutdown with `Busy`. `Quiesce`: obtain explicit pause approval,
  persist the update reservation, expire approvals, drain work and stop
  serving. `StillIdle`: recheck before handoff. Return `Inactive` for an app
  without a daemon. Use `Busy` for any uncertainty.
- `Ready`: check actual UI readiness, local data and bundled binary versions
  without starting the service. `InspectPause`: distinguish `PausedForUpdate`
  from `UserPaused`, `UserStopped` and `Inactive`. `CancelPause` and
  `FinishPause` must atomically consume only this reservation under the
  service's own policy lock. A later Pause or Stop always wins, including
  between inspection and restoration. Keep service data rollback-compatible.

## Feed and packaging migration

This is a breaking transition. Deliver the first matching client and helper
through a separately trusted route such as a verified DMG. Schema-2 clients
cannot bootstrap from schema 3. Resolve outstanding transactions first.
The new client and helper accept only schema 3. Replace raw `check`,
`download`, `directory`, `should_offer` and direct preference writers with
the locked flow above. Replace `Suppressed` with `Withheld(reason)`.

Build `blood build update_helper.main -o target/BloodUpdater`. Include that executable
at `Contents/Helpers/BloodUpdater` in both versions, signed with identifier
`dev.bloods.updater`. App identity checks, including startup and recovery,
require this helper at its canonical path with the same Team ID.
Sign nested code inside out with the product Team ID,
Developer ID Application, hardened runtime and secure timestamp. Set
`CFBundleSupportedPlatforms` to `["MacOSX"]`, `LSMinimumSystemVersion` to
`15.0`, and `CFBundleVersion` to an increasing decimal integer across both
channels. Notarize and staple the complete app before producing the final
single-root `.app` ZIP. Keep the matching recovery DMG.

Supply the complete metadata URL and its independent origin pin in trusted
app configuration. For example, set these fields in `updater.Trust`:

```blood
stable_origin: "https://alpha.example"
stable_feed_url: "https://alpha.example/releases/current"
```

Dev is off by default. To offer it, also set `dev_origin: .Some("https://beta.example")`
and `dev_feed_url: .Some("https://beta.example/previews/head")`. Changing
channels still requires explicit confirmation. Keep pins and URLs out of
preferences, environment overrides and feed data.

Each URL must start with the exact channel origin followed by `/`. Use a
path of at most 4096 bytes with nonempty segments made of ASCII letters,
digits or `-._~`. No `.` or `..` segments, escapes, queries or fragments.
Bloods rejects missing or invalid targets before DNS. Checks and refreshes
before download and installation use the configured URL without a default
or retry at another path. The signed ZIP path is independent of the feed path.

Publish immutable ZIP bytes first. Serve metadata directly at the configured
URL. Each object is at most 16 KiB: 64 raw Ed25519 signature bytes over
the remaining exact compact UTF-8 JSON, then that JSON in this field order,
without BOM or trailing newline. Example test metadata (the payload is
three fixture bytes, unsuitable for installation):

```text
{"schema":3,"app":"org.example.alpha","channel":"stable","build":2,"version":"1.0","origin":"https://alpha.example","artifact":"/updates/stable/app.zip","size":3,"sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad","platform":"macos-arm64","minimum":"15.0","kind":"application-zip","rollout_percent":100,"required":false}
```

Both policy fields are mandatory: integer `rollout_percent` from 0 through
100 and Boolean `required`. Sign each policy change. Missing, extra,
duplicate, reordered or noncanonical fields fail verification. See the
[offline producer vectors](../../tests/updater_consumer/VECTORS.md).

Use the final ZIP's exact length and lowercase SHA-256. Use a single ASCII
filename under `/updates/<channel>/` on the same origin. Serve directly
with HTTP 200, without redirects or content compression. Verify the signed bytes, archive,
embedded identities and pinned key offline before atomically publishing the
feed last. A Sparkle XML signature or enclosure signature cannot be reused.
Rotate a key through a separately trusted release.

## Before switching updaters

- Keep the legacy feed available for existing clients. Enable one updater
  per build. Carry over only explicit opt-ins. Keep previews and fixtures
  offline. Route menu and Settings actions through the same worker.
- Bind service reservations to both builds, block competing launches during
  replacement and reconcile interrupted reservations on startup.
- Rehearse on a disposable Mac with approved signed, notarized builds:
  actual old-process exit, exact-path relaunch, pending approvals, MCP locks,
  independent service, Pause/Stop races, health timeout, crash at each
  journal phase, rollback, damaged backup, insufficient permissions,
  quarantine and clean DMG recovery. Check live TLS trust, hostname,
  cancellation, network loss and update delivery. Obtain security review
  of the unaudited dependencies and explicit authorization before switching.
- To revert distribution, halt the new feed and publish a higher verified
  build with only Sparkle active, or reinstall a verified higher-build DMG.
  Resolve any outstanding transaction first. Preserve the journal and its
  build floor. Never delete locks or downgrade to clear an error.

## Recovery

The one-shot supervisor inherits a private socket and lock, verifies the
parent and both images, locks the old and new CLI and profile when configured,
and observes actual process exit. It exchanges directories atomically on
the same volume. The old bundle remains at the private candidate path.
The journal binds the installation, signed offer and both signed code hashes.
An unhealthy child must exit before verified restoration. Startup reconciles
the actual running image under the lock and cleans up after commit. Unknown
images, inconsistent receipts and ambiguous operations require intervention.
In particular, a running candidate with only `Prepared` or `Replaced` has
no durable health receipt. It stays fenced, as does a candidate left in
`Restoring` after a failed rollback. Preserve
the backup and inspect the signed images before recovering manually.
If neither image launches, keep the service stopped and install a verified
DMG **strictly newer than the interrupted candidate** at the original path.
The recovery build must include this updater and use the original state root,
app identifier and Team ID. Launch the installed copy, not the mounted DMG.
When `startup` returns `NeedsRecovery`, offer **Confirm Reinstalled Update**.
Only after explicit confirmation call `recover(app, true, lifecycle)`.

Recovery holds the exclusive lock, verifies the signed running installation
and rechecks it after `Ready`. It advances the durable floor before cleaning
up or attempting conditional service restoration. `Healthy` completes recovery.
For `ServicePending` reconcile service policy separately. After interruption
or `NoTransaction`, reconcile with `startup` on a fresh normal launch
without `--blood-update-health`.
On rejection or storage error keep work suspended. A corrupt journal requires
manual investigation; never delete it or the backup to force acceptance.
No persistent agent is installed.
