use super::*;
use rune::{Shape, canvas};

const COLORS: [(&str, u32); 9] = [
    ("Multicolor", 0x087aff),
    ("Blue", 0x087aff),
    ("Purple", 0x984394),
    ("Pink", 0xf44b96),
    ("Red", 0xdf383d),
    ("Orange", 0xf77e15),
    ("Yellow", 0xffc329),
    ("Green", 0x68b843),
    ("Graphite", 0x969696),
];

pub(super) fn accent(index: usize, dark: bool) -> Color {
    Color::srgb(if dark && index < 2 {
        0x2995ff
    } else {
        COLORS[index].1
    })
}

fn label(g: Glass, name: &str) -> El {
    text(name).font(TextStyle::new(13.0, 400.0)).color(g.ink())
}

fn choice(
    g: Glass,
    key: &str,
    name: &str,
    active: bool,
    change: impl Fn(&mut Mock) + 'static,
) -> El {
    col()
        .key(key)
        .role("button")
        .label(name)
        .a11y_selected(active)
        .focusable(true)
        .press_on_return()
        .focus_ring(3.0, 1.0, g.focus())
        .radius(7.0)
        .hover(g.ink().alpha(0.045))
        .press(g.ink().alpha(0.09))
        .on_press(change)
}

fn caption(g: Glass, name: &str, active: bool) -> El {
    text(name)
        .font(TextStyle::new(11.0, if active { 600.0 } else { 410.0 }))
        .color(if active { g.ink() } else { g.secondary() })
        .a11y_hidden()
}

fn miniature(dark: bool) -> El {
    let c = Color::srgb;
    let (a, b, window) = if dark {
        (0x392795, 0x0b163f, 0x15151c)
    } else {
        (0xe4ddca, 0x70b0e8, 0xf5f6fa)
    };
    let ridge = Shape::new()
        .fill_svg(
            "M0 35L41 0H69V12Q30 13 0 42Z",
            c(if dark { 0x28377e } else { 0x578fc5 }),
        )
        .fill_svg(
            "M0 35Q38 7 69 5V11Q34 16 0 39Z",
            c(if dark { 0x091644 } else { 0x16478f }),
        );
    el().size(68.0, 44.0)
        .gradient(c(a), c(b))
        .child(canvas(ridge).absolute(0.0, 0.0).size(68.0, 44.0))
        .child(
            el().absolute(3.0, 7.0)
                .size(38.0, 13.0)
                .radius(3.0)
                .fill(c(if dark { 0x242968 } else { 0xb9d3e6 }))
                .child(
                    el().absolute(2.0, 2.0)
                        .size(34.0, 5.0)
                        .radius(1.0)
                        .fill(c(0x087fff)),
                ),
        )
        .child(
            row()
                .absolute(14.0, 24.0)
                .size(64.0, 31.0)
                .radius(7.0)
                .fill(c(window))
                .shadow(0.0, 3.0, Color::BLACK.alpha(0.34))
                .padding(8.0)
                .gap(4.0)
                .children(
                    [0xf56966, 0xffc029, 0x38c454]
                        .map(|rgb| el().size(6.0, 6.0).radius(3.0).fill(c(rgb))),
                ),
        )
}

fn modes(s: &Mock, g: Glass) -> El {
    let mut group = row()
        .w_full()
        .py(10.0)
        .gap(8.0)
        .child(label(g, "Appearance"))
        .child(el().grow(1.0));
    for (mode, name) in [
        (Mode::Light, "Light"),
        (Mode::Dark, "Dark"),
        (Mode::Auto, "Auto"),
    ] {
        let active = s.mode == mode;
        let mut picture = miniature(mode == Mode::Dark);
        if mode == Mode::Auto {
            picture = picture.child(
                el().absolute(34.0, 0.0)
                    .size(34.0, 44.0)
                    .clip_rounded(0.1)
                    .child(miniature(true).absolute(-34.0, 0.0)),
            );
        }
        let preview = el()
            .size(74.0, 50.0)
            .radius(8.0)
            .center()
            .border(
                3.0,
                if active {
                    g.accent()
                } else {
                    Color::TRANSPARENT
                },
            )
            .child(picture.clip_rounded(5.0).a11y_hidden());
        group = group.child(
            choice(g, name, name, active, move |s| s.mode = mode)
                .child(preview)
                .child(row().w_full().center().child(caption(g, name, active))),
        );
    }
    group
}

