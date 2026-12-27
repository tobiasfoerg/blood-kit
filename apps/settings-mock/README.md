# System Settings mock

From the repository root on Apple silicon with Blood 0.0.24:

```sh
blood pkg fetch
blood run settings_mock.main
```

Open **Appearance** to compare Light, Dark and Auto, drag the tint slider,
then try a color and an icon style. Auto follows the app’s effective macOS
appearance. Host accessibility restrictions stay in force. In **Menu Bar**,
open Clock Options or Add Controls and change a few checkboxes. **Accessibility**
previews display options. Other categories are short examples. The profile,
controls and history live only in memory. Nothing logs in or changes your Mac.

Use ⌘F to filter the sidebar, Up/Down on a destination to change panes, and
⌘[ / ⌘] for history. Tab and Shift-Tab reveal controls in either column.
Press Down on a picker to open its inline list. Preview with Up/Down, then
press Return to select or Escape to cancel.

```sh
blood test apps/settings-mock/
sh apps/settings-mock/render.sh
```

The script writes a runnable `SettingsMock` and six 2× PNGs under
`target/settings-mock/`. These are offscreen renders of the same view. The
live window adds native traffic lights and material. The park and tiles are
original illustrations; the preview approximates glass with tinted surfaces.

Layout references: [9to5Mac’s Appearance screenshot](https://9to5mac.com/2026/09/22/macos-27-gives-you-more-control-over-liquid-glass/)
at 740 × 624 pt and [Apple’s Menu Bar illustration](https://support.apple.com/guide/mac-help/change-system-settings-mh15217/mac)
at 720 × 625 pt. The compact view uses the window minimum, 560 × 360 pt.
Appearance uses a 232 pt sidebar, Clear icons and a 268 pt park preview.
The Menu Bar render starts with Default icons and a 214 pt sidebar to match
Apple’s illustration. Navigating in the live demo keeps the sidebar width
and your icon choice. The app loads no reference images.
