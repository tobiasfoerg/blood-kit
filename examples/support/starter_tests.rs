use super::*;
use rune_macos_glass::rune::{Env, Key, KeyEvent, Runtime};

fn app(size: (f32, f32), dark: bool) -> Runtime<Settings> {
    let mut rt = Runtime::new(Settings::default(), view, size, Env::new(dark, 2.0));
    rt.frame(0.0);
    rt
}

fn key(rt: &mut Runtime<Settings>, key: Key) {
    rt.key(KeyEvent::from(key));
    rt.frame(0.016);
}

#[test]
fn keyboard_navigation_respects_the_host_control_policy() {
    let mut rt = app((540.0, 300.0), false);
    rt.set_full_keyboard_access(false);
    rt.set_tab_visits_controls(false);
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("search"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("Notifications"));
    key(&mut rt, Key::Down);
    assert_eq!(rt.presented_focus_key(), Some("Email"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("search"));
    rt.set_full_keyboard_access(true);
    key(&mut rt, Key::Tab);
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("weekly"));
    key(&mut rt, Key::Text(" ".into()));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("day"));
}

#[test]
fn rapid_reversal_and_cancelled_press_do_not_change_page_or_dependent_value() {
    let mut rt = app((540.0, 300.0), false);
    rt.window_focus(true);
    rt.frame(0.016);
    for reduced in [false, true] {
        rt.set_system_reduced_motion(reduced);
        rt.frame(0.016);
        for expected in [true, false, true, false] {
            rt.click("alerts");
            rt.frame(0.004);
            assert_eq!(rt.state.alerts, expected);
        }
        assert!(!rt.state.sound);
        let (x, y) = rt.find("Email").unwrap();
        rt.pointer_down(x, y);
        rt.window_focus(false);
        rt.cancel_pointer();
        rt.pointer_up(x, y);
        rt.window_focus(true);
        rt.frame(0.016);
        assert_eq!(rt.state.page, 0);
    }
}

#[test]
fn keyboard_and_conditional_actions() {
    let mut rt = app((540.0, 300.0), false);
    for expected in ["search", "Notifications", "alerts"] {
        key(&mut rt, Key::Tab);
        assert_eq!(rt.presented_focus_key(), Some(expected));
    }
    key(&mut rt, Key::Text(" ".into()));
    assert!(rt.state.alerts);
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("sound"));
    key(&mut rt, Key::Text(" ".into()));
    assert!(rt.state.sound);
    rt.click("reset");
    rt.frame(0.016);
    assert!(!rt.state.alerts && !rt.state.sound);
}

#[test]
fn search_navigation_and_labels() {
    let mut rt = app((620.0, 420.0), false);
    key(&mut rt, Key::Tab);
    key(&mut rt, Key::Text("mail".into()));
    assert!(rt.find("Notifications").is_none());
    rt.click("Email");
    rt.frame(0.016);
    assert_eq!(rt.state.page, 1);
    assert!(rt.find("weekly").is_some());
    rt.click("search-clear");
    rt.frame(0.016);
    assert!(rt.find("Notifications").is_some());
    assert_eq!(rt.presented_focus_key(), Some("search"));
    assert_eq!(rt.state.page, 1);
    assert!(rt.a11y_audit().is_empty());
}

#[test]
fn controls_fit_and_disabled_switch_ignores_presses() {
    for size in [(540.0, 300.0), (620.0, 420.0), (920.0, 540.0)] {
        for dark in [false, true] {
            let mut rt = app(size, dark);
            for key in [
                "workspace-title",
                "search",
                "reset",
                "alerts",
                "sound",
                "sound-row",
            ] {
                let ([x, y, w, h], _) = rt.presented(key).unwrap_or_else(|| panic!("{key}"));
                assert!(
                    x >= 0.0
                        && y >= 0.0
                        && w > 0.0
                        && h > 0.0
                        && x + w <= size.0 + 0.1
                        && y + h <= size.1 + 0.1,
                    "{key} at {x},{y} {w}x{h} in {size:?}"
                );
            }
            let (x, y) = rt.find("sound").unwrap();
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.frame(0.016);
            assert!(!rt.state.sound);
            let issues = rt.a11y_audit();
            assert!(issues.is_empty(), "{issues:?}");
            assert!(
                rt.accessibility_tree()
                    .nodes
                    .iter()
                    .any(|(_, n)| n.label() == Some("Play a sound") && n.is_disabled())
            );
        }
    }
}
