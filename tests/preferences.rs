//! Drive Rune's host inputs, never the user's preferences. No pointer, keyboard,
//! forced invalidation, timer or focus change is involved in these redraws.
use rune_macos_glass::{
    Glass, Intensity,
    rune::{AccessibilityLink, Color, Cx, El, Env, Runtime, SystemAccent, col},
};
use std::{
    cell::Cell,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};

#[derive(Debug, Copy, Clone, PartialEq)]
struct Sample {
    dark: bool,
    accent: Color,
    focus: Color,
    selection: Color,
    solid: bool,
    contrast: bool,
    motion: bool,
    differentiate: bool,
    scale: f32,
}

#[derive(Default)]
struct Probe {
    kit: bool,
    calls: Cell<usize>,
    sample: Cell<Option<Sample>>,
}

fn view(s: &Probe, cx: &mut Cx<Probe>) -> El {
    s.calls.set(s.calls.get() + 1);
    let scale = cx.env().scale;
    if !s.kit {
        s.sample.set(Some(Sample {
            dark: cx.system_dark(),
            accent: cx.accent(),
            focus: cx.focus_color(),
            selection: cx.selection_color(),
            solid: cx.system_reduced_transparency(),
            contrast: cx.system_increased_contrast(),
            motion: cx.system_reduced_motion() || cx.is_reduced_motion(),
            differentiate: cx.differentiate_without_color(),
            scale,
        }));
        return col();
    }
    let g = Glass::system(cx);
    s.sample.set(Some(Sample {
        dark: g.dark,
        accent: g.accent(),
        focus: g.focus(),
        selection: g.selection(),
        solid: g.opaque,
        contrast: g.high_contrast,
        motion: g.reduced_motion,
        differentiate: g.differentiate,
        scale,
    }));
    // Overrides apply only to this copy and never weaken accessibility.
    let local = g
        .with_accent(Color::BLACK)
        .with_selection(Color::WHITE)
        .with_intensity(Intensity::Tint(65));
    assert_eq!(local.accent(), Color::BLACK);
    assert_eq!(local.selection(), Color::WHITE);
    assert_eq!(local.opaque, g.opaque);
    assert_eq!(
        local.with_intensity(Intensity::System).intensity,
        Intensity::System
    );
    let reset = Glass::system(cx);
    assert_eq!(reset.intensity, Intensity::System);
    assert_eq!(
        (reset.accent(), reset.focus(), reset.selection()),
        (g.accent(), g.focus(), g.selection())
    );
    g.window(col())
}

