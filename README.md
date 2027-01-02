# Bloods

[Glass](pkg/glass/README.md) builds macOS settings windows. Updater is an experimental update client
with a separate helper. Both target macOS 15+ on Apple silicon with Blood 0.0.30.

[web_sys](pkg/web/web_sys/README.md) provides portable Web API values and experimental
Wasm bindings. See the [API matrix and roadmap](pkg/web/web_sys/SUPPORT.md) and
[third-party notices](pkg/web/web_sys/THIRD_PARTY_NOTICES.md).

For browser performance measurements, compare [Blood Wasm with direct
JavaScript](pkg/web/web_sys/bench/README.md) or add [Rust `web-sys` as a third
implementation](pkg/web/bench/browser-rust/README.md). Both benchmarks are optional.

On Linux or macOS with Blood 0.0.30, Node 24, pnpm 12.5.1, a Wasm linker and
Chrome, run `pnpm install --frozen-lockfile --ignore-scripts` and then
`bash ci/portable.sh` from a clean checkout. It tests portable packages in
an isolated workspace in both native modes, checks binding drift, compares
Node behavior, exercises Wasm in a headless browser and a dedicated Worker,
and fetches committed Git dependencies. Set `CHROME_BIN` to the browser
executable if it is outside the usual locations.
The full workspace below requires macOS.

[router](pkg/web/router/README.md) dispatches requests in memory using only
`web_sys`. Pin both Git subdirectories to the same commit. The
[greeting example](pkg/web/router/examples/greeting_tests.blood.in) runs without
a Worker, server or additional capabilities.

## Build a Cloudflare Worker

The [Workers SDK](workers/README.md) shares `pkg/web/web_sys` and `pkg/web/router`
with the rest of the workspace. Its packages live in `workers/pkg/` and its
examples in `workers/examples/`. See the [migration guide](workers/MIGRATION.md)
for the original repository, issue history and package paths.

