#[path = "support/tear.rs"]
mod tear;

use rune_macos_glass::rune::a11y::{Role, Toggled};
use rune_macos_glass::{
    ButtonStyle, Glass,
    rune::{Cx, El, Env, Key, KeyEvent, PopupMenu, Runtime, SystemAccent, col, row},
};

const MODES: &[&str] = &["Automatic", "Always ask", "Never"];

#[derive(Default)]
struct Model {
    checked: bool,
    check_changes: usize,
    options: usize,
    option_changes: usize,
    options_clicks: usize,
    toggle: bool,
}

fn tap(rt: &mut Runtime<Model>, key: &str) {
    let (x, y) = rt.find(key).unwrap_or_else(|| panic!("missing {key}"));
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.016);
}

fn press(rt: &mut Runtime<Model>, key: Key) {
    rt.key(KeyEvent::from(key));
    rt.frame(0.016);
}

fn focus(rt: &mut Runtime<Model>, key: &str) {
    rt.update(|_, tx| tx.focus(key, true));
    rt.frame(0.0);
}

fn main_view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    col()
        .w_full()
        .h_full()
        .padding(10.0)
        .gap(10.0)
        .child(
            g.settings("General")
                .child(g.checkbox_row(
                    "check",
                    "Show in menu bar",
                    "Also appears in Control Gallery.",
                    s.checked,
                    true,
                    |s: &mut Model, on| {
                        s.checked = on;
                        s.check_changes += 1;
                    },
                ))
                .child(g.separator())
                .child(g.choice_row(
                    "choice",
                    "Opening files:",
                    "Choose how documents open.",
                    MODES,
                    s.options,
                    true,
                    |s: &mut Model, index| {
                        s.options = index;
                        s.option_changes += 1;
                    },
                )),
        )
        .child(
            row()
                .w(380.0)
                .center_y()
                .gap(8.0)
                .child(
                    g.checkbox_row("clock", "Clock", "", s.toggle, true, |s: &mut Model, on| {
                        s.toggle = on;
                    })
                    .w(190.0),
                )
                .child(g.button(
                    "clock-options",
                    "Clock Options...",
                    ButtonStyle::Plain,
                    true,
                    |s: &mut Model| s.options_clicks += 1,
                )),
        )
}

