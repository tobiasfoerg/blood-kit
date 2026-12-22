use rune_macos_glass::{
    ButtonStyle, Glass,
    rune::{Cx, El, Env, Ime, Key, KeyEvent, Mods, Runtime, TextEdit, col},
};

#[path = "support/tear.rs"]
mod tear;

#[derive(Default)]
struct Model {
    query: TextEdit,
    taps: usize,
}

fn view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    col()
        .w_full()
        .h_full()
        .padding(10.0)
        .gap(10.0)
        .child(
            g.search("search", "Search files", &s.query, |s: &mut Model| {
                &mut s.query
            }),
        )
        .child(g.button(
            "after",
            "After",
            ButtonStyle::Plain,
            true,
            |s: &mut Model| s.taps += 1,
        ))
}

fn setup(initial: &str) -> Runtime<Model> {
    let model = Model {
        query: TextEdit::new(initial),
        ..Model::default()
    };
    let mut rt = Runtime::new(model, view, (360.0, 160.0), Env::new(false, 1.0));
    rt.frame(0.0);
    rt
}

fn tap(rt: &mut Runtime<Model>, key: &str) {
    let (x, y) = rt.find(key).unwrap_or_else(|| panic!("missing {key}"));
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.016);
}

fn key(rt: &mut Runtime<Model>, key: Key) {
    rt.key(KeyEvent::from(key));
    rt.frame(0.016);
}

fn type_text(rt: &mut Runtime<Model>, text: &str) {
    key(rt, Key::Text(text.into()));
}

fn shift_tab(rt: &mut Runtime<Model>) {
    rt.key(KeyEvent {
        key: Key::Tab,
        mods: Mods::SHIFT,
    });
    rt.frame(0.016);
}

fn has_label(rt: &Runtime<Model>, label: &str) -> bool {
    rt.accessibility_tree()
        .nodes
        .iter()
        .any(|(_, n)| n.label() == Some(label))
}

#[test]
fn empty_field_has_no_clear_and_tabs_into_the_editor() {
    let mut rt = setup("");
    assert!(rt.find("search").is_some());
    assert!(
        rt.find("search-clear").is_none(),
        "clear only shows when nonempty"
    );
    assert!(has_label(&rt, "Search files"));
    assert!(!has_label(&rt, "Clear search"));
    assert!(rt.a11y_audit().is_empty());

    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("search"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("search"));
}

#[test]
fn clear_button_sits_inside_the_28pt_pill_and_clears_without_losing_focus() {
    let mut rt = setup("");
    tap(&mut rt, "search");
    type_text(&mut rt, "tide");
    assert_eq!(rt.state.query.text, "tide");
    assert!(rt.state.query.focused);
    assert!(rt.find("search-clear").is_some());

    let elements = rt.elements();
    let field_index = elements
        .iter()
        .position(|e| e.key.as_deref() == Some("search"))
        .expect("search field");
    let pill = &elements[elements[field_index].parent.expect("pill parent")];
    assert!(
        (pill.rect[3] - 28.0).abs() < 0.01,
        "pill height {}",
        pill.rect[3]
    );
    assert!(
        (pill.radius - 14.0).abs() < 0.01,
        "pill radius {}",
        pill.radius
    );
    let clear = &elements
        .iter()
        .find(|e| e.key.as_deref() == Some("search-clear"))
        .expect("clear button");
    assert_eq!(clear.role, "button");
    assert_eq!(clear.label.as_deref(), Some("Clear search"));
    assert!(!clear.focusable, "clear is skipped by Tab");
    assert!(clear.rect[3] <= 28.0 && clear.rect[2] > 0.0);
    assert!(
        clear.rect[0] >= pill.rect[0] - 0.01
            && clear.rect[1] >= pill.rect[1] - 0.01
            && clear.rect[0] + clear.rect[2] <= pill.rect[0] + pill.rect[2] + 0.01
            && clear.rect[1] + clear.rect[3] <= pill.rect[1] + pill.rect[3] + 0.01,
        "clear {:?} outside pill {:?}",
        clear.rect,
        pill.rect
    );
    assert!(has_label(&rt, "Clear search"));
    assert!(rt.a11y_audit().is_empty());

    tap(&mut rt, "search-clear");
    assert_eq!(rt.state.query.text, "");
    assert!(rt.state.query.focused);
    assert_eq!(rt.presented_focus_key(), Some("search"));
    assert!(rt.find("search-clear").is_none());
    assert!(!has_label(&rt, "Clear search"));
    assert!(rt.a11y_audit().is_empty());

    type_text(&mut rt, "contrast");
    assert_eq!(rt.state.query.text, "contrast");
    assert_eq!(rt.presented_focus_key(), Some("search"));
}