Use the root pnpm lock and the same Blood 0.0.30 toolchain as the other
packages. With Node 24 and a Wasm linker available, run from the root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm workers:build
pnpm --dir workers run dev
```

The last command starts the basic example on local Wrangler. Use `pnpm bench:check`
with the [Workers benchmark prerequisites](workers/bench/README.md). Browser benchmarks use
the separate commands above.

For an [external app](workers/EXTERNAL.md), pin `workers/pkg/worker` to a reviewed Bloods commit.
Its `router` and `web_sys` dependencies resolve from that commit. Run the
builder from a matching source checkout as described in the SDK guide.
`worker_build` is a workspace CLI; adding it to the app's dependencies would
require host services that Blood reserves for the project.

## Maintain WebIDL bindings

Git consumers use checked-in bindings. Only maintainers need the WebRef
corpus and WebIDL parser pinned in the root development dependencies.
After installing the frozen lockfile, run these offline from the root:

```sh
node pkg/web/tools/webidl/generate.mjs --diff
node pkg/web/tools/webidl/generate.mjs --check
node pkg/web/tools/webidl/fixtures.mjs
```

See the [generator guide](pkg/web/tools/webidl/README.md), [coverage matrix](pkg/web/tools/webidl/coverage.md),
[source hashes](pkg/web/tools/webidl/provenance.json), [binding signatures](pkg/web/web_sys/idl/README.md)
and [roadmap](pkg/web/web_sys/SUPPORT.md). Use `node pkg/web/tools/webidl/generate.mjs --model`
to inspect the full normalized model on standard output.

For an upstream update, start on a clean branch. Pass the reviewed **exact**
WebRef and parser versions, in that order. For example, to replay the initial pins:

```sh
node pkg/web/tools/webidl/update.mjs 3.88.3 24.5.0
```

This command can contact the package registry. It leaves the pins and lockfile
in the checkout and reports drift without rewriting bindings. Review the
integrity hashes, specification provenance, notices and proposed changes.
Keep the existing 14 imports and four grants stable. Review any new host
access separately. Run `node pkg/web/tools/webidl/generate.mjs` to write the outputs,
inspect `git diff`, then run `bash ci/portable.sh` and `pnpm run check:tooling`.
Commit the reviewed inputs, lockfile, generated code and documentation together.

## Build a Settings window

From the repository root, open the [Glass starter](pkg/glass/examples/glass-starter/desktop.blood):

```sh
blood pkg fetch
blood run glass_starter.main
```

Select **Appearance** to try the controls. Changes stay in the preview.
Use [Glass in your app](pkg/glass/glass/README.md#use-in-another-app) for live macOS
colors, accessibility settings, navigation and forms. Your app owns the data.

For more controls run `blood run glass_showcase.main`. For the Appearance and
Menu Bar panes run `blood run settings_mock.main`. The [mock](pkg/glass/examples/settings-mock/README.md)
uses synthetic data and can render six views offscreen.

## Add updates

[Updater](pkg/updater/updater/README.md#application-contract) checks for releases,
downloads a selected build and coordinates restart and recovery. Start with the
[offline consumer](pkg/updater/tests/updater_consumer/main.blood). It checks that automatic
updates are off and an unverified app cannot proceed. All seven Updater members
live in [pkg/updater/](pkg/updater/README.md) and share the root workspace and lock. Update the five
[Git paths](pkg/updater/updater/README.md#dependencies) when changing pins.

**Experimental.** Keep Sparkle in production. Blood TLS and cryptography are
unaudited, and a signed, notarized upgrade and rollback still need verification.

## Pin packages in another app

Use the [Glass manifest](pkg/glass/glass/README.md#use-in-another-app) or the
[Updater client and helper manifests](pkg/updater/updater/README.md#application-contract).
Replace each `REV` with the reviewed 40-character commit for that component.
Glass and Updater can advance separately. Keep the Updater client, helper
and all its macOS packages together at one Updater revision. Use the
[component release records](releases/README.md) to choose pins. Run
`blood pkg lock` from the consumer root and
review `package.lock` before `blood pkg fetch`. Each package includes the MIT
license. The [external consumer check](ci/git-consumers.sh) builds the
Glass package manifest and Updater workspace grants from those guides.

**Migrating from Rust or Rune?** Pin Cargo consumers to the
[last Cargo workspace](https://github.com/tobiasfoerg/bloods/tree/0693d03ed1e35017f71233c113b890431e2ff8e3)
while porting. The Blood packages have a new API and build system.

## Check Bloods

Use macOS 15+ with Xcode Command Line Tools, Bash, Git and jq. The workspace pins Blood
0.0.30. Run these checks sequentially from the repository root:

```sh
bash ci/test_checks.sh
bash releases/test_bloods.sh
bash releases/bloods.sh preview
blood --version
blood pkg fetch
blood --frozen pkg lock
bash ci/members.sh
bash ci/test_members.sh
blood check
blood lint
blood test
blood test pkg/glass/glass/ pkg/web/web_sys/ pkg/web/router/ pkg/updater/{updater,updatehelper,macarchive,macidentity,macprocess}/ workers/pkg/ --engine native --release
blood test pkg/glass/examples/ pkg/glass/tests/ pkg/updater/apps/ pkg/updater/tests/ workers/examples/ --engine native --release
mkdir -p target
blood build update_helper.main -o target/BloodUpdater
blood build settings_mock.main -o target/SettingsMock
blood run glass_starter.main -- --smoke
blood run glass_showcase.main -- --smoke
state="$(mktemp -d)"
blood run consumer.main -- "$(cd "$state" && pwd -P)"
sh ci/git-consumers.sh
```

The [offline client](pkg/updater/tests/updater_consumer/main.blood) uses an unsigned,
synthetic app in a disposable directory. The last check takes examples,
Git dependencies and guide manifests from committed `HEAD` and builds
three independent workspaces. It runs the
Glass smoke and offline client, builds the helper without launching it and
checks symbol separation. Use `sh ci/git-consumers.sh public` to verify
the same commit from GitHub after publication.

### What CI runs

[Workers correctness](.github/workflows/workers-correctness.yml) runs for
Workers, Web, router and shared tooling changes. `bash ci/workers.sh` verifies
the committed external consumer and stages the portable members for native
tests, generated bindings, all example builds and local runtime checks. It
needs the root's frozen JS dependencies, `timeout`, a Wasm linker and
`POSTGRES_BIN` pointing to PostgreSQL's `bin` directory. Run it as a
non-root user. The separate `bash ci/workers-bench.sh` job checks response
correctness on a clean checkout, with no speed threshold. See the
[benchmark guide](workers/bench/README.md) for the trusted comparison,
reporting permissions and `queue: max` validation with older actionlint.

The required [Bloods checks / bloods](.github/workflows/checks.yml) job
checks the exact event SHA. Only new PR events for the same workflow and PR
share a cancellation group. Reruns, pushes to main and nightly checks each
have a separate group, including while pending. The job has read access
only. Keep signing keys, service credentials and publication out of it.

- **Every PR** runs the planner and proposal checks, verifies Blood in the
  root and every member, fetches locked packages and runs frozen workspace
  checks, including all tests, native release packages, AppKit fixtures,
  builds, smokes and the three independent Git consumers.
- **Glass examples and guide:** Settings Mock depends directly on Glass
  and UI. When a PR only modifies starter or showcase sources or the Glass
  guide on the [allowlist](ci/checks.sh), CI skips the second, optimized
  run of the Settings Mock tests. They still run in the workspace, and
  the mock still builds. In a local Blood 0.0.24
  comparison, the optimized apps and fixtures pass took 18.45 s for all 36
  tests and 7.40 s for the 19 remaining tests. All 17 differences were
  `settings_mock` cases. Additions, deletions, renames, mixed changes, other
  paths or uncertain selection get the full app pass. Missing required
  history fails verification.
- **Main, nightly (03:23 UTC) and release candidates** run both complete
  native suites and an extra `blood --frozen test pkg/glass/glass/ --seeds 0:100
  --engine native --release` pass. Nightly runs the planner preview and
  history checks; there is no push or PR diff to validate.

Use the job summary for the SHA, test selection, elapsed seconds and first
failed suite. Open its log group for diagnostics and slow tests. Check
workflow edits locally with `actionlint .github/workflows/*.yml`. Compare
test inventories, timings and failures on the same revision before narrowing
coverage. Keep failures blocking. Any future quarantine needs a reproducer,
owner, expiry and recurring report. Never quarantine grants, update safety,
integrity or release failures. There are no current quarantines.

## Release Bloods

[Glass UI](pkg/glass/releases/CHANGELOG.md) and [Updater](pkg/updater/releases/CHANGELOG.md)
inherit [v0.1.0](CHANGELOG.md) and now advance independently. Follow the
[component handoff](releases/README.md) for the registry, offline preview,
opt-in PR automation and checks. Use Conventional Commits and review the
final squash message. Each proposal changes one component. Require review
and green `bloods` checks on the latest PR and merged commit. Run the
[frozen candidate checks](releases/README.md#verify-the-merged-candidate)
before requesting separate approval for a source-only tag and release.
