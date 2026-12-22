use std::rc::Rc;

use crate::{ButtonStyle, Glass, Intensity};
use rune::{El, GridTrack, TextStyle, el, row, text};

const ROW_H: f32 = 40.0;
const HIT_H: f32 = 32.0;
const KNOB: f32 = 18.0;
const GRAB_SLOP: f32 = 3.0;

fn amount(value: Intensity) -> Option<u8> {
    match value {
        Intensity::System => None,
        Intensity::Tint(v) => Some(v.min(100)),
    }
}

fn code(value: Intensity) -> f32 {
    amount(value).map_or(-1.0, f32::from)
}

fn from_code(code: f32) -> Intensity {
    if code < 0.0 {
        Intensity::System
    } else {
        Intensity::Tint(code.round().clamp(0.0, 100.0) as u8)
    }
}

fn at(x: f32, width: f32) -> u8 {
    let travel = width - KNOB;
    if !x.is_finite() || !width.is_finite() || travel <= 0.0 {
        return 0;
    }
    (((x - KNOB * 0.5) / travel).clamp(0.0, 1.0) * 100.0).round() as u8
}

/// Distance from the thumb centre to the press, when the press grabbed the thumb.
fn grab(x: f32, value: u8, width: f32) -> f32 {
    let travel = width - KNOB;
    if !x.is_finite() || !width.is_finite() || travel <= 0.0 {
        return 0.0;
    }
    let centre = KNOB * 0.5 + f32::from(value) / 100.0 * travel;
    let offset = x - centre;
    if offset.abs() <= KNOB * 0.5 + GRAB_SLOP {
        offset
    } else {
        0.0
    }
}

fn step(value: Intensity, delta: i32) -> Intensity {
    match amount(value) {
        Some(v) => Intensity::Tint((i32::from(v) + delta).clamp(0, 100) as u8),
        None => Intensity::Tint(delta.clamp(0, 100) as u8),
    }
}

fn from_fraction(value: f64) -> Option<Intensity> {
    value
        .is_finite()
        .then(|| Intensity::Tint(value.round().clamp(0.0, 100.0) as u8))
}

