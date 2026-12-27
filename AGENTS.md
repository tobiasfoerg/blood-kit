# Blood kit

Keep [Glass](pkg/glass/README.md) and [Updater](pkg/updater/README.md) independent.
Use Blood 0.0.24 and limit native code to macOS integration.

Run the [workspace checks](README.md#check-the-kit) sequentially. Keep the
workspace lock at the root. Never sign, install or publish without approval.

Use Conventional Commits for commits and squash titles. Follow the
[release handoff](README.md#release-the-kit); a release PR never authorizes a tag.