// Generate the foreground once; layered noise gives the trees a leafy silhouette.
// No network images, platform artwork or bundled reference assets.
fn grove() -> rune::Pixels {
    thread_local! {
        static TREES:rune::Pixels={
            let noise=|x:i32,y:i32| {
                let a=(x as u32).wrapping_mul(374761393).wrapping_add((y as u32).wrapping_mul(668265263));
                ((a^(a>>13)).wrapping_mul(1274126177)>>24) as f32/255.0
            };
            let mut pixels=Vec::with_capacity(536*304*4);
            for y in 0..304 {
                for x in 0..536 {
                    let fine=noise(x,y);
                    let cluster=noise(x/4,y/4);
                    let wave=(x as f32*0.08).sin()+(x as f32*0.029).cos();
                    let canopy=(96.0+x as f32*0.65).min(251.0-(x-264).max(0) as f32*0.18)
                        +wave*8.0+cluster*14.0+fine*10.0;
                    let depth=y as f32-canopy;
                    if depth<0.0 || (x>226 && x<305 && (x-265).abs()<(y-239)/2) {
                        pixels.extend([0,0,0,0]);continue;
                    }
                    let sun=(1.0-depth/110.0).clamp(0.1,1.0);
                    let v=(fine*0.55+cluster*0.45)*(0.4+sun)*(1.0+wave*0.17);
                    pixels.extend([(19.0+85.0*v) as u8,(34.0+98.0*v) as u8,(12.0+30.0*v) as u8,255]);
                }
            }
            rune::Pixels::from_rgba(536,304,pixels)
        };
    }
    TREES.with(Clone::clone)
}

// Original stylized hill and pavilion, with an in-window tint sample.
fn landscape(g: Glass) -> El {
    let c = Color::srgb;
    let mut art = Shape::new()
        .fill_svg("M0 86Q65 44 131 103T268 81V156H0Z", c(0x679371))
        .fill_svg("M0 89Q41 55 130 116Q208 80 268 85V155H0Z", c(0x335c3b))
        .fill_svg("M0 110L103 122L151 115L268 106V156H0Z", c(0x709342))
        .fill_svg("M90 154L130 119H135L170 154Z", c(0xaaa99b))
        .fill_svg("M144 86Q159 33 220 0H268V91Q194 89 144 106Z", c(0x234d69));
    for i in 0..4 {
        let y = 62 + i * 13;
        art = art.fill_svg(
            &format!(
                "M147 {y}Q165 {} 268 {}V{}Q172 {} 147 {}Z",
                y - 40,
                y - 66,
                y - 56,
                y - 36,
                y + 5
            ),
            c(0xf1eddd),
        );
    }
    let level = match g.intensity {
        Intensity::System => 0.0,
        Intensity::Tint(v) => f32::from(v) / 100.0,
    };
    let wash = if g.dark { c(0x212230) } else { Color::WHITE };
    let glyph = |name, fallback: &str| {
        g.symbol(name, 21.0, SymbolWeight::Regular, g.ink())
            .unwrap_or_else(|| label(g, fallback).a11y_hidden())
    };
    let chip = |width, content: El| {
        row()
            .w(width)
            .h(36.0)
            .center()
            .radius(18.0)
            .border_gradient(1.0, Color::WHITE.alpha(0.85), Color::WHITE.alpha(0.25))
            .shadow(1.0, 4.0, Color::BLACK.alpha(0.12))
            .fill(wash.alpha(if g.opaque { 1.0 } else { 0.20 + 0.78 * level }))
            .a11y_hidden()
            .child(content)
    };
    col()
        .size(268.0, 180.0)
        .clip_rounded(16.0)
        .gradient(c(0x84bdee), c(0xf7fcff))
        .child(
            canvas(art)
                .absolute(0.0, 0.0)
                .size(268.0, 154.0)
                .a11y_hidden(),
        )
        .child(
            el().absolute(0.0, 0.0)
                .size(268.0, 152.0)
                .pixels(&grove())
                .a11y_hidden(),
        )
        .child(
            row()
                .absolute(8.0, 8.0)
                .gap(6.0)
                .child(chip(
                    72.0,
                    row()
                        .center_y()
                        .gap(12.0)
                        .child(glyph("square.and.arrow.up", "↑"))
                        .child(glyph("ellipsis", "•••")),
                ))
                .child(chip(36.0, glyph("square.on.square", "▢")))
                .child(chip(
                    132.0,
                    row()
                        .w_full()
                        .pl(13.0)
                        .center_y()
                        .gap(6.0)
                        .child(g.magnifier(16.0, g.secondary()))
                        .child(
                            text("Search")
                                .font(TextStyle::new(14.0, 400.0))
                                .color(g.secondary()),
                        ),
                )),
        )
        .child(
            row()
                .absolute(0.0, 152.0)
                .size(268.0, 50.0)
                .px(15.0)
                .pt(6.0)
                .fill(wash)
                .child(
                    text("Welcome to the park")
                        .font(TextStyle::new(15.0, 620.0))
                        .color(g.ink()),
                ),
        )
        .key("park-preview")
        .role("group")
        .label("Window tint preview")
}

