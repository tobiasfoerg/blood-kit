use rune_macos_glass::{
    ButtonStyle, Destination, Glass,
    rune::{
        Color, Cx, El, Env, Icon, Key, KeyEvent, Mods, Runtime, SystemAccent, TextEdit, col, row,
    },
};

#[path = "support/tear.rs"]
mod tear;

const HEART: Icon = Icon {
    name: "destination-test-heart",
    view: 16.0,
    body: r#"<path d="M8 13.5 Q1.5 9 1.5 5.5 A3.5 3.5 0 0 1 8 4 A3.5 3.5 0 0 1 14.5 5.5 Q14.5 9 8 13.5Z" fill="none" stroke="currentColor" stroke-width="1.4"/>"#,
};

const LONG: &str =
    "A very long destination label that must truncate without hiding its accessible name";

#[derive(Default)]
struct Model {
    query: TextEdit,
    selected: usize,
    calls: Vec<usize>,
}

fn record(s: &mut Model, index: usize) {
    s.calls.push(index);
    s.selected = index;
}

fn basic_items() -> [Destination<'static>; 7] {
    [
        Destination::new("general", "General").symbol("gearshape"),
        Destination::new("mail", "Email").symbol("envelope"),
        Destination::new("favorites", "Favorites").icon("heart", &HEART),
        Destination::new("beta", "Beta Program").enabled(false),
        Destination::new("long", LONG).symbol("not.a.real.rune.symbol"),
        Destination::new("cafe", "Café"),
        Destination::new("plain", "Plain"),
    ]
}

fn basic_view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    let items = basic_items();
    row()
        .w_full()
        .h_full()
        .child(g.destinations(
            "pages",
            "Pages",
            &items,
            s.selected,
            &s.query,
            |s: &mut Model| &mut s.query,
            record,
        ))
        .child(col().grow(1.0).padding(10.0).child(g.button(
            "after",
            "After",
            ButtonStyle::Plain,
            true,
            |s: &mut Model| s.calls.push(999),
        )))
}

fn basic_list_view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    let items = basic_items();
    row()
        .w_full()
        .h_full()
        .child(g.destination_list("browser", "Palettes", &items, s.selected, record))
        .child(col().grow(1.0).padding(10.0).child(g.button(
            "after",
            "After",
            ButtonStyle::Plain,
            true,
            |s: &mut Model| s.calls.push(999),
        )))
}

fn zero_view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    let items: [Destination<'static>; 0] = [];
    row()
        .w_full()
        .h_full()
        .child(g.destinations(
            "pages",
            "Pages",
            &items,
            s.selected,
            &s.query,
            |s: &mut Model| &mut s.query,
            record,
        ))
        .child(col().grow(1.0).padding(10.0).child(g.button(
            "after",
            "After",
            ButtonStyle::Plain,
            true,
            |s: &mut Model| s.calls.push(999),
        )))
}

fn zero_list_view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    let items: [Destination<'static>; 0] = [];
    row()
        .w_full()
        .h_full()
        .child(g.destination_list("browser", "Palettes", &items, s.selected, record))
        .child(col().grow(1.0).padding(10.0).child(g.button(
            "after",
            "After",
            ButtonStyle::Plain,
            true,
            |s: &mut Model| s.calls.push(999),
        )))
}

fn one_view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    let items = [Destination::new("only", "Only").symbol("circle")];
    row()
        .w_full()
        .h_full()
        .child(g.destinations(
            "pages",
            "Pages",
            &items,
            s.selected,
            &s.query,
            |s: &mut Model| &mut s.query,
            record,
        ))
        .child(col().grow(1.0).padding(10.0).child(g.button(
            "after",
            "After",
            ButtonStyle::Plain,
            true,
            |s: &mut Model| s.calls.push(999),
        )))
}

