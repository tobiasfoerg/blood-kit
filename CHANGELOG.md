# Changelog

## 0.1.0 (2026-12-27)

First Blood release for macOS 15+ on Apple silicon. Glass and Updater share
one version. Use Blood 0.0.24 and pin all Kit packages to the same full
commit SHA from the `v0.1.0` tag.

### Migration

- **Breaking:** The Blood workspace replaces the Cargo and Rune packages.
  Rust consumers can stay on the [last Cargo workspace](https://github.com/tobiasfoerg/blood-kit/tree/0693d03ed1e35017f71233c113b890431e2ff8e3) while porting.
- **Search Clear ID:** The button moved from `clear` under the search row to
  `accessories/clear/action`. Use `glass.search_clear_id(search_row)` instead
  of constructing its scoped ID directly.

### Glass

- Build a settings window with `glass.settings_window`, the starter and the
  showcase. Glass follows macOS appearance, accessibility settings, sidebar
  size and effective scroller style through read-only AppKit APIs.
- Search uses one focus border around the capsule. The accessible Clear
  Search button has a 24 pt target and a circular keyboard focus indicator
  aligned with the trailing edge in both field sizes.
- Opt into per-window vertical scrollbars with wheel, hover, track and drag
  input. The Settings mock includes compact layouts and local icon previews.
- **Renderer limitation:** Blood 0.0.24 uses fixed blue fills for editable
  text selection and the active IME clause. Static highlights can follow
  the macOS text highlight color.

### Updater

- **Experimental. Keep Sparkle in production.** Blood TLS and cryptography
  are unaudited. Signed, notarized upgrades and rollback still need verification.
- The client uses a separate helper for installation and recovery. Automatic
  checks default to off. The offline consumer exercises the unsigned-app
  refusal path, and transport tests cover interrupted downloads.

## [Legacy Rune proposal: v0.1.0](https://github.com/tobiasfoerg/blood-kit/tree/0693d03ed1e35017f71233c113b890431e2ff8e3) (unpublished)

These notes predate the Blood workspace. No tag or release was created.

### Other Changes

- Add macOS settings and workspace controls for Rune ([5930d66](https://github.com/tobiasfoerg/blood-kit/commit/5930d66bcf920eac70068dd27b7317abfb58fc61))
- License the kit and AppKit helper under MIT ([19a594f](https://github.com/tobiasfoerg/blood-kit/commit/19a594f7468cd1c262453cc9cbf7d51bdcacc61d))
- Exercise Rune interactions with six seeded Tear models ([8a2a70d](https://github.com/tobiasfoerg/blood-kit/commit/8a2a70d77cd22d66cf9cfeda02c2234d26374f44))

### CI

- **kit:** add Vite\+ hooks, commitlint, OpenCode review and draft source releases ([e4d212a](https://github.com/tobiasfoerg/blood-kit/commit/e4d212ac9dc63f06d22007e16bf7ccefbfa879f2))

### Documentation

- **agents:** link the usage guide and preference lifecycle ([4dd2034](https://github.com/tobiasfoerg/blood-kit/commit/4dd2034e69f30cdd28a9acd518c55e94217b8ed9))
