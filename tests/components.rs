use rune_macos_glass::{
    ButtonStyle, Glass, Intensity,
    rune::{Color, Cx, El, Env, Key, KeyEvent, Runtime, SystemAccent, SystemMaterial, col},
};

#[derive(Default)]
struct Model {
    count: usize,
    query: rune::TextEdit,
    selected: bool,
}

fn view(s: &Model, cx: &mut Cx<Model>) -> El {
    let g = Glass::system(cx);
    g.surface(
        col().w_full().h_full().gap(10.0).padding(10.0),
        SystemMaterial::Glass,
    )
    .child(g.button(
        "disabled",
        "Disabled",
        ButtonStyle::Plain,
        false,
        |s: &mut Model| s.count += 10,
    ))
    .child(
        g.button("add", "Add", ButtonStyle::Primary, true, |s: &mut Model| {
            s.count += 1
        }),
    )
    .child(
        g.sidebar_item("folder", "Folder", s.selected, |s: &mut Model| {
            s.selected = true
        }),
    )
    .child(
        g.search("search", "Search files", &s.query, |s: &mut Model| {
            &mut s.query
        }),
    )
}

fn setup(dark: bool) -> Runtime<Model> {
    let mut rt = Runtime::new(Model::default(), view, (360.0, 340.0), Env::new(dark, 2.0));
    rt.frame(0.0);
    rt
}

fn click(rt: &mut Runtime<Model>, key: &str) {
    let (x, y) = rt.find(key).unwrap();
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.016);
}

#[test]
fn workspace_title_and_search_share_compact_toolbar() {
    let mut rt = Runtime::new(
        Model::default(),
        |s: &Model, cx: &mut Cx<Model>| {
            let g = Glass::system(cx);
            let search = g.search("search", "Search settings", &s.query, |s: &mut Model| {
                &mut s.query
            });
            g.workspace(
                g.sidebar("Pages"),
                "Notifications",
                search,
                g.settings("Messages"),
            )
        },
        (620.0, 420.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    let ([x, _, width, _], _) = rt.presented("workspace-title").unwrap();
    let ([field, _, input_width, _], _) = rt.presented("search").unwrap();
    assert!(
        width >= 100.0 && x + width < field && input_width >= 100.0 && field + input_width <= 620.0,
        "title: {x}+{width}, search: {field}+{input_width}"
    );
}

#[test]
fn keyboard_skips_disabled_and_activates_button() {
    let mut rt = setup(false);
    rt.key(KeyEvent::from(Key::Tab));
    rt.frame(0.016);
    assert_eq!(rt.presented_focus_key(), Some("add"));
    rt.key(KeyEvent::from(Key::Enter));
    rt.frame(0.016);
    assert_eq!(rt.state.count, 1);
}

#[test]
fn controls_have_accessible_names() {
    let tree = setup(false).accessibility_tree();
    assert!(
        tree.nodes
            .iter()
            .any(|(_, n)| n.role() == rune::a11y::Role::Button && n.label() == Some("Add"))
    );
    assert!(
        tree.nodes
            .iter()
            .any(|(_, n)| n.label() == Some("Search files"))
    );
}

#[test]
fn pointer_and_text_reach_the_consumers_model() {
    let mut rt = setup(true);
    click(&mut rt, "disabled");
    assert_eq!(rt.state.count, 0);
    click(&mut rt, "add");
    assert_eq!(rt.state.count, 1);
    click(&mut rt, "folder");
    assert!(rt.state.selected);
    assert!(
        rt.accessibility_tree()
            .nodes
            .iter()
            .any(|(_, n)| n.label() == Some("Folder, selected"))
    );
    click(&mut rt, "search");
    rt.key(KeyEvent::from(Key::Text("café".into())));
    rt.frame(0.016);
    assert_eq!(rt.state.query.text, "café");
}

#[test]
fn preference_changes_rebuild_existing_views() {
    use std::cell::Cell;
    type Probe = Cell<Option<Glass>>;
    let mut rt = Runtime::new(
        Probe::default(),
        |sample: &Probe, cx: &mut Cx<Probe>| {
            let g = Glass::system(cx);
            sample.set(Some(g));
            g.window(col())
        },
        (360.0, 300.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    let purple = Color::srgb(0x9530cd);
    let graphite = Color::srgb(0x858585);
    let ring = Color::srgb(0x834498);
    let selection = Color::srgb(0xf5c49c);
    for color in [purple, graphite] {
        rt.set_system_accent(
            SystemAccent::new(color, color)
                .with_focus(ring, ring)
                .with_selection(selection, selection),
        );
        rt.frame(0.016);
        let g = rt.state.get().unwrap();
        assert_eq!(
            (g.accent(), g.focus(), g.selection()),
            (color, ring, selection)
        );
        assert_eq!(
            g.with_intensity(Intensity::Tint(255)).intensity,
            Intensity::Tint(100)
        );
    }
    rt.set_system_dark(true);
    rt.set_differentiate_without_color(true);
    rt.set_system_increased_contrast(true);
    rt.set_system_reduced_motion(true);
    rt.frame(0.016);
    let g = rt.state.get().unwrap();
    assert!(g.dark && g.high_contrast && g.opaque && g.reduced_motion && g.differentiate);
    assert_eq!(g.focus(), g.ink());
    assert_eq!(g.intensity, Intensity::System);
    assert!(rt.system_materials().is_empty());
    rt.set_system_increased_contrast(false);
    rt.set_differentiate_without_color(false);
    rt.set_system_reduced_motion(false);
    rt.set_system_accent(SystemAccent::DEFAULT);
    rt.frame(0.016);
    let g = rt.state.get().unwrap();
    assert_eq!(g.accent(), SystemAccent::DEFAULT.accent(true));
    assert!(!g.reduced_motion && !g.differentiate && !g.high_contrast);
}

#[test]
fn accessibility_preference_removes_material_at_runtime() {
    for dark in [false, true] {
        let mut rt = setup(dark);
        assert_eq!(
            rt.system_materials().len(),
            usize::from(cfg!(target_os = "macos"))
        );
        rt.set_system_reduced_transparency(true);
        rt.frame(0.016);
        assert!(rt.system_materials().is_empty());
        assert!(rt.find("add").is_some());
        rt.set_system_reduced_transparency(false);
        rt.frame(0.016);
        assert_eq!(
            rt.system_materials().len(),
            usize::from(cfg!(target_os = "macos"))
        );
        rt.set_system_increased_contrast(true);
        rt.frame(0.016);
        assert!(rt.system_materials().is_empty());
    }
}
