# Updater

Experimental update client for macOS 15+ arm64 with a separate one-shot
helper. Keep Sparkle in production. See the [Updater package
guide](updater/README.md) for the application contract, feed schema and
recovery rules.

| Path | Purpose |
|---|---|
| [`updater/`](updater/README.md) | Client library, public API and tests |
| [`updatehelper/`](updatehelper/) | Native services for the helper executable |
| [`macarchive/`](macarchive/) | Bounded ZIP extraction |
| [`macidentity/`](macidentity/) | macOS code identity verification |
| [`macprocess/`](macprocess/) | Client-side process, lock and code checks |
| [`apps/update-helper/`](apps/update-helper/) | Shipped BloodUpdater executable |
| [`tests/updater_consumer/`](tests/updater_consumer/) | Offline consumer fixture and synthetic vectors |
| [`releases/`](releases/) | Inherited version record and changelog |

All seven workspace members share the root workspace and lockfile. Follow the
[Git paths and grants](updater/README.md#dependencies) when pinning the client,
helper and macOS packages together at one Updater revision.
