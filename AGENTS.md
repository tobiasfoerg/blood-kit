# Using the kit

Start with the [usage guide](docs/consumer.md). Use the kit’s re-exported
`rune` types so the app and library share the same Rune revision.

Read [how preferences update](docs/preferences.md) before wiring appearance
or accessibility settings. Call `Glass::system(cx)` on each view pass.
Rune delivers changes and redraws windows; no extra observers are needed.

## Contributing

Keep the Rust library and AppKit helper usable from a Git dependency. Both
crates stay unpublished on registries. Keep generated screenshots, local
paths, credentials and Tear failure files out of commits.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before changing tooling. Use the
pinned pnpm and Vite+ commands there. Preserve partial staging, leave other
hooks intact and keep the lockfile in sync. Use Conventional Commits for
commits and squash titles; describe migrations in a breaking footer.

Check formatting, lint, test and build before pushing. Keep PR data separate
from executable workflow code. Never publish or tag without explicit approval.
