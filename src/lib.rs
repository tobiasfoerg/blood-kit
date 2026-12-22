#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

/// The exact Rune revision used by these builders.
pub use rune;

// Compile the standalone guide without introducing another public namespace.
#[cfg(doctest)]
#[doc = include_str!("../docs/consumer.md")]
mod guide {}

mod choices;
mod chrome;
mod controls;
mod destinations;
mod detail;
mod intensity;
mod symbols;
pub use chrome::WindowStyle;
pub use controls::ButtonStyle;
pub use destinations::Destination;
pub use detail::PageScroll;
pub use symbols::SymbolWeight;

use rune::{
    Color, Cx, El, SystemMaterial, col, el, row, text,
    tok::{motion, type_},
};

/// App-local tint over the native material. Never writes system preferences.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Intensity {
    /// Let the OS choose the material appearance.
    #[default]
    System,
    /// Additional neutral wash, from clear (0) to heavily tinted (100).
    /// This does not control AppKit's refraction or blur radius.
    Tint(u8),
}

/// Per-frame appearance. Build from the host with [`Glass::system`].
#[derive(Clone, Copy, Debug)]
pub struct Glass {
    /// Use light ink on dark surfaces.
    pub dark: bool,
    /// Suppress all native material requests and use opaque surfaces.
    pub opaque: bool,
    /// System Increase Contrast.
    pub high_contrast: bool,
    /// Avoid motion even when the host only requests it locally.
    pub reduced_motion: bool,
    /// Reinforce color-coded states with visible marks.
    pub differentiate: bool,
    /// Current app override, ignored on solid surfaces.
    pub intensity: Intensity,
    accent: Color,
    focus: Color,
    selection: Color,
    leading: f32,
    trailing: f32,
    scale: f32,
}

impl Glass {
    /// Read once per view pass. Rune observes host changes and schedules the
    /// next pass; no application-level observer or manual refresh is needed.
    /// Keep optional overrides in your state rather than retaining this snapshot.
    pub fn system<S>(cx: &Cx<S>) -> Self {
        Self {
            dark: cx.system_dark(),
            opaque: cx.system_reduced_transparency()
                || cx.system_increased_contrast()
                || !cfg!(target_os = "macos"),
            high_contrast: cx.system_increased_contrast(),
            reduced_motion: cx.system_reduced_motion() || cx.is_reduced_motion(),
            differentiate: cx.differentiate_without_color(),
            intensity: Intensity::System,
            accent: cx.accent(),
            focus: cx.focus_color(),
            selection: cx.selection_color(),
            leading: cx.chrome_insets().leading,
            trailing: cx.chrome_insets().trailing,
            scale: cx.env().scale,
        }
    }

    fn tone(self, light: u32, dark: u32) -> Color {
        Color::srgb(if self.dark { dark } else { light })
    }

    /// Primary text.
    pub fn ink(self) -> Color {
        self.tone(0x19191d, 0xf6f6f8)
    }

    /// Descriptions and section labels.
    pub fn secondary(self) -> Color {
        if self.high_contrast {
            self.ink()
        } else {
            self.tone(0x57575f, 0xc3c3cf)
        }
    }

    /// Host control accent, including graphite and non-blue choices.
    pub fn accent(self) -> Color {
        self.accent
    }

    /// Preview an app-local accent without changing the host's preferences.
    /// Rebuild with `Glass::system` to follow the host again.
    pub fn with_accent(mut self, color: Color) -> Self {
        self.accent = color;
        self.focus = color.alpha(0.55);
        self.selection = color.alpha(0.30);
        self
    }

    /// Host keyboard focus indicator. Strengthen its outline in high contrast.
    pub fn focus(self) -> Color {
        if self.high_contrast {
            self.ink()
        } else {
            self.focus
        }
    }

    /// Host text selection background, independent of the control accent.
    pub fn selection(self) -> Color {
        self.selection
    }

    /// Preview a text highlight independently of the control accent.
    pub fn with_selection(mut self, color: Color) -> Self {
        self.selection = color;
        self
    }

