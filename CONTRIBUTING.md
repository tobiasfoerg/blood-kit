# Contributing

GitHub permits **collaborators** to open PRs here. A previous contribution
alone does not grant access. Ask the maintainer for access before preparing
a PR. The repository uses squash merges with the PR title and body.

## Set up a clone

Use macOS with Xcode command line tools, Rust with rustfmt and Clippy,
Node 26.15.0 and pnpm 12.5.1. From the repository root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm exec vp hooks status
git config --show-origin --get core.hooksPath
```

An unset path is normal. Check `.git/hooks` and any configured directory
for existing hooks. If another dispatcher or active hooks exist, coordinate
with their owner before switching. Otherwise enable the local dispatcher:

```sh
pnpm exec vp run hooks
pnpm exec vp hooks status
```

The local Vite+ dispatcher runs `.vite-hooks/pre-commit` with partial edits
hidden and `.vite-hooks/commit-msg` with the official commitlint CLI. The
formatter handles JS, TypeScript, JSON, YAML and Markdown; rustfmt handles
Rust. The lockfile, generated changelog, native manifests, existing JSON
fixtures and three reference documents are excluded in `vite.config.ts`.
Run whole-tree formatting only when ready to change working files.

```sh
pnpm exec vp run format
pnpm exec vp run format:check
pnpm exec vp run lint
pnpm exec vp run test
pnpm exec vp run build
```

`test` includes [Tear](docs/tear.md), doctests and isolated release rehearsals.
`test:tools` runs just the tooling tests. The macOS CI job runs the same
check, lint, test and build scripts.

## Commit and PR messages

Use `type(scope): description` with an optional lowercase scope and a header
of at most 100 characters. Types: `build`, `chore`, `ci`, `docs`, `feat`,
`fix`, `perf`, `refactor`, `revert`, `style`, `test`. For example:

```text
feat(picker)!: rename the selection callback

BREAKING CHANGE: replace on_pick with on_selection.
```

Use `!`, a `BREAKING CHANGE:` or `BREAKING-CHANGE:` footer, or both. Put
the footer in the PR body. Check the final squash message, including any
GitHub PR number suffix. The PR job reads the message as data using the
base revision's commitlint configuration. Checks are advisory.

OpenCode reviews non-draft owner and collaborator PRs to main on open,
reopen, new commits and ready-for-review. Read the Actions job summary.
Only the public diff (up to 100 KB) is sent to Muse Ember 1.1 Free via
OpenCode. The [provider terms](https://opencode.ai/docs/console/models/)
list 30-day retention. The job has no checkout, credentials, tools or paid
fallback. If quota, region or diff limits prevent review, review manually.

## Prepare a draft

Use a full clone of the canonical repository with current tags and a clean
tree. Commit any changes to both crate versions and Cargo.lock first.
Example for the initial version, before any tag exists:

```sh
git fetch origin --tags
pnpm exec vp run notes v0.1.0
pnpm exec vp run notes v0.1.0 --write
pnpm exec vp run release:check v0.1.0
```

Review `CHANGELOG.md` and commit it as `chore(release): prepare v0.1.0`.
Use that exact title for a preparation PR too. Run the check again on main.
The generator omits this preparation message, includes the initial three
pre-convention commits under Other Changes, and compares subsequent versions
against the highest reachable stable `vX.Y.Z` tag. The comparison link
becomes live when the new tag exists. The release check lints history after
the initial three commits and verifies both manifests and generated notes.

Only with approval, the owner can run **Actions → Draft source release**
on main with the matching version. The workflow rechecks the SHA and
rejects existing tags or releases. It creates an unpublished GitHub draft
for the library sources. Review the draft separately before any publication.
There is no installer build, registry upload or automatic publication.