fn open(kit: bool) -> Runtime<Probe> {
    let mut rt = Runtime::new(
        Probe {
            kit,
            ..Default::default()
        },
        view,
        (360.0, 300.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    assert!(!rt.needs_commit());
    rt
}

fn compare(plain: &Runtime<Probe>, kit: &Runtime<Probe>) {
    let mut expected = plain.state.sample.get().unwrap();
    expected.solid |= expected.contrast || !cfg!(target_os = "macos");
    if expected.contrast {
        expected.focus = if expected.dark {
            Color::srgb(0xf6f6f8)
        } else {
            Color::srgb(0x19191d)
        };
    }
    assert_eq!(expected, kit.state.sample.get().unwrap());
    assert_eq!(kit.system_materials().len(), usize::from(!expected.solid));
    assert_eq!(plain.state.calls.get(), kit.state.calls.get());
}

fn redraw(rt: &mut Runtime<Probe>) {
    let before = rt.state.calls.get();
    assert!(rt.needs_commit(), "host change must schedule a view pass");
    rt.frame(0.016);
    assert_eq!(rt.state.calls.get(), before + 1);
    assert!(!rt.needs_commit());
}

#[test]
fn plain_and_glass_have_the_same_invalidation_across_windows() {
    let mut windows = [(open(false), open(true)), (open(false), open(true))];
    let purple = Color::srgb(0xaa33bb);
    let gray = Color::srgb(0x858585);
    let colors = SystemAccent::new(purple, gray);
    let focus = colors.with_focus(gray, purple);
    let selection = focus.with_selection(Color::WHITE, Color::BLACK);
    let change = |pair: &mut (Runtime<Probe>, Runtime<Probe>),
                  set: &dyn Fn(&mut Runtime<Probe>)| {
        for rt in [&mut pair.0, &mut pair.1] {
            set(rt);
            redraw(rt);
            set(rt);
            assert!(
                !rt.needs_commit(),
                "unchanged host setting caused a rebuild"
            );
        }
        compare(&pair.0, &pair.1);
    };
    for (plain, kit) in &windows {
        compare(plain, kit);
    }
    for (i, pair) in windows.iter_mut().enumerate() {
        for value in [colors, focus, selection] {
            change(pair, &|rt| rt.set_system_accent(value));
        }
        change(pair, &|rt| rt.set_system_dark(true));
        assert_eq!(pair.1.state.sample.get().unwrap().accent, gray);
        for on in [true, false] {
            change(pair, &|rt| rt.set_system_reduced_motion(on));
            change(pair, &|rt| rt.set_differentiate_without_color(on));
            change(pair, &|rt| rt.set_system_increased_contrast(on));
            change(pair, &|rt| rt.set_system_reduced_transparency(on));
        }
        // A backing-scale change queues layout, not a model commit.
        for rt in [&mut pair.0, &mut pair.1] {
            rt.set_viewport((360.0, 300.0), 2.0);
            assert!(rt.stale());
            rt.frame(0.016);
            assert_eq!(rt.window_scale(), 2.0);
            assert!(!rt.stale());
            assert_eq!(rt.state.sample.get().unwrap().scale, 2.0);
            rt.set_viewport((360.0, 300.0), 2.0);
            assert!(!rt.stale());
        }
        compare(&pair.0, &pair.1);
        change(pair, &|rt| rt.set_system_dark(false));
        assert_eq!(pair.1.state.sample.get().unwrap().scale, 2.0);
        println!(
            "window {i}: plain={} kit={} view passes",
            pair.0.state.calls.get(),
            pair.1.state.calls.get()
        );
    }
    windows[0] = (open(false), open(true));
    compare(&windows[0].0, &windows[0].1);
    assert!(!windows[0].1.state.sample.get().unwrap().dark);
    assert_eq!(windows[1].1.state.sample.get().unwrap().scale, 2.0);
    change(&mut windows[0], &|rt| rt.set_system_dark(true));
}

#[test]
fn rune_settings_event_wakes_and_resamples_without_input() {
    for kit in [false, true] {
        let mut rt = open(kit);
        // A new Rune surface receives a fresh link even if the runtime survives.
        for generation in 0..2 {
            let wakes = Arc::new(AtomicUsize::new(0));
            let counter = wakes.clone();
            let mut link = AccessibilityLink::with_wake(Arc::new(move || {
                counter.fetch_add(1, Ordering::Relaxed);
            }));
            let mut notify = |rt: &mut Runtime<Probe>| {
                let before = wakes.load(Ordering::Relaxed);
                link.notify_settings_changed();
                assert_eq!(wakes.load(Ordering::Relaxed), before + 1);
                link.service(rt, "Preferences");
            };
            // Establish Rune's baseline without assuming any particular host values.
            notify(&mut rt);
            if rt.needs_commit() {
                redraw(&mut rt);
            }
            let baseline = rt.state.sample.get();
            let flags = [
                rt.system_reduced_motion(),
                rt.differentiate_without_color(),
                rt.system_reduced_transparency(),
                rt.system_increased_contrast(),
            ];
            for (i, value) in flags.into_iter().enumerate() {
                match i {
                    0 => rt.set_system_reduced_motion(!value),
                    1 => rt.set_differentiate_without_color(!value),
                    2 => rt.set_system_reduced_transparency(!value),
                    _ => rt.set_system_increased_contrast(!value),
                }
                redraw(&mut rt);
                notify(&mut rt);
                redraw(&mut rt);
                assert_eq!(rt.state.sample.get(), baseline);
                notify(&mut rt);
                assert!(!rt.needs_commit());
            }
            println!(
                "kit={kit}, surface={generation}: {} wakes, 4 changes, 4 unchanged",
                wakes.load(Ordering::Relaxed)
            );
        }
    }
}
