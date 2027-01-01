# Bloods

Keep [Glass](pkg/glass/README.md) and [Updater](updater/pkg/updater/README.md) independent.
Use Blood 0.0.30 and limit native code to macOS integration.

Give each writer a dedicated Git worktree and a short-lived branch from
reviewed main. Keep each PR small. Hand off the base SHA, changed paths and
check results before another writer takes over. Leave other worktrees alone.

Run the [workspace checks](README.md#check-bloods) sequentially. Keep the
workspace lock at the root. Coordinate one writer for dependency or grant
changes. Leave component versions and notes to the [release planner](releases/README.md).
Never sign, install or publish without approval.

Use Conventional Commits for commits and squash titles. Follow the
[release handoff](README.md#release-bloods); require a full frozen run on
the merged candidate. A release PR never authorizes a tag.
