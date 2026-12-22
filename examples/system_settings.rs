//! A visual test fixture. All values live in this process only.
use rune_macos_glass::{
    Glass, Intensity, PageScroll, SymbolWeight, WindowStyle,
    rune::{
        AppSpec, Color, Cx, El, PopupMenu, ScrollSpec, TextEdit, TextStyle, Tx, col, el, row, text,
    },
};

#[path = "system_settings/appearance.rs"]
mod appearance;
#[path = "system_settings/menu.rs"]
mod menu;
#[path = "system_settings/tiles.rs"]
mod tiles;
use tiles::tile;

const APPEARANCE: &str = "Appearance";
const DISPLAY: &str = "Accessibility";
const MENU: &str = "Menu Bar";
const SECTIONS: &[&[&str]] = &[
    &["Wi-Fi", "Bluetooth", "Network", "VPN", "Battery"],
    &[
        "General",
        DISPLAY,
        APPEARANCE,
        "Desktop & Dock",
        "Displays",
        MENU,
        "Siri",
        "Spotlight",
        "Wallpaper",
    ],
    &["Notifications", "Sound", "Focus", "Screen Time"],
    &[
        "Lock Screen",
        "Privacy & Security",
        "Keyboard",
        "Mouse",
        "Trackpad",
    ],
];

#[derive(Clone, Copy, PartialEq, Default)]
enum Mode {
    Auto,
    #[default]
    Light,
    Dark,
}

struct Mock {
    scroll: PageScroll,
    page: &'static str,
    back: Vec<&'static str>,
    forward: Vec<&'static str>,
    query: TextEdit,
    mode: Mode,
    tint: Intensity,
    accent: usize,
    highlight: &'static str,
    icons: usize,
    folder: usize,
    sidebar_size: &'static str,
    wallpaper: bool,
    contrast: bool,
    solid: bool,
    motion: bool,
    shapes: bool,
    menu: menu::Menu,
}

impl Default for Mock {
    fn default() -> Self {
        Self {
            scroll: PageScroll::default(),
            page: APPEARANCE,
            back: vec!["General"],
            forward: vec![],
            query: TextEdit::default(),
            mode: Mode::Light,
            tint: Intensity::Tint(50),
            accent: 0,
            highlight: "Automatic",
            icons: 2,
            folder: 0,
            sidebar_size: "Medium",
            wallpaper: true,
            contrast: false,
            solid: false,
            motion: false,
            shapes: false,
            menu: Default::default(),
        }
    }
}

impl Mock {
    fn visit(&mut self, page: &'static str) {
        self.query = TextEdit::default();
        if self.page != page {
            self.back.push(self.page);
            self.forward.clear();
            self.page = page;
        }
    }

    fn glass(&self, cx: &Cx<Self>) -> Glass {
        let mut g = Glass::system(cx).with_intensity(self.tint);
        g.dark = match self.mode {
            Mode::Auto => g.dark,
            Mode::Light => false,
            Mode::Dark => true,
        };
        g.high_contrast |= self.contrast;
        g.reduced_motion |= self.motion;
        g.differentiate |= self.shapes;
        g.opaque |= self.solid || g.high_contrast;
        // A deterministic mock palette, independent of the user's chosen control color.
        let g = g.with_accent(appearance::accent(self.accent, g.dark));
        if let Some(color) = appearance::highlight(self.highlight) {
            g.with_selection(color.alpha(0.35))
        } else {
            g
        }
    }
}

fn history(s: &Mock, g: Glass) -> El {
    let go = |forward: bool| {
        move |s: &mut Mock| {
            let (from, to) = if forward {
                (&mut s.forward, &mut s.back)
            } else {
                (&mut s.back, &mut s.forward)
            };
            if let Some(page) = from.pop() {
                to.push(s.page);
                s.page = page;
                s.query = TextEdit::default();
            }
        }
    };
    g.history(
        !s.back.is_empty(),
        !s.forward.is_empty(),
        go(false),
        go(true),
    )
}

