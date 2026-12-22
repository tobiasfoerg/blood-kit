# Using rune-macos-glass

Start with one dependency. Adjust the relative path to the checkout:

```toml
[dependencies]
rune-macos-glass = { path = "../rune-macos-glass-kit" }
```

Use the re-exported `rune` types throughout. An existing direct Rune dependency
must match [this manifest](../Cargo.toml) in both source and revision. The
macOS symbol bridge builds with the installed Apple developer tools. No setup
function, app delegate, theme store or preference subscription is required.

## A complete `src/main.rs`

```no_run
use rune_macos_glass::{ButtonStyle, Destination, Glass, PageScroll, WindowStyle,
    rune::{AppSpec, Cx, El, TextEdit}};

#[derive(Default)]
struct Model {
    query: TextEdit, page: usize, scroll: PageScroll,
    alerts: bool, sound: bool, digest: bool, day: usize,
}

fn view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    let pages = [Destination::new("alerts-page", "Alerts").symbol("bell"),
                 Destination::new("email-page", "Email").symbol("envelope")];
    let nav = g.destinations("query", "Pages", &pages, s.page, &s.query,
        |s: &mut Model| &mut s.query, |s: &mut Model, i| s.page = i);
    let reset = g.button("reset", "Reset", ButtonStyle::Plain,
        s.alerts || s.sound || s.digest || s.day != 0, |s: &mut Model| {
            s.alerts = false; s.sound = false; s.digest = false; s.day = 0;
        });
    let (title, body) = if s.page == 1 {
        ("Email", g.section("Digest", [
            g.checkbox_row("digest", "Weekly summary", "", s.digest, true,
                |s: &mut Model, on| s.digest = on),
            g.choice_row("day", "Delivery day", "", &["Monday", "Wednesday", "Friday"],
                s.day, s.digest, |s: &mut Model, day| s.day = day),
        ]))
    } else {
        ("Alerts", g.section("Messages", [
            g.toggle_row("alerts", "Desktop alerts", "", s.alerts, true,
                |s: &mut Model, on| s.alerts = on),
            g.toggle_row("sound", "Play a sound", "Requires desktop alerts.",
                s.sound, s.alerts, |s: &mut Model, on| s.sound = on),
        ]))
    };
    g.workspace(nav, title, reset, s.scroll.detail(&format!("detail-{}", s.page), body))
}

fn main() {
    let spec = AppSpec::new("Preferences", (620.0, 420.0), Model::default, view);
    WindowStyle::Workspace.app(spec).run();
}
```

Run `cargo run` in the consumer, or `cargo run --offline --locked --example starter`
from this repo. The [starter](../examples/starter.rs) also sets a minimum window size.
Clear resets the page filter; Reset restores the delivery options. No settings are persisted.

For an isolated trial inside this checkout, put the code above in
`target/trial/src/main.rs` and use this complete `target/trial/Cargo.toml`:

```toml
[package]
name = "trial"
version = "0.1.0"
edition = "2024"

[workspace]

[dependencies]
rune-macos-glass = { path = "../.." }
```

From the library root, build and capture a headless preview with cached dependencies:

```sh
cargo run --offline --manifest-path target/trial/Cargo.toml --target-dir target -- \
  --theme light --scale 1 --snap target/trial/preview.png
```

## Choosing components

- **Simple preferences:** `WindowStyle::Settings.app(spec)` and
  `g.preferences("Settings", form)`. For pages use `g.panes`; see
  [the compact example](../examples/settings.rs). For a sidebar use the workspace above.
  Both styles supply the transparent host and traffic lights. Do not nest window roots.
- **Navigation:** `destinations` filters labels while preserving the active page.
  Selection uses the original slice index. Give each destination a stable, unique
  key; use `.enabled(false)` to skip it. `destination_list` leaves search to the
  detail area, as in the [gallery](../examples/gallery.rs). Use `PageScroll::detail`
  with one stable key per page for independent scrolling and restoration. Keep
  one `PageScroll` per window. For history, pass `Some(g.history(can_back,
  can_forward, back, forward))` to `workspace_with_navigation`. Store both stacks
  in your model and clear forward history on a new visit. The [mock](../examples/system_settings.rs)
  shows this pattern. Loose `sidebar_item` buttons keep individual Tab stops.
- **Rows:** `form` spaces sections; `section` separates adjacent rows automatically.
  For custom layouts `settings` includes a heading; `group` has only an accessible name.
  `toggle_row(key, label, detail, on, enabled, change)` labels the switch and dims
  disabled copy. Use `setting` plus `toggle` for a different accessible name.
  `enabled = false` disables pointer and keyboard activation. Keep keys stable
  across filtering. Row builders reserve `{key}-row` alongside the control key.
  Use `checkbox_row` for independent membership and `choice_row` for a short,
  ordered set of mutually exclusive values. Keep their order stable while the
  picker is open: option IDs are indices. Zero choices display “Unavailable”;
  one is a fixed value. For large sets prefer a searchable list.
- **Search and actions:** bind a persistent `TextEdit` and return that same field
  from the callback. Use the root model type in closures. Put a search field in
  the sidebar or the workspace tools slot. Clear appears inside a nonempty field.
  Escape clears committed text and retains focus. Let the input method finish
  marked text before clearing. Put other buttons in a separate `toolbar`;
  adding them directly to `search` places them inside the field. Icons are
  decorative: label the enclosing action. Use `navigation_icon` with an original
  fallback for a named SF Symbol.
- **Overrides:** call `Glass::system(cx)` each pass. Apply `with_accent` before
  `with_selection` because the former derives focus and selection too. Omit the
  overrides to resume current host colors. Store `Intensity` only for local
  tint, apply `with_intensity`, and use `appearance` for the slider and System
  reset (`Intensity::System`). Accessibility still takes priority. Do not
  force `opaque = false`. See [preference propagation](preferences.md).

## Verify from the library root

```sh
cargo fmt --check
cargo fmt --manifest-path appkit/Cargo.toml --check
cargo clippy --offline --locked --all-targets -- -D warnings
cargo build --offline --locked --lib --examples
cargo test --offline --locked --all-targets
cargo test --offline --locked --doc
cargo test --offline --locked --test preferences -- --nocapture
GLASS_SYMBOL_TRACE=1 cargo test --offline --locked --test symbols
sh tests/render.sh
sh tests/render-system-settings.sh
```

Inspect the starter captures written under `target/renders/`. In the starter,
Tab from search into the
list once; Up/Down selects without wrapping. Shift-Tab goes back. Filtering
leaves the detail visible even at zero matches. Enable Weekly summary on Email.
Space on Delivery day opens the picker. Browse with arrows, Return to commit
or Escape to cancel. AppKit handles the open menu. Rune follows macOS Keyboard
navigation: when off, Tab can skip controls and cycle through search and the
list. Click the checkbox or picker in that case. No OS changes are needed.
