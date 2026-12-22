//! SF Symbols on rounded tiles, with the original line glyphs as a lazy fallback.
use super::*;
use rune::{LineCap, Shape, canvas};
use rune_macos_glass::SymbolWeight;

/// A colored tile family, sampled from Apple's Menu Bar reference where visible.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Tint {
    Blue,
    Green,
    Gray,
    Ink,
    Slate,
    Cyan,
    Red,
    Pink,
    Indigo,
    Purple,
    Frost,
}

fn tint(name: &str) -> Tint {
    match name {
        "Wi-Fi" | "Bluetooth" | "Network" | "VPN" | "Accessibility" | "Displays"
        | "Privacy & Security" => Tint::Blue,
        "Battery" => Tint::Green,
        "General" | "Menu Bar" | "Spotlight" | "Clock" | "Keyboard" | "Mouse" | "Trackpad" => {
            Tint::Gray
        }
        "Appearance" | "Desktop & Dock" => Tint::Ink,
        "Lock Screen" => Tint::Slate,
        "Wallpaper" => Tint::Cyan,
        "Notifications" => Tint::Red,
        "Sound" => Tint::Pink,
        "Focus" => Tint::Indigo,
        "Screen Time" => Tint::Purple,
        "Siri" | "AirDrop" => Tint::Frost,
        _ => Tint::Gray,
    }
}

fn colors(tint: Tint, contrast: bool) -> (u32, u32) {
    match (tint, contrast) {
        (Tint::Blue, false) => (0x3e8df7, 0x3982f1),
        (Tint::Blue, true) => (0x1f6fe0, 0x1458bd),
        (Tint::Green, false) => (0x6dcc6f, 0x63c164),
        (Tint::Green, true) => (0x2a9a46, 0x1e7d35),
        (Tint::Gray, false) => (0x9b9ba0, 0x8b8b90),
        (Tint::Gray, true) => (0x646469, 0x46464b),
        (Tint::Ink, _) => (0x0a0a0a, 0x000000),
        (Tint::Slate, false) => (0x3a3a42, 0x202027),
        (Tint::Slate, true) => (0x1e1e25, 0x09090d),
        (Tint::Cyan, false) => (0x5dc4eb, 0x54b8df),
        (Tint::Cyan, true) => (0x1681ad, 0x0f698e),
        (Tint::Red, false) => (0xff6259, 0xef3b36),
        (Tint::Red, true) => (0xd93731, 0xb32420),
        (Tint::Pink, false) => (0xff648b, 0xf23a65),
        (Tint::Pink, true) => (0xd92b59, 0xb01d43),
        (Tint::Indigo, false) => (0x7d6cf2, 0x5848d6),
        (Tint::Indigo, true) => (0x5744d1, 0x392ca4),
        (Tint::Purple, false) => (0xb47af4, 0x8850df),
        (Tint::Purple, true) => (0x8247d8, 0x5c2ea8),
        (Tint::Frost, _) => (0xfbfbfd, 0xe9e9ee),
    }
}

struct Paint {
    top: Color,
    bottom: Color,
    glyph: Color,
    border: Option<Color>,
}

fn monochrome(g: Glass) -> Paint {
    let (top, bottom, border) = match (g.dark, g.high_contrast) {
        (false, false) => (0x98989b, 0x77777b, None),
        (false, true) => (0x68686d, 0x47474c, Some(Color::BLACK.alpha(0.32))),
        (true, false) => (0x707077, 0x535359, None),
        (true, true) => (0x5c5c62, 0x3d3d43, Some(Color::WHITE.alpha(0.55))),
    };
    Paint {
        top: Color::srgb(top),
        bottom: Color::srgb(bottom),
        glyph: Color::WHITE,
        border,
    }
}