fn one_list_view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    let items = [Destination::new("only", "Only")];
    row()
        .w_full()
        .h_full()
        .child(g.destination_list("browser", "Palettes", &items, s.selected, record))
        .child(col().grow(1.0).padding(10.0).child(g.button(
            "after",
            "After",
            ButtonStyle::Plain,
            true,
            |s: &mut Model| s.calls.push(999),
        )))
}

#[tear_pbt::test(runs = 100)]
fn filtered_destination_keeps_original_index() {
    use tear_pbt::prelude::{gens, property};

    // Page zero stays selected until the user activates the sole match.
    property(gens::i32_range(1..=199), |_, index| {
        let model = Model {
            query: TextEdit::new(format!("Destination {index:03}")),
            ..Model::default()
        };
        let mut rt = app(many_view, model, (320.0, 360.0));
        key(&mut rt, Key::Tab);
        key(&mut rt, Key::Tab);
        key(&mut rt, Key::Enter);
        assert_eq!(rt.state.calls, [index as usize], "original-index-once");
    })
    .check();
}

fn many_view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    let labels: Vec<(String, String)> = (0..200)
        .map(|i| (format!("item-{i:03}"), format!("Destination {i:03}")))
        .collect();
    let items: Vec<Destination<'_>> = labels
        .iter()
        .map(|(key, label)| Destination::new(key, label))
        .collect();
    row()
        .w_full()
        .h_full()
        .child(g.destinations(
            "pages",
            "Pages",
            &items,
            s.selected,
            &s.query,
            |s: &mut Model| &mut s.query,
            record,
        ))
        .child(col().grow(1.0).padding(10.0).child(g.button(
            "after",
            "After",
            ButtonStyle::Plain,
            true,
            |s: &mut Model| s.calls.push(999),
        )))
}

fn app(view: fn(&Model, &mut Cx<Model>) -> El, model: Model, size: (f32, f32)) -> Runtime<Model> {
    let mut rt = Runtime::new(model, view, size, Env::new(false, 1.0));
    rt.frame(0.0);
    rt
}

fn key(rt: &mut Runtime<Model>, key: Key) {
    rt.key(KeyEvent::from(key));
    rt.frame(0.016);
}

fn key_mods(rt: &mut Runtime<Model>, key: Key, mods: Mods) {
    rt.key(KeyEvent { key, mods });
    rt.frame(0.016);
}

fn shift_tab(rt: &mut Runtime<Model>) {
    key_mods(rt, Key::Tab, Mods::SHIFT);
}

fn text(rt: &mut Runtime<Model>, value: &str) {
    key(rt, Key::Text(value.into()));
}

fn settle(rt: &mut Runtime<Model>, list: &str) {
    let mut last = rt.scroll_offset_f64(list);
    for _ in 0..120 {
        rt.frame(0.016);
        let now = rt.scroll_offset_f64(list);
        if now == last {
            break;
        }
        last = now;
    }
}

fn click(rt: &mut Runtime<Model>, key: &str) {
    let (x, y) = rt.find(key).unwrap();
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.016);
}

fn visible_in(row: [f32; 4], view: [f32; 4]) -> bool {
    row[1] >= view[1] - 0.5 && row[1] + row[3] <= view[1] + view[3] + 0.5
}

#[test]
fn zero_and_one_results() {
    let mut rt = app(zero_view, Model::default(), (320.0, 320.0));
    assert!(rt.presented("pages-empty").is_some());
    assert!(rt.find("general").is_none());
    assert!(
        rt.accessibility_tree()
            .nodes
            .iter()
            .any(|(_, n)| n.label() == Some("No results"))
    );
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));

    let mut rt = app(zero_list_view, Model::default(), (320.0, 320.0));
    assert!(rt.presented("browser-empty").is_some());
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));

    let mut rt = app(
        one_view,
        Model {
            selected: 9,
            ..Default::default()
        },
        (320.0, 320.0),
    );
    assert!(rt.find("only").is_some());
    assert!(rt.presented("pages-empty").is_none());
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("only"));
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.calls, [0]);
    assert_eq!(rt.state.selected, 0);
    assert!(
        rt.accessibility_tree()
            .nodes
            .iter()
            .any(|(_, n)| n.label() == Some("Only, selected"))
    );
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("only"));
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("pages"));

    let mut rt = app(one_list_view, Model::default(), (320.0, 320.0));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("only"));
    key(&mut rt, Key::Enter);
    key(&mut rt, Key::Down);
    assert!(rt.state.calls.is_empty());
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
}

