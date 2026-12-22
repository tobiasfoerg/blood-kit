//! Local-only mock of the Menu Bar pane. Nothing here reads or changes macOS.

use rune::{Color, El, Icon, TextStyle, col, el, icon, row, text};
use rune_macos_glass::{ButtonStyle, Glass};

pub(super) const STEPS: Icon = Icon {
    name: "menu-choice",
    view: 12.0,
    body: r#"<path d="M3.2 4.6 6 1.9l2.8 2.7M3.2 7.4 6 10.1l2.8-2.7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const TICK: Icon = Icon {
    name: "menu-check",
    view: 12.0,
    body: r#"<path d="M2.4 6.2 5 8.8 9.6 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const HIDE: [&str; 3] = ["In Full Screen Only", "Always", "Never"];
const RECENT: [&str; 4] = ["10", "15", "20", "5"];

/// Mock state for the Menu Bar pane. Zero values match the reference crop.
#[derive(Default)]
pub(super) struct Menu {
    auto_hide: usize,
    recent: usize,
    background: bool,
    hide_suggestions: bool,
    siri_off: bool,
    wifi_off: bool,
    focus_on: bool,
    extra: [bool; 3],
    clock_options: bool,
    library: bool,
}

fn label(g: Glass, copy: &str) -> El {
    text(copy)
        .font(TextStyle::new(13.0, 400.0))
        .color(g.ink())
        .grow(1.0)
}

fn note(g: Glass, copy: &str) -> El {
    text(copy)
        .font(TextStyle::new(11.0, 400.0))
        .color(g.secondary())
}

fn rule(g: Glass) -> El {
    row().w_full().pl(29.0).child(g.separator())
}

fn item(g: Glass, lead: El, kind: &str, copy: El, trailing: El) -> El {
    row()
        .w_full()
        .min_h(39.0)
        .center_y()
        .gap(5.0)
        .child(lead)
        .child(super::tile(g, kind))
        .child(copy)
        .child(trailing)
}

pub(super) fn steps(g: Glass) -> El {
    g.symbol(
        "chevron.up.chevron.down",
        13.0,
        rune_macos_glass::SymbolWeight::Semibold,
        g.ink(),
    )
    .unwrap_or_else(|| icon(&STEPS, 11.0).color(g.ink()).a11y_hidden())
}

fn check(
    g: Glass,
    key: &str,
    copy: &str,
    on: bool,
    change: impl Fn(&mut super::Mock, bool) + 'static,
) -> El {
    let ink = if g.accent().luminance() > 0.30 {
        Color::BLACK
    } else {
        Color::WHITE
    };
    let mark = el()
        .size(17.0, 17.0)
        .radius(4.5)
        .fill(if on {
            g.accent()
        } else {
            g.ink().alpha(if g.dark { 0.22 } else { 0.12 })
        })
        .center()
        .a11y_hidden()
        .child(if on {
            g.symbol(
                "checkmark",
                14.0,
                rune_macos_glass::SymbolWeight::Semibold,
                ink,
            )
            .unwrap_or_else(|| icon(&TICK, 11.0).color(ink).a11y_hidden())
        } else {
            el().a11y_hidden()
        });
    item(
        g,
        el().size(24.0, 24.0).center().child(mark),
        copy,
        label(g, copy).a11y_hidden(),
        el(),
    )
    .key(key)
    .role("checkbox")
    .label(copy)
    .checked(on)
    .radius(6.0)
    .focusable(true)
    .press_on_return()
    .focus_ring(3.0, 0.0, g.focus())
    .hover(g.ink().alpha(0.05))
    .press(g.ink().alpha(0.12))
    .on_press(move |s: &mut super::Mock| change(s, !on))
}

pub(super) fn pane(s: &super::Mock, g: Glass) -> El {
    let hide = g.choice_row(
        "menu-auto-hide",
        "Automatically hide and show the menu bar",
        "",
        &HIDE,
        s.menu.auto_hide,
        true,
        |s: &mut super::Mock, i| s.menu.auto_hide = i,
    );
    let recent = g.choice_row(
        "menu-recent",
        "Recent documents, applications, and servers",
        "",
        &RECENT,
        s.menu.recent,
        true,
        |s: &mut super::Mock, i| s.menu.recent = i,
    );
    let background = g.toggle(
        "menu-background",
        "Show menu bar background",
        s.menu.background,
        true,
        |s: &mut super::Mock, on| s.menu.background = on,
    );
    let suggestions = g.toggle(
        "menu-suggestions",
        "Show suggestions in Control Gallery",
        !s.menu.hide_suggestions,
        true,
        |s: &mut super::Mock, on| s.menu.hide_suggestions = !on,
    );

    let preferences = g
        .group("Menu Bar Options")
        .child(hide)
        .child(g.separator())
        .child(g.setting("Show menu bar background", "", background))
        .child(g.separator())
        .child(recent);
    let gallery = g.group("Control Gallery").child(g.setting(
        "Show suggestions in Control Gallery",
        "",
        suggestions,
    ));
    let heading = text("Menu Bar Controls")
        .font(TextStyle::new(13.0, 700.0))
        .color(g.ink())
        .pl(10.0)
        .pt(17.0);

    let pill = |w: f32, h: f32, r: f32| {
        el().w(w)
            .h(h)
            .radius(r)
            .fill(g.ink().alpha(0.10))
            .a11y_hidden()
    };
    let ghost = col()
        .w(100.0)
        .gap(5.0)
        .a11y_hidden()
        .child(
            row()
                .gap(5.0)
                .center_y()
                .child(pill(18.0, 16.0, 8.0))
                .child(pill(18.0, 16.0, 8.0))
                .child(pill(54.0, 16.0, 6.0)),
        )
        .child(
            row()
                .gap(5.0)
                .center_y()
                .child(pill(40.0, 36.0, 10.0))
                .child(
                    col()
                        .gap(5.0)
                        .child(pill(55.0, 15.0, 6.0))
                        .child(pill(28.0, 15.0, 6.0)),
                ),
        );
    let add_button = g.button(
        "menu-add-controls",
        if s.menu.library {
            "Done"
        } else {
            "Add Controls..."
        },
        ButtonStyle::Plain,
        true,
        |s: &mut super::Mock| s.menu.library = !s.menu.library,
    );
    let mut details = col()
        .grow(1.0)
        .gap(8.0)
        .child(
            col()
                .gap(1.0)
                .child(note(g, "System and app controls can be configured to"))
                .child(note(g, "appear in both Control Center and the menu bar.")),
        )
        .child(row().child(add_button));
    if s.menu.library {
        details = details.child(note(g, "The control library is local to this mock."));
    }
    let add = g.group("Add Controls").py(10.0).child(
        row()
            .w_full()
            .items_start()
            .gap(8.0)
            .child(details)
            .child(ghost),
    );

    let clock_label = if s.menu.clock_options {
        col()
            .gap(2.0)
            .child(label(g, "Clock"))
            .child(note(g, "24-hour time is on in this mock."))
    } else {
        label(g, "Clock")
    };
    let clock_button = g.button(
        "menu-clock-options",
        "Clock Options...",
        ButtonStyle::Plain,
        true,
        |s: &mut super::Mock| s.menu.clock_options = !s.menu.clock_options,
    );
    let clock = item(
        g,
        el().w(24.0),
        "Clock",
        clock_label,
        row().grow(1.0).child(el().grow(1.0)).child(clock_button),
    );
    let siri = check(
        g,
        "menu-siri",
        "Siri",
        !s.menu.siri_off,
        |s: &mut super::Mock, on| s.menu.siri_off = !on,
    );
    let wifi = check(
        g,
        "menu-wifi",
        "Wi-Fi",
        !s.menu.wifi_off,
        |s: &mut super::Mock, on| s.menu.wifi_off = !on,
    );
    let focus = check(
        g,
        "menu-focus",
        "Focus",
        s.menu.focus_on,
        |s: &mut super::Mock, on| s.menu.focus_on = on,
    );
    let mut controls = g
        .group("Menu Bar Control List")
        .child(clock)
        .child(rule(g))
        .child(siri)
        .child(rule(g))
        .child(wifi);
    for (i, name) in ["Bluetooth", "Battery", "AirDrop"].into_iter().enumerate() {
        let checked = s.menu.extra[i] ^ (i == 1);
        let control = check(
            g,
            &format!("menu-{name}"),
            name,
            checked,
            move |s: &mut super::Mock, on| s.menu.extra[i] = on ^ (i == 1),
        );
        controls = controls.child(rule(g)).child(control);
    }
    controls = controls.child(rule(g)).child(focus);

    col()
        .key("menu-pane")
        .w_full()
        .gap(10.0)
        .child(preferences)
        .child(gallery)
        .child(heading)
        .child(add)
        .child(controls)
}