#[test]
fn escape_clears_nonempty_and_blurs_empty() {
    let mut rt = setup("");
    tap(&mut rt, "search");
    type_text(&mut rt, "contrast");
    assert!(rt.find("search-clear").is_some());

    key(&mut rt, Key::Escape);
    assert_eq!(rt.state.query.text, "");
    assert!(rt.state.query.focused);
    assert_eq!(rt.presented_focus_key(), Some("search"));
    assert!(rt.find("search-clear").is_none());
    assert!(rt.a11y_audit().is_empty());

    key(&mut rt, Key::Escape);
    assert_eq!(rt.state.query.text, "");
    assert!(!rt.state.query.focused);
    assert_ne!(rt.presented_focus_key(), Some("search"));
}

#[test]
fn clear_and_escape_do_not_steal_ime_composition() {
    let mut rt = setup("");
    tap(&mut rt, "search");

    rt.ime(Ime::Preedit("にほん".into(), None, Vec::new()));
    rt.frame(0.016);
    assert_eq!(rt.state.query.text, "");
    assert!(rt.state.query.is_composing());
    assert!(
        rt.find("search-clear").is_none(),
        "preedit is not committed text"
    );

    key(&mut rt, Key::Escape);
    assert_eq!(rt.state.query.text, "");
    assert!(rt.state.query.is_composing(), "Escape belongs to the IME");
    assert_eq!(rt.presented_focus_key(), Some("search"));

    rt.ime(Ime::Commit("日本".into()));
    rt.frame(0.016);
    assert_eq!(rt.state.query.text, "日本");
    assert!(!rt.state.query.is_composing());
    assert!(rt.find("search-clear").is_some());
    assert_eq!(rt.presented_focus_key(), Some("search"));

    rt.ime(Ime::Preedit("かん".into(), None, Vec::new()));
    rt.frame(0.016);
    assert_eq!(rt.state.query.text, "日本");
    assert!(rt.state.query.is_composing());
    assert!(rt.find("search-clear-preedit").is_some());

    key(&mut rt, Key::Escape);
    assert_eq!(rt.state.query.text, "日本");
    assert!(rt.state.query.is_composing());
    assert_eq!(rt.presented_focus_key(), Some("search"));

    rt.ime(Ime::Commit("漢".into()));
    rt.frame(0.016);
    assert_eq!(rt.state.query.text, "日本漢");
    assert!(!rt.state.query.is_composing());

    tap(&mut rt, "search-clear");
    assert_eq!(rt.state.query.text, "");
    assert!(rt.state.query.focused);
    assert_eq!(rt.presented_focus_key(), Some("search"));
    assert!(rt.a11y_audit().is_empty());
}

#[test]
fn clear_press_respects_an_active_composition_and_keeps_focus() {
    let mut rt = setup("tide");
    tap(&mut rt, "search");
    rt.ime(Ime::Preedit("かん".into(), None, Vec::new()));
    rt.frame(0.016);
    assert!(rt.state.query.is_composing());
    assert!(rt.find("search-clear-preedit").is_some());

    let (x, y) = rt.find("search-clear-preedit").unwrap();
    rt.pointer_down(x, y);
    rt.frame(0.016);
    rt.pointer_up(x, y);
    rt.frame(0.016);
    // Rune commits marked text on pointer-down. This press must not erase it.
    assert_eq!(rt.state.query.text, "tideかん");
    assert!(rt.state.query.focused);
    assert_eq!(rt.presented_focus_key(), Some("search"));
    assert!(rt.find("search-clear").is_some());
    assert!(rt.a11y_audit().is_empty());
}

#[test]
fn tab_skips_clear_both_ways_and_keeps_stable_focus_through_clearing() {
    let mut rt = setup("");
    tap(&mut rt, "search");
    type_text(&mut rt, "mail");
    assert!(rt.find("search-clear").is_some());

    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("search"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("search"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("search"));

    tap(&mut rt, "search-clear");
    assert_eq!(rt.presented_focus_key(), Some("search"));
    assert_eq!(rt.state.query.text, "");
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("search"));
    assert_ne!(rt.presented_focus_key(), Some("search-clear"));
}

