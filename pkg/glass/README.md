# Glass for Blood 0.0.24

`glass` is the macOS-only Blood Glass package. It builds native Blood `ui`
views and reads macOS appearance, accessibility display options and system
colors in one package with one public `glass` namespace. The caller owns the
model, handles messages and supplies a `glass.Prefs` snapshot on each draw.
Nothing in this package writes user defaults, changes system settings or stores
preferences globally.

## Run from the repository root

```sh
mkdir -p target
blood pkg fetch
blood check
blood test
blood lint
blood build glass_starter.main -o target/glass-starter
./target/glass-starter --smoke
# ./target/glass-starter       # live macOS starter window
```

Use `blood pkg fetch --offline` with cached dependencies. Run these commands
sequentially within each workspace. `glass_starter.main` with no arguments opens the
live starter: it snapshots macOS appearance, accessibility and system colors,
refreshes on AppKit change notifications through a self-pipe, and sets a
unified window with a 560 × 360 pt minimum. `--smoke` prints the live snapshot
and exercises watcher start/drain/stop without opening a window or changing any
preference. The starter's local preview controls are demonstration state; it
adds no app-wide appearance override.

## Use in another app

Pin the reviewed commit in place of `REV`. The root `workspace.blood` is:

```blood
Workspace { toolchain: "0.0.24", members: ["consumer"] }
```

In `consumer/package.blood`:

```blood
Package {
    name: "consumer"
    entry: "consumer.main"
    deps: [
        Dep {
            name: "glass"
            source: .Git { url: "https://github.com/tobiasfoerg/blood-kit.git", rev: "REV", path: "pkg/glass" }
            allow_ffi: true
            allow_callbacks: [
                "glass_guard_appearance_imp", "glass_guard_color_imp", "glass_guard_flags_imp",
                "glass_guard_drawing_imp", "glass_drawing_block_imp",
                "glass_guard_remove_imp", "glass_guard_watch_start_imp",
                "glass_watcher_observe_imp", "glass_watcher_signal_imp"
            ]
        }
        Dep { name: "ui", source: .Blood, allow_ffi: true, allow_callbacks: ["blood_ui_live_relayout_cb"] }
        Dep { name: "ui.app", source: .Blood, allow_ffi: true }
    ]
}
```

Run `blood pkg lock` from the workspace root. Glass binds AppKit directly
in Blood. The callbacks cover drawing, exception handling and notifications.
Provide `glass.GlassMac` at a root that calls the snapshot or watch helpers:

```blood
provide { glass.GlassMac, ui.WindowHost } {
    let p = glass.snapshot()
    ui.app.run("Preferences", 760.0, 480.0,
        glass.starter.State { prefs: p },
        glass.starter.draw, glass.starter.on)
}
```

This minimal standard window samples once. For unified chrome, live theme
changes and a matching material width, use the [Runner example](../../apps/glass-starter/desktop.blood).
See [main.blood](../../apps/glass-starter/main.blood) for the `ui.WindowHost` wiring and
[starter.blood](starter.blood) for the reusable pure starter preview `draw` and
`on`. Use `on_in` with the scoped root ID if embedding the starter under
`View.scope`.

| Need               | API and ownership                                                                                                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar and detail | `workspace` uses `sidebar` and `content/detail`. `workspace_page` takes a stable page key in place of `detail` for independent scroll positions.                                                                                        |
| Search             | `navigation` takes a caller-owned `ui.TextField`, its `glass.Composition` and items with unique, increasing source indices. Filtering preserves selection. Up and Down act on focused rows. Escape stays available to the input method. |
| History            | `remember`, `back`, `forward` operate on a per-window `History`.                                                                                                                                                                        |
| Forms              | `form`, `section`, `setting`, `heading`, `description` and decorative `symbol`. Sections insert separators between rows.                                                                                                                |
| Actions            | `toggle` and `checkbox` take checked then enabled; `button` takes kind then enabled. Apply changes when handling messages.                                                                                                              |
| Choices            | `choice` emits an index. `picker` sends `Pick` messages; `Picker.apply` reports whether the value changed. `intensity_control` distinguishes `.System` from `.Tint(0)`.                                                                 |
| Material           | Leave `Prefs.unified` false for standard windows. Unified `workspace` uses 210 pt and `settings_page` uses 216 pt. Opaque or increased-contrast settings remove vibrancy.                                                               |

