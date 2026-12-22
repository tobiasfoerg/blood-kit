# rune-macos-glass

Shared macOS surfaces and controls for Rune. Each builder returns a Rune `El`.
The application owns the model, window, layout and actions. There is no global
theme, native bridge to register or bundled artwork.

**Start here:** [Complete consumer guide](docs/consumer.md) ·
[Runnable starter](examples/starter.rs) · [Rune preference lifecycle](docs/preferences.md)

The starter combines a searchable destination list, a Reset action, switches,
a checkbox and an anchored pop-up menu. Use `g.toggle_row("alerts", "Desktop alerts", "", s.alerts, true,
|s: &mut Model, on| s.alerts = on)` for a row with one shared visible and
accessible label. Rune already handles preference changes.

## Try it

```sh
cargo run --locked --example starter
cargo run --locked --example gallery
cargo run --locked --example settings
```

In Palette Studio, save a palette, filter Favorites, then open Settings to
show hex values or change the window tint. In Delivery Settings, turn on
Desktop alerts to enable sound. Changes take effect immediately in this
session. Appearance adjusts the same glass treatment as the gallery. Neither
sample changes system settings, sends messages or persists any data.

Use `GLASS_DEMO_SIZE=compact` or `GLASS_DEMO_SIZE=wide` before either
command to start a resizable native window at a different size.

### System Settings visual test

```sh
cargo run --locked --offline --example system_settings
cargo test --locked --offline --example system_settings
sh tests/render-system-settings.sh
```

The [mock](examples/system_settings.rs) starts in Appearance. Try Dark,
drag Liquid Glass, select a color, then search for “contrast” and open
Accessibility. Menu Bar is also interactive. Other categories are layout
placeholders. All edits live in memory. See the [comparison notes](docs/system-settings-mock.md)
for sources, image sizes and differences.

### SF Symbols

`g.symbol("heart", 16.0, SymbolWeight::Regular, g.ink())` returns a decorative element
or `None`. Keep the accessible name on the button or row. `g.navigation_icon`
accepts a symbol name paired with a fallback Rune template. `g.magnifier`
and `g.checkmark` include their own fallbacks.

On macOS, the local `appkit` crate builds a small Objective-C bridge using
the installed SDK via `xcrun`. It asks `NSImage` for a system symbol on the
main thread and draws a monochrome template into memory. Rune applies the
current tint. The cache key includes symbol name, logical size, weight and
backing pixel dimensions. No symbol font or Apple artwork ships with the
crate. Missing names, other platforms and off-main-thread views fall back.

Run `GLASS_SYMBOL_TRACE=1 cargo test --offline --locked --test symbols` for
the main-thread check. Use the same environment variable on an example to
trace cache misses. Worker-thread tests exercise fallback behavior.

## Git dependency

Replace `<commit>` with the full SHA of the revision you want to test.
For a local checkout, see the [consumer guide](docs/consumer.md).

```toml
[dependencies]
rune-macos-glass = { git = "https://github.com/tobiasfoerg/rune-macos-glass-kit", rev = "<commit>" }
```

Commit the app's Cargo.lock. The library re-exports `rune`. If the app already imports Rune
directly, use the same source and revision to share `El`, `Cx` and `Color`:

```toml
rune = { git = "https://github.com/anomalyco/rune", rev = "be70cf723229dabfcb0d3dbc78a7a8feebeec783" }
```

```rust
use rune_macos_glass::{Glass, Intensity, WindowStyle, rune::{AppSpec, Cx, El, col}};

#[derive(Default)]
struct Preferences { tint: Intensity }

fn view(s: &Preferences, cx: &mut Cx<Preferences>) -> El {
    let g = Glass::system(cx).with_intensity(s.tint);
    let panel = g.appearance("glass", |s: &mut Preferences, tint| s.tint = tint);
    g.preferences("Settings", col().child(panel))
}

fn launch() {
    let spec = AppSpec::new("Settings", (460.0, 320.0), Preferences::default, view);
    WindowStyle::Settings.app(spec).run();
}
```

Pair `WindowStyle::Settings` with `preferences` or `WindowStyle::Workspace`
with `workspace`. The host configures a transparent window, real macOS
traffic lights and drag regions. The layouts supply a Rune title and
toolbar. For custom chrome, set `WindowOptions::default().transparent(true)`
on your own Rune app. See [settings](examples/settings.rs) for pane switching
and [gallery](examples/gallery.rs) for navigation and search.

Use unique stable keys, including across filtered lists. Pass your
current `TextEdit` and a mutable accessor for the same field. Read its `.text` to filter.
The callback's model type must match the host window.

## Materials and accessibility

- Read `Glass::system(cx)` on every pass. Avoid caching `Glass` in your model.
  Control accents (including graphite), keyboard focus and text selection
  come from separate Rune `Cx` colors. Rune observes AppKit color changes.
  The system appearance and accessibility flags refresh when the host updates
  them. The type now contains private system values: migrate any `Glass`
  struct literals to `Glass::system(cx)`.
