# UI research: native macOS settings and workspaces

These notes collect the public references, measurements and decisions behind
the kit's settings and workspace builders. They cover what the final library
does, how it was checked, and what remains unverified. No reference captures or
third-party artwork are distributed with the kit.

The starting point was a shared native-glass backing with compact dimensions.
The main gaps were interaction: search did not live with what it filtered, tab
visited every destination, choice values cycled instead of opening a menu, and
the sidebar overlay hid much of the material. The final builders address those
gaps while keeping the existing low-level controls available for custom layouts.
See the [consumer guide](../../consumer.md) for usage and the
[preference lifecycle notes](../../preferences.md) for invalidation.

## Sources

Public product and platform references:

- Apple Support: [System Settings](https://support.apple.com/guide/mac-help/change-system-settings-mh15217/mac),
  [search results](https://support.apple.com/guide/mac-help/mchl8d10839d/mac),
  [history](https://support.apple.com/guide/mac-help/mchldfdf4f86/mac),
  [Finder search](https://support.apple.com/guide/mac-help/mh15155/mac),
  [Appearance settings](https://support.apple.com/guide/mac-help/change-appearance-settings-mchlp1225/mac),
  [appearance samples](https://support.apple.com/guide/mac-help/mchl52e1c2d2/27/mac/27)
  and [Calculator](https://support.apple.com/guide/calculator/welcome/mac).
- Apple Human Interface Guidelines: [Settings](https://developer.apple.com/design/human-interface-guidelines/settings),
  [search fields](https://developer.apple.com/design/human-interface-guidelines/search-fields),
  [materials](https://developer.apple.com/design/human-interface-guidelines/materials),
  [keyboards](https://developer.apple.com/design/human-interface-guidelines/keyboards),
  [pop-up buttons](https://developer.apple.com/design/human-interface-guidelines/pop-up-buttons)
  and [sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars).
- Apple Developer: [NSGlassEffectView](https://developer.apple.com/documentation/appkit/nsglasseffectview).
- [Zac Hall, 9to5Mac: macOS 27 Liquid Glass controls](https://9to5mac.com/2026/09/22/macos-27-gives-you-more-control-over-liquid-glass/),
  used only as a public screenshot for the Appearance comparison.
- [Rune](https://github.com/anomalyco/rune) at the revision pinned in
  [Cargo.toml](../../../Cargo.toml) and [Cargo.lock](../../../Cargo.lock).
  Platform behavior comes from `crates/rune-host`, `crates/rune-runtime`,
  `crates/rune-shell`, `crates/rune-el` and `crates/rune-core`.

The kit itself is the source for final dimensions and behavior; the
[comparison notes](../../system-settings-mock.md) and
[native reference measurements](../../native-reference.md) record the visual
checks.

## What the final builders do

| Area | Final behavior |
| --- | --- |
| Search | `Glass::search` is a 28 pt pill with a 14 pt leading glyph. A nonempty value shows a 24 × 24 labelled “Clear search” button inside the field. Clear and an unmodified Escape empty committed text and keep editor focus. Escape does nothing while an input method is composing, and Clear uses a temporary `{key}-clear-preedit` key during composition so a pointer release cannot hit a freshly rebuilt button. Filtering is local and case-insensitive. |
| Destinations | `Glass::destinations` puts search above a vertically scrolling list in the sidebar. `Glass::destination_list` shares the list and focus behavior when search belongs to the detail area. A match is a case-insensitive substring of the label; order and original slice indices are preserved. Filtering never changes the selected page, and the callback is not called for the already-selected row. Zero matches show “No results” and leave nothing for Tab to enter. |
| Keyboard navigation | The list is a vertical focus group without wrap. Tab enters the selected enabled row once, or the first enabled match if the selection is filtered out or disabled. Up and Down select and reveal rows, skipping disabled entries and stopping at the ends. Tab leaves the list; Shift-Tab reverses. Return opens the focused destination. Loose `sidebar_item` buttons keep individual Tab stops. |
| Scrolling and history | The workspace title stays put; sidebar and detail scroll independently. `PageScroll::detail` stores vertical offsets per stable page key in one per-window value and restores them on mount. `Glass::history` is an optional pair of 34 × 32 pt Back and Forward buttons for `workspace_with_navigation`. The caller owns both stacks and decides what revisiting changes. |
| Rows and choices | `form` spaces sections; `section` inserts inset separators. `toggle_row` shares one visible and accessible label between copy and switch. `checkbox_row` makes the label, detail and 17 × 17 box one target; clicking or Space toggles once. `choice_row` is a labelled pop-up backed by Rune's anchored `PopupMenu::picker`, opening over the current value with the current choice marked. Choosing commits one index; dismissal leaves the value alone and returns focus. Zero options show a disabled “Unavailable”; one option is a static value. Long option sets belong in a searchable list. |
| Material and tint | One real `SystemMaterial::Glass` backing sits behind an inset wash. Light and dark sidebar overlays are 0.65 and 0.66; workspace content, forms and the heading remain opaque paper. `Intensity::System` adds no wash. `Intensity::Tint(0..=100)` adds neutral alpha `0.009 × n`, capped at 0.90, and never reads or writes the OS tint. The optional `appearance` group shows a sample strip, Clear–Tinted slider and System reset. |
| State and symbols | Selection is persistent accent fill; keyboard focus has a separate 3 pt ring; hover and press appear only when enabled; disabled actions skip focus. Increase Contrast forces solid surfaces, strengthens outlines and keeps secondary copy at ink. Reduce Transparency also forces solid surfaces. Reduce Motion removes the switch thumb spring. Differentiate Without Color adds switch marks and checkmarks on selected navigation items. Named SF Symbols are resolved as monochrome templates with original vector fallbacks. |

## Measurements

### Compact settings: TextEdit

TextEdit → Settings → Open and Save was the compact reference. The window was
439 × 676 pt. Accessibility frames placed the 16 pt traffic lights at centers
(16,16), (39,16) and (62,16). The title began at x=82, y=8 with height 16. The
two tabs were 24 pt high; the group had a 20 pt outer margin; the restore button
was 26 pt high. In a same-size capture the five choice fields began near x=135
and ended near x=403, with group centers about 28 px apart. Font sizes are
design choices; AX did not expose the reference font.

The final compact style keeps that title alignment, a 32 pt title bar and 24 pt
centred tabs while using inset separators and modern grouped switches. Related
choices share a leading edge and adapt to narrow windows.

### Larger hierarchy: System Settings

The public System Settings guide illustration is 1144 px wide. Its sidebar
occupies about 340 px, a row is about 59 px high and the switch is about
57 × 25 px. Relative to the 22 px traffic lights and Rune's 14 pt controls,
these suggest roughly 38 pt rows and 36 × 16 pt switches.

In a normalized 720 × 625 px comparison with the guide, the sidebar spanned
about 214 px, the heading was 52 px high, the first three rows occupied about
112 px and the first card began about 20 px past the divider. Those are image
coordinates, not AX points. The final workspace uses a default 210 pt sidebar, a
52 pt draggable toolbar and icon-led navigation. The guide also informed the
separate search field placement, retained history buttons and multi-row groups;
the mock's profile, artwork, fixed palette and category catalog are example
content only.

### Toolbar targets: Calculator

A live accessibility measurement of Calculator in background, basic mode,
recorded a 230 × 408 pt window and a 230 × 52 pt toolbar. The rightmost “Mode”
button was 40 × 52 pt with help text “Change Calculator mode”; the other toolbar
action was “Show Sidebar”. This supports keeping a full-height target around a
small icon even in narrow windows. A Mode press was sent, but the resulting
menu opening was not verified.

### Final kit dimensions

- Compact settings: 32 pt title bar, 13 pt title at weight 620 starting at
  `max(leading + 8, 82)`, 24 pt tabs, 20 pt horizontal and 14 pt vertical pane
  padding, form capped at 540 pt. Workspace: 52 pt toolbar, 15 pt title at weight
  610, 20/12 pt detail padding, optional history inset of 8 pt instead of 20 pt.
- Typography: 13 pt body at weight 400, 11 pt detail, 15 pt workspace title;
  section headings use Rune's 13 pt title token. Navigation uses 13 pt at weight
  480 or 600; row copy and control are separated by 12 pt.
- Rows and groups: groups use 10 pt horizontal inset and 11 pt radius; forms
  space sections by 10 pt. Rows are at least 37 pt high with 7 pt vertical
  padding. A switch is a 36 × 16 pt track with a 21 × 13 pt thumb inside a
  38 × 24 pt hit target. Choice triggers are 24 pt high and at least 156 pt wide,
  with the value truncating before the copy wraps or the control moves below it.
- Controls and icons: buttons are 26 pt high; history chevrons are 18 pt medium
  in 34 × 32 pt buttons with 15 pt fallback drawings. Navigation symbols are
  16 pt regular or medium, search is 14 pt, and the choice chevron is 13 pt
  semibold with an 11 pt fallback. The focus ring is 3 pt with a 1–2 pt gap.

### Material contrast

The sidebar overlay was chosen from a Rune render of the same seven-color
pattern and quiet blue field. Sampling the seven unobstructed patches and
comparing relative luminance with primary ink gave these minimum ratios:

| Sidebar overlay | Quiet | Busy |
| --- | ---: | ---: |
| Light 0.83 | 14.35:1 | 11.42:1 |
| Light 0.65 | 12.85:1 | 7.79:1 |
| Dark 0.66 | 6.93:1 | 5.70:1 |
| Dark 0.50 | 4.92:1 | 3.73:1 |

Light 0.65 reveals more of the backdrop while keeping labels readable. Dark
0.50 fell below 4.5:1 on bright patches, so dark kept 0.66. Search uses its own
neutral fill for secondary text, and solid fallbacks stay opaque. These are
simulated samples of primary text on flat colors, not optical transmission
measurements. A native window capture that omitted the pattern behind it
cannot establish desktop legibility or refraction.

## Verification, limits and open questions

Runtime tests cover 0, 1 and many results, long labels, traversal, cancellation,
disabled actions, independent accent/focus/selection colors, removal of
overrides, window recreation, scale and both appearances. `tests/preferences.rs`
compares plain Rune and kit runtimes and injects simulated display-option events
through Rune's settings inbox; it does not change real OS preferences.
`tests/symbols.rs` uses real AppKit templates with simulated scale changes.
Native symbol resolution was traced on macOS: AppKit supplied the sidebar,
navigation, search, preview toolbar and most control symbols; `bluetooth` was
unavailable, so the example provides generic radio waves. `airdrop` was replaced with
`dot.radiowaves.left.and.right`. Settings-specific artwork and multicolor
layers are approximated with tinted templates. Headless captures show the
fallback fill and omit host chrome.

Not established by the automated checks or captures: VoiceOver speech, native
host menu interaction under automation, every native keyboard traversal path,
physical display moves, motion timing, live OS preference delivery or optical
refraction. The earlier reference observation covered Calculator chrome only;
TextEdit and System Settings comparisons used existing captures, prior
measurements and public documentation. No OS preferences, accounts or personal
content were changed or inspected.