#[test]
fn keyboard_traversal_skips_disabled_and_does_not_wrap() {
    let mut rt = app(basic_view, Model::default(), (360.0, 420.0));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("general"));

    key(&mut rt, Key::Up);
    assert_eq!(rt.presented_focus_key(), Some("general"));
    assert!(rt.state.calls.is_empty());

    for (expected, calls) in [
        ("mail", vec![1]),
        ("favorites", vec![1, 2]),
        ("long", vec![1, 2, 4]),
        ("cafe", vec![1, 2, 4, 5]),
        ("plain", vec![1, 2, 4, 5, 6]),
    ] {
        key(&mut rt, Key::Down);
        assert_eq!(rt.presented_focus_key(), Some(expected));
        assert_eq!(rt.state.calls, calls);
        assert_eq!(rt.state.selected, *calls.last().unwrap());
    }
    key(&mut rt, Key::Down);
    assert_eq!(rt.presented_focus_key(), Some("plain"));
    assert_eq!(rt.state.calls, [1, 2, 4, 5, 6]);

    key(&mut rt, Key::Up);
    assert_eq!(rt.presented_focus_key(), Some("cafe"));
    assert_eq!(rt.state.calls, [1, 2, 4, 5, 6, 5]);

    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("cafe"));
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("pages"));

    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("cafe"));
}