fn app() -> Runtime<Model> {
    let mut rt = Runtime::new(
        Model::default(),
        main_view,
        (420.0, 320.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    rt
}

#[test]
fn checkbox_row_label_and_box_share_one_target_and_change_once() {
    let mut rt = app();
    let ([x, y, w, h], _) = rt.presented("check").unwrap();
    for (dx, dy) in [(14.5, h * 0.5), (w - 30.0, h * 0.5), (w * 0.5, h * 0.5)] {
        let before = rt.state.check_changes;
        let (px, py) = (x + dx, y + dy);
        rt.pointer_down(px, py);
        rt.frame(0.016);
        assert_eq!(
            rt.state.check_changes, before,
            "press alone must not toggle"
        );
        rt.pointer_up(px, py);
        rt.frame(0.016);
        assert_eq!(rt.state.check_changes, before + 1);
        assert_eq!(rt.state.checked, (before + 1) % 2 == 1);
    }
    assert!(rt.find("check-row").is_some());
}

#[test]
fn checkbox_keyboard_space_changes_once_and_adjacent_button_is_independent() {
    let mut rt = app();
    rt.key(KeyEvent::from(Key::Tab));
    rt.frame(0.016);
    assert_eq!(rt.presented_focus_key(), Some("check"));
    let before = rt.state.check_changes;
    press(&mut rt, Key::Text(" ".into()));
    assert!(rt.state.checked);
    assert_eq!(rt.state.check_changes, before + 1);

    let toggled = rt.state.toggle;
    tap(&mut rt, "clock-options");
    assert_eq!(rt.state.options_clicks, 1);
    assert_eq!(rt.state.toggle, toggled);
    assert_eq!(
        rt.accessibility_tree()
            .nodes
            .iter()
            .filter(|(_, n)| n.role() == Role::CheckBox && n.label() == Some("Clock"))
            .count(),
        1
    );
}

#[test]
fn checkbox_exposes_role_name_detail_and_checked_state() {
    let mut rt = app();
    let tree = rt.accessibility_tree();
    let node = tree
        .nodes
        .iter()
        .find(|(_, n)| n.role() == Role::CheckBox && n.label() == Some("Show in menu bar"))
        .map(|(_, n)| n)
        .expect("checkbox");
    assert_eq!(node.toggled(), Some(Toggled::False));
    assert_eq!(node.description(), Some("Also appears in Control Gallery."));
    assert!(rt.a11y_audit().is_empty(), "{:?}", rt.a11y_audit());
    tap(&mut rt, "check");
    let tree = rt.accessibility_tree();
    let node = tree
        .nodes
        .iter()
        .find(|(_, n)| n.role() == Role::CheckBox && n.label() == Some("Show in menu bar"))
        .map(|(_, n)| n)
        .unwrap();
    assert_eq!(node.toggled(), Some(Toggled::True));
}

#[test]
fn choice_click_opens_anchored_picker_over_current_value() {
    let mut rt = app();
    let (found, _) = rt.find("choice").unwrap();
    let ([x, _, w, h], _) = rt.presented("choice").unwrap();
    assert!(found > x && found < x + w && h == 24.0);
    tap(&mut rt, "choice");
    let expected = PopupMenu::picker(
        [("0", "Automatic"), ("1", "Always ask"), ("2", "Never")],
        "0",
    );
    assert_eq!(rt.popup_menu(), Some(&expected));
    assert_eq!(rt.state.option_changes, 0, "opening does not commit");
    let entries = expected.entries();
    assert_eq!(entries.len(), 3);
    assert!(expected.find("0").is_some_and(|item| item.is_checked()));
    assert!(expected.find("1").is_some_and(|item| !item.is_checked()));
    rt.resolve_popup(Some("2")).unwrap();
    rt.frame(0.016);
    assert_eq!(rt.state.options, 2);
    assert_eq!(rt.state.option_changes, 1);
    assert_eq!(rt.popup_menu(), None);
    assert_eq!(
        rt.resolve_popup(Some("1")),
        Err(rune_macos_glass::rune::PopupMenuError::NotOpen)
    );

    tap(&mut rt, "choice");
    assert_eq!(
        rt.popup_menu().and_then(|menu| menu.selected_id()),
        Some("2")
    );
    rt.resolve_popup(Some("1")).unwrap();
    rt.frame(0.016);
    assert_eq!(rt.state.options, 1);
    assert_eq!(rt.state.option_changes, 2);
}

// Once opened, AppKit owns arrows, Return and Escape. Simulate the host result
// at Rune's popup boundary; Runtime::key alone cannot drive an NSMenu.
#[test]
fn choice_space_opens_and_cancel_keeps_value_and_focus() {
    let mut rt = app();
    focus(&mut rt, "choice");
    assert_eq!(rt.presented_focus_key(), Some("choice"));
    press(&mut rt, Key::Text(" ".into()));
    assert!(rt.popup_menu().is_some());
    assert_eq!(rt.state.option_changes, 0);
    rt.resolve_popup(None).unwrap();
    rt.frame(0.016);
    assert_eq!(rt.state.options, 0);
    assert_eq!(rt.state.option_changes, 0);
    assert_eq!(rt.popup_menu(), None);
    assert_eq!(rt.presented_focus_key(), Some("choice"));

    press(&mut rt, Key::Text(" ".into()));
    rt.resolve_popup(Some("1")).unwrap();
    rt.frame(0.016);
    assert_eq!(rt.state.options, 1);
    assert_eq!(rt.state.option_changes, 1);
    assert_eq!(rt.presented_focus_key(), Some("choice"));
    press(&mut rt, Key::Text(" ".into()));
    rt.resolve_popup(Some("1")).unwrap();
    rt.frame(0.016);
    assert_eq!(
        rt.state.option_changes, 2,
        "choosing again reports the pick once"
    );
}

#[test]
fn picker_sequences() {
    tear::run(
        "picker_sequences",
        app,
        |rt| {
            if rt.popup_menu().is_some() {
                vec!["cancel", "commit-0", "commit-1", "commit-2"]
            } else {
                vec!["open-pointer", "open-keyboard", "focus", "repeat"]
            }
        },
        |rt, action| match action {
            "open-pointer" | "open-keyboard" => {
                let changes = rt.state.option_changes;
                let selected = rt.state.options;
                let label = if action == "open-pointer" {
                    tap(rt, "choice");
                    "pointer-open"
                } else {
                    focus(rt, "choice");
                    press(rt, Key::Text(" ".into()));
                    "keyboard-open"
                };
                let menu = rt.popup_menu().expect("picker opens");
                assert_eq!(
                    menu.selected_id(),
                    Some(["0", "1", "2"][selected]),
                    "selected anchor"
                );
                for (i, id) in ["0", "1", "2"].iter().enumerate() {
                    assert_eq!(
                        menu.find(id).unwrap().is_checked(),
                        i == selected,
                        "exactly one checkmark"
                    );
                }
                assert_eq!(rt.state.option_changes, changes, "opening does not commit");
                label
            }
            "focus" => {
                focus(rt, "choice");
                assert_eq!(rt.presented_focus_key(), Some("choice"), "choice focus");
                "focus"
            }
            "cancel" => {
                let selected = rt.state.options;
                let changes = rt.state.option_changes;
                rt.resolve_popup(None).unwrap();
                rt.frame(0.016);
                assert_eq!(rt.state.options, selected, "cancel keeps selection");
                assert_eq!(
                    rt.state.option_changes, changes,
                    "cancel does not call back"
                );
                assert_eq!(rt.popup_menu(), None, "cancel closes picker");
                assert_eq!(
                    rt.presented_focus_key(),
                    Some("choice"),
                    "cancel keeps focus"
                );
                "cancel"
            }
            "commit-0" | "commit-1" | "commit-2" => {
                let id = match action {
                    "commit-0" => "0",
                    "commit-1" => "1",
                    _ => "2",
                };
                let selected = id.parse::<usize>().unwrap();
                let changes = rt.state.option_changes;
                rt.resolve_popup(Some(id)).unwrap();
                rt.frame(0.016);
                assert_eq!(rt.state.options, selected, "host commit updates selection");
                assert_eq!(
                    rt.state.option_changes,
                    changes + 1,
                    "commit calls back once"
                );
                assert_eq!(rt.popup_menu(), None, "commit closes picker");
                assert_eq!(
                    rt.presented_focus_key(),
                    Some("choice"),
                    "commit keeps focus"
                );
                "commit"
            }
            "repeat" => {
                let selected = rt.state.options;
                let changes = rt.state.option_changes;
                tap(rt, "choice");
                assert!(rt.popup_menu().is_some(), "repeat opens picker");
                rt.resolve_popup(Some(match selected {
                    0 => "0",
                    1 => "1",
                    _ => "2",
                }))
                .unwrap();
                rt.frame(0.016);
                assert_eq!(rt.state.options, selected, "repeat keeps selection");
                assert_eq!(
                    rt.state.option_changes,
                    changes + 1,
                    "repeat calls back once"
                );
                assert_eq!(rt.popup_menu(), None, "repeat closes picker");
                "repeat"
            }
            _ => panic!("unknown picker action: {action}"),
        },
        &[
            "pointer-open",
            "keyboard-open",
            "focus",
            "commit",
            "cancel",
            "repeat",
        ],
    );
}

#[test]
fn arrow_down_on_focused_choice_opens_menu_like_a_popup_button() {
    let mut rt = app();
    focus(&mut rt, "choice");
    press(&mut rt, Key::Down);
    assert!(rt.popup_menu().is_some());
    rt.resolve_popup(None).unwrap();
    rt.frame(0.016);
    assert_eq!(rt.presented_focus_key(), Some("choice"));
}

#[test]
fn return_on_closed_choice_does_not_open_menu() {
    let mut rt = app();
    focus(&mut rt, "choice");
    press(&mut rt, Key::Enter);
    assert_eq!(rt.popup_menu(), None);
    assert_eq!(rt.state.option_changes, 0);
}

#[test]
fn choice_exposes_combobox_role_name_and_value() {
    let mut rt = app();
    let tree = rt.accessibility_tree();
    let node = tree
        .nodes
        .iter()
        .find(|(_, n)| n.role() == Role::ComboBox && n.label() == Some("Opening files:"))
        .map(|(_, n)| n)
        .expect("combobox");
    assert_eq!(node.value(), Some("Automatic"));
    assert!(!node.is_disabled());
    assert!(rt.a11y_audit().is_empty(), "{:?}", rt.a11y_audit());
    rt.update(|s, _| s.options = 2);
    rt.frame(0.016);
    let tree = rt.accessibility_tree();
    let node = tree
        .nodes
        .iter()
        .find(|(_, n)| n.role() == Role::ComboBox && n.label() == Some("Opening files:"))
        .map(|(_, n)| n)
        .unwrap();
    assert_eq!(node.value(), Some("Never"));
}

struct EdgeModel {
    disabled_check: bool,
    disabled_check_changes: usize,
    disabled_choice: usize,
    disabled_choice_changes: usize,
    zero_changes: usize,
    one_changes: usize,
    next: usize,
}

impl Default for EdgeModel {
    fn default() -> Self {
        Self {
            disabled_check: true,
            disabled_check_changes: 0,
            disabled_choice: 1,
            disabled_choice_changes: 0,
            zero_changes: 0,
            one_changes: 0,
            next: 0,
        }
    }
}

const EMPTY: &[&str] = &[];
const ONE: &[&str] = &["Fixed"];

fn edge_view(s: &EdgeModel, cx: &mut Cx<EdgeModel>) -> El {
    let g = Glass::system(cx);
    col().w_full().h_full().padding(10.0).gap(8.0).child(
        g.settings("Edges")
            .child(g.checkbox_row(
                "disabled-check",
                "Disabled checkbox",
                "Cannot change.",
                s.disabled_check,
                false,
                |s: &mut EdgeModel, on| {
                    s.disabled_check = on;
                    s.disabled_check_changes += 1;
                },
            ))
            .child(g.separator())
            .child(g.choice_row(
                "disabled-choice",
                "Disabled choice",
                "",
                MODES,
                s.disabled_choice,
                false,
                |s: &mut EdgeModel, index| {
                    s.disabled_choice = index;
                    s.disabled_choice_changes += 1;
                },
            ))
            .child(g.separator())
            .child(g.choice_row(
                "zero",
                "No choices",
                "",
                EMPTY,
                0,
                true,
                |s: &mut EdgeModel, _| s.zero_changes += 1,
            ))
            .child(g.separator())
            .child(g.choice_row(
                "one",
                "Fixed choice",
                "",
                ONE,
                0,
                true,
                |s: &mut EdgeModel, _| s.one_changes += 1,
            ))
            .child(g.separator())
            .child(g.choice_row(
                "disabled-one",
                "Disabled fixed choice",
                "",
                ONE,
                0,
                false,
                |s: &mut EdgeModel, _| s.one_changes += 1,
            ))
            .child(g.checkbox_row(
                "next",
                "Next action",
                "",
                false,
                true,
                |s: &mut EdgeModel, _| s.next += 1,
            )),
    )
}

fn edge_app() -> Runtime<EdgeModel> {
    let mut rt = Runtime::new(
        EdgeModel::default(),
        edge_view,
        (420.0, 360.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    rt
}

fn edge_tap(rt: &mut Runtime<EdgeModel>, key: &str) {
    let (x, y) = rt.find(key).unwrap_or_else(|| panic!("missing {key}"));
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.016);
}

#[test]
fn disabled_and_edge_choices_skip_actions_and_keyboard_focus() {
    let mut rt = edge_app();
    edge_tap(&mut rt, "disabled-check");
    assert!(rt.state.disabled_check);
    assert_eq!(rt.state.disabled_check_changes, 0);
    edge_tap(&mut rt, "disabled-choice");
    edge_tap(&mut rt, "zero");
    edge_tap(&mut rt, "one");
    edge_tap(&mut rt, "disabled-one");
    assert_eq!(rt.state.disabled_choice, 1);
    assert_eq!(rt.state.disabled_choice_changes, 0);
    assert_eq!(rt.state.zero_changes, 0);
    assert_eq!(rt.state.one_changes, 0);
    assert_eq!(rt.popup_menu(), None);

    rt.key(KeyEvent::from(Key::Tab));
    rt.frame(0.016);
    assert_eq!(rt.presented_focus_key(), Some("next"));
    rt.key(KeyEvent::from(Key::Tab));
    rt.frame(0.016);
    assert_eq!(rt.presented_focus_key(), Some("next"));

    let tree = rt.accessibility_tree();
    assert!(
        tree.nodes
            .iter()
            .any(|(_, n)| n.label() == Some("Disabled fixed choice") && n.is_disabled())
    );
    let disabled_check = tree
        .nodes
        .iter()
        .find(|(_, n)| n.label() == Some("Disabled checkbox"))
        .map(|(_, n)| n)
        .expect("disabled checkbox");
    assert_eq!(disabled_check.role(), Role::CheckBox);
    assert!(disabled_check.is_disabled());
    let disabled_choice = tree
        .nodes
        .iter()
        .find(|(_, n)| n.role() == Role::ComboBox && n.label() == Some("Disabled choice"))
        .map(|(_, n)| n)
        .expect("disabled choice");
    assert!(disabled_choice.is_disabled());
    assert_eq!(disabled_choice.value(), Some("Always ask"));
    let zero = tree
        .nodes
        .iter()
        .find(|(_, n)| n.role() == Role::ComboBox && n.label() == Some("No choices"))
        .map(|(_, n)| n)
        .expect("zero choice");
    assert!(zero.is_disabled());
    assert_eq!(zero.value(), Some("Unavailable"));
    let one = tree
        .nodes
        .iter()
        .find(|(_, n)| n.label() == Some("Fixed choice"))
        .map(|(_, n)| n)
        .expect("one choice");
    assert_eq!(one.role(), Role::Group);
    assert_eq!(one.value(), Some("Fixed"));
    assert!(!one.is_disabled());
    assert!(rt.a11y_audit().is_empty(), "{:?}", rt.a11y_audit());
}

#[derive(Default)]
struct ManyModel {
    selected: usize,
    changes: usize,
}

fn many_view(s: &ManyModel, cx: &mut Cx<ManyModel>) -> El {
    let g = Glass::system(cx);
    let names: Vec<String> = (0..200).map(|index| format!("Choice {index}")).collect();
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    col()
        .w_full()
        .h_full()
        .padding(10.0)
        .child(g.group("Many").child(g.choice_row(
            "many",
            "Two hundred choices",
            "",
            &refs,
            s.selected,
            true,
            |s: &mut ManyModel, index| {
                s.selected = index;
                s.changes += 1;
            },
        )))
}

#[test]
fn two_hundred_choices_use_stable_ids_and_pick_the_last_once() {
    let mut rt = Runtime::new(
        ManyModel::default(),
        many_view,
        (420.0, 140.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    let (x, y) = rt.find("many").unwrap();
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.016);
    let menu = rt.popup_menu().expect("menu open");
    assert_eq!(menu.entries().len(), 200);
    assert_eq!(menu.selected_id(), Some("0"));
    assert_eq!(
        menu.find("0").map(|item| item.title.as_str()),
        Some("Choice 0")
    );
    assert_eq!(
        menu.find("199").map(|item| item.title.as_str()),
        Some("Choice 199")
    );
    rt.resolve_popup(Some("199")).unwrap();
    rt.frame(0.016);
    assert_eq!(rt.state.selected, 199);
    assert_eq!(rt.state.changes, 1);
    assert_eq!(rt.popup_menu(), None);
}

fn long_view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    col().w_full().h_full().padding(20.0).child(
        g.group("Long").child(g.choice_row(
            "long-value",
            "Automatically hide and show the menu bar when no other application is active",
            "Controls with long translated labels and values stay readable.",
            &[
                "A very long choice value that must move below its label before it overlaps anything at all",
                "Short",
            ],
            s.options,
            true,
            |s: &mut Model, index| s.options = index,
        )),
    )
}

#[test]
fn picker_ignores_a_stale_response_after_disabling() {
    let mut rt = Runtime::new(
        Model::default(),
        |s: &Model, cx: &mut Cx<Model>| {
            Glass::system(cx).choice_row(
                "live",
                "Live",
                "",
                MODES,
                s.options,
                !s.checked,
                |s: &mut Model, _| s.option_changes += 1,
            )
        },
        (400.0, 170.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    tap(&mut rt, "live");
    assert!(rt.popup_menu().is_some());
    rt.update(|s, _| s.checked = true);
    rt.frame(0.016);
    if rt.popup_menu().is_some() {
        rt.resolve_popup(Some("1")).unwrap();
        rt.frame(0.016);
    }
    assert_eq!(rt.state.option_changes, 0);
}

#[test]
fn long_labels_wrap_and_long_values_move_below_at_compact_and_short_sizes() {
    for (width, height) in [(400.0, 370.0), (540.0, 300.0)] {
        let mut rt = Runtime::new(
            Model::default(),
            long_view,
            (width, height),
            Env::new(false, 1.0),
        );
        rt.frame(0.0);
        let ([rx, ry, rw, rh], _) = rt.presented("long-value-row").unwrap();
        let ([vx, vy, vw, vh], _) = rt.presented("long-value").unwrap();
        assert!(rh > 37.0, "{width}x{height}: row should grow, got {rh}");
        assert!(
            vx >= rx - 0.01 && vx + vw <= rx + rw + 0.01,
            "{width}x{height}: value {vx}+{vw} inside row {rx}+{rw}"
        );
        let elements = rt.elements();
        let row = elements
            .iter()
            .position(|e| e.key.as_deref() == Some("long-value-row"))
            .unwrap();
        let [_, cy, _, ch] = elements
            .iter()
            .find(|e| e.parent == Some(row) && e.key.is_none())
            .unwrap()
            .rect;
        assert!(
            vy >= cy + ch,
            "{width}x{height}: copy ends at {}, value y={vy}",
            cy + ch
        );
        assert!(
            vy + vh <= ry + rh + 0.01,
            "{width}x{height}: value {vy}+{vh} inside row {ry}+{rh}"
        );
        assert!(rt.a11y_audit().is_empty(), "{:?}", rt.a11y_audit());
    }
}

#[test]
fn long_label_with_a_short_value_stays_inside_every_row() {
    fn view(s: &Model, cx: &mut Cx<Model>) -> El {
        let g = Glass::system(cx);
        col().w_full().h_full().padding(20.0).child(
            g.group("Long").child(g.choice_row(
                "short",
                "An exceptionally long translated setting label that has to wrap across multiple lines without colliding with its value",
                "And an equally long detail sentence that explains the setting in plain language.",
                MODES,
                s.options,
                true,
                |s: &mut Model, index| s.options = index,
            )),
        )
    }
    for width in [400.0, 540.0] {
        let mut rt = Runtime::new(Model::default(), view, (width, 370.0), Env::new(false, 1.0));
        rt.frame(0.0);
        let ([rx, ry, rw, rh], _) = rt.presented("short-row").unwrap();
        let ([vx, vy, vw, vh], _) = rt.presented("short").unwrap();
        assert!(rh > 50.0, "wrapped copy grows row: {rh}");
        assert!(
            vx >= rx - 0.01 && vx + vw <= rx + rw + 0.01,
            "{vx}+{vw} in {rx}+{rw}"
        );
        assert!(
            vy >= ry && vy + vh <= ry + rh + 0.01,
            "{vy}+{vh} in {ry}+{rh}"
        );
    }
}

#[test]
fn states_follow_host_preferences_without_losing_roles_or_focus() {
    let mut rt = app();
    focus(&mut rt, "check");
    assert_eq!(rt.presented_focus_key(), Some("check"));
    let accent = SystemAccent::new(
        rune_macos_glass::rune::Color::srgb(0x9530cd),
        rune_macos_glass::rune::Color::srgb(0x858585),
    );
    rt.set_system_accent(accent);
    rt.set_system_dark(true);
    rt.set_differentiate_without_color(true);
    rt.set_system_increased_contrast(true);
    rt.set_system_reduced_motion(true);
    rt.frame(0.016);
    assert!(rt.find("check").is_some() && rt.find("choice").is_some());
    assert_eq!(rt.presented_focus_key(), Some("check"));
    assert!(rt.a11y_audit().is_empty(), "{:?}", rt.a11y_audit());
    assert_eq!(
        rt.accessibility_tree()
            .nodes
            .iter()
            .filter(|(_, n)| n.role() == Role::ComboBox && n.label() == Some("Opening files:"))
            .count(),
        1
    );
    focus(&mut rt, "choice");
    press(&mut rt, Key::Text(" ".into()));
    assert!(rt.popup_menu().is_some());
    rt.resolve_popup(None).unwrap();
    rt.frame(0.016);
    assert_eq!(rt.presented_focus_key(), Some("choice"));
}

#[test]
fn choice_and_checkbox_render_original_fallbacks_off_the_main_thread() {
    std::thread::spawn(|| {
        let mut rt = Runtime::new(
            Model::default(),
            |s: &Model, cx: &mut Cx<Model>| {
                let g = Glass::system(cx);
                col()
                    .w_full()
                    .h_full()
                    .padding(10.0)
                    .gap(8.0)
                    .child(g.checkbox_row(
                        "fallback-check",
                        "Fallback check",
                        "",
                        true,
                        true,
                        |s: &mut Model, on| s.checked = on,
                    ))
                    .child(g.choice_row(
                        "fallback-choice",
                        "Fallback choice",
                        "",
                        MODES,
                        s.options,
                        true,
                        |s: &mut Model, index| s.options = index,
                    ))
            },
            (360.0, 200.0),
            Env::new(false, 1.0),
        );
        rt.frame(0.0);
        assert!(rt.find("fallback-check").is_some());
        assert!(rt.find("fallback-choice").is_some());
        assert!(rt.a11y_audit().is_empty(), "{:?}", rt.a11y_audit());
        let (x, y) = rt.find("fallback-choice").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.popup_menu().is_some());
        rt.resolve_popup(Some("2")).unwrap();
        rt.frame(0.016);
        assert_eq!(rt.state.options, 2);
    })
    .join()
    .unwrap();
}