### Settings windows

Use `settings_page(mut v, key, p, title, page, can_back, can_forward, back_msg,
forward_msg, nav, body)` with a stable page key and a per-window `History`.
For a unified toolbar set `p.unified` and use `glass.SETTINGS_SIDEBAR` (216 pt)
as the material width, or zero when `glass.solid(p)`. The sidebar reserves
the titlebar area itself. The starter opens at 724 × 628 pt; the macOS
starter and showcase set a 560 × 360 pt minimum.

`settings_navigation(mut v, key, p, items, symbols, selected, query, composition,
query_msg, clear_msg, select_msg)` takes system symbol names in item order.
Pass an empty symbol array to use the original plain `navigation` layout
and focus IDs. With symbols the host can focus `sidebar/nav/search-row/nav-search` or
`sidebar/nav/list/nav-row-<index>/action` when the navigation key is `nav`.
Prefix these paths with `material/` under unified chrome. Keep shortcuts
and window visibility in the app.

`settings_page_with` accepts a `SettingsLayout` for a custom sidebar width
and material. Match that width in your toolbar. `grouped_navigation` adds a
scrolling header, section breaks and custom tiles while keeping the same IDs.

For keyboard access below the fold, see [the live example](../../apps/glass-starter/desktop.blood).
Bind `glass.tab_keys` at the window root, call `s.traversal.tab(reverse, mut cmds)`
in update and `s.traversal.after_turn(mut runner, id)` after `Runner.next`.
Use `s.traversal.focus(id, mut cmds)` for focus changes from shortcuts or
filtered navigation. A custom scene host can instead dispatch through
`glass.input_with_reveal`.
These helpers use the pinned toolkit's committed vertical scroll geometry.
They do not change Blood’s default traversal or virtual lists globally.
If Tab needs to scroll, wait for the focus ring before pressing Space.
Blood can deliver both keys in one event batch, before the newly
revealed button accepts activation.

Use `toggle_row(mut v, key, p, label, detail, checked, enabled, msg)` directly
inside a section. For repeated labels, `toggle_row_named` takes an additional
accessible name after `detail`, for example “Read calendars”. Keep detail
short. The action lives at `<section>/<key>/action`.

Put `picker` inside the detail scroll area. Opening the list expands the row;
long lists scroll independently. Route every `Pick` through `Picker.apply` and
return focus to `<key>/select/trigger/action`. Up/Down and Home/End preview an
option in the trigger. Enter selects it; Escape cancels. Use `tint_slider`
for a standalone track or `intensity_control` for a track with a System reset.

## Following system preferences

`glass.Prefs` fields come from read-only AppKit sources:

| `glass.Prefs` field        | Read-only AppKit source                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `dark`                     | `NSApp.effectiveAppearance` best match (`DarkAqua` vs `Aqua`)                                                                     |
| `high_contrast`            | `NSWorkspace.accessibilityDisplayShouldIncreaseContrast`                                                                          |
| `reduced_motion`           | `NSWorkspace.accessibilityDisplayShouldReduceMotion`                                                                              |
| `opaque`                   | `NSWorkspace.accessibilityDisplayShouldReduceTransparency` (pure `glass.solid(p)` also treats `high_contrast` as solid)           |
| `differentiate`            | `NSWorkspace.accessibilityDisplayShouldDifferentiateWithoutColor`                                                                 |
| `accent_rgb`               | `NSColor.controlAccentColor`                                                                                                      |
| `focus_rgb`                | `NSColor.keyboardFocusIndicatorColor`                                                                                             |
| `selection_rgb`            | `NSColor.selectedContentBackgroundColor`                                                                                          |
| `selection_foreground_rgb` | `NSColor.alternateSelectedControlTextColor`                                                                                       |
| `highlight_rgb`            | `NSColor.selectedTextBackgroundColor`                                                                                             |
| `highlight_foreground_rgb` | `NSColor.selectedTextColor`                                                                                                       |
| `system_colors`            | `true` for available `map_colors`/`snapshot` results; `false` for unavailable snapshots and the legacy four-argument `map` helper |

