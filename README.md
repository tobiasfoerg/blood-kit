# Bloods

Glass builds macOS settings windows. Updater is an experimental update client
with a separate helper. Both target macOS 15+ on Apple silicon with Blood 0.0.24.

## Build a Settings window

From the repository root, open the [Glass starter](apps/glass-starter/desktop.blood):

```sh
blood pkg fetch
blood run glass_starter.main
```

Select **Appearance** to try the controls. Changes stay in the preview.
Use [Glass in your app](pkg/glass/README.md#use-in-another-app) for live macOS
colors, accessibility settings, navigation and forms. Your app owns the data.

For more controls run `blood run glass_showcase.main`. For the Appearance and
Menu Bar panes run `blood run settings_mock.main`. The [mock](apps/settings-mock/README.md)
uses synthetic data and can render six views offscreen.

## Add updates

[Updater](pkg/updater/README.md#application-contract) checks for releases,
downloads a selected build and coordinates restart and recovery. Start with the
[offline consumer](tests/updater_consumer/main.blood). It checks that automatic
updates are off and an unverified app cannot proceed.

**Experimental.** Keep Sparkle in production. Blood TLS and cryptography are
unaudited, and a signed, notarized upgrade and rollback still need verification.

## Pin packages in another app

Use the [Glass manifest](pkg/glass/README.md#use-in-another-app) or the
[Updater client and helper manifests](pkg/updater/README.md#application-contract).
Replace each `REV` with the reviewed 40-character commit for that component.
Glass and Updater can advance separately. Keep the Updater client, helper
and all its macOS packages together at one Updater revision. Use the
[component release records](releases/README.md) to choose pins. Run
`blood pkg lock` from the consumer root and
review `package.lock` before `blood pkg fetch`. Each package includes the MIT
license. The [external consumer check](tests/git-consumers.sh) builds the
Glass package manifest and Updater workspace grants from those guides.

**Migrating from Rust or Rune?** Pin Cargo consumers to the
[last Cargo workspace](https://github.com/tobiasfoerg/bloods/tree/0693d03ed1e35017f71233c113b890431e2ff8e3)
while porting. The Blood packages have a new API and build system.

## Check Bloods

Use macOS 15+ with Xcode Command Line Tools. The workspace pins Blood
0.0.24. Run these checks sequentially from the repository root:

```sh
python3 -B releases/test_bloods.py
python3 -B releases/bloods.py preview
blood --version
blood pkg fetch
blood check
blood lint
blood test
blood test pkg/ --engine native --release
blood test apps/ tests/ --engine native --release
mkdir -p target
blood build update_helper.main -o target/BloodUpdater
blood build settings_mock.main -o target/SettingsMock
blood run glass_starter.main -- --smoke
blood run glass_showcase.main -- --smoke
state="$(mktemp -d)"
blood run consumer.main -- "$(cd "$state" && pwd -P)"
sh tests/git-consumers.sh
```

The [offline client](tests/updater_consumer/main.blood) uses an unsigned,
synthetic app in a disposable directory. The last check pairs examples and
Git dependencies from committed `HEAD` with the current guides' manifests
in three independent workspaces. It runs the
Glass smoke and offline client, builds the helper without launching it and
checks symbol separation. Use `sh tests/git-consumers.sh public` to verify
the same commit from GitHub after publication.

## Release Bloods

[Glass UI](releases/glass/CHANGELOG.md) and [Updater](releases/updater/CHANGELOG.md)
inherit [v0.1.0](CHANGELOG.md) and now advance independently. Follow the
[component handoff](releases/README.md) for the registry, offline preview,
opt-in PR automation and checks. Use Conventional Commits and review the
final squash message. Each proposal changes one component. Require review
and green `bloods` checks on the latest PR and merged commit. A merge records
the version only. Every source-only tag and release needs separate approval.
