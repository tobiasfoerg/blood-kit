# Component releases

The registry lists current package paths. The planner also recognizes earlier
paths when reading Git history, including both sides of a rename. A family
move must keep every member with its original component and move inherited
version and changelog files together without changing their bytes. Moving
those files does not record a release. The release workflow stages only
the manifests listed for the component in the registry.

Glass owns the library at `pkg/glass/glass`, the three examples in
`pkg/glass/examples/` and the subscription fixture in `pkg/glass/tests/`.
Its inherited records live in `pkg/glass/releases/`.

Updater owns five packages in `pkg/updater/`, the helper in `pkg/updater/apps/`
and the consumer in `pkg/updater/tests/`. Their former paths count for historical
diffs only. Stage all seven manifests together with `pkg/updater/releases/`.

`router-vX.Y.Z` covers `pkg/web/router` and starts without an inherited version.
Changes to `web_sys` require router review and a fresh paired Git test.
Only direct router changes advance its version. Pin both packages at the
reviewed router commit and retain both licenses and the Web API notices.

`web_sys-vX.Y.Z` covers the entire `pkg/web/web_sys` source tree, including
host files, examples, benchmarks, IDL, licenses and notices. It starts
without an inherited version. The first feature proposes 0.1.0; the planner
writes the manifest version, changelog and version record together. Verify
`bash ci/portable.sh` on the candidate before requesting publication.

`workers-vX.Y.Z` covers the entire `workers/` tree: the SDK in
`workers/pkg/worker`, the builder CLI in `workers/pkg/worker_build`, the
benchmark pilot in `workers/bench/pilot`, all workspace examples under
`workers/examples/`, plus fixtures, tests, benchmarks, package tooling and
documentation. The pilot runs in a disposable workspace and has no release
version. Workers starts without an inherited version. The first feature
proposes 0.1.0 for the two SDK packages and 18 examples. The planner writes
their versions, changelog and version record together. Workers depends on `web_sys` and
`router`: changes to either request Workers review, while only direct Workers
changes advance its version. Keep all owned Workers manifests together at the
proposed version.

[components.json](components.json) assigns each workspace member to one
release. `glass-vX.Y.Z` covers Glass UI. `updater-vX.Y.Z` covers Updater,
`updatehelper`, BloodUpdater and the macOS support packages. The original
`v0.1.0` is their shared starting point. Its root `version.txt`, changelog
and Release Please manifest are historical. Do not recreate the old tag
or add component tags for that release. The planner verifies that `v0.1.0`
resolves to `a2f8071a95277f6ac1980466dde940b630911c05`.

Land the historical changelog link rename before introducing the registry.
The first registry change freezes that file and the two other root records.
Use nonreleasing `chore:` or `docs:` changes for cleanup and release tooling.
Keep the breaking helper identity, schema 3 and feed URL changes in an
Updater-only `feat(updater)!:` change. A breaking squash that also touches
Glass would request both releases.

Land the CI change separately after these three main updates. Keep
`BLOOD_KIT_RELEASE_PRS`, `BLOODS_RELEASE_PRS` and `BLOODS_COMPONENT_RELEASE_PRS`
disabled throughout. Reserve one writer for each proposal. Only the planner
generates the component version, notes and member version fields. The
dependency change owner regenerates the root lock and reviews hashes and
grants. Leave the historical root records frozen.

## What to pin

Resolve the approved tag to its full commit and pin that SHA for every
package in the component. Review package paths, revisions, hashes and grants
in the consumer lock. Blood 0.0.26 reports `0.1.0` for the original manifests
without an explicit version. Each proposal writes the new version into all
owned `package.blood` files, `releases/<id>/version.txt` (for Glass,
`pkg/glass/releases/version.txt`; for Updater,
`pkg/updater/releases/version.txt`) and the component
changelog. A matching `blood pkg info` version alone cannot identify the
reviewed source. Keep one root workspace lock; a component version change
alone does not change the workspace's external dependencies.

## Preview and review

Use Bash 3.2+, Git, jq 1.7+ and standard shell utilities from the checkout
root. The planner needs full history and tags and runs before any Blood build.
For a local preview with a fresh staging directory:

```sh
bash releases/test_bloods.sh
bash releases/bloods.sh preview
mkdir -p target
bash releases/bloods.sh stage target/proposals
```