fn glass(s: &Mock, g: Glass) -> El {
    let endpoint = |solid: bool| {
        if let Some(symbol) = g.symbol(
            if solid {
                "rectangle.on.rectangle.fill"
            } else {
                "rectangle.on.rectangle"
            },
            16.0,
            SymbolWeight::Regular,
            g.secondary(),
        ) {
            return symbol;
        }
        el().size(16.0, 14.0)
            .a11y_hidden()
            .children([0.0, 3.0].map(|x| {
                el().absolute(x, x)
                    .size(12.0, 9.0)
                    .radius(3.0)
                    .border(1.0, g.secondary())
                    .fill(if solid {
                        g.secondary()
                    } else {
                        Color::TRANSPARENT
                    })
            }))
    };
    let slider = row()
        .w_full()
        .center_y()
        .gap(6.0)
        .child(endpoint(false))
        .child(g.tint_slider("glass", |s: &mut Mock, t| s.tint = t))
        .child(endpoint(true));
    let mut leading = col().gap(8.0).child(label(g, "Liquid Glass"));
    if s.solid || s.contrast {
        leading = leading.child(caption(g, "Solid", false));
    }
    row()
        .w_full()
        .pt(10.0)
        .pb(5.0)
        .child(leading)
        .child(el().grow(1.0))
        .child(col().w(268.0).gap(4.0).child(landscape(g)).child(slider))
}

fn swatch(i: usize) -> El {
    if i != 0 {
        return el()
            .size(24.0, 24.0)
            .radius(12.0)
            .fill(Color::srgb(COLORS[i].1));
    }
    let mut wheel = Shape::new();
    for n in 0..36 {
        let angle = n as f32 * std::f32::consts::TAU / 36.0;
        let (y, x) = angle.sin_cos();
        let (v, u) = (angle + 0.20).sin_cos();
        let stops = [
            0xff425b, 0xff9a22, 0xffdf25, 0x4ab661, 0x03c5fe, 0x3260ff, 0xa452e6, 0xff425b,
        ];
        let pos = n as f32 * 7.0 / 36.0;
        let k = pos.floor() as usize;
        let color = Color::srgb(stops[k]).mix(Color::srgb(stops[k + 1]), pos.fract());
        wheel = wheel.fill_svg(
            &format!(
                "M12 12L{} {}L{} {}Z",
                12.0 + 12.0 * x,
                12.0 + 12.0 * y,
                12.0 + 12.0 * u,
                12.0 + 12.0 * v
            ),
            color,
        );
    }
    canvas(wheel).size(24.0, 24.0)
}

fn colors(g: Glass, selected: usize, folder: bool) -> El {
    let key = if folder { "folder" } else { "accent" };
    let mut strip = row()
        .w_full()
        .pt(6.0)
        .pb(9.0)
        .gap(4.0)
        .child(label(g, if folder { "Folder color" } else { "Color" }).pt(4.0))
        .child(el().grow(1.0));
    for (i, (name, _)) in COLORS.iter().enumerate() {
        let active = i == selected;
        let mut control = choice(
            g,
            &format!("{key}-{i}"),
            &format!("{name} {key}"),
            active,
            move |s| if folder { s.folder = i } else { s.accent = i },
        )
        .size(32.0, if folder { 32.0 } else { 45.0 })
        .child(
            el().size(32.0, 32.0)
                .center()
                .radius(16.0)
                .border(
                    2.5,
                    if active {
                        g.accent()
                    } else {
                        Color::TRANSPARENT
                    },
                )
                .child(swatch(i).a11y_hidden()),
        );
        if active && !folder {
            control = control.child(
                row()
                    .absolute(-20.0, 32.0)
                    .size(72.0, 13.0)
                    .center()
                    .child(caption(g, name, false)),
            );
        }
        strip = strip.child(control);
    }
    strip
}

pub(super) fn highlight(name: &str) -> Option<Color> {
    COLORS
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(_, rgb)| Color::srgb(*rgb))
}