    /// Override this application's tint without changing the OS material.
    pub fn with_intensity(mut self, value: Intensity) -> Self {
        self.intensity = match value {
            Intensity::Tint(n) => Intensity::Tint(n.min(100)),
            Intensity::System => Intensity::System,
        };
        self
    }

    fn line(self) -> Color {
        self.ink().alpha(if self.high_contrast {
            0.52
        } else if self.dark {
            0.14
        } else {
            0.09
        })
    }

    fn wash(self) -> Color {
        let neutral = self.tone(0xf6f6f7, 0x1d1d1f);
        if self.opaque {
            return neutral;
        }
        let amount = match self.intensity {
            Intensity::System => 0.0,
            Intensity::Tint(level) => f32::from(level.min(100)) * 0.009,
        };
        neutral.alpha(amount)
    }

    /// Apply to a root or free-standing panel without an existing material.
    /// Opaque ancestors obscure native material behind Rune's render layer.
    pub fn surface(self, base: El, material: SystemMaterial) -> El {
        let base = base.fill(self.tone(0xeceef3, 0x222328));
        if self.opaque || !cfg!(target_os = "macos") {
            base
        } else {
            base.system_material(material)
        }
    }

    /// Full-window backing with a single material and a legibility tint.
    /// Pass a row or column; the library reserves the top 32 points for
    /// the macOS traffic lights and window dragging.
    pub fn window(self, content: El) -> El {
        self.surface(col().w_full().h_full(), SystemMaterial::Glass)
            .child(
                content
                    .w_full()
                    .h_full()
                    .padding(16.0)
                    .pt(32.0)
                    .fill(self.wash()),
            )
            .child(
                el().absolute(0.0, 0.0)
                    .w_full()
                    .h(28.0)
                    .window_drag()
                    .a11y_hidden(),
            )
    }

