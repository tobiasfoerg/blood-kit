//! Main-thread smoke check, separate from the worker-thread runtime tests.
use rune_macos_glass::{
    Glass, SymbolWeight,
    rune::{Color, Cx, Env, Runtime, row},
};

fn main() {
    #[cfg(target_os = "macos")]
    {
        use glass_appkit::template;
        // A missing name, an invalid request and an off-main lookup must not
        // produce a substitute glyph that is mistaken for a system symbol.
        assert!(template("not.a.real.rune.symbol", 14.0, 0, 28).is_none());
        assert!(template("bad\0name", 14.0, 0, 28).is_none());
        assert!(template("heart", 14.0, 0, 0).is_none());
        assert!(
            std::thread::spawn(|| template("heart", 14.0, 0, 28).is_none())
                .join()
                .unwrap()
        );
        for side in [16, 32] {
            let mask = template("magnifyingglass", 16.0, 0, side).expect("AppKit search template");
            assert_eq!(mask.len(), (side * side * 4) as usize);
            let (pixels, _) = mask.as_chunks::<4>();
            assert!(pixels.iter().any(|p| p[3] == 0));
            assert!(pixels.iter().any(|p| p[3] > 128));
            assert_ne!(mask, template("magnifyingglass", 16.0, 2, side).unwrap());
        }
    }
    // A single window moving between displays should refresh the mask at
    // the new backing scale, then reuse the first entry on return.
    {
        let mut rt = Runtime::new(
            (),
            |_: &(), cx: &mut Cx<()>| {
                let g = Glass::system(cx);
                assert!(
                    g.symbol("rune.invalid", 14.0, SymbolWeight::Regular, Color::WHITE)
                        .is_none()
                );
                let symbol = g.symbol("heart", 14.0, SymbolWeight::Regular, Color::WHITE);
                assert_eq!(symbol.is_some(), cfg!(target_os = "macos"));
                row()
                    .children(symbol)
                    .child(g.magnifier(14.0, g.ink()))
                    .child(g.checkmark(12.0, g.ink()))
            },
            (120.0, 40.0),
            Env::new(false, 1.0),
        );
        rt.frame(0.0);
        for scale in [2.0, 1.0] {
            rt.set_viewport((120.0, 40.0), scale);
            assert!(rt.stale());
            rt.frame(0.016);
            assert_eq!(rt.window_scale(), scale);
            assert!(rt.a11y_audit().is_empty());
        }
    }
    println!("Symbol resolution, scale, fallback and accessibility checks passed.");
}
