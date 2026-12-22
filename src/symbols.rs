use crate::Glass;
use rune::{Color, El};

#[cfg(test)]
#[test]
fn window_scale_reaches_the_symbol_snapshot_on_layout() {
    use rune::{Cx, Env, Runtime, el};
    use std::cell::Cell;
    let size = (240.0, 120.0);
    let mut rt = Runtime::new(
        Cell::new(0.0),
        |s: &Cell<f32>, cx: &mut Cx<Cell<f32>>| {
            s.set(Glass::system(cx).scale);
            el()
        },
        size,
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    assert_eq!(rt.state.get(), 1.0);
    for scale in [2.0, 1.0] {
        rt.set_viewport(size, scale);
        assert!(rt.stale());
        rt.frame(0.016);
        assert_eq!(rt.state.get(), scale);
    }
}

/// AppKit symbol weight, independent of the adjacent text's font.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum SymbolWeight {
    /// Standard small glyphs.
    Regular,
    /// Toolbar actions and navigation.
    Medium,
    /// Checkmarks and higher-contrast glyphs.
    Semibold,
}

impl Glass {
    /// Decorative selection indicator for a labelled control.
    pub fn checkmark(self, size: f32, color: Color) -> El {
        self.symbol("checkmark", size, SymbolWeight::Semibold, color)
            .unwrap_or_else(|| {
                rune::text("✓")
                    .font(rune::TextStyle::new(size, 600.0))
                    .color(color)
                    .a11y_hidden()
            })
    }
    /// A decorative SF Symbol in a square logical slot, tinted by Rune.
    /// Label the enclosing control. Use `unwrap_or_else` for a local fallback
    /// on other platforms, off the main thread or when the name is unavailable.
    pub fn symbol(
        self,
        name: &'static str,
        size: f32,
        weight: SymbolWeight,
        color: Color,
    ) -> Option<El> {
        if name.is_empty() {
            return None;
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (self.scale, name, size, weight, color);
            None
        }
        #[cfg(target_os = "macos")]
        {
            use rune::{Pixels, el};
            use std::{cell::RefCell, collections::HashMap};
            type Key = (&'static str, u32, u32, SymbolWeight);
            thread_local! {
                static CACHE:RefCell<HashMap<Key,Option<Pixels>>>=RefCell::default();
            }
            if !(1.0..=128.0).contains(&size) {
                return None;
            }
            let side = (size * self.scale.clamp(1.0, 4.0)).round() as u32;
            let weight = if self.high_contrast {
                SymbolWeight::Semibold
            } else {
                weight
            };
            let key = (name, size.to_bits(), side, weight);
            let pixels = CACHE.with_borrow_mut(|cache| {
                if cache.len() >= 256 && !cache.contains_key(&key) {
                    cache.clear();
                }
                cache
                    .entry(key)
                    .or_insert_with(|| {
                        let mask = glass_appkit::template(name, size, weight as u8, side);
                        if std::env::var_os("GLASS_SYMBOL_TRACE").is_some() {
                            eprintln!(
                                "symbol {name} {size}pt {side}px {weight:?}: {}",
                                if mask.is_some() {
                                    "AppKit"
                                } else {
                                    "unavailable"
                                }
                            );
                        }
                        mask.map(|rgba| Pixels::from_rgba(side, side, rgba))
                    })
                    .clone()
            })?;
            Some(
                el().size(size, size)
                    .pixels(&pixels)
                    .pixels_tint(color)
                    .a11y_hidden(),
            )
        }
    }
}
