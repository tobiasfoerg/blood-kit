use super::*;
use rune::{Env, Key, KeyEvent, Runtime};

fn app() -> Runtime<Mock> {
    let mut rt = Runtime::new(Mock::default(), view, (740.0, 624.0), Env::new(false, 2.0));
    rt.frame(0.0);
    rt
}

fn tap(rt: &mut Runtime<Mock>, key: &str) {
    let (x, y) = rt.find(key).unwrap_or_else(|| panic!("Missing: {key}"));
    assert!(
        (0.0..740.0).contains(&x) && (0.0..624.0).contains(&y),
        "{key}: {x},{y}"
    );
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.016);
}

#[test]
fn search_navigation_and_history() {
    let mut rt = app();
    tap(&mut rt, "search");
    rt.key(KeyEvent::from(Key::Text("contrast".into())));
    rt.frame(0.016);
    assert!(rt.find(MENU).is_none());
    tap(&mut rt, DISPLAY);
    assert_eq!(rt.state.page, DISPLAY);
    assert!(rt.state.query.text.is_empty());
    tap(&mut rt, "contrast");
    assert!(rt.state.contrast);
    tap(&mut rt, "Back");
    assert_eq!(rt.state.page, APPEARANCE);
    assert!(rt.system_materials().is_empty());
    tap(&mut rt, "Forward");
    assert_eq!(rt.state.page, DISPLAY);
    tap(&mut rt, "Back");
    tap(&mut rt, MENU);
    assert!(rt.state.forward.is_empty());
    assert_eq!(rt.state.page, MENU);
}

#[test]
fn menu_rows_open_without_cycling() {
    let mut rt = app();
    tap(&mut rt, MENU);
    for key in ["menu-auto-hide", "menu-recent"] {
        tap(&mut rt, key);
        assert_eq!(rt.popup_menu().unwrap().selected_id(), Some("0"));
        rt.resolve_popup(None).unwrap();
        rt.frame(0.016);
        tap(&mut rt, key);
        assert_eq!(rt.popup_menu().unwrap().selected_id(), Some("0"));
        rt.resolve_popup(Some("2")).unwrap();
        rt.frame(0.016);
        tap(&mut rt, key);
        assert_eq!(rt.popup_menu().unwrap().selected_id(), Some("2"));
        rt.resolve_popup(None).unwrap();
        rt.frame(0.016);
    }
}

#[test]
fn choices_and_slider() {
    let mut rt = app();
    tap(&mut rt, "Dark");
    assert!(rt.state.mode == Mode::Dark);
    tap(&mut rt, "Auto");
    assert!(rt.state.mode == Mode::Auto);
    tap(&mut rt, "accent-7");
    assert_eq!(rt.state.accent, 7);
    let (x, y) = rt.find("glass-slider").unwrap();
    rt.pointer_down(x, y);
    rt.pointer_move(x + 110.0, y);
    rt.pointer_up(x + 110.0, y);
    rt.frame(0.016);
    assert_eq!(rt.state.tint, Intensity::Tint(100));
    tap(&mut rt, "style-1");
    assert_eq!(rt.state.icons, 1);
    let anchor = rt.find(APPEARANCE);
    for i in [0, 2, 3] {
        tap(&mut rt, &format!("style-{i}"));
        assert_eq!(rt.state.icons, i);
        assert_eq!(rt.find(APPEARANCE), anchor);
        assert!(rt.a11y_audit().is_empty());
    }
}

#[test]
fn keyboard_visits_categories_once() {
    let mut rt = app();
    for (key, expected) in [
        (Key::Tab, "search"),
        (Key::Tab, APPEARANCE),
        (Key::Up, DISPLAY),
        (Key::Tab, "Back"),
    ] {
        rt.key(KeyEvent::from(key));
        rt.frame(0.016);
        assert_eq!(rt.presented_focus_key(), Some(expected));
    }
    assert_eq!(rt.state.page, DISPLAY);
    assert_eq!(rt.state.back, vec!["General", APPEARANCE]);
}

#[test]
fn history_restores_detail_offset_and_keeps_heading_and_search_pinned() {
    let mut rt = app();
    let pinned = (rt.find("workspace-title"), rt.find("search"));
    let side = rt.scroll_offset_f64("categories");
    rt.wheel_began();
    rt.wheel(420.0, 300.0, -95.0);
    rt.wheel_ended();
    rt.frame(0.1);
    let y = rt.scroll_offset_f64("body-Appearance").unwrap().1;
    assert!(y > 0.0);
    assert_eq!(side, rt.scroll_offset_f64("categories"));
    assert_eq!(pinned, (rt.find("workspace-title"), rt.find("search")));
    tap(&mut rt, DISPLAY);
    assert_eq!(rt.scroll_offset_f64("body-Accessibility").unwrap().1, 0.0);
    tap(&mut rt, "Back");
    let restored = rt.scroll_offset_f64("body-Appearance").unwrap().1;
    assert!((y - restored).abs() < 1.0, "{y} -> {restored}");
    tap(&mut rt, APPEARANCE);
    assert_eq!(rt.state.forward, vec![DISPLAY]);
}

#[test]
fn scroll_and_accessibility() {
    let mut rt = app();
    for (key, x) in [("categories", 120.0), ("body-Appearance", 400.0)] {
        assert!(rt.scroll_max_f64(key).unwrap().1 > 0.0, "{key}");
        rt.wheel_began();
        rt.wheel(x, 300.0, -120.0);
        rt.wheel_ended();
        rt.frame(0.05);
        assert!(rt.scroll_offset_f64(key).unwrap().1 > 0.0, "{key}");
    }
    for (i, page) in [APPEARANCE, DISPLAY, MENU].into_iter().enumerate() {
        rt.state.visit(page);
        rt.set_system_dark(i % 2 == 0);
        rt.frame(0.016);
        let issues = rt.a11y_audit();
        assert!(issues.is_empty(), "{page}: {issues:?}");
    }
}
