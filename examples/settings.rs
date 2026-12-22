//! Preferences take effect immediately in this window. No system settings change.
mod support;
use rune_macos_glass::{
    ButtonStyle, Glass, Intensity, WindowStyle,
    rune::{AppSpec, Cx, El, el, row},
};

#[derive(Default, PartialEq)]
struct Delivery {
    alerts: bool,
    sound: bool,
    digest: bool,
    intensity: Intensity,
}

#[derive(Default)]
struct Preferences {
    options: Delivery,
    pane: usize,
    preview_dark: Option<bool>,
}

fn notifications(s: &Delivery, g: Glass) -> El {
    let alerts = g.toggle_row(
        "alerts",
        "Desktop alerts",
        "Show a banner for new messages.",
        s.alerts,
        true,
        |s: &mut Preferences, on| s.options.alerts = on,
    );
    let sound = g.toggle_row(
        "sound",
        "Play a sound",
        "",
        s.sound,
        s.alerts,
        |s: &mut Preferences, on| s.options.sound = on,
    );
    let digest = g.toggle_row(
        "digest",
        "Daily summary",
        "Collect unread messages each morning.",
        s.digest,
        true,
        |s: &mut Preferences, on| s.options.digest = on,
    );
    g.form([
        g.section("Messages", [alerts, sound]),
        g.section("Email", [digest]),
    ])
    .key("notifications")
}

fn view(s: &Preferences, cx: &mut Cx<Preferences>) -> El {
    let mut g = Glass::system(cx).with_intensity(s.options.intensity);
    if let Some(dark) = s.preview_dark {
        g.dark = dark;
        g.opaque = true;
    }
    let tabs = g.panes(
        "pane",
        &["Notifications", "Appearance"],
        s.pane,
        |s: &mut Preferences, i| s.pane = i,
    );
    let body = if s.pane == 0 {
        notifications(&s.options, g)
    } else {
        g.appearance("glass", |s: &mut Preferences, value| {
            s.options.intensity = value
        })
    };
    let reset = g.button(
        "reset",
        "Restore Defaults",
        ButtonStyle::Plain,
        s.options != Delivery::default(),
        |s: &mut Preferences| s.options = Delivery::default(),
    );
    g.preferences(
        "Settings",
        g.form([tabs, body, el().grow(1.0), row().w_full().child(reset)]),
    )
}

fn main() {
    WindowStyle::Settings
        .app(AppSpec::<Preferences> {
            min_size: Some((400.0, 370.0)),
            scenes: &[
                ("light", |s| s.preview_dark = Some(false)),
                ("dark", |s| {
                    s.preview_dark = Some(true);
                    s.options.alerts = true;
                }),
                ("appearance", |s| s.pane = 1),
                ("tinted", |s| {
                    s.pane = 1;
                    s.options.intensity = Intensity::Tint(75);
                }),
            ],
            ..AppSpec::new(
                "Delivery Settings",
                support::size((460.0, 380.0), (400.0, 370.0), (680.0, 430.0)),
                Preferences::default,
                view,
            )
        })
        .run();
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Key, KeyEvent, Runtime};

    fn key(rt: &mut Runtime<Preferences>, k: Key) {
        rt.key(KeyEvent::from(k));
        rt.frame(0.016);
    }

    #[test]
    fn one_backing_respects_system_preferences() {
        for dark in [false, true] {
            for pane in 0..2 {
                let mut rt = Runtime::new(
                    Preferences {
                        pane,
                        ..Default::default()
                    },
                    view,
                    (400.0, 370.0),
                    Env::new(dark, 1.0),
                );
                rt.frame(0.0);
                assert_eq!(
                    rt.system_materials().len(),
                    usize::from(cfg!(target_os = "macos"))
                );
                assert!(rt.a11y_audit().is_empty(), "{:?}", rt.a11y_audit());
                rt.set_system_reduced_transparency(true);
                rt.frame(0.016);
                assert!(rt.system_materials().is_empty());
                assert!(rt.a11y_audit().is_empty(), "{:?}", rt.a11y_audit());
            }
        }
    }

    #[test]
    fn tab_skips_disabled_and_changes_apply_immediately() {
        let mut rt = Runtime::new(
            Preferences::default(),
            view,
            (400.0, 370.0),
            Env::new(false, 1.0),
        );
        rt.frame(0.0);
        for expected in ["pane-0", "alerts", "digest"] {
            key(&mut rt, Key::Tab);
            assert_eq!(rt.presented_focus_key(), Some(expected));
        }
        key(&mut rt, Key::Text(" ".into()));
        assert!(rt.state.options.digest);
        for name in ["alerts", "sound", "reset"] {
            let (x, y) = rt.find(name).unwrap();
            assert!(y < 370.0);
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.frame(0.016);
            if name == "sound" {
                assert!(rt.state.options.sound);
            }
        }
        assert!(rt.state.options == Delivery::default());
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn drag_updates_preview_and_solid_mode_blocks_edits() {
        let mut rt = Runtime::new(
            Preferences {
                pane: 1,
                ..Default::default()
            },
            view,
            (400.0, 370.0),
            Env::new(false, 1.0),
        );
        rt.frame(0.0);
        let (x, y) = rt.find("glass-slider").unwrap();
        rt.pointer_down(x, y);
        rt.frame(0.016);
        assert!(matches!(
            rt.state.options.intensity,
            Intensity::Tint(49..=51)
        ));
        rt.pointer_move(x + 150.0, y);
        rt.frame(0.016);
        assert_eq!(rt.state.options.intensity, Intensity::Tint(100));
        rt.pointer_up(x + 150.0, y);
        rt.set_system_reduced_transparency(true);
        rt.frame(0.016);
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.options.intensity, Intensity::Tint(100));
        let (x, y) = rt.find("glass-system").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.options.intensity, Intensity::System);
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn keyboard_changes_pane_and_tint_then_resets() {
        let mut rt = Runtime::new(
            Preferences::default(),
            view,
            (460.0, 380.0),
            Env::new(false, 1.0),
        );
        rt.frame(0.0);
        key(&mut rt, Key::Tab);
        key(&mut rt, Key::Right);
        assert_eq!(rt.state.pane, 1);
        key(&mut rt, Key::Tab);
        assert_eq!(rt.presented_focus_key(), Some("glass-slider"));
        key(&mut rt, Key::Right);
        assert!(matches!(rt.state.options.intensity, Intensity::Tint(_)));
        key(&mut rt, Key::Tab);
        assert_eq!(rt.presented_focus_key(), Some("glass-system"));
        key(&mut rt, Key::Enter);
        assert_eq!(rt.state.options.intensity, Intensity::System);
    }
}