- Reduce Transparency or Increase Contrast forces solid surfaces. Increase
  Contrast strengthens separators and focus outlines. Reduce Motion removes
  the switch thumb spring. Differentiate Without Color adds switch marks and
  a check on the selected navigation item. Disabled actions skip Tab.
  To require a solid background set `g.opaque = true`.
  When previewing a different appearance, force opaque mode too: the live
  macOS material follows the window appearance.
- Use `window` for a single seamless backing with an inset and legibility tint.
  Use `surface` for a custom root or independent panels. On a
  transparent macOS window Rune replaces the surface fill with a native
  underlay. Glass uses `NSGlassEffectView` where supported; older systems
  can use a visual effect view. An opaque parent hides the underlay.
  The sidebar uses a neutral overlay (0.65 light, 0.66 dark) over one backing.
  Forms and the workspace heading use opaque paper. Native view count stays
  independent of the number of controls.
- Headless rendering uses the fallback fill. Other platforms and reduced
  transparency skip native requests. Use `RUNE_SYSTEM_MATERIAL=off` to
  compare Rune's fallback on macOS. Check live glass against a patterned
  desktop; headless snapshots cannot show desktop refraction.
- Supply meaningful accessible labels. Tab through controls and use Return
  to activate buttons. Use arrows to switch panes and Space to toggle.
  The host decides shortcuts, initial focus and any destructive confirmation.

### System material and local tint

`Intensity::System` leaves the native regular material to AppKit. The library
uses neutral layers for legibility and an opaque reading surface in the
workspace. The pinned Rune implementation does not expose a supported getter
for the user's Clear/Tinted setting or its numeric amount. Its macOS
`NSGlassEffectView` path ignores `MaterialParams` tint/blur overrides. We
don't read undocumented defaults or use private backdrop filters.

`Intensity::Tint(0..=100)` adds a neutral wash over that same backing. Clear
means zero **additional** tint; it cannot undo the user's system tint. The
System button removes the override. The sample strip illustrates the wash on
an accent gradient; the native title bar and sidebar show it over the real
window material. Solid mode disables the slider but still permits reset.
These percentages do not describe AppKit blur, refraction or a system value.

## Verify

See [Contributing](CONTRIBUTING.md) for Vite+ setup, hooks, and release checks.
The [changelog](CHANGELOG.md) tracks source releases.

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
cargo test --locked --doc
sh tests/render.sh
cargo run --locked --example gallery -- --scene light --snap target/light.png
cargo run --locked --example gallery -- --scene dark --snap target/dark.png
cargo run --locked --example gallery -- --scene settings --snap target/settings.png
```

`tests/render.sh` writes light and dark compact/wide scenes and keyboard
replays to `target/renders`. The runtime tests simulate accessibility
preferences without changing system settings. For native checks, run the
examples without scene flags and compare with `RUNE_SYSTEM_MATERIAL=off`.

See [native reference measurements](docs/native-reference.md) and
[UI research](docs/research/ui/README.md) for geometry, appearance sources
and the verification procedure.

### Generated interaction tests

[Tear tests](docs/tear.md) drive real Rune runtimes through keyboard,
pointer, IME, menu, accessibility and simulated preference changes.
Run `cargo test --locked --tests _sequences -- --nocapture` for per-action
counts. The normal all-targets command includes the models and properties.

The [destination tests](tests/destinations.rs) use Tear to generate 100
destination indices. Each case opens a Rune runtime with one matching row,
tabs from search into the list and presses Enter. `original-index-once`
checks that the callback receives the original index exactly once.

```sh
PBT_SEED=42 cargo test --locked --test destinations filtered_destination_keeps_original_index
```

To replay a failure, replace `PBT_SEED=42` with `PBT_REPLAY=<token>` using
the token Tear prints. Keep `.tear-failures/` local.

## License

The kit and its AppKit helper are available under the [MIT License](https://github.com/tobiasfoerg/rune-macos-glass-kit/blob/main/LICENSE).
Copyright © 2026 Tobias Foerg. Both crates have registry
publishing disabled. The Git checkout includes the `appkit` helper needed
on macOS. No Apple artwork or third-party screenshots are distributed.

[Rune](https://github.com/anomalyco/rune/blob/be70cf723229dabfcb0d3dbc78a7a8feebeec783/LICENSE)
and the development dependency [Tear](https://github.com/anomalyco/tear/blob/v0.4.0/LICENSE)
are MIT licensed, copyright 2026 Anomaly. Their licenses apply to those
dependencies. See also [Rune's third-party notices](https://github.com/anomalyco/rune/blob/be70cf723229dabfcb0d3dbc78a7a8feebeec783/THIRD_PARTY_NOTICES.md)
for additional component and font licenses.