#[test]
fn long_label_narrow_width_appearance_and_scale_keep_field_and_clear_usable() {
    for dark in [false, true] {
        for scale in [1.0, 2.0] {
            let model = Model {
                query: TextEdit::new("a long search query"),
                ..Model::default()
            };
            let mut rt = Runtime::new(
                model,
                |s: &Model, cx: &mut Cx<Model>| {
                    let g = Glass::system(cx);
                    col()
                        .w_full()
                        .h_full()
                        .padding(10.0)
                        .gap(10.0)
                        .child(g.search(
                            "query",
                            "Search all settings, notifications, accounts and saved destinations",
                            &s.query,
                            |s: &mut Model| &mut s.query,
                        ))
                        .child(g.button(
                            "after",
                            "After",
                            ButtonStyle::Primary,
                            true,
                            |s: &mut Model| s.taps += 1,
                        ))
                },
                (240.0, 140.0),
                Env::new(dark, scale),
            );
            rt.frame(0.0);
            rt.set_system_increased_contrast(scale > 1.0);
            rt.frame(0.016);

            let elements = rt.elements();
            let field = elements
                .iter()
                .find(|e| e.key.as_deref() == Some("query"))
                .expect("field");
            let pill = &elements[field.parent.expect("pill")];
            assert!((pill.rect[3] - 28.0).abs() < 0.01, "{:?}", pill.rect);
            assert!((pill.radius - 14.0).abs() < 0.01);
            let clear = elements
                .iter()
                .find(|e| e.key.as_deref() == Some("query-clear"))
                .expect("clear");
            assert!(clear.rect[0] >= pill.rect[0] - 0.01);
            assert!(clear.rect[0] + clear.rect[2] <= pill.rect[0] + pill.rect[2] + 0.01);
            assert!(clear.rect[1] >= pill.rect[1] - 0.01);
            assert!(clear.rect[1] + clear.rect[3] <= pill.rect[1] + pill.rect[3] + 0.01);
            let style = field.text_style.as_ref().expect("field text style");
            assert!((style.size - 13.0).abs() < 0.01);
            assert!((style.weight - 400.0).abs() < 0.01);
            assert!(field.rect[2] > 0.0);
            assert!(has_label(&rt, "Clear search"));
            assert!(rt.a11y_audit().is_empty(), "audit: {:?}", rt.a11y_audit());

            tap(&mut rt, "query-clear");
            assert_eq!(rt.state.query.text, "");
            assert_eq!(rt.presented_focus_key(), Some("query"));
            assert!(rt.find("query-clear").is_none());
            assert!(rt.a11y_audit().is_empty());
        }
    }
}

#[test]
fn decorative_glyphs_are_hidden_from_accessibility() {
    let rt = setup("tide");
    let tree = rt.accessibility_tree();
    let labels: Vec<_> = tree
        .nodes
        .iter()
        .filter_map(|(_, n)| n.label().map(str::to_owned))
        .collect();
    assert!(labels.iter().any(|l| l == "Search files"));
    assert!(labels.iter().any(|l| l == "Clear search"));
    assert!(
        !labels
            .iter()
            .any(|l| l.contains("xmark") || l.contains("glass-clear") || l.contains("✓")),
        "decorative glyph leaked into accessibility: {labels:?}"
    );
    assert!(rt.a11y_audit().is_empty());
}

