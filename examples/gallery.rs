//! A palette browser and preferences pane sharing the same window chrome.
mod support;
use rune::{AppSpec, Color, Cx, El, Icon, TextStyle, col, el, row, text};
use rune_macos_glass::{
    ButtonStyle::*, Destination, Glass, Intensity, PageScroll, WindowStyle, rune,
};

const GRID: Icon = Icon {
    name: "palettes",
    view: 20.0,
    body: r#"<g stroke="currentColor" fill="none" stroke-width="1.5"><rect x="2" y="2" width="6" height="6" rx="1.5"/><rect x="12" y="2" width="6" height="6" rx="1.5"/><rect x="2" y="12" width="6" height="6" rx="1.5"/><rect x="12" y="12" width="6" height="6" rx="1.5"/></g>"#,
};
const HEART: Icon = Icon {
    name: "favorites",
    view: 20.0,
    body: r#"<path d="M10 17 Q1 11 1 7 A4.6 4.6 0 0 1 10 5 A4.6 4.6 0 0 1 19 7 Q19 11 10 17Z" fill="none" stroke="currentColor" stroke-width="1.6"/>"#,
};
const SLIDERS: Icon = Icon {
    name: "preferences",
    view: 20.0,
    body: r#"<path d="M2 5h4m4 0h8M2 10h10m4 0h2M2 15h4m4 0h8" stroke="currentColor" stroke-width="1.5"/><g stroke="currentColor" fill="none" stroke-width="1.4"><circle cx="8" cy="5" r="2"/><circle cx="14" cy="10" r="2"/><circle cx="8" cy="15" r="2"/></g>"#,
};

const PALETTES: [(&str, [u32; 5]); 4] = [
    (
        "Tide pool",
        [0x12283d, 0x185773, 0x259893, 0x86d8bf, 0xe9f3da],
    ),
    (
        "Apricot",
        [0x742852, 0xba4258, 0xf47558, 0xffb066, 0xffdfad],
    ),
    (
        "After hours",
        [0x211c42, 0x46337e, 0x6959c7, 0xa999ec, 0xffcee2],
    ),
    (
        "High desert",
        [0x51362b, 0x9c5e40, 0xcc9559, 0xe6cb9a, 0x859985],
    ),
];

#[derive(Default)]
struct Gallery {
    page: usize,
    scroll: PageScroll,
    saved: [bool; 4],
    query: rune::TextEdit,
    intensity: Intensity,
    show_codes: bool,
    preview_dark: Option<bool>,
}

fn browser(s: &Gallery, g: Glass) -> El {
    let mut body = col().key("browser").w_full().gap(10.0);
    let mut count = 0;
    let query = s.query.text.trim().to_lowercase();
    for (i, (name, colors)) in PALETTES.into_iter().enumerate() {
        if (s.page == 1 && !s.saved[i]) || !name.to_lowercase().contains(&query) {
            continue;
        }
        count += 1;
        let swatches = row().grow(1.0).gap(3.0).children(colors.map(|rgb| {
            let mut swatch = el()
                .grow(1.0)
                .h(54.0)
                .radius(9.0)
                .center()
                .fill(Color::srgb(rgb))
                .role("img")
                .label(format!("#{rgb:06X}"));
            if s.show_codes {
                swatch = swatch.child(
                    text(format!("{rgb:06X}"))
                        .a11y_hidden()
                        .font(TextStyle::new(10.0, 600.0))
                        .color(Color::WHITE)
                        .fill(Color::BLACK.alpha(0.85))
                        .padding(3.0)
                        .radius(4.0),
                );
            }
            swatch
        }));
        let saved = s.saved[i];
        let action = if saved { "Remove" } else { "Save" };
        let button = g
            .button(
                &format!("save-{i}"),
                action,
                if saved { Plain } else { Primary },
                true,
                move |s: &mut Gallery| s.saved[i] = !s.saved[i],
            )
            .label(format!("{action} {name}"));
        body = body.child(
            row()
                .key(name)
                .w_full()
                .gap(12.0)
                .center_y()
                .padding(12.0)
                .fill(g.ink().alpha(0.055))
                .radius(11.0)
                .child(
                    text(name)
                        .w(86.0)
                        .font(rune::tok::type_::TITLE)
                        .color(g.ink()),
                )
                .child(swatches)
                .child(el().w(78.0).center().child(button)),
        );
    }
    if count == 0 {
        body = body.child(
            col().key("empty").w_full().py(24.0).center().child(
                text(if s.query.text.is_empty() {
                    "Save a palette to see it here."
                } else {
                    "No results"
                })
                .color(g.secondary()),
            ),
        );
    }
    body
}