fn palette(name: &str, g: Glass) -> Paint {
    let family = tint(name);
    let (top, bottom) = colors(family, g.high_contrast);
    if family == Tint::Frost {
        let (glyph, top, bottom) = if name == "Siri" {
            (
                Color::srgb(if g.high_contrast { 0x17171b } else { 0x32333b }),
                0xffffff,
                0xededf0,
            )
        } else {
            (
                Color::srgb(if g.high_contrast { 0x0d64bd } else { 0x248ff5 }),
                top,
                bottom,
            )
        };
        return Paint {
            top: Color::srgb(top),
            bottom: Color::srgb(bottom),
            glyph,
            border: Some(Color::BLACK.alpha(if g.high_contrast { 0.32 } else { 0.10 })),
        };
    }
    let border = if g.high_contrast {
        Some(if g.dark {
            Color::WHITE.alpha(0.55)
        } else {
            Color::BLACK.alpha(0.34)
        })
    } else if g.dark && matches!(family, Tint::Ink | Tint::Slate) {
        Some(Color::WHITE.alpha(0.18))
    } else {
        None
    };
    Paint {
        top: Color::srgb(top),
        bottom: Color::srgb(bottom),
        glyph: Color::WHITE,
        border,
    }
}

/// Real SF Symbol names, preferred first, with older or related names as alternates.
fn candidates(name: &str) -> &'static [&'static str] {
    match name {
        "Wi-Fi" => &["wifi"],
        // Use generic radio waves when this lookup fails.
        "Bluetooth" => &["bluetooth"],
        "Network" => &["globe", "network"],
        "VPN" => &["network", "globe"],
        "Battery" => &["battery.100", "battery.100percent"],
        "General" => &["gearshape", "gearshape.fill"],
        DISPLAY => &["accessibility", "figure.stand"],
        APPEARANCE => &["circle.lefthalf.filled", "circle.lefthalf.fill"],
        "Desktop & Dock" => &["dock.rectangle", "rectangle.dock", "macwindow"],
        "Displays" => &["sun.max.fill", "sun.max"],
        MENU => &["switch.2"],
        "Siri" => &["siri", "waveform.circle.fill", "waveform.circle"],
        "Spotlight" => &["magnifyingglass"],
        "Wallpaper" => &["camera.macro", "photo"],
        "Notifications" => &["bell.badge.fill", "bell.badge", "bell.fill"],
        "Sound" => &[
            "speaker.wave.3.fill",
            "speaker.wave.2.fill",
            "speaker.wave.3",
        ],
        "Focus" => &["moon.fill", "moon"],
        "Screen Time" => &["hourglass", "timer"],
        "Lock Screen" => &["lock.fill", "lock"],
        "Privacy & Security" => &["hand.raised.fill", "hand.raised"],
        "Keyboard" => &["keyboard", "keyboard.fill"],
        "Mouse" => &["computermouse", "computermouse.fill"],
        "Trackpad" => &[
            "rectangle.and.hand.point.up.left",
            "rectangle.and.hand.point.up.left.fill",
        ],
        "Clock" => &["clock.fill", "clock"],
        // Prefer the system sharing glyph if the host offers one.
        "AirDrop" => &[
            "airdrop",
            "dot.radiowaves.left.and.right",
            "antenna.radiowaves.left.and.right",
        ],
        _ => &[],
    }
}

fn report_fallback(name: &str, colored: bool) {
    if std::env::var_os("GLASS_SYMBOL_TRACE").is_none() {
        return;
    }
    thread_local! {
        static TRACED: std::cell::RefCell<std::collections::HashSet<String>> =
            std::cell::RefCell::new(std::collections::HashSet::new());
    }
    let key = format!("{name}|{colored}");
    let fresh = TRACED.with(|seen| seen.borrow_mut().insert(key));
    if fresh {
        eprintln!("tile {name} (colored={colored}): vector fallback, no SF Symbol available");
    }
}