#[test]
fn search_sequences() {
    tear::run(
        "search_sequences",
        || setup(""),
        |rt| {
            let mut actions = Vec::new();
            if !rt.state.query.focused {
                actions.push("focus-search");
            }
            if rt.state.query.focused {
                actions.push("escape");
                if rt.state.query.is_composing() {
                    actions.push("commit");
                    actions.push("cancel-composition");
                    if !rt.state.query.text.is_empty() {
                        actions.push("press-during-composition");
                    }
                } else {
                    actions.push("type");
                    actions.push("preedit");
                    if !rt.state.query.text.is_empty() {
                        actions.push("clear");
                    }
                }
            }
            match rt.presented_focus_key() {
                Some("search") if !rt.state.query.is_composing() => actions.push("tab-forward"),
                Some("after") => actions.push("tab-back"),
                _ => {}
            }
            actions
        },
        |rt, action| match action {
            "focus-search" => {
                tap(rt, "search");
                assert!(
                    rt.state.query.focused,
                    "tapping the search field should focus its editor"
                );
                assert_eq!(
                    rt.presented_focus_key(),
                    Some("search"),
                    "the search field should own presented keyboard focus after tap"
                );
                "focus-search"
            }
            "type" | "commit" | "press-during-composition" => {
                let query = &rt.state.query;
                let mut expected = query.text.clone();
                let range = query.anchor.min(query.focus)..query.anchor.max(query.focus);
                let label = if action == "press-during-composition" {
                    expected.replace_range(range, "にほん");
                    let (x, y) = rt.find("search-clear-preedit").expect("composition clear");
                    rt.pointer_down(x, y);
                    rt.frame(0.016);
                    rt.pointer_up(x, y);
                    rt.frame(0.016);
                    assert_eq!(rt.presented_focus_key(), Some("search"), "retain IME focus");
                    "protected-commit"
                } else if action == "commit" {
                    expected.replace_range(range, "日本");
                    rt.ime(Ime::Commit("日本".into()));
                    rt.frame(0.016);
                    "composition-committed"
                } else {
                    expected.replace_range(range, "x");
                    type_text(rt, "x");
                    "typed"
                };
                assert_eq!(
                    rt.state.query.text, expected,
                    "replace only the selected text"
                );
                assert!(!rt.state.query.is_composing(), "input committed");
                label
            }
            "clear" => {
                assert!(
                    !rt.state.query.is_composing(),
                    "clear requires committed text"
                );
                assert!(
                    !rt.state.query.text.is_empty(),
                    "clear requires a nonempty query"
                );
                tap(rt, "search-clear");
                assert_eq!(
                    rt.state.query.text, "",
                    "Clear should empty the search query"
                );
                assert!(
                    rt.state.query.focused,
                    "clearing should keep the search editor focused"
                );
                assert_eq!(
                    rt.presented_focus_key(),
                    Some("search"),
                    "clearing should preserve presented search focus"
                );
                "cleared"
            }
            "escape" => {
                assert!(rt.state.query.focused, "Escape requires focused search");
                let was_composing = rt.state.query.is_composing();
                let previous = rt.state.query.text.clone();
                key(rt, Key::Escape);
                if was_composing {
                    assert!(
                        rt.state.query.is_composing(),
                        "Escape should be left to the active input-method composition"
                    );
                    assert_eq!(
                        rt.presented_focus_key(),
                        Some("search"),
                        "IME-owned Escape should keep search focus"
                    );
                    assert_eq!(
                        rt.state.query.text, previous,
                        "IME Escape preserves committed text"
                    );
                    "ime-escape"
                } else if !previous.is_empty() {
                    assert_eq!(
                        rt.state.query.text, "",
                        "Escape should clear a nonempty search query"
                    );
                    assert!(
                        rt.state.query.focused,
                        "clearing with Escape should keep the editor focused"
                    );
                    "escape-clear"
                } else {
                    assert!(
                        !rt.state.query.focused,
                        "Escape on an empty search should blur the editor"
                    );
                    assert_ne!(
                        rt.presented_focus_key(),
                        Some("search"),
                        "Escape on an empty search should move presented focus away"
                    );
                    "escape-blur"
                }
            }
            "preedit" => {
                assert!(
                    rt.state.query.focused,
                    "IME preedit requires focused search"
                );
                assert!(
                    !rt.state.query.is_composing(),
                    "a new IME preedit requires no active composition"
                );
                let committed_text = rt.state.query.text.clone();
                rt.ime(Ime::Preedit("にほん".into(), None, Vec::new()));
                rt.frame(0.016);
                assert_eq!(
                    rt.state.query.text, committed_text,
                    "marked text should not enter the committed search query"
                );
                assert!(
                    rt.state.query.is_composing(),
                    "IME preedit should start a marked-text composition"
                );
                assert_eq!(
                    rt.presented_focus_key(),
                    Some("search"),
                    "starting composition should preserve search focus"
                );
                "preedit-started"
            }
            "cancel-composition" => {
                assert!(
                    rt.state.query.is_composing(),
                    "composition cancellation requires an active composition"
                );
                let committed_text = rt.state.query.text.clone();
                rt.ime(Ime::Preedit(String::new(), None, Vec::new()));
                rt.frame(0.016);
                assert!(
                    !rt.state.query.is_composing(),
                    "an empty IME preedit should cancel the active composition"
                );
                assert_eq!(
                    rt.state.query.text, committed_text,
                    "cancelling composition should preserve committed search text"
                );
                "composition-cancelled"
            }
            "tab-forward" => {
                assert_eq!(
                    rt.presented_focus_key(),
                    Some("search"),
                    "forward Tab should start from the focused search field"
                );
                key(rt, Key::Tab);
                assert_eq!(
                    rt.presented_focus_key(),
                    Some("after"),
                    "forward Tab should move focus from search to the next control"
                );
                "focus-tab-forward"
            }
            "tab-back" => {
                assert_eq!(
                    rt.presented_focus_key(),
                    Some("after"),
                    "reverse Tab should start from the next control"
                );
                shift_tab(rt);
                assert_eq!(
                    rt.presented_focus_key(),
                    Some("search"),
                    "reverse Tab should return focus to search"
                );
                "focus-tab-back"
            }
            _ => panic!("unknown search sequence action: {action}"),
        },
        &[
            "focus-search",
            "typed",
            "cleared",
            "ime-escape",
            "escape-clear",
            "escape-blur",
            "preedit-started",
            "composition-committed",
            "protected-commit",
            "composition-cancelled",
            "focus-tab-forward",
            "focus-tab-back",
        ],
    );
}