fn picker(
    g: Glass,
    key: &'static str,
    selected: &'static str,
    items: &'static [&'static str],
    set: fn(&mut Mock, &'static str),
) -> El {
    row()
        .key(key)
        .role("button")
        .label(format!("{selected}, {key}"))
        .center_y()
        .h(26.0)
        .gap(12.0)
        .focusable(true)
        .press_on_return()
        .radius(6.0)
        .focus_ring(3.0, 1.0, g.focus())
        .hover(g.ink().alpha(0.05))
        .press(g.ink().alpha(0.12))
        .children((key == "Text highlight color").then(|| {
            let color = highlight(selected);
            el().size(16.0, 16.0)
                .radius(8.0)
                .gradient(
                    color.unwrap_or(Color::srgb(0xb1a8da)),
                    color.unwrap_or(Color::srgb(0xee999f)),
                )
                .a11y_hidden()
        }))
        .child(label(g, selected))
        .child(
            el().size(20.0, 20.0)
                .radius(10.0)
                .center()
                .fill(g.ink().alpha(0.08))
                .child(menu::steps(g)),
        )
        .on_press(move |_: &mut Mock, tx: &mut Tx| {
            let menu = PopupMenu::picker(items.iter().map(|&name| (name, name)), selected);
            tx.popup_menu(menu, key, move |s: &mut Mock, choice, _| {
                if let Some(&v) = items.iter().find(|&&name| Some(name) == choice) {
                    set(s, v);
                }
            });
        })
}

fn styles(s: &Mock, g: Glass) -> El {
    let mut strip = row()
        .w_full()
        .py(10.0)
        .gap(16.0)
        .child(label(g, "Icon & widget style"))
        .child(el().grow(1.0));
    for (i, name) in ["Default", "Dark", "Clear", "Tinted"]
        .into_iter()
        .enumerate()
    {
        let active = s.icons == i;
        let tile = el()
            .size(30.0, 30.0)
            .radius(8.0)
            .gradient(
                [
                    Color::srgb(0x008df9),
                    Color::BLACK,
                    Color::srgb(0xa6a7ab),
                    g.accent(),
                ][i],
                if i == 1 {
                    Color::srgb(0x363639)
                } else {
                    Color::srgb(0x9ed8fa)
                },
            )
            .center()
            .child(
                g.symbol("cloud.sun.fill", 22.0, SymbolWeight::Regular, Color::WHITE)
                    .unwrap_or_else(|| text("☁").color(Color::WHITE).a11y_hidden()),
            );
        strip = strip.child(
            choice(g, &format!("style-{i}"), name, active, move |s| s.icons = i)
                .w(38.0)
                .child(
                    el().size(38.0, 38.0)
                        .radius(11.0)
                        .center()
                        .border(if active { 2.5 } else { 0.0 }, g.accent())
                        .child(tile),
                )
                .child(row().w_full().center().child(caption(g, name, false))),
        );
    }
    strip
}

pub(super) fn pane(s: &Mock, g: Glass) -> El {
    let highlight = picker(
        g,
        "Text highlight color",
        s.highlight,
        &[
            "Automatic",
            "Blue",
            "Purple",
            "Pink",
            "Red",
            "Orange",
            "Yellow",
            "Green",
            "Graphite",
        ],
        |s, v| s.highlight = v,
    );
    let size = picker(
        g,
        "Sidebar icon size",
        s.sidebar_size,
        &["Small", "Medium", "Large"],
        |s, v| s.sidebar_size = v,
    );
    let wallpaper = g.toggle(
        "wallpaper",
        "Tint window background with wallpaper color",
        s.wallpaper,
        true,
        |s: &mut Mock, on| s.wallpaper = on,
    );
    col()
        .w_full()
        .gap(10.0)
        .pb(20.0)
        .child(
            g.group("Appearance")
                .child(modes(s, g))
                .child(g.separator())
                .child(glass(s, g)),
        )
        .child(
            text("Theme")
                .font(TextStyle::new(13.0, 600.0))
                .color(g.ink())
                .pt(19.0)
                .pl(10.0),
        )
        .child(
            g.group("Theme")
                .child(colors(g, s.accent, false))
                .child(g.separator())
                .child(g.setting("Text highlight color", "", highlight)),
        )
        .child(
            g.group("Icons")
                .child(styles(s, g))
                .child(g.separator())
                .child(colors(g, s.folder, true)),
        )
        .child(
            g.group("Windows")
                .child(g.setting("Sidebar icon size", "", size))
                .child(g.separator())
                .child(g.setting("Tint window background with wallpaper color", "", wallpaper)),
        )
}
