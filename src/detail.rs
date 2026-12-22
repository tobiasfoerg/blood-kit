use crate::{Glass, SymbolWeight};
use rune::{El, Icon, ScrollSpec, col, el, icon, row};
use std::{cell::RefCell, collections::HashMap, rc::Rc};

/// Vertical positions for a window's finite set of detail pages. Keep one in
/// the window model. Rune drops a scroll viewport when its page unmounts.
#[derive(Default)]
pub struct PageScroll {
    offsets: Rc<RefCell<HashMap<String, f32>>>,
}

impl PageScroll {
    /// A scrolling workspace body. Use the same stable key on every visit to a
    /// page. The title and sidebar stay outside this viewport.
    pub fn detail(&self, key: &str, body: El) -> El {
        let y = self.offsets.borrow().get(key).copied().unwrap_or_default();
        let offsets = self.offsets.clone();
        let id = key.to_owned();
        let mut pane = col()
            .key(key)
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .scroll(ScrollSpec::default())
            .on_scroll_offset(move |pos| {
                let mut saved = offsets.borrow_mut();
                let y = pos.offset[1].clamp(0.0, pos.max[1].max(0.0));
                if y == 0.0 {
                    saved.remove(&id);
                } else if let Some(value) = saved.get_mut(&id) {
                    *value = y;
                } else {
                    saved.insert(id.clone(), y);
                }
            })
            .child(body);
        if y > 0.0 {
            let key = key.to_owned();
            pane = pane.on_mount_any(move |tx| {
                tx.scroll_to_instant(key.clone(), 0.0, y);
                tx.live_only();
            });
        }
        pane
    }
}

const BACK: Icon = Icon {
    name: "glass-back",
    view: 16.0,
    body: r#"<path d="M10 2 L4 8 L10 14" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const FORWARD: Icon = Icon {
    name: "glass-forward",
    view: 16.0,
    body: r#"<path d="M6 2 L12 8 L6 14" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

impl Glass {
    /// Back and Forward controls for [`Self::workspace_with_navigation`].
    /// The caller owns both stacks and decides what revisiting a page changes.
    pub fn history<S: 'static>(
        self,
        can_back: bool,
        can_forward: bool,
        back: impl Fn(&mut S) + 'static,
        forward: impl Fn(&mut S) + 'static,
    ) -> El {
        let arrow = |label: &'static str, name, fallback, enabled| {
            let glyph = self
                .symbol(name, 18.0, SymbolWeight::Medium, self.ink())
                .unwrap_or_else(|| icon(fallback, 15.0).color(self.ink()).a11y_hidden());
            let base = el()
                .key(label)
                .label(label)
                .role("button")
                .size(34.0, 32.0)
                .center()
                .radius(15.0)
                .focusable(enabled)
                .disabled(!enabled)
                .focus_ring(3.0, 0.0, self.focus())
                .child(glyph);
            if enabled {
                base.hover(self.ink().alpha(0.06))
                    .press(self.ink().alpha(0.12))
                    .press_on_return()
            } else {
                base.layer_opacity(if self.high_contrast { 0.62 } else { 0.38 })
            }
        };
        let left = arrow("Back", "chevron.backward", &BACK, can_back);
        let right = arrow("Forward", "chevron.forward", &FORWARD, can_forward);
        row()
            .center_y()
            .radius(18.0)
            .padding(1.0)
            .border(1.0, self.line())
            .fill(self.ink().alpha(0.016))
            .child(if can_back {
                left.on_press(move |s: &mut S| back(s))
            } else {
                left
            })
            .child(el().size(1.0, 19.0).fill(self.line()).a11y_hidden())
            .child(if can_forward {
                right.on_press(move |s: &mut S| forward(s))
            } else {
                right
            })
    }
}
