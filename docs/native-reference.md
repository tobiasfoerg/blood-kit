# macOS settings reference

Measurements for this revision on macOS 27.3. Verification captures were
window-only and were not committed; take your own under `target/renders/` if
you want to compare. No reference captures are distributed with the kit.

## References

- **TextEdit → Settings → Open and Save.** The window was 439 × 676 pt.
  Accessibility frames placed 16 pt window controls at centers (16,16),
  (39,16), (62,16). The title began at x=82, y=8, height 16. The two tabs were
  24 pt high; the group had a 20 pt outer margin. The restore button was 26 pt
  high. The compact example uses this title alignment and spacing. Its grouped
  switches follow the modern System Settings pattern. Font sizes are design
  choices; AX did not expose the reference font.
- [Apple's System Settings guide](https://support.apple.com/guide/mac-help/change-system-settings-mh15217/mac).
  In the guide's 1144 px wide illustration, the sidebar occupies about 340 px.
  A row is about 59 px high and the switch about 57 × 25 px. Relative to the
  22 px traffic lights and Rune's 14 pt controls these suggest roughly 38 pt
  rows and 36 × 16 pt switches. The target adds a 38 × 24 pt switch hit area,
  inset separators, 20 pt pane margins, icon-led navigation and a 52 pt
  draggable toolbar.
- [Apple HIG: Settings](https://developer.apple.com/design/human-interface-guidelines/settings),
  [Appearance settings](https://support.apple.com/guide/mac-help/change-appearance-settings-mchlp1225/mac)
  and [NSGlassEffectView](https://developer.apple.com/documentation/appkit/nsglasseffectview).
  The pinned Rune dependency (see [Cargo.toml](../Cargo.toml) and
  [Cargo.lock](../Cargo.lock)) is the source for
  `rune-host/src/platform/accent/macos.rs`,
  `rune-el/src/system_material/params.rs` and
  `rune-shell/src/system_material/macos/{views,sync}.rs` under its `crates/`
  directory.

## Comparison procedure

Run the examples from the README at their default window sizes, then with
`GLASS_DEMO_SIZE=compact` and `GLASS_DEMO_SIZE=wide`. Compare window-only
captures from the same display at the same scale. On this display the settings
reference and final captures measured 414 × 343 pixels, and the gallery pair
measured 792 × 442 pixels; compact and wide captures use the same method. Pixel
sizes can differ from layout points. Place pairs side by side without rescaling
when checking differences.

Check the title bar and traffic lights, divider alignment, clipping, focus
outlines, and noise at the material boundary. Tab from the pane selector to
Desktop alerts, press Space, then Tab to Play a sound. Use the arrow keys
on the selector to reach Appearance. Drag the tint slider and reset to
System. In the gallery, visit Settings, Favorites, All palettes and filter
the list, checking for sibling identity warnings. The runtime tests inject
colors and accessibility flags without writing preferences. Neither those
tests nor screenshots establish VoiceOver speech or desktop refraction.
