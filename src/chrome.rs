use crate::Glass;
use rune::{
    App, AppSpec, El, SystemMaterial, TextStyle, Titlebar, WindowOptions, col, el, row, text,
};

/// Native traffic lights and draggable content share one title bar.
#[derive(Clone, Copy, Debug)]
pub enum WindowStyle {
    /// Compact app preferences with a leading title.
    Settings,
    /// Sidebar navigation and a taller content toolbar.
    Workspace,
}

impl WindowStyle {
    /// Configure the Rune host; the application can still add menus and handlers.
    pub fn app<S: 'static>(self, spec: AppSpec<S>) -> App<S> {
        let bar = match self {
            Self::Settings => Titlebar::new(32.0).traffic_lights(9.0, 9.0),
            Self::Workspace => Titlebar::new(52.0).traffic_lights(16.0, 19.0),
        };
        App::new(spec)
            .window_options(WindowOptions::default().transparent(true))
            .titlebar(bar)
    }
}

impl Glass {
    /// Settings group with a live local tint adjustment and a System reset.
    pub fn appearance<S: 'static>(
        self,
        key: &str,
        change: impl Fn(&mut S, crate::Intensity) + 'static,
    ) -> El {
        let description = if self.opaque {
            "The window uses a solid background. Tint is unavailable."
        } else {
            "Adjust the tint of this window. Choose System to use the standard glass material."
        };
        let value = match self.intensity {
            _ if self.opaque => "Solid".to_owned(),
            crate::Intensity::System => "System".to_owned(),
            crate::Intensity::Tint(v) => format!("{v}% tint"),
        };
        let sample = row()
            .w_full()
            .h(46.0)
            .center()
            .radius(9.0)
            .gradient(
                self.paper().mix(self.accent(), 0.12),
                self.paper().mix(self.accent(), 0.32),
            )
            .child(
                row()
                    .w_full()
                    .h_full()
                    .center()
                    .radius(9.0)
                    .fill(self.wash())
                    .child(
                        text(value)
                            .font(TextStyle::new(12.0, 510.0))
                            .color(self.ink())
                            .px(10.0)
                            .py(4.0)
                            .radius(11.0)
                            .fill(self.paper()),
                    ),
            );
        self.settings("Window glass")
            .key(format!("{key}-group"))
            .child(el().w_full().pt(9.0).child(sample))
            .child(self.intensity_control(key, change))
            .child(self.separator())
            .child(
                text(description)
                    .w_full()
                    .wrap()
                    .py(10.0)
                    .font(TextStyle::new(12.0, 400.0))
                    .color(self.secondary()),
            )
    }
    fn backing(self, content: El) -> El {
        self.surface(col().w_full().h_full(), SystemMaterial::Glass)
            .child(content.w_full().h_full().fill(self.wash()))
    }

    fn paper(self) -> rune::Color {
        self.tone(0xffffff, 0x242426)
    }

    /// Compact preference window. Use with [`WindowStyle::Settings`].
    pub fn preferences(self, title: &str, form: El) -> El {
        let titlebar = row()
            .key("titlebar")
            .h(32.0)
            .w_full()
            .center_y()
            .pl((self.leading + 8.0).max(82.0))
            .pr(self.trailing + 10.0)
            .window_drag()
            .fill(self.paper().alpha(if self.opaque { 1.0 } else { 0.87 }))
            .child(
                text(title)
                    .font(TextStyle::new(13.0, 620.0))
                    .color(self.ink())
                    .truncate(),
            );
        self.backing(
            col().child(titlebar).child(self.separator()).child(
                col()
                    .grow(1.0)
                    .w_full()
                    .center()
                    .px(20.0)
                    .py(14.0)
                    .fill(self.paper())
                    .child(form.w_full().max_w(540.0).h_full()),
            ),
        )
    }

    /// Sidebar plus a raised title row over an opaque content area.
    /// Put search or actions in `tools`, or pass an empty element. With
    /// both, place search in [`Self::sidebar`] and the actions in `tools`.
    pub fn workspace(self, nav: El, title: &str, tools: El, body: El) -> El {
        self.workspace_with_navigation(nav, None, title, tools, body)
    }

    /// Workspace with optional leading toolbar navigation, e.g. Back and Forward.
    pub fn workspace_with_navigation(
        self,
        nav: El,
        history: Option<El>,
        title: &str,
        tools: El,
        body: El,
    ) -> El {
        let inset = if history.is_some() { 8.0 } else { 20.0 };
        let heading = row()
            .key("toolbar")
            .role("toolbar")
            .label(title)
            .w_full()
            .h(52.0)
            .center_y()
            .pl(inset)
            .pr(14.0 + self.trailing)
            .window_drag()
            .gap(10.0)
            .children(history.map(El::no_window_drag))
            .child(
                text(title)
                    .key("workspace-title")
                    .font(TextStyle::new(15.0, 610.0))
                    .color(self.ink())
                    .min_w(112.0)
                    .truncate(),
            )
            .child(el().grow(1.0))
            .child(tools.no_window_drag());
        let pane = col()
            .key("pane")
            .grow(1.0)
            .shrink()
            .min_w(0.0)
            .h_full()
            .fill(self.paper())
            .child(heading)
            .child(self.separator())
            .child(
                col()
                    .key("content")
                    .min_h(0.0)
                    .w_full()
                    .grow(1.0)
                    .px(20.0)
                    .py(12.0)
                    .child(body),
            );
        self.backing(
            row()
                .child(
                    nav.child(
                        el().absolute(0.0, 0.0)
                            .h(50.0)
                            .w_full()
                            .window_drag()
                            .a11y_hidden(),
                    ),
                )
                .child(
                    el().w(1.0)
                        .h_full()
                        .fill(
                            self.paper()
                                .mix(self.ink(), if self.high_contrast { 0.5 } else { 0.10 }),
                        )
                        .a11y_hidden(),
                )
                .child(pane),
        )
    }

    /// Segmented pane selector. Tab enters the selected pane; arrow keys
    /// select its neighbor and keep focus on the active segment.
    pub fn panes<S: 'static>(
        self,
        key: &str,
        labels: &[&str],
        selected: usize,
        select: impl Fn(&mut S, usize) + 'static + Copy,
    ) -> El {
        let mut tabs = row()
            .role("tablist")
            .focus_group()
            .label("Settings panes")
            .key(key)
            .px(2.0)
            .gap(1.0)
            .radius(7.0)
            .fill(self.ink().alpha(0.075));
        for (i, label) in labels.iter().copied().enumerate() {
            let active = i == selected;
            let mut face = row().h(20.0).px(14.0).center().radius(4.0).child(
                text(label)
                    .font(TextStyle::new(13.0, 400.0))
                    .color(self.ink())
                    .a11y_hidden(),
            );
            if active {
                face = face
                    .fill(self.tone(0xffffff, 0x67676b))
                    .border(1.0, self.line())
                    .shadow(1.0, 2.0, rune::Color::BLACK.alpha(0.12));
            }
            let item = row()
                .key(format!("{key}-{i}"))
                .role("tab")
                .label(label)
                .a11y_selected(active)
                .focusable(true)
                .focus_selected(active)
                .focus_ring(3.0, 1.0, self.focus())
                .h(24.0)
                .center()
                .radius(5.0)
                .hover(self.ink().alpha(0.04))
                .press(self.ink().alpha(0.10))
                .on_press(move |s: &mut S| select(s, i))
                .child(face);
            tabs = tabs.child(item);
        }
        row().w_full().center().child(tabs)
    }
}
