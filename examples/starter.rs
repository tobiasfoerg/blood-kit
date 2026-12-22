//! A complete consumer using only the kit and its Rune re-export.
use rune_macos_glass::{
    ButtonStyle, Destination, Glass, PageScroll, WindowStyle,
    rune::{AppSpec, Cx, El, TextEdit},
};

#[derive(Default)]
struct Settings {
    query: TextEdit,
    page: usize,
    scroll: PageScroll,
    alerts: bool,
    sound: bool,
    weekly: bool,
    day: usize,
}

fn view(s: &Settings, cx: &mut Cx<Settings>) -> El {
    let g = Glass::system(cx);
    let pages = [
        Destination::new("Notifications", "Notifications").symbol("bell"),
        Destination::new("Email", "Email").symbol("envelope"),
    ];
    let nav = g.destinations(
        "search",
        "Settings",
        &pages,
        s.page,
        &s.query,
        |s: &mut Settings| &mut s.query,
        |s: &mut Settings, page| s.page = page,
    );
    let tools = g.button(
        "reset",
        "Reset",
        ButtonStyle::Plain,
        s.alerts || s.sound || s.weekly || s.day != 0,
        |s: &mut Settings| {
            s.alerts = false;
            s.sound = false;
            s.weekly = false;
            s.day = 0;
        },
    );
    let (title, body) = if s.page == 1 {
        (
            "Email",
            g.section(
                "Digest",
                [
                    g.checkbox_row(
                        "weekly",
                        "Weekly summary",
                        "",
                        s.weekly,
                        true,
                        |s: &mut Settings, on| s.weekly = on,
                    ),
                    g.choice_row(
                        "day",
                        "Delivery day",
                        "",
                        &["Monday", "Wednesday", "Friday"],
                        s.day,
                        s.weekly,
                        |s: &mut Settings, day| s.day = day,
                    ),
                ],
            ),
        )
    } else {
        (
            "Notifications",
            g.section(
                "Messages",
                [
                    g.toggle_row(
                        "alerts",
                        "Desktop alerts",
                        "",
                        s.alerts,
                        true,
                        |s: &mut Settings, on| s.alerts = on,
                    ),
                    g.toggle_row(
                        "sound",
                        "Play a sound",
                        "Requires desktop alerts.",
                        s.sound,
                        s.alerts,
                        |s: &mut Settings, on| s.sound = on,
                    ),
                ],
            ),
        )
    };
    g.workspace(
        nav,
        title,
        tools,
        s.scroll.detail(&format!("detail-{}", s.page), body),
    )
}

fn main() {
    let spec = AppSpec {
        min_size: Some((540.0, 300.0)),
        ..AppSpec::new("Preferences", (620.0, 420.0), Settings::default, view)
    };
    WindowStyle::Workspace.app(spec).run();
}

#[cfg(test)]
#[path = "support/starter_tests.rs"]
mod tests;
