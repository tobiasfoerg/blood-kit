use rune_macos_glass::{
    Glass,
    rune::{
        Cx, El, Env, Key, KeyEvent, Runtime,
        a11y::{Role, Toggled},
        col,
    },
};

#[path = "support/tear.rs"]
mod tear;

#[derive(Default)]
struct Delivery {
    alerts: bool,
    sound: bool,
    changes: usize,
}

fn view(s: &Delivery, cx: &mut Cx<Delivery>) -> El {
    let g = Glass::system(cx);
    col().w_full().h_full().padding(16.0).child(g.section(
        "Notifications",
        [
            g.toggle_row(
                "alerts",
                "Alerts",
                "",
                s.alerts,
                true,
                |s: &mut Delivery, value| {
                    s.alerts = value;
                    s.changes += 1;
                },
            ),
            g.checkbox_row(
                "sound",
                "Play sound",
                "Requires alerts",
                s.sound,
                s.alerts,
                |s: &mut Delivery, value| {
                    s.sound = value;
                    s.changes += 1;
                },
            ),
        ],
    ))
}

fn open() -> Runtime<Delivery> {
    let mut rt = Runtime::new(
        Delivery::default(),
        view,
        (400.0, 300.0),
        Env::new(false, 2.0),
    );
    rt.frame(0.0);
    rt
}

fn tap(rt: &mut Runtime<Delivery>, key: &str, cancel: bool) {
    let (x, y) = rt.find(key).expect("control is visible");
    rt.pointer_down(x, y);
    rt.frame(0.004);
    if cancel {
        rt.cancel_pointer();
    }
    rt.pointer_up(x, y);
    rt.frame(0.004);
}

#[test]
fn component_sequences() {
    tear::run(
        "component_sequences",
        open,
        |_| vec!["alerts", "sound", "cancel", "space", "reverse"],
        |rt, action| {
            let before = (rt.state.alerts, rt.state.sound);
            let count = rt.state.changes;
            let (label, expected, calls) = match action {
                "alerts" | "space" => {
                    if action == "space" {
                        rt.update(|_, tx| tx.focus("alerts", true));
                        rt.frame(0.016);
                        rt.key(KeyEvent::from(Key::Text(" ".into())));
                        rt.frame(0.016);
                    } else {
                        tap(rt, action, false);
                    }
                    (action, (!before.0, before.1), 1)
                }
                "sound" => {
                    tap(rt, action, false);
                    if before.0 {
                        ("enabled", (true, !before.1), 1)
                    } else {
                        ("disabled", before, 0)
                    }
                }
                "cancel" => {
                    tap(rt, "alerts", true);
                    (action, before, 0)
                }
                "reverse" => {
                    tap(rt, "alerts", false);
                    assert_ne!(rt.state.alerts, before.0, "first activation");
                    tap(rt, "alerts", false);
                    (action, before, 2)
                }
                _ => unreachable!(),
            };
            assert_eq!(
                (rt.state.alerts, rt.state.sound),
                expected,
                "only the activated value changes"
            );
            assert_eq!(
                rt.state.changes,
                count + calls,
                "one callback per activation"
            );
            label
        },
        &[
            "alerts", "space", "enabled", "disabled", "cancel", "reverse",
        ],
    );
}

#[test]
fn accessibility_sequences() {
    tear::run(
        "accessibility_sequences",
        open,
        |_| vec!["alerts", "sound", "contrast", "marks", "tab"],
        |rt, action| {
            let from_switch = rt.presented_focus_key() == Some("alerts");
            match action {
                "alerts" | "sound" => tap(rt, action, false),
                "contrast" => rt.set_system_increased_contrast(!rt.system_increased_contrast()),
                "marks" => rt.set_differentiate_without_color(!rt.differentiate_without_color()),
                "tab" => rt.key(KeyEvent::from(Key::Tab)),
                _ => unreachable!(),
            }
            rt.frame(0.016);
            // Read the settled border, not the first frame of the color transition.
            rt.settle_all();
            rt.frame(0.0);
            let tree = rt.accessibility_tree();
            for (role, label, checked, disabled) in [
                (Role::Switch, "Alerts", rt.state.alerts, false),
                (
                    Role::CheckBox,
                    "Play sound",
                    rt.state.sound,
                    !rt.state.alerts,
                ),
            ] {
                let mut nodes = tree
                    .nodes
                    .iter()
                    .filter(|(_, n)| n.role() == role && n.label() == Some(label));
                let (_, node) = nodes.next().unwrap_or_else(|| panic!("missing {label}"));
                assert!(nodes.next().is_none(), "unique control: {label}");
                assert_eq!(node.is_disabled(), disabled, "disabled semantics: {label}");
                assert_eq!(
                    node.toggled(),
                    Some(if checked {
                        Toggled::True
                    } else {
                        Toggled::False
                    }),
                    "announced value: {label}"
                );
            }
            assert!(rt.a11y_audit().is_empty(), "accessibility audit");
            // The track contains the thumb and, when requested, one noncolor mark.
            let elements = rt.elements();
            let thumb = elements
                .iter()
                .find(|e| e.key.as_deref() == Some("thumb"))
                .expect("switch thumb");
            let track = thumb.parent.expect("switch track");
            let children = elements.iter().filter(|e| e.parent == Some(track)).count();
            assert_eq!(
                children,
                1 + usize::from(rt.differentiate_without_color()),
                "switch mark"
            );
            let alpha = if rt.system_increased_contrast() {
                0.52
            } else {
                0.09
            };
            assert_eq!(
                elements[track].border_color,
                Some(rune_macos_glass::rune::Color::srgb(0x19191d).alpha(alpha)),
                "switch contrast"
            );
            if action == "tab" && rt.state.alerts {
                let expected = if from_switch { "sound" } else { "alerts" };
                assert_eq!(
                    rt.presented_focus_key(),
                    Some(expected),
                    "enabled traversal"
                );
            }
            if action == "tab" && !rt.state.alerts {
                assert_eq!(
                    rt.presented_focus_key(),
                    Some("alerts"),
                    "skip disabled checkbox"
                );
                "skip-disabled"
            } else if action == "alerts" && !rt.state.alerts && rt.state.sound {
                "checked-disabled"
            } else {
                action
            }
        },
        &[
            "alerts",
            "sound",
            "contrast",
            "marks",
            "tab",
            "skip-disabled",
            "checked-disabled",
        ],
    );
}
