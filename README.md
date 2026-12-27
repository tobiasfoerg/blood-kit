# blood-kit

Glass builds macOS settings windows. Updater is an experimental update client
with a separate helper. Both target macOS 15+ on Apple silicon with Blood 0.0.24.

**Migrating from Rust or Rune?** The last Cargo workspace is
[`0693d03e`](https://github.com/tobiasfoerg/blood-kit/tree/0693d03ed1e35017f71233c113b890431e2ff8e3).
Pin Rust consumers to that revision while porting. The Blood packages have a
new API and build system; Cargo consumers cannot update to this tree directly.

## Build a Settings window

[Glass](pkg/glass/README.md#use-in-another-app) supplies the sidebar, search,
forms and controls. Your app owns the data and actions. Start with the
[live window](apps/glass-starter/desktop.blood) to follow appearance and accessibility
changes while the window is open.

Try the [showcase](apps/glass-showcase/main.blood) from the repository root:

```sh
blood pkg fetch
blood run glass_showcase.main
```

For a closer look at the Appearance and Menu Bar panes, run
`blood run settings_mock.main`. The [System Settings mock](apps/settings-mock/README.md)
uses synthetic data and includes a script to render six views offscreen.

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
Replace `REV` with the full 40-character commit you reviewed. Keep all Kit
packages at that revision. Run `blood pkg lock` from the consumer root and
review `package.lock` before `blood pkg fetch`. Each package includes the MIT
license. The [external consumer check](tests/git-consumers.sh) shows the
complete dependency and callback grants for each executable.

## Check the kit

Use macOS 15+ with Xcode Command Line Tools. The workspace pins Blood
0.0.24. Run these checks sequentially from the repository root:

```sh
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
synthetic app in a disposable directory. The last check fetches the committed
`HEAD` as a Git dependency in three independent workspaces. It runs the
Glass smoke and offline client, builds the helper without launching it and
checks symbol separation. Use `sh tests/git-consumers.sh public` to verify
the same commit from GitHub after publication.

## Release the kit

Glass and Updater share one version. Use [Conventional Commits](https://www.conventionalcommits.org/)
for commits and squash titles: `fix:` for patches, `feat:` for features,
and `!` plus a `BREAKING CHANGE:` footer for incompatible changes. Review
the final squash message, including any `Release-As:` override.

Release PRs are disabled by default. A skipped proposal does not verify the build.
When enabled, on pushes to `main`, [Release Please](.github/workflows/release-please.yml)
proposes changes to `version.txt`, `.release-please-manifest.json` and
[CHANGELOG.md](CHANGELOG.md). The initial `0.0.0` means unpublished. The
first proposal is `0.1.0`, counting changes after `0693d03`, the last Rune
commit. Its earlier release notes were a proposal only.

1. **Enable only with approval.** Allow the pinned action and GitHub Actions PR
   creation, then set the repository Actions variable `BLOOD_KIT_RELEASE_PRS` to `true`.
   Require human review and the macOS `kit` check on `main`. The built-in
   `GITHUB_TOKEN` needs contents and pull-request write access. The release
   job checks out no code and runs no PR scripts. No extra secret is needed.
2. **Review the PR.** Inspect the diff, version and notes. For a bot-created
   or updated PR, a writer may need to select **Approve workflows to run**.
   Verify the latest revision passed `kit` before merging. If CI is missing,
   stop. Merging records the version only.
3. **Publish separately, with explicit approval.** Verify the merged commit
   passed checks and both version files agree. Tag that exact commit `vX.Y.Z`
   and publish the reviewed notes manually on GitHub. Verify the tag target,
   then replace `autorelease: pending` on the merged PR with `autorelease: tagged`.
   Leave it pending until then: it blocks further proposals. The next push
   to `main` picks up changes since that tag.
