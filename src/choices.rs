use crate::{Glass, SymbolWeight};
use rune::{El, Icon, PopupMenu, TextStyle, Tx, col, el, icon, row, text, tok::type_};
use std::rc::Rc;

const STEPS: Icon = Icon {
    name: "glass-choice",
    view: 12.0,
    body: r#"<path d="M3.2 4.6 6 1.9l2.8 2.7M3.2 7.4 6 10.1l2.8-2.7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

const UNAVAILABLE: &str = "Unavailable";

impl Glass {
    /// Labelled checkbox row. The label, optional detail and box form one target;
    /// clicking any of them or pressing Space changes the value once. Pass `""`
    /// for no detail. The target keeps `key`; the outer row uses `{key}-row`.
    /// Disabled rows skip keyboard focus and have no handler.
    pub fn checkbox_row<S: 'static>(
        self,
        key: &str,
        label: &str,
        detail: &str,
        on: bool,
        enabled: bool,
        change: impl Fn(&mut S, bool) + 'static,
    ) -> El {
        let ink = if on {
            self.on_color(self.accent())
        } else {
            self.ink()
        };
        let mark = el()
            .size(17.0, 17.0)
            .shrink()
            .radius(4.5)
            .center()
            .fill(if on {
                self.accent()
            } else {
                self.ink().alpha(if self.dark { 0.20 } else { 0.10 })
            })
            .border(
                if self.high_contrast || !on { 1.0 } else { 0.0 },
                if on { self.accent() } else { self.line() },
            )
            .a11y_hidden()
            .child(if on { self.checkmark(12.0, ink) } else { el() });
        let copy = self.choice_copy(label, detail, enabled, true);
        let target = row()
            .key(key)
            .role("checkbox")
            .label(label)
            .checked(on)
            .w_full()
            .min_h(24.0)
            .px(6.0)
            .py(4.0)
            .gap(8.0)
            .center_y()
            .radius(7.0)
            .focus_ring(3.0, 0.0, self.focus());
        let target = if detail.is_empty() {
            target
        } else {
            target.description(detail)
        };
        let target = if enabled {
            target
                .focusable(true)
                .hover(self.ink().alpha(0.055))
                .press(self.ink().alpha(0.12))
                .on_press(move |s: &mut S| change(s, !on))
                .child(mark)
                .child(copy)
        } else {
            target
                .focusable(false)
                .disabled(true)
                .layer_opacity(0.48)
                .child(mark)
                .child(copy)
        };
        row()
            .key(format!("{key}-row"))
            .w_full()
            .py(7.0)
            .min_h(37.0)
            .child(target)
    }

    /// Labelled pop-up choice row backed by Rune's anchored `PopupMenu::picker`.
    /// `selected` is the zero-based index reflected by the closed control and
    /// checked in the menu. Clicking or pressing Space on an enabled row opens the
    /// menu over the current value; choosing an option calls `change` once with its
    /// index. Disabled rows and rows with no options have no handler and skip
    /// keyboard focus. With no options the control reads “Unavailable”; with one
    /// option it is a static value. The trigger keeps `key`; the outer row uses
    /// `{key}-row`.
    #[allow(clippy::too_many_arguments)]
    pub fn choice_row<S: 'static>(
        self,
        key: &str,
        label: &str,
        detail: &str,
        options: &[&str],
        selected: usize,
        enabled: bool,
        change: impl Fn(&mut S, usize) + 'static,
    ) -> El {
        let value = options.get(selected).copied().unwrap_or(UNAVAILABLE);
        let copy = self.choice_copy(label, detail, enabled && !options.is_empty(), false);
        if options.is_empty() {
            let control = self
                .choice_trigger(value)
                .key(key)
                .role("combobox")
                .label(label)
                .a11y_value(value)
                .focusable(false)
                .disabled(true)
                .layer_opacity(0.48);
            return self.choice_layout(key, copy, control);
        }
        if let [only] = options {
            let control = row()
                .center_y()
                .min_h(24.0)
                .child(
                    text(*only)
                        .font(type_::BODY)
                        .color(self.ink())
                        .wrap()
                        .a11y_hidden(),
                )
                .key(key)
                .role("group")
                .disabled(!enabled)
                .layer_opacity(if enabled { 1.0 } else { 0.48 })
                .label(label)
                .a11y_value(*only);
            return self.choice_layout(key, copy, control);
        }
        let mut control = self
            .choice_trigger(value)
            .key(key)
            .role("combobox")
            .label(label)
            .a11y_value(value)
            .focus_ring(3.0, 1.0, self.focus());
        if enabled {
            let items: Vec<(String, String)> = options
                .iter()
                .enumerate()
                .map(|(index, title)| (index.to_string(), (*title).to_owned()))
                .collect();
            let count = items.len();
            let selected_id = selected.to_string();
            let anchor = key.to_owned();
            let change = Rc::new(change);
            control = control
                .focusable(true)
                .hover(self.ink().alpha(0.10))
                .press(self.ink().alpha(0.16))
                .on_press(move |_s: &mut S, tx: &mut Tx| {
                    let ring = tx.by_keys() || tx.focus_visible();
                    let menu = PopupMenu::picker(items.clone(), &selected_id);
                    let focus = anchor.clone();
                    let commit = change.clone();
                    tx.popup_menu(
                        menu,
                        anchor.clone(),
                        move |_: &mut S, picked, tx: &mut Tx| {
                            if let Some(id) = picked
                                && let Ok(index) = id.parse::<usize>()
                                && index < count
                            {
                                // The application can disable or remove the anchor
                                // while its native menu is tracking.
                                let key = focus.clone();
                                tx.read_elements(move |s: &mut S, elements, _| {
                                    if elements.iter().any(|e| {
                                        e.key.as_deref() == Some(&key)
                                            && !e.exiting
                                            && !e.disabled
                                            && e.focusable
                                            && e.role == "combobox"
                                    }) {
                                        commit(s, index);
                                    }
                                });
                            }
                            tx.return_focus(focus.clone(), ring);
                        },
                    );
                });
        } else {
            control = control.focusable(false).disabled(true).layer_opacity(0.48);
        }
        self.choice_layout(key, copy, control)
    }

    fn choice_copy(self, label: &str, detail: &str, enabled: bool, inside_control: bool) -> El {
        let mut label = text(label).font(type_::BODY).color(self.ink()).wrap();
        if inside_control {
            label = label.a11y_hidden();
        }
        let mut copy = col()
            .grow(1.0)
            .shrink()
            .min_w(if inside_control { 0.0 } else { 110.0 })
            .gap(2.0)
            .child(label);
        if !detail.is_empty() {
            let mut detail = text(detail)
                .font(TextStyle::new(11.0, 400.0))
                .color(self.secondary())
                .wrap();
            if inside_control {
                detail = detail.a11y_hidden();
            }
            copy = copy.child(detail);
        }
        if !enabled && !self.high_contrast {
            copy = copy.layer_opacity(0.66);
        }
        copy
    }

    fn choice_trigger(self, value: &str) -> El {
        let ink = self.ink();
        let chevron = self
            .symbol("chevron.up.chevron.down", 13.0, SymbolWeight::Semibold, ink)
            .unwrap_or_else(|| icon(&STEPS, 11.0).color(ink).a11y_hidden());
        row()
            .h(24.0)
            .px(8.0)
            .gap(6.0)
            .center_y()
            .radius(6.0)
            .fill(ink.alpha(0.065))
            .border(1.0, self.line())
            .child(
                text(value)
                    .font(type_::BODY)
                    .color(ink)
                    .grow(1.0)
                    .truncate()
                    .a11y_hidden(),
            )
            .child(
                el().size(18.0, 18.0)
                    .center()
                    .shrink()
                    .radius(9.0)
                    .fill(ink.alpha(0.07))
                    .a11y_hidden()
                    .child(chevron),
            )
    }

    fn choice_layout(self, key: &str, copy: El, control: El) -> El {
        row()
            .key(format!("{key}-row"))
            .w_full()
            .py(7.0)
            .min_h(37.0)
            .gap(12.0)
            .center_y()
            .flex_wrap()
            .child(copy)
            .child(control.shrink().min_w(156.0).max_w_frac(1.0))
    }
}
