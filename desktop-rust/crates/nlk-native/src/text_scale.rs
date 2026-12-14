//! The Windows text-size setting (Settings → Accessibility → Text size).
//!
//! Windows keeps it as a percentage, 100–225, in `HKCU\Software\Microsoft\Accessibility\TextScaleFactor`
//! (absent until the user first moves the slider). It is separate from display scaling, which Slint
//! already applies to every length: text size grows only the text, so the app multiplies its `Type`
//! roles by it (`Type.scale` in ui/theme.slint). Reading one registry value is cheap, so the controller
//! polls it alongside the contrast theme rather than hooking `WM_SETTINGCHANGE`, which Slint's winit
//! backend does not expose.

/// The smallest and largest percentages the Settings slider offers.
pub const MIN_PERCENT: u32 = 100;
pub const MAX_PERCENT: u32 = 225;

/// A stored percentage as the factor `Type.scale` takes, clamped to the slider's range so a hand-edited
/// registry value cannot shrink the text below 100% or blow it past 225%.
pub fn factor(percent: u32) -> f32 {
    percent.clamp(MIN_PERCENT, MAX_PERCENT) as f32 / 100.0
}

/// The current text-size factor, 1.0 when the setting has never been changed or cannot be read.
#[cfg(windows)]
pub fn current() -> f32 {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};

    let key: Vec<u16> = "Software\\Microsoft\\Accessibility\0".encode_utf16().collect();
    let value: Vec<u16> = "TextScaleFactor\0".encode_utf16().collect();
    let mut data: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    // SAFETY: both names are NUL-terminated UTF-16; `data` is a DWORD and `size` says so, and
    // RRF_RT_REG_DWORD makes the call fail rather than write anything that is not a DWORD.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut data as *mut u32).cast(),
            &mut size,
        )
    };
    if status == 0 { factor(data) } else { 1.0 }
}

#[cfg(not(windows))]
pub fn current() -> f32 {
    1.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentages_become_factors_within_the_slider_range() {
        assert_eq!(factor(100), 1.0);
        assert_eq!(factor(150), 1.5);
        assert_eq!(factor(225), 2.25);
        assert_eq!(factor(0), 1.0, "an unset or bogus value keeps 100%");
        assert_eq!(factor(400), 2.25, "a hand-edited value cannot exceed the slider");
    }

    #[test]
    fn the_current_setting_is_a_valid_factor() {
        let f = current();
        assert!((1.0..=2.25).contains(&f), "{f}");
    }
}
