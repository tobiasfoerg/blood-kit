# System Settings · Mock

The example uses Rune's native title bar and the library's workspace,
settings groups, search, switches and tint slider. The profile is synthetic.
The park and thumbnails are drawn locally. The app requests SF Symbols
from AppKit at runtime, with original fallback drawings. The app never loads
comparison screenshots. No login, network service or preference writes are
involved. Auto follows the host appearance; Light and Dark override this
window's palette. A mock accent and text highlight affect the preview.
The slider models a neutral overlay, including on the park toolbar. It
starts halfway along the track to match the reference. It does not measure
the system tint. Host accessibility restrictions still apply.

## Reference comparisons

No comparison captures are distributed with the kit. The source references
and measurements used to judge the mock are:

- For Appearance, a public macOS 27 screenshot from
  [Zac Hall, 9to5Mac](https://9to5mac.com/2026/09/22/macos-27-gives-you-more-control-over-liquid-glass/)
  compared with a window-only capture of the running mock. The source frame is
  trimmed to 1480 × 1248 and reduced to the capture's 666 × 563 pixels. The
  profile area is masked. The native mock is inactive, so the real traffic
  lights are gray. The reference sidebar is scrolled further. The original
  landscape and toolbar simulate the photo and glass.
- [Apple's System Settings guide](https://support.apple.com/guide/mac-help/change-system-settings-mh15217/mac)
  compared with the Menu Bar scene. The guide's outside margins are cropped,
  the profile masked, and both windows displayed at 720 × 625. Apple includes
  pointer lines. The Menu Bar scene starts with the colored Default icon style;
  Appearance starts with Clear (gray tiles). Changing the style in the mock
  updates the sidebar. The headless image omits host chrome.
- [Apple's appearance samples](https://support.apple.com/guide/mac-help/mchl52e1c2d2/27/mac/27)
  compared with the three mode buttons. Apple's isolated illustration puts Auto
  first. The mock follows the full-window reference's Light, Dark, Auto.

`sh tests/render-system-settings.sh` writes six 2× scenes (light, dark, auto,
tinted, display, menu) to `target/renders/`. Light and dark show the same
layout. Only light has a full reference. The Menu Bar rows use the shared
anchored picker, and Back and Forward restore each page's scroll offset. The
runtime tests exercise search, history, both scroll regions, menu cancellation
and selection, appearance choices, tint, contrast and the accessibility audit.
They don't verify VoiceOver, host popup menus, native keyboard traversal or
physical refraction.

With `GLASS_SYMBOL_TRACE=1`, a native run confirmed AppKit resolution for the
sidebar, navigation, search, preview toolbar and control symbols except
`bluetooth` (generic radio waves fallback). `airdrop` was unavailable; its tile
uses the system `dot.radiowaves.left.and.right` instead. Settings-specific
artwork and multicolor layers are approximated with tinted templates.
