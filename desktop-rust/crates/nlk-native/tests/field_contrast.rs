//! A text field's resting border against the surfaces a `Field` is drawn on, in every app theme:
//! WCAG 1.4.11 asks 3:1 of the boundary that shows a field is there.

use nlk_native::{AppWindow, Theme};
use slint::{Color, ComponentHandle};

fn channel(v: f64) -> f64 {
    let v = v / 255.0;
    if v <= 0.03928 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
}

fn luminance([r, g, b]: [f64; 3]) -> f64 {
    0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

fn contrast(a: [f64; 3], b: [f64; 3]) -> f64 {
    let (x, y) = (luminance(a), luminance(b));
    (x.max(y) + 0.05) / (x.min(y) + 0.05)
}

/// `fg` (with its alpha) drawn over the opaque `bg`.
fn over(fg: Color, bg: Color) -> [f64; 3] {
    let (f, b) = (fg.to_argb_u8(), bg.to_argb_u8());
    let a = f64::from(f.alpha) / 255.0;
    let mix = |x: u8, y: u8| f64::from(x) * a + f64::from(y) * (1.0 - a);
    [mix(f.red, b.red), mix(f.green, b.green), mix(f.blue, b.blue)]
}

fn opaque(c: Color) -> [f64; 3] {
    let c = c.to_argb_u8();
    [f64::from(c.red), f64::from(c.green), f64::from(c.blue)]
}

#[test]
fn a_resting_field_border_clears_3_to_1_in_every_theme() {
    slint::platform::set_platform(Box::new(i_slint_backend_testing::TestingBackend::new(
        i_slint_backend_testing::TestingBackendOptions { mock_time: true, threading: false, renderer_name: None },
    )))
    .unwrap();
    let ui = AppWindow::new().unwrap();
    let theme = ui.global::<Theme>();
    let mut failures = Vec::new();
    let mut checked = 0;
    // Light (accent and AMOLED do not change the light palette), then every dark variant.
    let variants = [(1, 0, false)]
        .into_iter()
        .chain((0..3).flat_map(|accent| [false, true].map(move |amoled| (2, accent, amoled))));
    for (mode, accent, amoled) in variants {
        theme.set_mode(mode);
        theme.set_accent_mode(accent);
        theme.set_amoled(amoled);
        let border = theme.get_field_border();
        for (name, surface) in [
            ("background", theme.get_background()),
            ("surface", theme.get_surface()),
            ("surface-variant", theme.get_surface_variant()),
        ] {
            checked += 1;
            let ratio = contrast(over(border, surface), opaque(surface));
            if ratio < 3.0 {
                failures.push(format!("mode {mode} accent {accent} amoled {amoled}: on {name} {ratio:.2}"));
            }
        }
    }
    assert_eq!(checked, 21);
    assert!(failures.is_empty(), "{failures:#?}");
}