fn sidebar(s: &Mock, g: Glass, system_dark: bool) -> El {
    let query = s.query.text.trim().to_lowercase();
    let mut list = col()
        .key("categories")
        .focus_group()
        .focus_group_axis(rune::FocusGroupAxis::Vertical)
        .focus_group_wrap(false)
        .focus_group_memory(false)
        .focus_group_active(s.page)
        .focus_follows()
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default());
    if query.is_empty() {
        list = list.child(
            row()
                .key("identity")
                .h(58.0)
                .center_y()
                .px(7.0)
                .gap(8.0)
                .child(
                    el().size(38.0, 38.0)
                        .radius(19.0)
                        .fill(g.accent())
                        .center()
                        .child(
                            text("M")
                                .font(TextStyle::new(19.0, 520.0))
                                .color(Color::WHITE),
                        ),
                )
                .child(
                    col()
                        .gap(2.0)
                        .child(
                            text("Settings Mock")
                                .font(TextStyle::new(13.0, 600.0))
                                .color(g.ink()),
                        )
                        .child(
                            text("Local preview")
                                .font(TextStyle::new(11.0, 400.0))
                                .color(g.secondary()),
                        ),
                ),
        );
    }
    let mut matches = 0;
    for (group, items) in SECTIONS.iter().enumerate() {
        let mut section = col()
            .w_full()
            .key(format!("section-{group}"))
            .pt(if query.is_empty() { 10.0 } else { 2.0 });
        let mut found = false;
        for &name in *items {
            let keywords = match name {
                APPEARANCE => "color accent tint dark light glass icons highlight",
                DISPLAY => "display contrast transparency motion differentiate",
                MENU => "controls clock",
                _ => "",
            };
            if !name.to_lowercase().contains(&query) && !keywords.contains(&query) {
                continue;
            }
            found = true;
            matches += 1;
            let selected = name == s.page;
            let fg = if selected { Color::WHITE } else { g.ink() };
            let (size, height) = match s.sidebar_size {
                "Small" => (12.0, 28.0),
                "Large" => (14.0, 35.0),
                _ => (13.0, 31.0),
            };
            let mut item = row()
                .key(name)
                .role("button")
                .label(if selected {
                    format!("{name}, selected")
                } else {
                    name.to_string()
                })
                .a11y_selected(selected)
                .focusable(true)
                .press_on_return()
                .focus_ring(3.0, 0.0, g.focus())
                .w_full()
                .h(height)
                .px(8.0)
                .center_y()
                .gap(10.0)
                .radius(7.0)
                .hover(g.ink().alpha(0.06))
                .press(g.ink().alpha(0.12))
                .on_press(move |s: &mut Mock| s.visit(name))
                .child(tiles::sidebar_tile(g, name, s.icons))
                .child(
                    text(name)
                        .font(TextStyle::new(size, if selected { 560.0 } else { 400.0 }))
                        .color(fg)
                        .shrink()
                        .min_w(0.0)
                        .truncate()
                        .a11y_hidden(),
                );
            if selected {
                let c = g.accent();
                item = item.fill(if c.luminance() > 0.18 {
                    c.mix(Color::BLACK, 1.0 - 0.18 / c.luminance())
                } else {
                    c
                });
                if g.differentiate {
                    item = item.child(g.checkmark(12.0, fg));
                }
            }
            section = section.child(item);
        }
        if found {
            list = list.child(section);
        }
    }
    if matches == 0 {
        list = list.child(
            text("No results")
                .key("none")
                .padding(12.0)
                .color(g.secondary()),
        );
    }
    let mut bar = g.sidebar("Settings categories").w(232.0).pt(60.0).pb(0.0);
    if g.dark != system_dark || !s.wallpaper {
        bar = bar.fill(Color::srgb(if g.dark { 0x29292c } else { 0xeeeeef }));
    }
    bar.child(g.search("search", "Search", &s.query, |s: &mut Mock| &mut s.query))
        .child(list)
}

fn display(s: &Mock, g: Glass) -> El {
    type OptionRow = (&'static str, &'static str, bool, fn(&mut Mock, bool));
    let options: [OptionRow; 4] = [
        ("Increase contrast", "contrast", s.contrast, |s, on| {
            s.contrast = on
        }),
        ("Reduce transparency", "solid", s.solid, |s, on| {
            s.solid = on
        }),
        (
            "Differentiate without color",
            "shapes",
            s.shapes,
            |s, on| s.shapes = on,
        ),
        ("Reduce motion", "motion", s.motion, |s, on| s.motion = on),
    ];
    let rows = options.map(|(name, key, on, change)| g.toggle_row(key, name, "", on, true, change));
    col().w_full().gap(12.0)
        .child(g.section("Display",rows))
        .child(text("These controls affect only this preview. System accessibility preferences remain in effect.").w_full().wrap().color(g.secondary()))
}

fn view(s: &Mock, cx: &mut Cx<Mock>) -> El {
    let g = s.glass(cx);
    let content=match s.page {
        APPEARANCE=>appearance::pane(s,g),
        DISPLAY=>display(s,g),
        MENU=>menu::pane(s,g),
        _=>g.group("Preview").child(text("This category is shown for layout comparison. Try Appearance, Accessibility or Menu Bar.").w_full().wrap().padding(10.0).color(g.secondary()))
    };
    let body = s.scroll.detail(&format!("body-{}", s.page), content);
    g.workspace_with_navigation(
        sidebar(s, g, cx.system_dark()),
        Some(history(s, g)),
        s.page,
        el(),
        body,
    )
}

fn main() {
    WindowStyle::Workspace
        .app(AppSpec::<Mock> {
            min_size: Some((710.0, 480.0)),
            scenes: &[
                ("light", |s| s.mode = Mode::Light),
                ("dark", |s| s.mode = Mode::Dark),
                ("auto", |s| s.mode = Mode::Auto),
                ("display", |s| s.visit(DISPLAY)),
                ("menu", |s| {
                    s.icons = 0;
                    s.visit(MENU)
                }),
                ("tinted", |s| {
                    s.tint = Intensity::Tint(85);
                    s.accent = 4;
                }),
            ],
            ..AppSpec::new(
                "System Settings · Mock",
                (740.0, 624.0),
                Mock::default,
                view,
            )
        })
        .run();
}

#[cfg(test)]
#[path = "system_settings/tests.rs"]
mod tests;