#[test]
fn navigation_sequences() {
    tear::run(
        "navigation_sequences",
        || {
            let mut rt = app(
                basic_view,
                Model {
                    selected: 2,
                    ..Default::default()
                },
                (360.0, 420.0),
            );
            key(&mut rt, Key::Tab);
            key(&mut rt, Key::Tab);
            rt
        },
        |rt| {
            if rt.state.query.text.is_empty() {
                vec!["down", "up", "filter", "roundtrip", "first", "last"]
            } else {
                vec!["clear", "activate", "down", "up"]
            }
        },
        |rt, action| {
            let before = rt.state.selected;
            let calls = rt.state.calls.len();
            let focused = rt.presented_focus_key().unwrap().to_owned();
            let filtered = !rt.state.query.text.is_empty();
            let order = [
                "general",
                "mail",
                "favorites",
                "beta",
                "long",
                "cafe",
                "plain",
            ];
            match action {
                "down" | "up" => {
                    let forward = action == "down";
                    key(rt, if forward { Key::Down } else { Key::Up });
                    if filtered {
                        // Rune's focus_follows activates the sole match on an
                        // arrow even when Tab has already focused that row.
                        assert_eq!(
                            rt.presented_focus_key(),
                            Some("mail"),
                            "only match stays focused"
                        );
                        assert_eq!(rt.state.selected, 1, "arrow selects the only match");
                        assert_eq!(
                            rt.state.calls.len(),
                            calls + usize::from(before != 1),
                            "select once"
                        );
                        return if before == 1 {
                            "single-repeat"
                        } else {
                            "single"
                        };
                    }
                    if (forward && before == 6) || (!forward && before == 0) {
                        assert_eq!(rt.presented_focus_key(), Some(focused.as_str()), "no wrap");
                        assert_eq!(rt.state.calls.len(), calls, "boundary is inert");
                        return if forward { "last-stop" } else { "first-stop" };
                    }
                    let expected = match (before, forward) {
                        (2, true) => 4,
                        (4, false) => 2,
                        (_, true) => before + 1,
                        (_, false) => before - 1,
                    };
                    assert_eq!(
                        &rt.state.calls[calls..],
                        &[expected],
                        "select adjacent enabled row once"
                    );
                    assert_eq!(
                        rt.presented_focus_key(),
                        Some(order[expected]),
                        "focus follows navigation"
                    );
                    return if expected.abs_diff(before) == 2 {
                        "skip-disabled"
                    } else {
                        action
                    };
                }
                "filter" => {
                    shift_tab(rt);
                    text(rt, "mail");
                    assert_eq!(rt.state.query.text, "mail", "filter entered");
                    assert!(rt.find("general").is_none(), "nonmatch removed");
                    key(rt, Key::Tab);
                    assert_eq!(
                        rt.presented_focus_key(),
                        Some("mail"),
                        "first visible match"
                    );
                }
                "clear" => {
                    shift_tab(rt);
                    key(rt, Key::Escape);
                    assert!(rt.state.query.text.is_empty(), "filter cleared");
                    assert!(rt.find("general").is_some(), "unfiltered rows restored");
                    key(rt, Key::Tab);
                    assert_eq!(
                        rt.presented_focus_key(),
                        Some(order[before]),
                        "restored selection"
                    );
                }
                "roundtrip" => {
                    key(rt, Key::Tab);
                    assert_eq!(rt.presented_focus_key(), Some("after"), "one list stop");
                    shift_tab(rt);
                    assert_eq!(
                        rt.presented_focus_key(),
                        Some(order[before]),
                        "reverse entry"
                    );
                }
                "first" | "last" => {
                    let target = if action == "first" { 0 } else { 6 };
                    rt.click(order[target]);
                    rt.frame(0.016);
                    assert_eq!(rt.state.selected, target, "pointer selection");
                    assert_eq!(
                        rt.state.calls.len(),
                        calls + usize::from(before != target),
                        "pointer callback count"
                    );
                    assert_eq!(
                        rt.presented_focus_key(),
                        Some(order[target]),
                        "pointer focus"
                    );
                    return action;
                }
                "activate" => {
                    key(rt, Key::Enter);
                    assert_eq!(rt.state.selected, 1, "original index");
                    assert_eq!(
                        rt.state.calls.len(),
                        calls + usize::from(before != 1),
                        "no duplicate activation"
                    );
                    return action;
                }
                _ => panic!("unknown navigation action: {action}"),
            }
            assert_eq!(
                rt.state.calls.len(),
                calls,
                "filter and focus preserve detail"
            );
            action
        },
        &[
            "down",
            "up",
            "skip-disabled",
            "first-stop",
            "last-stop",
            "single",
            "single-repeat",
            "activate",
            "filter",
            "clear",
            "roundtrip",
        ],
    );
}

#[test]
fn selected_enabled_destination_is_the_single_tab_entry() {
    let mut rt = app(
        basic_view,
        Model {
            selected: 1,
            ..Default::default()
        },
        (360.0, 420.0),
    );
    key(&mut rt, Key::Tab);
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("mail"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("mail"));
    assert!(rt.state.calls.is_empty());

    let mut rt = app(
        basic_view,
        Model {
            selected: 3,
            ..Default::default()
        },
        (360.0, 420.0),
    );
    key(&mut rt, Key::Tab);
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("general"));
    assert!(rt.state.calls.is_empty());
}