`stage` and `check BASE_SHA` require a clean checkout. Use the full base
commit for `check`. `stage` requires a new output directory whose parent exists. Each child
contains one proposed file set. Both commands use first-parent history to
`HEAD` since each component's last tag. Review squash titles and footers:
`fix:` and `perf:` bump patch, `feat:` bumps minor, `!` or a `BREAKING CHANGE:`
footer bumps major (minor before 1.0). The first release of a new component
is 0.1.0. Other commits do not request releases. Paths determine ownership;
scopes and `Release-As` text cannot redirect or override a proposal.

A mixed change can produce several independent PRs. Shared files such as
`workspace.blood`, `package.lock`, root tooling, CI and workflows (`ci/`,
`.github/`) and the release registry require all checks and review.
The Web family README, generator, WPT suite and Rust benchmark under
`pkg/web/` request `web_sys` review without advancing its version.
Changes under `workers/pkg/` or `workers/examples/` must match a registered
workspace member; the rest of `workers/` belongs to the Workers component.
Workers-owned tests, fixtures and benchmarks are direct Workers changes, while
shared CI that invokes them requires review by every component. A component
change also requests review by its transitive
dependents. Neither case automatically increments an unaffected version.
If a shared change needs shipping in a component, include a qualifying change
to that member. Review the shared changes reported by the planner. The
macOS `bloods` job runs the [full app pass](../README.md#what-ci-runs) for
shared inputs and proposals. Its Git consumer step tests committed `HEAD`
only. Test unpublished inputs separately in private copies and verify the
actual pinned revisions again after publication.

## Approval gates

1. The [proposal workflow](../.github/workflows/release-pr.yml) uses the
   same planner as the preview. It replaces the former single-root Release
   Please configuration so one unit can own several sibling directories.
   Keep `BLOODS_COMPONENT_RELEASE_PRS` disabled until approved. This is a
   separate opt-in from the retired root workflow. Check its existing
   value **before merging**: `true` enables proposals on main pushes and
   manual dispatch on main. Allow PR creation only with approval. The job
   uses the built-in token for branch and PR writes, never runs PR code
   and has no publishing step.
2. Require up-to-date `bloods` checks and human review. CI compares the whole
   proposal with the planner's output against its base. Review all package
   versions, notes and compatibility. Use `chore(release): <id>-vX.Y.Z`
   for the squash. If checks are missing, stop; a writer may have to approve
   workflow runs. The bot leaves an open review alone. Close a stale PR and
   dispatch again on main to regenerate it. Merging records the version.
3. Before publication, require green `bloods` and the
   [full frozen run](#verify-the-merged-candidate) on the exact merged SHA,
   matching versions and the approved changelog section. Obtain **separate
   explicit approval** for that component, version and SHA. Tag that commit
   `<id>-vX.Y.Z` and publish its reviewed notes manually, source only.
   No binaries, signatures or automatic installation. Verify the tag target,
   release and fresh public consumer pins. A missing component tag holds
   further proposals for that component. A mismatched tag stops planning.

## Verify the merged candidate

Use a fresh, unprivileged full clone of `https://github.com/tobiasfoerg/bloods.git`
with current `origin/main` and all tags. Use an arm64 Mac and the same Blood
0.0.30 archive and SHA-256 as [CI](../.github/workflows/checks.yml). Keep
the temp directory and any logs outside the clone. Obtain `sha` from the
reviewed, merged version change and confirm it against the green main run.
Set `component` to the approved component ID and `version` to `X.Y.Z`.

```sh
git switch --detach "$sha"
bash ci/checks.sh release "$component" "$version" "$sha"
```

The verifier requires a full 40-character SHA on the first-parent history of
`origin/main` and an exact proposal against its first parent. It checks for
source drift before and after the dependency fetch and at completion. It
uses a fresh Blood cache, freezes the root lock and runs the complete main
suite, including the additional seeds. Only the disposable Git consumers
generate new locks for their imports of the candidate. Keep the successful
log with the component, version and SHA. Stop on any failure, missing check
or revision change. This command has no tag or publication step.

## Add a component

Add one entry to `components.json`, for example
`"example": {"paths": ["pkg/example"], "depends": []}`. List every owned
workspace directory once, including helpers and fixtures. List other
component IDs in `depends` for shared code; keep the graph acyclic. Use
the existing `Package {` then `    name: "..."` manifest format. Omit
`inherits` and initial release files. The first qualifying change generates
them. Run the tests and preview; add package-specific tests to the workspace.
Unowned members, overlapping ownership and unknown dependencies fail checks.
Moving or retiring an existing member requires a reviewed history migration.
Update the membership counts and any package-name exceptions in
`ci/members.sh`, the native suite counts in `ci/checks.sh` and their tests
when the inventory changes. Move all members of a component together.
