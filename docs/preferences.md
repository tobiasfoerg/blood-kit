# Who updates a window?

`Glass::system(cx)` reads a snapshot. Rune owns notification delivery,
invalidation and redraw. Build a fresh snapshot in each view pass. A second
window or a reopened window needs **zero kit observers**. No kit startup or
shutdown call is needed.

Verified against the Rune revision pinned in [Cargo.toml](../Cargo.toml) and
[Cargo.lock](../Cargo.lock). Paths below are relative to Rune's `crates/`
directory.

| Input | Default macOS path |
|---|---|
| Light, dark, Auto | `rune-host/src/platform/macos/appearance.rs`: process-wide effective-appearance KVO and theme notification → weak window list → redraw when polarity changes. |
| Accent, keyboard focus, text selection | `rune-host/src/platform/accent/macos.rs`: `NSSystemColorsDidChangeNotification` refreshes the cache and invalidates content views. `window/host/events/paint.rs` reads the current colors and appearance before skipping redundant paints. |
| Reduce Motion, Reduce Transparency, Increase Contrast, Differentiate Without Color | `rune-host/src/a11y_host/macos.rs`: the window adapter's `DisplayOptions` observer queues `settings` and wakes the host. `rune-runtime/src/runtime/semantic/link.rs` drains that bit independently of VoiceOver activation. `semantic/host.rs::refresh_system_preferences` resamples the four flags. For a newly dirty visible window `rune-host/src/window/host/events/a11y.rs` requests redraw. |
| Display scale | `rune-host/src/window/host/events/window/geometry.rs` sets the viewport. A scale change schedules layout. `Glass` uses the new `cx.env().scale` for symbol masks without changing logical sizes. |

Rune creates and drops its own adapter with each native surface. Its startup,
show and focus sampling are additional paths. Disabling the accessibility
adapter (`RUNE_DISABLE_A11Y=1`, stripped features or adapter failure) can
remove live display-option updates between those events. Leave defaults on.
The kit adds no native subscriptions, runtime setters or refresh timers.

Increase Contrast uses solid surfaces and stronger focus outlines; Reduce
Transparency also suppresses the material. The mock intentionally starts in
Light with local colors; Auto follows Rune's appearance. Rune delegates regular
glass to AppKit. The pin exposes no supported numeric global glass intensity
getter or change event. Local tint never writes to the OS.

## Sidebar comparison

The default overlay is **0.65 light / 0.66 dark**. A Rune render of the same
seven-color pattern and quiet blue field under each variant was sampled at the
seven unobstructed patches. Comparing their relative luminance with the primary
ink gave these minimum contrast ratios:

| Overlay | Quiet | Busy |
|---|---:|---:|
| Light 0.83 | 14.35:1 | 11.42:1 |
| Light 0.65 | 12.85:1 | 7.79:1 |
| Dark 0.66 | 6.93:1 | 5.70:1 |
| Dark 0.50 | 4.92:1 | 3.73:1 |

Light 0.65 shows more of the backdrop while retaining readable labels. Dark
0.50 fell below 4.5:1 on bright patches, so dark keeps its previous overlay.
Search has a separate neutral fill for secondary text. Both solid fallbacks
remain opaque. These are simulated samples of primary text on flat colors.
A native window capture omitted the pattern behind it, so it cannot establish
optical transmission or desktop legibility.

## Verification

`tests/preferences.rs` compares plain Rune and kit runtimes, including separate
windows, recreation, replacement links, independent color changes, scale and
overrides. It injects runtime values and simulates the adapter event through
Rune's settings inbox. The test services the wake and advances the scheduled
frame without user input. This measures runtime invalidation, not OS delivery.
`tests/symbols.rs` uses real AppKit templates with simulated scale changes.
Native screenshots show the running examples; they cannot prove live OS
changes, a physical display move, VoiceOver speech or refraction.