impl Glass {
    /// Tint intensity row: a native-style horizontal slider from Clear (0) to
    /// Tinted (100), followed by a System reset button. Fills the available width
    /// (at least 310 pt) and stays within 46 pt of height.
    ///
    /// `System` parks the thumb at zero additional tint. Its accessible value
    /// is "System", because the OS tint itself is unknown. Drags
    /// and keyboard steps call `change` live. When `self.opaque` is set the slider
    /// is disabled, but System stays available whenever a custom tint is active.
    ///
    /// Keys: the row is `key`, the slider `{key}-slider`, the reset button
    /// `{key}-system`, and the slider's hidden track, fill and thumb are
    /// `{key}-track`, `{key}-fill` and `{key}-thumb`.
    pub fn intensity_control<S: 'static>(
        self,
        key: &str,
        change: impl Fn(&mut S, Intensity) + 'static,
    ) -> El {
        let change = Rc::new(change);
        let reset = Rc::clone(&change);
        let caption = |label: &str| {
            text(label)
                .font(TextStyle::new(11.0, 500.0))
                .color(self.secondary())
                .a11y_hidden()
        };
        row()
            .key(key)
            .w_full()
            .min_w(310.0)
            .h(ROW_H)
            .center_y()
            .gap(8.0)
            .child(caption("Clear"))
            .child(self.tint_slider(key, move |s: &mut S, v| change(s, v)))
            .child(caption("Tinted"))
            .child(self.button(
                &format!("{key}-system"),
                "System",
                ButtonStyle::Plain,
                self.intensity != Intensity::System,
                move |s: &mut S| reset(s, Intensity::System),
            ))
    }

    /// Just the adjustable track for a custom row. Supply endpoint labels
    /// or icons in the parent and bind the app's preferred reset action.
    pub fn tint_slider<S: 'static>(
        self,
        key: &str,
        change: impl Fn(&mut S, Intensity) + 'static,
    ) -> El {
        let change = Rc::new(change);
        let enabled = !self.opaque;
        let value = amount(self.intensity);
        let frac = value.map_or(0.0, |v| f32::from(v) / 100.0);
        let (lead, trail) = (frac * 2.0, ((1.0 - frac) * 2.0).max(0.0));

        let mut slider = el()
            .key(format!("{key}-slider"))
            .grow(1.0)
            .shrink()
            .min_w(80.0)
            .h(HIT_H)
            .radius(9.0)
            .grid_columns(&[
                GridTrack::new(0.0, lead),
                GridTrack::fixed(KNOB),
                GridTrack::new(0.0, trail),
            ])
            .child(
                el().key(format!("{key}-track"))
                    .grid_place(0, 3, 0, 1)
                    .h(4.0)
                    .mt((HIT_H - 4.0) * 0.5)
                    .radius(2.0)
                    .fill(
                        self.ink()
                            .alpha(if self.high_contrast { 0.55 } else { 0.16 }),
                    )
                    .a11y_hidden(),
            );

        if value.is_some() {
            slider = slider.child(
                el().key(format!("{key}-fill"))
                    .grid_place(0, 2, 0, 1)
                    .h(4.0)
                    .mt((HIT_H - 4.0) * 0.5)
                    .mr(KNOB * 0.5)
                    .radius(2.0)
                    .fill(self.accent())
                    .a11y_hidden(),
            );
        }
        slider = slider.child(
            el().key(format!("{key}-thumb"))
                .grid_place(1, 1, 0, 1)
                .size(KNOB, KNOB)
                .mt((HIT_H - KNOB) * 0.5)
                .radius(KNOB * 0.5)
                .fill(rune::Color::WHITE)
                .border(1.0, self.ink().alpha(0.18))
                .shadow(1.0, 4.0, rune::Color::BLACK.alpha(0.24))
                .a11y_hidden(),
        );
        let (number, spoken) = match value {
            Some(v) => (f64::from(v), format!("{v}%")),
            None => (0.0, "System".to_string()),
        };
        slider = slider
            .role("slider")
            .label("Tint intensity")
            .range_value(number, 0.0, 100.0)
            .range_step(1.0)
            .a11y_value(spoken)
            .focus_ring(3.0, 2.0, self.focus());

        if enabled {
            let (drag_change, step_change) = (Rc::clone(&change), Rc::clone(&change));
            let (limit_change, set_change) = (Rc::clone(&change), Rc::clone(&change));
            slider = slider
                .focus_on_press()
                .on_drag(move |s: &mut S, d: &mut rune::Drag, tx| {
                    // Scratch: [initial code, last code handed to the app].
                    match d.phase {
                        rune::Phase::Down => {
                            let original = code(self.intensity);
                            d.set_data_xy([original, original]);
                            d.data = value.map_or(0.0, |v| grab(d.start_x, v, d.w));
                            if d.x.is_finite() {
                                let next = Intensity::Tint(at(d.x - d.data, d.w));
                                if code(next) != original {
                                    drag_change(s, next);
                                    d.set_data_xy([original, code(next)]);
                                }
                            }
                        }
                        rune::Phase::Move if d.x.is_finite() => {
                            let next = Intensity::Tint(at(d.x - d.data, d.w));
                            let original = d.data_xy()[0];
                            if code(next) != d.data_xy()[1] {
                                drag_change(s, next);
                                tx.instant();
                                d.set_data_xy([original, code(next)]);
                            }
                        }
                        rune::Phase::Up if d.cancelled() && d.data_xy()[1] != d.data_xy()[0] => {
                            drag_change(s, from_code(d.data_xy()[0]));
                        }
                        _ => {}
                    }
                })
                .on_step(move |s: &mut S, delta, _tx| {
                    let next = step(self.intensity, delta);
                    if code(self.intensity) != code(next) {
                        step_change(s, next);
                    }
                })
                .on_step_limit(move |s: &mut S, to_max, _tx| {
                    let next = Intensity::Tint(if to_max { 100 } else { 0 });
                    if code(self.intensity) != code(next) {
                        limit_change(s, next);
                    }
                })
                .on_set_value(move |s: &mut S, target: f64, _tx| {
                    if let Some(next) = from_fraction(target)
                        && code(self.intensity) != code(next)
                    {
                        set_change(s, next);
                    }
                });
        } else {
            slider = slider.layer_opacity(0.45);
        }
        slider.focusable(enabled).disabled(!enabled)
    }
}
