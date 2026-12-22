use crate::{Glass, SymbolWeight};
use rune::{El, FocusGroupAxis, Icon, ScrollSpec, TextEdit, TextStyle, Tx, col, row, text};
use std::rc::Rc;

/// Original template used when a requested symbol has no local fallback icon.
const FALLBACK: Icon = Icon {
    name: "glass-destination",
    view: 16.0,
    body: r#"<rect x="2.5" y="2.5" width="11" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="8" r="1.5" fill="currentColor"/>"#,
};

type Selector<S> = Rc<dyn Fn(&mut S, usize)>;

/// One entry in a searchable navigation list. Keys stay stable across filtering
/// and are used unchanged as the row element's key.
#[derive(Clone, Copy, Debug)]
pub struct Destination<'a> {
    key: &'a str,
    label: &'a str,
    enabled: bool,
    symbol: Option<&'static str>,
    fallback: Option<&'static Icon>,
}

impl<'a> Destination<'a> {
    /// Create an enabled destination with no icon.
    pub fn new(key: &'a str, label: &'a str) -> Self {
        Self {
            key,
            label,
            enabled: true,
            symbol: None,
            fallback: None,
        }
    }

    /// Allow or prevent selection and pointer/keyboard interaction.
    pub fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    /// Decorative system symbol name, such as `"gearshape"`. Use a literal:
    /// the symbol resolver is keyed by `&'static str`. When the name is
    /// unavailable, an original neutral template is shown instead.
    pub fn symbol(mut self, name: &'static str) -> Self {
        self.symbol = Some(name);
        self.fallback = None;
        self
    }

    /// Named system symbol with an original template icon fallback, as in
    /// `navigation_icon`. The fallback is an original local SVG, not an Apple
    /// asset.
    pub fn icon(mut self, name: &'static str, fallback: &'static Icon) -> Self {
        self.symbol = Some(name);
        self.fallback = Some(fallback);
        self
    }
}

impl Glass {
    /// Searchable navigation sidebar: a pinned search field over a vertically
    /// scrolling focus group of destinations. Matching is a case-insensitive
    /// substring of each label; order is preserved and each row keeps its
    /// original key.
    ///
    /// The field uses `key`; generated auxiliary keys are `{key}-sidebar`,
    /// `{key}-list`, `{key}-items`, and `{key}-empty`. Rows use their
    /// input keys; optional decoration uses `{key}-glyph`,
    /// `{key}-label`, and `{key}-check` on the row's own key. Arrow keys select and
    /// reveal without wrapping, disabled rows are skipped, and Tab enters the
    /// selected enabled row once (or the first enabled match when the selection
    /// is filtered out or disabled). Zero matches show “No results” and leave
    /// nothing for Tab to enter. Filtering never changes selection, and the
    /// callback is not called for the already-selected row.
    ///
    /// ```
    /// # use rune::{El, TextEdit};
    /// # use rune_macos_glass::{Destination, Glass};
    /// # struct Model { query: TextEdit, page: usize }
    /// # fn view(g: rune_macos_glass::Glass, s: &Model) -> El {
    /// let items = [
    ///     Destination::new("general", "General").symbol("gearshape"),
    ///     Destination::new("mail", "Email").symbol("envelope"),
    ///     Destination::new("beta", "Beta").enabled(false),
    /// ];
    /// g.destinations(
    ///     "pages",
    ///     "Pages",
    ///     &items,
    ///     s.page,
    ///     &s.query,
    ///     |s: &mut Model| &mut s.query,
    ///     |s: &mut Model, page| s.page = page,
    /// )
    /// # }
    /// ```
    #[allow(clippy::too_many_arguments)]
    pub fn destinations<S: 'static>(
        self,
        key: &str,
        label: &str,
        items: &[Destination<'_>],
        selected: usize,
        query: &TextEdit,
        edit: impl Fn(&mut S) -> &mut TextEdit + 'static,
        select: impl Fn(&mut S, usize) + 'static,
    ) -> El {
        let panel = self.sidebar(label).px(6.0).key(format!("{key}-sidebar"));
        let list = self.destination_scroll(key, label, items, selected, &query.text, select);
        panel
            .child(
                col()
                    .w_full()
                    .px(4.0)
                    .child(self.search(key, "Search", query, edit)),
            )
            .child(list)
    }