#[test]
fn search_filters_immediately_and_commits_only_on_activation() {
    let mut rt = app(
        basic_view,
        Model {
            selected: 1,
            ..Default::default()
        },
        (360.0, 420.0),
    );
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    text(&mut rt, "  emAIL  ");
    assert_eq!(rt.state.query.text, "  emAIL  ");
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    assert!(rt.find("mail").is_some());
    for hidden in ["general", "favorites", "beta", "long", "cafe", "plain"] {
        assert!(rt.find(hidden).is_none(), "{hidden} should be filtered out");
    }
    assert_eq!(rt.state.selected, 1);
    assert!(rt.state.calls.is_empty());
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("mail"));
    key(&mut rt, Key::Enter);
    assert!(rt.state.calls.is_empty(), "repeat activation is a no-op");
    assert!(
        rt.accessibility_tree()
            .nodes
            .iter()
            .any(|(_, n)| n.label() == Some("Email, selected"))
    );

    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    rt.update(|s, _| s.query.text = "fav".into());
    rt.frame(0.016);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    assert!(rt.find("favorites").is_some());
    assert!(rt.find("mail").is_none());
    assert_eq!(rt.state.selected, 1, "detail stays until selection");
    assert!(rt.state.calls.is_empty());
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("favorites"));
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.calls, [2]);
    assert_eq!(rt.state.selected, 2);
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.calls, [2]);

    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    rt.update(|s, _| s.query.text = "beta".into());
    rt.frame(0.016);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    assert!(rt.find("beta").is_some());
    assert!(rt.presented("pages-empty").is_none());
    assert_eq!(rt.state.selected, 2);
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("pages"));

    rt.update(|s, _| s.query.text = "CAFÉ".into());
    rt.frame(0.016);
    assert!(rt.find("cafe").is_some());
    assert!(rt.find("general").is_none());
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("cafe"));
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.selected, 5);
    assert_eq!(*rt.state.calls.last().unwrap(), 5);
}

#[test]
fn no_results_skips_list_and_clearing_restores_selection() {
    let mut rt = app(
        basic_view,
        Model {
            selected: 2,
            ..Default::default()
        },
        (360.0, 420.0),
    );
    key(&mut rt, Key::Tab);
    rt.update(|s, _| s.query.text = "nothing matches".into());
    rt.frame(0.016);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    assert!(rt.presented("pages-empty").is_some());
    assert!(rt.find("favorites").is_none());
    assert_eq!(rt.state.selected, 2);
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));

    rt.update(|s, _| s.query.text = "   ".into());
    rt.frame(0.016);
    assert!(rt.find("pages-empty").is_none());
    assert!(rt.find("favorites").is_some());
    assert_eq!(rt.presented_focus_key(), Some("after"));
    assert_eq!(rt.state.selected, 2);
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("favorites"));
    assert!(
        rt.accessibility_tree()
            .nodes
            .iter()
            .any(|(_, n)| n.label() == Some("Favorites, selected"))
    );
}

#[test]
fn pointer_activation_ignores_disabled_and_selected_rows() {
    let mut rt = app(basic_view, Model::default(), (360.0, 420.0));
    let (x, y) = rt.find("beta").unwrap();
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.016);
    assert!(rt.state.calls.is_empty());
    assert_eq!(rt.state.selected, 0);

    click(&mut rt, "general");
    assert!(rt.state.calls.is_empty());

    click(&mut rt, "mail");
    assert_eq!(rt.state.calls, [1]);
    assert_eq!(rt.state.selected, 1);
    click(&mut rt, "mail");
    assert_eq!(rt.state.calls, [1]);

    click(&mut rt, "favorites");
    assert_eq!(rt.state.calls, [1, 2]);
    assert_eq!(rt.state.selected, 2);
    let tree = rt.accessibility_tree();
    assert!(
        tree.nodes
            .iter()
            .any(|(_, n)| { n.label() == Some("Beta Program") && n.is_disabled() })
    );
    assert!(rt.a11y_audit().is_empty());
}