fn fallback(name: &str, ink: Color) -> El {
    let path = match name {
        "Wi-Fi" => "M1 5Q8 0 15 5 M3 8Q8 4 13 8 M5 11Q8 8 11 11 M8 13v.2",
        "Bluetooth" => "M8 7v2 M5 5Q2 8 5 11 M11 5Q14 8 11 11 M3 2Q-2 8 3 14 M13 2Q18 8 13 14",
        "Network" | "VPN" => {
            "M1 8a7 7 0 1 1 14 0a7 7 0 1 1-14 0 M1 8H15 M8 1C3 5 3 11 8 15C13 11 13 5 8 1 M4 3H12M4 13H12"
        }
        "Battery" => "M2 5H13V11H2Z M15 7v2 M4 8H10",
        "General" | "Clock" => "M1 8a7 7 0 1 1 14 0a7 7 0 1 1-14 0 M8 3V8L11 10",
        DISPLAY => "M1 8a7 7 0 1 1 14 0a7 7 0 1 1-14 0 M8 4v.4 M4 6H12 M8 6V9L6 12 M8 9L10 12",
        "Desktop & Dock" => "M1 3H15V13H1Z M3 11H13",
        "Displays" => {
            "M4 8a4 4 0 1 1 8 0a4 4 0 1 1-8 0 M8 1V2M8 14V15M1 8H2M14 8H15M3 3L4 4M12 12L13 13M3 13L4 12M12 4L13 3"
        }
        MENU => "M2 2H14V6H2ZM2 10H14V14H2ZM5 4H4M12 12H11",
        "Spotlight" => "M2 6a5 5 0 1 1 10 0a5 5 0 1 1-10 0 M11 10L15 14",
        "Wallpaper" => "M1 13L6 6 10 11 13 8 15 13Z M11 4a1 1 0 1 1 2 0a1 1 0 1 1-2 0",
        "Notifications" => "M2 12Q4 10 4 6Q4 2 8 2Q12 2 12 6Q12 10 14 12Z M7 14H9",
        "Sound" => "M1 6H4L8 3V13L4 10H1Z M11 5Q14 8 11 11M13 3Q18 8 13 13",
        "Focus" => "M8 1C-3 3 2 18 12 14L15 10Q7 11 8 1Z",
        "Keyboard" => "M1 4H15V13H1Z M4 7H5M8 7H9M12 7H13M5 10H11",
        "Lock Screen" | "Privacy & Security" => "M3 7H13V14H3Z M5 7V4A3 3 0 0 1 11 4V7 M8 10V11",
        "Screen Time" => "M4 2H12V4L5 12V14H11V12L4 4Z",
        _ => "M2 8a6 6 0 1 1 12 0a6 6 0 1 1-12 0 M5 8a3 3 0 1 1 6 0a3 3 0 1 1-6 0",
    };
    let shape = if name == APPEARANCE {
        Shape::new()
            .fill_svg("M8 1a7 7 0 1 0 0 14Z", ink)
            .stroke_svg("M8 1a7 7 0 0 1 0 14", 1.3, LineCap::Round, ink)
    } else {
        Shape::new().stroke_svg(path, 1.3, LineCap::Round, ink)
    };
    canvas(shape).size(16.0, 16.0)
}

pub(super) fn sidebar_tile(mut g: Glass, name: &str, style: usize) -> El {
    let paint = match style {
        0 => palette(name, g),
        1 => {
            g.dark = true;
            monochrome(g)
        }
        3 => {
            let mut paint = monochrome(g);
            let accent = g.accent();
            paint.top = accent;
            paint.bottom = accent.mix(Color::BLACK, 0.12);
            paint.glyph = if paint.bottom.luminance() > 0.18 {
                Color::BLACK
            } else {
                Color::WHITE
            };
            paint
        }
        _ => monochrome(g),
    };
    draw(g, name, style == 0, paint)
}

pub(super) fn tile(g: Glass, name: &str) -> El {
    draw(g, name, true, palette(name, g))
}

fn draw(g: Glass, name: &str, colored: bool, paint: Paint) -> El {
    let mut glyph = None;
    for symbol in candidates(name) {
        if let Some(el) = g.symbol(symbol, 16.0, SymbolWeight::Regular, paint.glyph) {
            glyph = Some(el);
            break;
        }
    }
    let glyph = glyph.unwrap_or_else(|| {
        report_fallback(name, colored);
        fallback(name, paint.glyph)
    });
    let shadow = match (g.dark, g.high_contrast) {
        (false, false) => 0.18,
        (false, true) => 0.28,
        (true, false) => 0.34,
        (true, true) => 0.48,
    };
    let mut tile = el()
        .size(20.0, 20.0)
        .center()
        .radius(5.0)
        .gradient(paint.top, paint.bottom)
        .shadow(0.5, 1.5, Color::BLACK.alpha(shadow))
        .a11y_hidden()
        .child(glyph);
    if let Some(border) = paint.border {
        tile = tile.border(1.0, border);
    }
    tile
}