Colors resolve in sRGB under the app's effective appearance. An unresolved color
becomes `.None`, letting the pure palette apply its independent fallback. Each
color is kept separate; none is derived from another. The active control accent,
selected content, focus indicator and text highlight are independent.
`selection_foreground` and `highlight_foreground` prefer the resolved foreground
and fall back to black or white if contrast is low. `system_colors` disables the
preview accent fallback when AppKit can't resolve a color.

For a native window, replace the complete `Prefs` value on each host wakeup.
Set only `unified` for the window layout. The live starter and showcase keep
only local tint and explicit accent overrides across a wakeup.

### Native API

`glass.GlassMac` bundles the AppKit service and its implementation. Wire
`provide { glass.GlassMac }` at a main-thread root (`main` or a test) before
calling these helpers:

- `glass.available() -> bool`: whether the current main-thread snapshot is available.
- `glass.snapshot() -> Prefs`: capture appearance, accessibility display options
  and all six colors under one dynamic effective appearance. Off-main-thread
  calls return `Prefs {}`.
- `glass.watch_start() -> i32`: install the main-thread observers and return the
  readable side of a non-blocking self-pipe, or `-1` off the main thread/on
  failure. Idempotent while already started.
- `glass.watch_drain() -> i32`: drain pending wakeup bytes after a readable-fd
  notification and return the byte count, or `-1` off-main, when inactive,
  or after retiring a broken pipe.
- `glass.watch_stop()`: remove observers and close the self-pipe. Idempotent;
  call after the UI runner has closed its own descriptor watch.
- `glass.map(flags, accent, focus, selection)` and
  `glass.map_colors(flags, accent, focus, selection, selection_foreground,
  highlight, highlight_foreground)`: pure mapping helpers using
  `glass.FLAG_*` and `glass.RGB_UNAVAILABLE`. Successful `map_colors` snapshots
  set `system_colors = true`; unavailable snapshots return defaults.

`glass.watch_start()` observes
`NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification` on the workspace
notification center, `NSSystemColorsDidChangeNotification` on the default
center, and `AppleInterfaceThemeChangedNotification` on the distributed center,
plus KVO on `NSApp.effectiveAppearance` and `NSApp.appearance`. A change writes
one byte to the self-pipe. Give the app one owner for this process-wide watch.
Start with `fd = -1i32`. Before the first draw and on every change message call
`glass.refresh(mut fd, previous)`; declare `glass.subscribe(mut sh, fd, msg)`
in the shell. This drains the pipe and samples the latest values once per wake.
When setup or sampling fails, it retries every two seconds and preserves the
last available snapshot. Healthy windows use `Shell.fd` alone. Close Runner
before `glass.watch_stop()`. See [subscription.blood](subscription.blood).

`glass.mac_snapshot` captures `NSApplication.effectiveAppearance` once on the
main thread and resolves the dark flag and all six colors from that one dynamic
appearance (`performAsCurrentDrawingAppearance:`); it never synthesizes a fixed
`Aqua`/`DarkAqua` appearance and never reads or writes `NSUserDefaults`. The
Blood app host applies `Theme.Light`/`Theme.Dark` overrides only to individual
windows and vibrancy views; it never assigns `NSApp.appearance`. On that host
`effectiveAppearance` therefore follows the system Auto (or Light/Dark)
appearance, and this package adds no app-wide override. If some other code
explicitly sets `NSApp.appearance`, the snapshot reflects that effective
appearance, not the hidden OS value.

The [Blood adapter](macos_native.blood) reads AppKit properties, installs
observers, and writes to a private non-blocking pipe. It never writes user
defaults or persists data. Off-main-thread calls return
`glass.Prefs {}` / `false` / `-1` instead of touching AppKit.

### Migrating from the old adapter package