#[test]
fn symbols_fallbacks_long_labels_and_states() {
    let mut rt = app(basic_view, Model::default(), (360.0, 420.0));
    for glyph in [
        "general-glyph",
        "mail-glyph",
        "favorites-glyph",
        "long-glyph",
    ] {
        assert!(rt.find(glyph).is_some(), "missing fallback for {glyph}");
    }
    assert!(rt.find("cafe-glyph").is_none());
    assert!(rt.find("plain-glyph").is_none());

    let sidebar_right = 210.0;
    let (row_rect, _) = rt.presented("long").unwrap();
    let (label_rect, _) = rt.presented("long-label").unwrap();
    assert!(
        row_rect[0] >= 0.0 && row_rect[2] > 0.0 && row_rect[0] + row_rect[2] <= sidebar_right + 0.1,
        "row overflows sidebar: {row_rect:?}"
    );
    assert!(
        label_rect[0] >= row_rect[0]
            && label_rect[2] > 0.0
            && label_rect[0] + label_rect[2] <= row_rect[0] + row_rect[2] + 0.1,
        "label overflows row: {label_rect:?} in {row_rect:?}"
    );
    let tree = rt.accessibility_tree();
    assert!(
        tree.nodes.iter().any(|(_, n)| n.label() == Some(LONG)),
        "accessible name must not be truncated"
    );
    assert!(
        tree.nodes
            .iter()
            .any(|(_, n)| { n.label() == Some("General, selected") && !n.is_disabled() })
    );
    assert!(
        tree.nodes
            .iter()
            .any(|(_, n)| { n.label() == Some("Beta Program") && n.is_disabled() })
    );
    assert!(rt.a11y_audit().is_empty());

    assert!(rt.find("general-check").is_none());
    rt.set_differentiate_without_color(true);
    rt.frame(0.016);
    assert!(rt.find("general-check").is_some());
    assert!(rt.find("mail-check").is_none());
    rt.set_system_increased_contrast(true);
    rt.set_system_dark(true);
    rt.frame(0.016);
    assert!(rt.find("general-check").is_some());
    assert!(rt.a11y_audit().is_empty());

    let purple = Color::srgb(0x9530cd);
    let ring = Color::srgb(0x834498);
    let selection = Color::srgb(0xf5c49c);
    rt.set_system_accent(
        SystemAccent::new(purple, purple)
            .with_focus(ring, ring)
            .with_selection(selection, selection),
    );
    rt.set_system_increased_contrast(false);
    rt.set_differentiate_without_color(false);
    rt.set_system_dark(false);
    rt.frame(0.016);
    assert!(rt.find("general-check").is_none());
    for key in ["general", "mail", "favorites", "beta", "long"] {
        assert!(rt.find(key).is_some());
    }
    assert!(
        rt.accessibility_tree()
            .nodes
            .iter()
            .any(|(_, n)| n.label() == Some("General, selected"))
    );
    assert!(rt.a11y_audit().is_empty());
}