    /// Controlled switch. The callback receives the requested next value.
    pub fn toggle<S: 'static>(
        self,
        key: &str,
        label: &str,
        on: bool,
        enabled: bool,
        change: impl Fn(&mut S, bool) + 'static,
    ) -> El {
        let mut thumb = el()
            .key("thumb")
            .size(21.0, 13.0)
            .radius(6.5)
            .fill(Color::WHITE)
            .border(0.5, Color::BLACK.alpha(0.15))
            .shadow(0.5, 1.5, Color::BLACK.alpha(0.16))
            .absolute(if on { 13.5 } else { 1.5 }, 1.5)
            .a11y_hidden();
        if !self.reduced_motion {
            thumb = thumb.motion(motion::SNAPPY);
        }
        let mut track = el()
            .size(36.0, 16.0)
            .radius(8.0)
            .fill(if on {
                self.accent()
            } else {
                self.tone(0xdcdcdf, 0x626267)
            })
            .border(if self.high_contrast { 1.0 } else { 0.5 }, self.line())
            .child(thumb);
        if self.differentiate {
            let mark = if on {
                el().size(1.5, 7.0)
                    .absolute(6.0, 4.5)
                    .fill(self.on_color(self.accent()))
            } else {
                el().size(6.0, 6.0)
                    .absolute(26.0, 5.0)
                    .radius(3.0)
                    .border(1.0, self.ink())
            };
            track = track.child(mark.a11y_hidden());
        }
        let hit = el()
            .key(key)
            .role("switch")
            .label(label)
            .checked(on)
            .focusable(enabled)
            .disabled(!enabled)
            .size(38.0, 24.0)
            .radius(12.0)
            .center()
            .focus_ring(3.0, 0.0, self.focus())
            .child(track);
        if enabled {
            hit.hover(self.ink().alpha(0.05))
                .press(self.ink().alpha(0.13))
                .on_press(move |s: &mut S| change(s, !on))
        } else {
            hit.layer_opacity(0.48)
        }
    }

    fn panel(self, base: El, alpha: f32) -> El {
        let fill = self.tone(0xffffff, 0x35363c);
        base.fill(if self.opaque { fill } else { fill.alpha(alpha) })
            .border(1.0, self.line())
    }

    /// Horizontal group for actions. Append controls with `El::child`.
    pub fn toolbar(self, label: &str) -> El {
        self.panel(
            row()
                .role("toolbar")
                .label(label)
                .center_y()
                .gap(6.0)
                .padding(4.0)
                .radius(18.0),
            0.48,
        )
    }

    /// Navigation column. Override the default width with `El::w`.
    pub fn sidebar(self, label: &str) -> El {
        col()
            .role("navigation")
            .label(label)
            .w(210.0)
            .h_full()
            .padding(10.0)
            .pt(54.0)
            .gap(2.0)
            .fill(self.tone(0xf2f2f4, 0x212126).alpha(if self.opaque {
                1.0
            } else if self.dark {
                0.66
            } else {
                0.65
            }))
    }

    /// Named settings group without a visible heading.
    pub fn group(self, title: &str) -> El {
        col()
            .role("group")
            .label(title)
            .w_full()
            .px(10.0)
            .radius(11.0)
            .fill(self.tone(0xf5f5f6, 0x353538))
            .border(if self.high_contrast { 1.0 } else { 0.0 }, self.line())
    }

    /// Named settings group with a visible heading.
    pub fn settings(self, title: &str) -> El {
        self.group(title).child(
            text(title)
                .w_full()
                .wrap()
                .font(type_::TITLE)
                .color(self.ink())
                .pt(10.0)
                .a11y_hidden(),
        )
    }

    /// Settings sections spaced 10 points apart. Children can also be tabs or actions.
    pub fn form(self, sections: impl IntoIterator<Item = El>) -> El {
        col().w_full().gap(10.0).children(sections)
    }

    /// A named group with inset separators between rows. Pass an empty title
    /// for an untitled section inside an already labelled pane.
    pub fn section(self, title: &str, rows: impl IntoIterator<Item = El>) -> El {
        let mut group = if title.is_empty() {
            self.group(title)
        } else {
            self.settings(title)
        };
        for (i, item) in rows.into_iter().enumerate() {
            if i != 0 {
                group = group.child(self.separator());
            }
            group = group.child(item);
        }
        group
    }

    /// Inset hairline between adjacent rows of a settings group.
    pub fn separator(self) -> El {
        el().w_full().h(1.0).fill(self.line()).a11y_hidden()
    }

    /// A settings row whose visible label also names its switch. Pass `""`
    /// for no detail. The switch keeps `key`; its row uses `{key}-row`.
    /// For a separate accessible name, compose [`Self::setting`] with [`Self::toggle`].
    pub fn toggle_row<S: 'static>(
        self,
        key: &str,
        label: &str,
        detail: &str,
        on: bool,
        enabled: bool,
        change: impl Fn(&mut S, bool) + 'static,
    ) -> El {
        let control = self.toggle(key, label, on, enabled, change);
        self.setting_row(label, detail, control, enabled)
            .key(format!("{key}-row"))
    }

    /// Pair descriptive copy with any trailing control. Give the control
    /// its own accessible label, meaningful outside the group.
    pub fn setting(self, label: &str, detail: &str, control: El) -> El {
        self.setting_row(label, detail, control, true)
    }

    fn setting_row(self, label: &str, detail: &str, control: El, enabled: bool) -> El {
        let mut copy = col()
            .grow(1.0)
            .shrink()
            .min_w(0.0)
            .gap(2.0)
            .child(text(label).font(type_::BODY).color(self.ink()).wrap());
        if !detail.is_empty() {
            copy = copy.child(
                text(detail)
                    .font(rune::TextStyle::new(11.0, 400.0))
                    .color(self.secondary())
                    .wrap(),
            );
        }
        if !enabled && !self.high_contrast {
            copy = copy.layer_opacity(0.66);
        }
        row()
            .py(7.0)
            .min_h(37.0)
            .w_full()
            .center_y()
            .gap(12.0)
            .child(copy)
            .child(control)
    }
}