    /// Navigation sidebar without a search field. Use this for browsers whose
    /// search belongs to the content area. It shares the layout, focus and
    /// selection behavior of [`Self::destinations`]; `key` names the generated
    /// `{key}-sidebar`, `{key}-list`, and `{key}-items` elements.
    ///
    /// ```
    /// # use rune::{El, Icon};
    /// # use rune_macos_glass::{Destination, Glass};
    /// # const GRID: Icon = Icon { name: "grid", view: 16.0, body: "" };
    /// # struct Model { page: usize }
    /// # fn view(g: rune_macos_glass::Glass, s: &Model) -> El {
    /// let items = [
    ///     Destination::new("all", "All palettes").icon("square.grid.2x2", &GRID),
    ///     Destination::new("favorites", "Favorites").icon("heart", &GRID),
    /// ];
    /// g.destination_list("pages", "Pages", &items, s.page, |s: &mut Model, page| {
    ///     s.page = page
    /// })
    /// # }
    /// ```
    pub fn destination_list<S: 'static>(
        self,
        key: &str,
        label: &str,
        items: &[Destination<'_>],
        selected: usize,
        select: impl Fn(&mut S, usize) + 'static,
    ) -> El {
        let panel = self
            .sidebar(label)
            .px(6.0)
            .pt(50.0)
            .key(format!("{key}-sidebar"));
        let list = self.destination_scroll(key, label, items, selected, "", select);
        panel.child(list)
    }

    fn destination_scroll<S: 'static>(
        self,
        key: &str,
        label: &str,
        items: &[Destination<'_>],
        selected: usize,
        query: &str,
        select: impl Fn(&mut S, usize) + 'static,
    ) -> El {
        let needle = query.trim().to_lowercase();
        let select: Selector<S> = Rc::new(select);
        let group = format!("{key}-items");
        let mut list = col()
            .key(group.clone())
            // Removing a filter can move the same focused key hundreds of
            // rows without a focus-change event.
            .on_layout_any(move |_, tx| {
                if tx.focus_within(&group)
                    && let Some(key) = tx.focused()
                {
                    tx.scroll_into_view(key.to_owned());
                }
                tx.live_only();
            })
            .role("listbox")
            .label(label)
            .focus_group()
            .focus_group_axis(FocusGroupAxis::Vertical)
            .focus_group_wrap(false)
            .focus_follows()
            .w_full()
            // Keep the 3 pt keyboard ring and its 1 pt gap inside the scroll clip.
            .padding(4.0)
            .gap(2.0);
        let mut matches = 0usize;
        for (index, destination) in items.iter().enumerate() {
            if !needle.is_empty() && !destination.label.to_lowercase().contains(&needle) {
                continue;
            }
            matches += 1;
            list = list.child(self.destination_row(destination, index, index == selected, &select));
        }
        let content = if matches == 0 {
            col().w_full().child(
                text("No results")
                    .key(format!("{key}-empty"))
                    .label("No results")
                    .padding(12.0)
                    .color(self.ink()),
            )
        } else {
            list
        };
        col()
            .key(format!("{key}-list"))
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .scroll(ScrollSpec::default())
            .scroll_margin(4.0)
            .child(content)
    }

    fn destination_row<S: 'static>(
        self,
        destination: &Destination<'_>,
        index: usize,
        selected: bool,
        select: &Selector<S>,
    ) -> El {
        let accent = self.accent();
        let ink = if selected {
            self.on_color(accent)
        } else {
            self.ink()
        };
        let label = if selected {
            format!("{}, selected", destination.label)
        } else {
            destination.label.to_owned()
        };
        let mut item = row()
            .key(destination.key)
            .role("option")
            .label(label)
            .a11y_selected(selected)
            .focusable(destination.enabled)
            .focus_selected(selected && destination.enabled)
            .disabled(!destination.enabled)
            .focus_ring(3.0, 1.0, self.focus())
            .w_full()
            .h(31.0)
            .px(9.0)
            .center_y()
            .gap(9.0)
            .radius(7.0);
        if selected {
            item = item.fill(accent);
        }
        if let Some(name) = destination.symbol {
            let glyph = self
                .symbol(
                    name,
                    16.0,
                    if selected {
                        SymbolWeight::Medium
                    } else {
                        SymbolWeight::Regular
                    },
                    ink,
                )
                .unwrap_or_else(|| {
                    let fallback = destination.fallback.unwrap_or(&FALLBACK);
                    rune::icon(fallback, 16.0).color(ink).a11y_hidden()
                })
                .key(format!("{}-glyph", destination.key));
            item = item.child(glyph);
        }
        item = item.child(
            text(destination.label)
                .key(format!("{}-label", destination.key))
                .font(TextStyle::new(13.0, if selected { 600.0 } else { 480.0 }))
                .color(ink)
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .truncate()
                .a11y_hidden(),
        );
        if selected && self.differentiate {
            item = item.child(
                self.checkmark(12.0, ink)
                    .key(format!("{}-check", destination.key)),
            );
        }
        if destination.enabled {
            if !selected {
                let pick = Rc::clone(select);
                item = item
                    .hover(self.ink().alpha(0.055))
                    .press(self.ink().alpha(0.12))
                    .press_on_return()
                    .on_press(move |s: &mut S| pick(s, index));
            } else {
                item = item.hover(self.ink().alpha(0.055)).press_on_return();
            }
            let reveal = destination.key.to_owned();
            item.on_focus_change(move |_: &mut S, focused, tx: &mut Tx| {
                if focused {
                    tx.scroll_into_view(reveal.clone());
                }
            })
        } else {
            item.layer_opacity(0.45)
        }
    }
}