Remove the old `glass_host` and native shim sources. Replace `glass_host.`
with `glass.` and direct `glass.GlassMac.snapshot(mut out)` calls with
`glass.mac_snapshot(mut out)`. Keep `provide { glass.GlassMac }`. Apps can
use `glass.starter` for a pure preview. Handle `Pick.Preview(index)` in
exhaustive matches. `Picker.apply` returns true only for a committed change.

`highlighted_text` paints a static fragment. Blood 0.0.24 draws an editable
field's selected range and IME clause itself (`ui/slab/field.blood`), and
chooses the outer focus ring (`ui/gpu/encode.blood`). Glass supplies a
semantic focus border; those two renderer effects still use Blood's colors.

### Migrating a search field

Keep one `glass.Composition.new()` alongside each `ui.TextField` and pass
it immediately after the field argument to `glass.navigation`. Route
edits through `s.composition.edit(mut s.query, edit)`. For Clear, call
`s.composition.clear_and_focus(mut s.query, mut cmds, field_id)`.
Call `s.composition.reset()` when leaving the search or
replacing its contents externally. See [the starter](starter.blood) and
[a standalone navigation test](navigation_tests.blood).

Blood keeps active preedit in the scene. The guard mirrors up to 1,024
UTF-8 bytes per field, matching the native host buffer. Pressing Clear
during composition commits the marked text once at a known keyboard caret
or selection. If a pointer moved the caret and no edit has reported the new
range, the first press preserves the committed query. A stale
semantic Clear activation while the field still owns active composition leaves
the composition alone. When the search field blurs, Glass resets its stale
composition guard so a later Clear removes the committed query. Synthetic
preedit larger than the native buffer cannot be committed from the guard; the
existing query is preserved.

## Verification

[Interaction tests](interaction_tests.blood) exercise real headless scenes,
including cancelled presses, disabled actions, keyboard activation, scroll
restoration and material declarations. [Starter tests](starter_tests.blood)
cover the pure starter preview's preedit, commit, Clear, history, slider reset
and picker cancellation. [Host tests](macos_tests.blood) cover the pure
flag/color mapping, `map_colors` and legacy `map`, fallback behavior, and real
AppKit calls. `glass_starter.main --smoke` exercises the live snapshot
and watcher lifecycle without opening a window. For example:

```sh
blood test -k 'generated pointer' --seeds 42:100
blood test -k 'search preedit' --seeds 42:100
blood test -k 'navigation protects IME' --seeds 42:100
```

Blood exposes checkboxes as switches. Disabled buttons, history actions,
sidebar destinations, picker triggers and switches keep their roles and state;
the disabled flag prevents activation. The picker expands inline.
Escape is scoped to its trigger and menu items. Focus
`<key>/select/trigger/action` when opening and after a choice or cancellation;
close the picker on other actions as in the starter. Clicking empty space
doesn't dismiss the list. Headless
tests inspect accessibility state and simulated composition. They do not
verify VoiceOver speech or delivery from a live input method.

### Limitations

- macOS only (Blood's desktop host targets macOS 15+ arm64). There is no
  non-macOS stub in this package.
- Snapshots and watch lifecycle functions are main-thread APIs. The adapter reads
  AppKit state synchronously; all six colors and the dark flag share one
  captured effective appearance, but unrelated accessibility getters are read
  independently in the same pass and are not a cross-domain transaction.
- `Prefs` stores 24-bit RGB. The adapter composites translucent text highlights
  over AppKit's text background in sRGB. Other slots omit alpha.
- Actual System Settings changes are never made by this package or its tests.
  The [subscription fixture](../../tests/glass_subscription/fixture_tests.blood)
  drives local notifications and process-only appearance KVO through the pipe
  and a headless Runner. It substitutes accent, highlight and motion getters
  in the test process and checks the redrawn preferences. Distributed delivery
  and changes made from System Settings still require a manual check.
- `AppleInterfaceThemeChangedNotification` is a distributed notification name
  not exposed as a public AppKit constant; it is paired with KVO on
  `NSApp.effectiveAppearance` and `NSApp.appearance`. No `NSUserDefaults`
  appearance key is consulted.
