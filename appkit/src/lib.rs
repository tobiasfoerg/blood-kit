//! Narrow AppKit boundary. Only owned, in-memory template pixels leave this crate.
use std::ffi::{CString, c_char};

unsafe extern "C" {
    fn glass_symbol(name: *const c_char, points: f64, weight: u8, side: u32, rgba: *mut u8) -> u8;
}

/// Render a template on the main thread. A missing symbol or unsupported OS
/// returns `None`, as does an off-main-thread request.
pub fn template(name: &str, points: f32, weight: u8, side: u32) -> Option<Vec<u8>> {
    if !(1..=512).contains(&side) || !(1.0..=128.0).contains(&points) {
        return None;
    }
    let name = CString::new(name).ok()?;
    let mut rgba = vec![0; side as usize * side as usize * 4];
    // SAFETY: name is NUL terminated; rgba owns side × side RGBA8 bytes.
    // The synchronous bridge retains neither pointer and releases its context
    // before returning. Rust does not access the buffer during the draw.
    let ok = unsafe {
        glass_symbol(
            name.as_ptr(),
            points.into(),
            weight,
            side,
            rgba.as_mut_ptr(),
        )
    };
    let (pixels, _) = rgba.as_chunks_mut::<4>();
    if ok == 0 || !pixels.iter().any(|p| p[3] != 0) {
        return None;
    }
    // Rune's tint consumes a straight-alpha white mask regardless of appearance.
    for pixel in pixels {
        pixel[..3].fill(255);
    }
    Some(rgba)
}
