# Updater for Blood 0.0.24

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

Replace `REV` with the reviewed full commit behind `updater-vX.Y.Z`.
Until the first independent release, use the shared `v0.1.0` commit.
Keep the client, helper and macOS dependencies at that same Updater revision.
Add this dependency to the app
and to the separate helper executable:

```blood
Dep {
    name: "updater"
    source: .Git { url: "https://github.com/tobiasfoerg/bloods.git", rev: "REV", path: "pkg/updater" }
    allow_ffi: true
    caps: [.Clock, .Fs, .Net, .Random]
}
```

Use these grants in the root `workspace.blood`. For a shared workspace,
include both `"app"` and `"helper"` in `members`. For separate workspaces,
use the grants in each and name only its own member.

```blood
Workspace {
    toolchain: "0.0.24"
    members: ["app"]
    grants: [
        Grant { via: ["updater", "macidentity"], allow_ffi: true }
        Grant { via: ["updater", "macarchive"], allow_ffi: true }
        Grant { via: ["updater", "macprocess"], allow_ffi: true, allow_callbacks: ["blood_macprocess_reaper"] }
        Grant { via: ["updater", "tls"], caps: [.Fs] }
        Grant { via: ["updater", "tls.io"], caps: [.Fs, .Net] }
    ]
}
```

Only the [helper executable](../../apps/update-helper/main.blood) needs this
additional dependency at the same revision:

```blood
Dep {
    name: "updatehelper"
    source: .Git { url: "https://github.com/tobiasfoerg/bloods.git", rev: "REV", path: "pkg/updatehelper" }
    allow_ffi: true
    caps: [.Clock, .Fs, .Net, .Random]
}
```

### App and worker

Run `blood pkg lock` at the workspace root. Read environment values
and build `App` before the fork. Provide `updater.Mac` alongside `std.sys.Host`
and `std.tasks.PoolTasks` at the root. Use `needs { updater.Native }` in
the worker, as in the
[offline consumer](../../tests/updater_consumer/main.blood). Keep `std.sys.Env`
and UI calls out of that worker. Forward progress and decisions over channels.
Serialize startup, Settings changes and updates. Never reenter the updater
from a callback. On lock failure check the directory owner, mode and active
operation before retrying. Leave child reaping to the updater; avoid inheriting
its descriptors in unrelated children. Only the helper provides
`updatehelper.InstalledMac` and calls `updater.run_helper(std.os.args())`.

Use a local `updater.App` per product. `trust` pins `app_id`, a dedicated
32-byte Ed25519 `public_key`, lowercase HTTPS `stable_origin`, optional
`dev_origin`, `maximum` ZIP bytes and an existing owner-only `0700` directory
`root`. Use absolute, canonical, symlink-free paths on the installation
volume. `bundle` is the installed `.app` path, `team` the ten-character
Apple Team ID, `installed` the numeric bundle build. Set `cli` to a basename
under `Contents/MacOS` and `service_lock` to an existing private lock file
when coordinating a separate service. Default expansion is 1 GiB and health
timeout is 60 seconds. Require a writable installation; no privilege escalation.

### Update flow

`configure`, `poll`, `fetch` and `install` acquire the store lock. Use these
entry points together. The lower-level scheduling writers require the caller
to hold the lock. Calling `begin_check` before `poll` would record the attempt
twice or make a scheduled check return `NotDue`.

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
   `Suppressed` or `Available(offer)`. Display signed `version()`, `build()`,
   `channel()` and `size()`. Use `configure` with `.SkipBuild(offer)` or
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

Build `blood build update_helper.main -o target/BloodUpdater`. Include that executable
at `Contents/Helpers/BloodUpdater` in both versions, signed with identifier
`dev.blood-kit.updater`. App identity checks, including startup and recovery,
require this helper at its canonical path with the same Team ID.
Sign nested code inside out with the product Team ID,
Developer ID Application, hardened runtime and secure timestamp. Set
`CFBundleSupportedPlatforms` to `["MacOSX"]`, `LSMinimumSystemVersion` to
`15.0`, and `CFBundleVersion` to an increasing decimal integer across both
channels. Notarize and staple the complete app before producing the final
single-root `.app` ZIP. Keep the matching recovery DMG.

Publish immutable ZIP bytes first. Serve `/updates/stable/latest.bin` and,
only for explicitly enabled Dev, `/updates/dev/latest.bin` on the configured
origins. Each object is at most 16 KiB: 64 raw Ed25519 signature bytes over
the remaining exact compact UTF-8 JSON, then that JSON in this field order,
without BOM or trailing newline. Example test metadata (the payload is
three fixture bytes, unsuitable for installation):

```text
{"schema":2,"app":"org.example.alpha","channel":"stable","build":2,"version":"1.0","origin":"https://alpha.example","artifact":"/updates/stable/app.zip","size":3,"sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad","platform":"macos-arm64","minimum":"15.0","kind":"application-zip"}
```

Use the final ZIP's exact length and lowercase SHA-256. Use a single ASCII
filename under `/updates/<channel>/` on the same origin. Serve directly
without redirects or content compression. Verify the signed bytes, archive,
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