#[test]
fn many_destinations_reveal_selected_and_pin_search() {
    let mut rt = app(
        many_view,
        Model {
            selected: 150,
            ..Default::default()
        },
        (320.0, 360.0),
    );
    let search = rt.presented("pages").unwrap().0;
    let list = rt.presented("pages-list").unwrap().0;
    assert_eq!(rt.scroll_offset_f64("pages-list").unwrap().1, 0.0);
    assert!(rt.scroll_max_f64("pages-list").unwrap().1 > 0.0);

    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("item-150"));
    settle(&mut rt, "pages-list");
    assert!(rt.state.calls.is_empty());
    assert!(rt.scroll_offset_f64("pages-list").unwrap().1 > 0.0);
    let row = rt.presented("item-150").unwrap().0;
    let list_after = rt.presented("pages-list").unwrap().0;
    assert!(
        visible_in(row, list_after),
        "selected row {row:?} not revealed in {list_after:?}"
    );
    assert_eq!(rt.presented("pages").unwrap().0[1], search[1]);
    assert_eq!(list_after[1], list[1]);

    key(&mut rt, Key::Up);
    assert_eq!(rt.presented_focus_key(), Some("item-149"));
    assert_eq!(rt.state.calls, [149]);
    assert_eq!(rt.state.selected, 149);
    key(&mut rt, Key::Down);
    assert_eq!(rt.presented_focus_key(), Some("item-150"));
    assert_eq!(rt.state.calls, [149, 150]);
    assert_eq!(rt.state.selected, 150);
    key(&mut rt, Key::Down);
    assert_eq!(rt.presented_focus_key(), Some("item-151"));
    assert_eq!(rt.state.calls, [149, 150, 151]);

    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    text(&mut rt, "Destination 19");
    assert_eq!(rt.presented_focus_key(), Some("pages"));
    assert!(rt.find("item-150").is_none());
    assert!(rt.find("item-190").is_some());
    assert!(rt.find("item-199").is_some());
    assert_eq!(rt.state.selected, 151);
    assert_eq!(rt.state.calls, [149, 150, 151]);

    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("item-190"));
    key(&mut rt, Key::Enter);
    assert_eq!(rt.state.calls, [149, 150, 151, 190]);
    assert_eq!(rt.state.selected, 190);

    rt.update(|s, _| s.query.text.clear());
    rt.frame(0.016);
    settle(&mut rt, "pages-list");
    assert_eq!(rt.presented_focus_key(), Some("item-190"));
    assert!(
        visible_in(
            rt.presented("item-190").unwrap().0,
            rt.presented("pages-list").unwrap().0
        ),
        "focused result fell out of view when the list expanded"
    );
    assert!(rt.find("item-199").is_some());
    assert!(
        rt.accessibility_tree()
            .nodes
            .iter()
            .any(|(_, n)| n.label() == Some("Destination 190, selected"))
    );
}

#[test]
fn last_destination_is_revealed_and_programmatic_selection_moves_focus() {
    let mut rt = app(
        many_view,
        Model {
            selected: 199,
            ..Default::default()
        },
        (320.0, 360.0),
    );
    key(&mut rt, Key::Tab);
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("item-199"));
    settle(&mut rt, "pages-list");
    let row = rt.presented("item-199").unwrap().0;
    let list = rt.presented("pages-list").unwrap().0;
    assert!(visible_in(row, list), "last row {row:?} not in {list:?}");
    key(&mut rt, Key::Down);
    assert_eq!(rt.presented_focus_key(), Some("item-199"));
    assert!(rt.state.calls.is_empty());

    let mut rt = app(many_view, Model::default(), (320.0, 360.0));
    key(&mut rt, Key::Tab);
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("item-000"));
    rt.update(|s, _| s.selected = 180);
    rt.frame(0.016);
    settle(&mut rt, "pages-list");
    assert_eq!(rt.presented_focus_key(), Some("item-180"));
    let row = rt.presented("item-180").unwrap().0;
    let list = rt.presented("pages-list").unwrap().0;
    assert!(visible_in(row, list), "sync row {row:?} not in {list:?}");
    assert!(rt.scroll_offset_f64("pages-list").unwrap().1 > 0.0);
    assert!(rt.state.calls.is_empty());
}

#[test]
fn destination_list_omits_search_and_keeps_navigation_behavior() {
    let mut rt = app(
        basic_list_view,
        Model {
            selected: 1,
            ..Default::default()
        },
        (360.0, 420.0),
    );
    assert!(rt.presented("browser-sidebar").is_some());
    assert!(rt.find("pages").is_none());
    assert!(
        !rt.accessibility_tree()
            .nodes
            .iter()
            .any(|(_, n)| n.label() == Some("Search"))
    );
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("mail"));
    key(&mut rt, Key::Down);
    assert_eq!(rt.presented_focus_key(), Some("favorites"));
    assert_eq!(rt.state.calls, [2]);
    key(&mut rt, Key::Tab);
    assert_eq!(rt.presented_focus_key(), Some("after"));
    shift_tab(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("favorites"));
    click(&mut rt, "general");
    assert_eq!(rt.state.calls, [2, 0]);
    assert!(rt.a11y_audit().is_empty());
}
