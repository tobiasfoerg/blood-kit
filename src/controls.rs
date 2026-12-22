use crate::{Glass, SymbolWeight};
use rune::{
    Color, El, Icon, InputMode, Key, KeyEvent, TextEdit, TextStyle, Tx, icon, row, text, text_input,
};
use std::rc::Rc;

const MAGNIFIER: Icon = Icon {
    name: "glass-search",
    view: 16.0,
    body: r#"<circle cx="7" cy="7" r="4.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.2 10.2L14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

const CLEAR: Icon = Icon {
    name: "glass-clear",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.75" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

/// Visual emphasis of a [`Glass::button`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ButtonStyle {
    /// Neutral secondary action.
    #[default]
    Plain,
    /// Accented action.
    Primary,
    /// Red action for discarding or removing data.
    Destructive,
}

impl Glass {
    /// Search glyph, with an original vector fallback.
    pub fn magnifier(self, size: f32, color: Color) -> El {
        self.symbol("magnifyingglass", size, SymbolWeight::Regular, color)
            .unwrap_or_else(|| icon(&MAGNIFIER, size).color(color).a11y_hidden())
    }
    pub(crate) fn on_color(self, fill: Color) -> Color {
        if fill.luminance() > 0.179 {
            Color::BLACK
        } else {
            Color::WHITE
        }
    }
    fn action(self, base: El, label: &str, solid: Option<Color>, weight: f32) -> El {
        // Relative luminance where black and white have equal contrast.
        let ink = match solid {
            Some(c) => self.on_color(c),
            None => self.ink(),
        };
        let base = if let Some(fill) = solid {
            base.fill(fill)
        } else {
            base
        };
        base.role("button")
            .label(label)
            .continuous_corners()
            .focus_ring(3.0, 1.0, self.focus())
            .child(
                text(label)
                    .font(TextStyle::new(13.0, weight))
                    .color(ink)
                    .truncate()
                    .a11y_hidden(),
            )
    }

    fn enabled<S: 'static>(self, base: El, action: impl Fn(&mut S) + 'static) -> El {
        base.focusable(true)
            .press_on_return()
            .hover(self.ink().alpha(0.055))
            .press(self.ink().alpha(0.12))
            .on_press(move |s: &mut S| action(s))
    }

    /// Compact push button. Disabled buttons have no handler and skip keyboard focus.
    pub fn button<S: 'static>(
        self,
        key: &str,
        label: &str,
        style: ButtonStyle,
        enabled: bool,
        action: impl Fn(&mut S) + 'static,
    ) -> El {
        let solid = match style {
            ButtonStyle::Plain => None,
            ButtonStyle::Primary => Some(self.accent()),
            ButtonStyle::Destructive => Some(Color::srgb(0xc32922)),
        };
        let base = row()
            .key(key)
            .h(26.0)
            .px(11.0)
            .center()
            .radius(6.0)
            .fill(self.ink().alpha(0.075))
            .border(if self.high_contrast { 1.0 } else { 0.0 }, self.line());
        let button = self.action(base, label, solid, 440.0);
        if enabled {
            self.enabled(button, action)
        } else {
            button.disabled(true).layer_opacity(0.45)
        }
    }

    /// Full-width navigation action with an accessible selected state.
    pub fn sidebar_item<S: 'static>(
        self,
        key: &str,
        label: &str,
        selected: bool,
        action: impl Fn(&mut S) + 'static,
    ) -> El {
        self.navigation(key, label, None, selected, action)
    }

    /// Navigation item with a leading template icon. Use a single-color
    /// SVG painted with `currentColor` so selection keeps it legible.
    pub fn navigation<S: 'static>(
        self,
        key: &str,
        label: &str,
        glyph: Option<&'static Icon>,
        selected: bool,
        action: impl Fn(&mut S) + 'static,
    ) -> El {
        self.navigation_icon(key, label, glyph.map(|icon| ("", icon)), selected, action)
    }

    /// Navigation with a named system symbol and an original template fallback.
    pub fn navigation_icon<S: 'static>(
        self,
        key: &str,
        label: &str,
        glyph: Option<(&'static str, &'static Icon)>,
        selected: bool,
        action: impl Fn(&mut S) + 'static,
    ) -> El {
        let mut base = row()
            .key(key)
            .w_full()
            .h(31.0)
            .px(9.0)
            .center_y()
            .gap(9.0)
            .radius(7.0)
            .a11y_selected(selected);
        if let Some((name, glyph)) = glyph {
            let color = if selected {
                self.on_color(self.accent())
            } else {
                self.ink()
            };
            base = base.child(
                self.symbol(
                    name,
                    16.0,
                    if selected {
                        SymbolWeight::Medium
                    } else {
                        SymbolWeight::Regular
                    },
                    color,
                )
                .unwrap_or_else(|| icon(glyph, 16.0).color(color).a11y_hidden()),
            );
        }
        let item = self.action(
            base,
            label,
            selected.then(|| self.accent()),
            if selected { 600.0 } else { 480.0 },
        );
        // The macOS adapter does not announce selected state for buttons.
        let mut item = if selected {
            item.label(format!("{label}, selected"))
        } else {
            item
        };
        if selected && self.differentiate {
            item = item
                .child(rune::el().grow(1.0))
                .child(self.checkmark(12.0, self.on_color(self.accent())));
        }
        self.enabled(item, action)
    }

    /// Editable search pill. Bind the same app-owned [`TextEdit`] for reading
    /// and writing so Rune can preserve selection, composition and undo state.
    /// Filter using `query.text` on each view pass. A nonempty value shows a
    /// labelled Clear button keyed `{key}-clear` (`{key}-clear-preedit` during
    /// input-method composition) inside the 28 pt pill. Clear
    /// and unmodified Escape empty the field without dropping editor focus;
    /// neither clears an active input-method composition. Place other actions
    /// beside the returned field, e.g. in a sidebar or toolbar, not inside its
    /// pill.
    ///
    /// ```
    /// # use rune::{El, TextEdit};
    /// # struct Model { query: TextEdit }
    /// # fn view(g: rune_macos_glass::Glass, s: &Model) -> El {
    /// g.search("query", "Search files", &s.query, |s: &mut Model| &mut s.query)
    /// # }
    /// ```
    pub fn search<S: 'static>(
        self,
        key: &str,
        label: &str,
        value: &TextEdit,
        edit: impl Fn(&mut S) -> &mut TextEdit + 'static,
    ) -> El {
        let edit = Rc::new(edit);
        let field_edit = Rc::clone(&edit);
        let key_edit = Rc::clone(&edit);
        let field = text_input(value, TextStyle::new(13.0, 400.0).lh(26.0))
            .key(key)
            .single_line()
            .grow(1.0)
            .shrink()
            .min_w(0.0)
            .label(label)
            .placeholder(label, self.secondary())
            .color(self.ink())
            .caret(self.accent(), self.selection())
            .input_mode(InputMode::Search)
            .spellcheck(false)
            .on_edit(move |s: &mut S| field_edit(s))
            .on_input_key(move |s: &mut S, ev: &KeyEvent, _tx: &mut Tx| {
                if ev.key != Key::Escape || !ev.mods.is_empty() {
                    return false;
                }
                let edit = key_edit(s);
                if edit.is_composing() || edit.text.is_empty() {
                    return false;
                }
                edit.clear();
                true
            });
        let mut pill = row()
            .w_full()
            .shrink()
            .min_w(0.0)
            .h(28.0)
            .min_h(28.0)
            .px(11.0)
            .gap(7.0)
            .center_y()
            .radius(14.0)
            // Back the smaller placeholder and glyphs even over a busy sidebar.
            .fill(
                self.tone(0xe4e4e9, 0x303036)
                    .alpha(if self.opaque { 1.0 } else { 0.72 }),
            )
            .border(1.0, self.line())
            .focus_within_ring(3.0, 1.0, self.focus())
            .child(self.magnifier(14.0, self.secondary()))
            .child(field);
        if !value.text.is_empty() {
            pill = pill.pr(4.0);
            let focus_key = key.to_owned();
            let glyph = self
                .symbol(
                    "xmark.circle.fill",
                    14.0,
                    SymbolWeight::Regular,
                    self.secondary(),
                )
                .unwrap_or_else(|| icon(&CLEAR, 14.0).color(self.secondary()).a11y_hidden());
            // A pointer-down can commit marked text and rebuild the field
            // before pointer-up. Never deliver that release to a fresh Clear.
            let composing = value.is_composing();
            let clear = row()
                .key(if composing {
                    format!("{key}-clear-preedit")
                } else {
                    format!("{key}-clear")
                })
                .role("button")
                .label("Clear search")
                .help("Clear search")
                .size(24.0, 24.0)
                .center()
                .radius(12.0)
                .focusable(false)
                .preserve_focus_on_press(true)
                .child(glyph);
            pill = pill.child(
                clear
                    .hover(self.ink().alpha(0.08))
                    .press(self.ink().alpha(0.16))
                    .on_press(move |s: &mut S, tx: &mut Tx| {
                        let edit = edit(s);
                        if composing || edit.is_composing() {
                            return;
                        }
                        edit.clear();
                        if !edit.focused {
                            tx.focus(focus_key.clone(), false);
                        }
                    }),
            );
        }
        pill
    }
}
