//! Optional native launch sizes for manual layout checks. Both apps remain resizable.
pub fn size(default: (f32, f32), compact: (f32, f32), wide: (f32, f32)) -> (f32, f32) {
    match std::env::var("GLASS_DEMO_SIZE").as_deref() {
        Ok("compact") => compact,
        Ok("wide") => wide,
        _ => default,
    }
}
