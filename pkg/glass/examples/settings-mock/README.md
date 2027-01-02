# System Settings mock

From the repository root on Apple silicon with Blood 0.0.30:

```sh
blood pkg fetch
blood run settings_mock.main
```

Open **Appearance** to compare Light, Dark and Auto, drag the tint slider,
then try a color, independent text highlight, sidebar size and scroll bars.
Auto follows the app’s effective macOS
appearance. Host accessibility restrictions stay in force. In **Menu Bar**,
open Clock Options or Add Controls and change a few checkboxes. **Accessibility**
previews display options. Other categories are short examples. The profile,
controls and history live only in memory. Nothing logs in or changes your Mac.

Use ⌘F to filter the sidebar, Up/Down on a destination to change panes, and
⌘[ / ⌘] for history. Tab and Shift-Tab reveal controls in either column.
Press Down on a picker to open its inline list. Preview with Up/Down, then
press Return to select or Escape to cancel.

```sh
blood test pkg/glass/examples/settings-mock/
mkdir -p target/settings-mock
blood build settings_mock.main -o target/settings-mock/SettingsMock
target/settings-mock/SettingsMock --render light target/settings-mock/light.png
```

The example renders a 2× PNG offscreen. For another preset, change the scene
name and output filename. The six presets are `light`, `dark`, `compact`,
`menu`, `display` and `tinted`.

The live window adds native traffic lights and material. The park and tiles
are original illustrations; the preview approximates glass with tinted surfaces.

`system`, `system-lower`, `system-compact`, `system-compact-theme` and
`system-compact-lower` read the current AppKit snapshot. The icon and widget
styles, folder color, glass slider and wallpaper material switch are local
illustrations and overrides. The live preview starts with Default icons.
The System scroll option follows the current effective style. Automatic uses
the same available signal. When scrolling and Always force local behavior.

`controls-system` uses those host colors on an isolated form. `search-system`
uses the shared settings search; `search-system-selected` selects editable
text. The sample on the right shows the independent static highlight.
`search-purple`, `plain-graphite-dark` and `grouped-purple-clear` are
synthetic 560 × 360 pt keyboard cases. See [render.blood](render.blood) for
the other named scenes, including pointer and contrast variants.

Layout references: [9to5Mac’s Appearance screenshot](https://9to5mac.com/2026/09/22/macos-27-gives-you-more-control-over-liquid-glass/)
at 740 × 624 pt and [Apple’s Menu Bar illustration](https://support.apple.com/guide/mac-help/change-system-settings-mh15217/mac)
at 720 × 625 pt. The compact view uses the window minimum, 560 × 360 pt.
The light and compact Appearance references use a 232 pt sidebar, Clear
icons and a 268 pt park preview.
The Menu Bar render starts with Default icons and a 214 pt sidebar to match
Apple’s illustration. Navigating in the live demo keeps the sidebar width
and your icon choice. The app loads no reference images.