fn preferences(s: &Gallery, g: Glass) -> El {
    let codes = g.toggle_row(
        "codes",
        "Show color values",
        "Display hexadecimal values on each swatch.",
        s.show_codes,
        true,
        |s: &mut Gallery, on| s.show_codes = on,
    );
    let reset = g.button(
        "reset",
        "Clear favorites",
        Destructive,
        s.saved.contains(&true),
        |s: &mut Gallery| s.saved.fill(false),
    );
    g.form([
        g.appearance("glass", |s: &mut Gallery, value| s.intensity = value),
        g.section(
            "Library",
            [
                codes,
                g.setting(
                    "Favorites",
                    "Remove all saved palettes from this session.",
                    reset,
                ),
            ],
        ),
    ])
    .max_w(620.0)
}

fn view(s: &Gallery, cx: &mut Cx<Gallery>) -> El {
    let mut g = Glass::system(cx).with_intensity(s.intensity);
    if let Some(dark) = s.preview_dark {
        g.dark = dark;
        g.opaque = true;
    }
    let pages = [
        Destination::new("All palettes", "All palettes").icon("square.grid.2x2", &GRID),
        Destination::new("Favorites", "Favorites").icon("heart", &HEART),
        Destination::new("Settings", "Settings").icon("slider.horizontal.3", &SLIDERS),
    ];
    let nav = g.destination_list(
        "library",
        "Palette browser",
        &pages,
        s.page,
        |s: &mut Gallery, page| s.page = page,
    );
    let (tools, body) = if s.page == 2 {
        (el().key("settings-tools"), preferences(s, g))
    } else {
        let search = g.search("query", "Search palettes", &s.query, |s: &mut Gallery| {
            &mut s.query
        });
        (search.w(206.0).key("search-tools"), browser(s, g))
    };
    let title = ["All palettes", "Favorites", "Settings"][s.page];
    g.workspace(
        nav,
        title,
        tools,
        s.scroll.detail(&format!("detail-{}", s.page), body),
    )
}

fn main() {
    WindowStyle::Workspace
        .app(AppSpec::<Gallery> {
            min_size: Some((820.0, 470.0)),
            scenes: &[
                ("light", |s| s.preview_dark = Some(false)),
                ("dark", |s| {
                    s.preview_dark = Some(true);
                    s.show_codes = true;
                    s.saved[1] = true;
                }),
                ("settings", |s| {
                    s.page = 2;
                    s.saved[0] = true;
                }),
            ],
            ..AppSpec::new(
                "Palette Studio",
                support::size((880.0, 490.0), (820.0, 470.0), (1160.0, 660.0)),
                Gallery::default,
                view,
            )
        })
        .run();
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Runtime};

    fn click(rt: &mut Runtime<Gallery>, key: &str) {
        let (x, y) = rt.find(key).unwrap_or_else(|| panic!("missing {key}"));
        assert!(
            (0.0..820.0).contains(&x) && (0.0..470.0).contains(&y),
            "{key} at {x},{y}"
        );
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
    }

    #[test]
    fn favorites_persist_across_views_until_cleared() {
        let mut rt = Runtime::new(
            Gallery::default(),
            view,
            (820.0, 470.0),
            Env::new(false, 1.0),
        );
        rt.frame(0.0);
        click(&mut rt, "save-3");
        click(&mut rt, "Favorites");
        assert!(rt.find("save-3").is_some());
        assert!(rt.find("save-0").is_none());
        click(&mut rt, "Settings");
        click(&mut rt, "reset");
        click(&mut rt, "Favorites");
        assert!(rt.find("save-3").is_none());
    }

    #[test]
    fn both_compositions_pass_runes_accessibility_audit() {
        for dark in [false, true] {
            for settings in [false, true] {
                let state = Gallery {
                    page: if settings { 2 } else { 0 },
                    ..Gallery::default()
                };
                let mut rt = Runtime::new(state, view, (820.0, 470.0), Env::new(dark, 2.0));
                rt.frame(0.0);
                assert_eq!(
                    rt.system_materials().len(),
                    usize::from(cfg!(target_os = "macos"))
                );
                let issues = rt.a11y_audit();
                assert!(
                    issues.is_empty(),
                    "dark={dark}, settings={settings}: {issues:?}"
                );
                rt.set_system_reduced_transparency(true);
                rt.frame(0.016);
                assert!(rt.system_materials().is_empty());
                assert!(rt.a11y_audit().is_empty());
            }
        }
    }
}
