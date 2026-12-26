//! Injectable clipboard adapter and safe image ingestion for the Windows desktop client.
//!
//! OS clipboard calls are isolated behind [`ClipboardAdapter`] so business logic, security fencing,
//! and headless UI tests run deterministically on both Linux and Windows without touching the host
//! clipboard. No background clipboard polling or monitoring is performed; clipboard access happens
//! strictly in response to an explicit user action.

use std::io::{self, Cursor, Write};
use std::sync::Arc;

use image::codecs::png::PngEncoder;
use image::{ColorType, DynamicImage, ImageEncoder, ImageReader, Limits};
use notelikeus_core::attachments::{self, MAX_ATTACHMENT_BYTES};

/// Maximum accepted image dimension (matches `images::decode`).
pub const MAX_CLIPBOARD_IMAGE_SIDE: u32 = 16_384;
/// Maximum decoded RGBA pixel buffer size (128 MiB, matches `images::decode`).
pub const MAX_CLIPBOARD_DECODED_BYTES: usize = 128 * 1024 * 1024;
/// Upper bound on raw DIB bytes copied from the Windows clipboard before parsing.
#[cfg_attr(not(windows), allow(dead_code))]
const MAX_CLIPBOARD_DIB_BYTES: usize = MAX_CLIPBOARD_DECODED_BYTES + 4096;

/// Image payload obtained from the clipboard.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClipboardImage {
    /// Encoded image bytes (e.g., Windows registered `"PNG"` format, JPEG, GIF, or WebP).
    Encoded(Vec<u8>),
    /// Decoded top-down RGBA8 pixel buffer (e.g., converted from Windows `CF_DIBV5` / `CF_DIB`).
    Rgba { width: u32, height: u32, pixels: Vec<u8> },
}

/// Snapshot of relevant clipboard formats captured when the user initiates an image paste.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClipboardRead {
    Empty,
    TextOnly,
    Image(ClipboardImage),
    /// Both text and image representations exist on the clipboard.
    TextAndImage(ClipboardImage),
    Unsupported,
}

/// Minimal abstraction over the OS clipboard.
pub trait ClipboardAdapter: Send + Sync {
    /// Writes plain UTF-8 text to the clipboard. Never logs `text`.
    fn write_text(&self, text: &str) -> Result<(), String>;

    /// Fast check for whether plain text is currently available on the clipboard.
    fn has_text(&self) -> bool;

    /// Fast check for whether a supported image format is currently available on the clipboard.
    fn has_image(&self) -> bool;

    /// Reads the current clipboard image state (never reads file-drop paths, HTML, or URLs).
    fn read_image_state(&self) -> Result<ClipboardRead, String>;
}

/// Returns the default platform clipboard adapter.
pub fn system_clipboard() -> Arc<dyn ClipboardAdapter> {
    Arc::new(SystemClipboard)
}

/// Native OS clipboard adapter (Win32 clipboard API on Windows; stub on non-Windows).
pub struct SystemClipboard;

#[cfg(windows)]
mod win {
    use std::ptr;
    use std::thread;
    use std::time::Duration;

    use notelikeus_core::attachments::MAX_ATTACHMENT_BYTES;
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
        RegisterClipboardFormatW, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock};
    use windows_sys::Win32::System::Ole::{CF_DIB, CF_DIBV5, CF_UNICODETEXT};

    use super::{ClipboardAdapter, ClipboardImage, ClipboardRead, MAX_CLIPBOARD_DIB_BYTES, SystemClipboard};

    const OPEN_RETRIES: usize = 5;
    const OPEN_BACKOFF: Duration = Duration::from_millis(10);

    struct ClipboardGuard;

    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            // SAFETY: Constructed only after `OpenClipboard` returned non-zero.
            unsafe {
                let _ = CloseClipboard();
            }
        }
    }

    fn open_clipboard() -> Result<ClipboardGuard, String> {
        for attempt in 0..OPEN_RETRIES {
            // SAFETY: Passing null associates the open clipboard with the current task.
            let opened = unsafe { OpenClipboard(ptr::null_mut()) };
            if opened != 0 {
                return Ok(ClipboardGuard);
            }
            if attempt + 1 < OPEN_RETRIES {
                thread::sleep(OPEN_BACKOFF);
            }
        }
        Err("The clipboard is busy right now. Try again in a moment.".into())
    }

    fn png_clipboard_format() -> u32 {
        static PNG_NAME: [u16; 4] = [b'P' as u16, b'N' as u16, b'G' as u16, 0];
        // SAFETY: `PNG_NAME` is a valid NUL-terminated UTF-16 string.
        unsafe { RegisterClipboardFormatW(PNG_NAME.as_ptr()) }
    }

    fn read_global_bytes(format: u32, max_bytes: usize) -> Result<Option<Vec<u8>>, String> {
        // SAFETY: Caller holds an open clipboard via `ClipboardGuard`.
        let handle = unsafe { GetClipboardData(format) };
        if handle.is_null() {
            return Ok(None);
        }
        // SAFETY: `handle` is a clipboard global memory handle valid while clipboard is open.
        let size = unsafe { GlobalSize(handle) };
        if size == 0 {
            return Ok(None);
        }
        if size > max_bytes {
            return Err("That image is larger than 10 MB.".into());
        }
        // SAFETY: Locking `handle` for the duration of this copy; always unlocked before returning.
        let ptr = unsafe { GlobalLock(handle) };
        if ptr.is_null() {
            return Err("Couldn't read image data from the clipboard.".into());
        }
        // SAFETY: `ptr` is valid for `size` bytes while locked.
        let slice = unsafe { std::slice::from_raw_parts(ptr.cast::<u8>(), size) };
        let bytes = slice.to_vec();
        // SAFETY: Matches the successful `GlobalLock` above.
        unsafe {
            let _ = GlobalUnlock(handle);
        }
        Ok(Some(bytes))
    }

    impl ClipboardAdapter for SystemClipboard {
        fn write_text(&self, text: &str) -> Result<(), String> {
            let utf16: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
            let byte_len = utf16.len().checked_mul(size_of::<u16>()).ok_or("Note text is too large to copy.")?;

            let _guard = open_clipboard()?;
            // SAFETY: Clipboard is open via `_guard`.
            if unsafe { EmptyClipboard() } == 0 {
                return Err("Couldn't clear the clipboard before copying.".into());
            }

            // SAFETY: Allocates moveable global memory owned by us until `SetClipboardData` succeeds.
            let hmem = unsafe { GlobalAlloc(GMEM_MOVEABLE, byte_len) };
            if hmem.is_null() {
                return Err("Couldn't allocate clipboard memory.".into());
            }
            // SAFETY: `hmem` is valid for `byte_len` bytes.
            let dst = unsafe { GlobalLock(hmem) };
            if dst.is_null() {
                unsafe {
                    let _ = GlobalFree(hmem);
                }
                return Err("Couldn't lock clipboard memory.".into());
            }
            // SAFETY: `dst` has `byte_len` bytes, matching `utf16`.
            unsafe {
                ptr::copy_nonoverlapping(utf16.as_ptr().cast::<u8>(), dst.cast::<u8>(), byte_len);
                let _ = GlobalUnlock(hmem);
            }

            // SAFETY: Transfers ownership of `hmem` to the OS clipboard on success.
            let set = unsafe { SetClipboardData(u32::from(CF_UNICODETEXT), hmem) };
            if set.is_null() {
                unsafe {
                    let _ = GlobalFree(hmem);
                }
                return Err("Couldn't write note text to the clipboard.".into());
            }
            Ok(())
        }

        fn has_text(&self) -> bool {
            // SAFETY: `IsClipboardFormatAvailable` does not require opening the clipboard.
            unsafe { IsClipboardFormatAvailable(u32::from(CF_UNICODETEXT)) != 0 }
        }

        fn has_image(&self) -> bool {
            let png_fmt = png_clipboard_format();
            // SAFETY: `IsClipboardFormatAvailable` does not require opening the clipboard.
            unsafe {
                (png_fmt != 0 && IsClipboardFormatAvailable(png_fmt) != 0)
                    || IsClipboardFormatAvailable(u32::from(CF_DIBV5)) != 0
                    || IsClipboardFormatAvailable(u32::from(CF_DIB)) != 0
            }
        }

        fn read_image_state(&self) -> Result<ClipboardRead, String> {
            let _guard = open_clipboard()?;
            let has_text = unsafe { IsClipboardFormatAvailable(u32::from(CF_UNICODETEXT)) != 0 };
            let png_fmt = png_clipboard_format();

            let image = if png_fmt != 0 && unsafe { IsClipboardFormatAvailable(png_fmt) != 0 } {
                // Allow +1 byte so payloads strictly over 10 MiB trigger the exact size-limit message.
                read_global_bytes(png_fmt, MAX_ATTACHMENT_BYTES + 1)?.map(ClipboardImage::Encoded)
            } else if unsafe { IsClipboardFormatAvailable(u32::from(CF_DIBV5)) != 0 } {
                match read_global_bytes(u32::from(CF_DIBV5), MAX_CLIPBOARD_DIB_BYTES)? {
                    Some(dib) => Some(super::decode_dib_to_rgba(&dib)?),
                    None => None,
                }
            } else if unsafe { IsClipboardFormatAvailable(u32::from(CF_DIB)) != 0 } {
                match read_global_bytes(u32::from(CF_DIB), MAX_CLIPBOARD_DIB_BYTES)? {
                    Some(dib) => Some(super::decode_dib_to_rgba(&dib)?),
                    None => None,
                }
            } else {
                None
            };

            Ok(match (has_text, image) {
                (true, Some(img)) => ClipboardRead::TextAndImage(img),
                (false, Some(img)) => ClipboardRead::Image(img),
                (true, None) => ClipboardRead::TextOnly,
                (false, None) => ClipboardRead::Empty,
            })
        }
    }
}

#[cfg(not(windows))]
impl ClipboardAdapter for SystemClipboard {
    fn write_text(&self, _text: &str) -> Result<(), String> {
        Err("Clipboard access is only available on Windows.".into())
    }

    fn has_text(&self) -> bool {
        false
    }

    fn has_image(&self) -> bool {
        false
    }

    fn read_image_state(&self) -> Result<ClipboardRead, String> {
        Err("Clipboard access is only available on Windows.".into())
    }
}

/// Decodes a Windows `CF_DIB` / `CF_DIBV5` buffer into a top-down RGBA8 [`ClipboardImage::Rgba`]
/// using checked arithmetic and strict dimension/memory bounds.
pub fn decode_dib_to_rgba(dib: &[u8]) -> Result<ClipboardImage, String> {
    const BITMAPINFOHEADER_SIZE: usize = 40;
    /// Red, green and blue `DWORD` channel masks.
    const MASKS_SIZE: usize = 12;
    const BI_RGB: u32 = 0;
    const BI_BITFIELDS: u32 = 3;

    if dib.len() < BITMAPINFOHEADER_SIZE {
        return Err("Clipboard image data is incomplete or malformed.".into());
    }
    let read_u16 = |off: usize| -> u16 { u16::from_le_bytes([dib[off], dib[off + 1]]) };
    let read_u32 = |off: usize| -> u32 { u32::from_le_bytes([dib[off], dib[off + 1], dib[off + 2], dib[off + 3]]) };
    let read_i32 = |off: usize| -> i32 { i32::from_le_bytes([dib[off], dib[off + 1], dib[off + 2], dib[off + 3]]) };

    let header_size = read_u32(0) as usize;
    if header_size < BITMAPINFOHEADER_SIZE || header_size > dib.len() {
        return Err("Clipboard image header is malformed.".into());
    }
    let raw_width = read_i32(4);
    let raw_height = read_i32(8);
    if raw_width <= 0 || raw_height == 0 {
        return Err("Clipboard image dimensions are invalid.".into());
    }
    let width = raw_width as u32;
    let height_abs = i64::from(raw_height).unsigned_abs();
    if width > MAX_CLIPBOARD_IMAGE_SIDE || height_abs > u64::from(MAX_CLIPBOARD_IMAGE_SIDE) {
        return Err("That clipboard image is too large to paste.".into());
    }
    let height = height_abs as u32;
    let top_down = raw_height < 0;

    let planes = read_u16(12);
    let bit_count = read_u16(14);
    let compression = read_u32(16);
    let clr_used = read_u32(32) as usize;

    if planes != 1 || !matches!(bit_count, 24 | 32) {
        return Err("That clipboard image format isn't supported.".into());
    }
    if !matches!(compression, BI_RGB | BI_BITFIELDS) {
        return Err("That clipboard image compression isn't supported.".into());
    }

    // For BITMAPINFOHEADER (40 bytes) with BI_BITFIELDS, 3 DWORD channel masks follow the header.
    let extra_masks = if compression == BI_BITFIELDS && header_size == BITMAPINFOHEADER_SIZE { MASKS_SIZE } else { 0 };
    let palette_bytes = clr_used.checked_mul(4).ok_or("Clipboard image header overflows.")?;
    let mut pixel_offset = header_size
        .checked_add(extra_masks)
        .and_then(|v| v.checked_add(palette_bytes))
        .ok_or("Clipboard image header overflows.")?;

    let bytes_per_pixel = usize::from(bit_count / 8);
    let raw_row = (width as usize).checked_mul(bytes_per_pixel).ok_or("Clipboard image dimensions overflow.")?;
    let row_stride = raw_row.checked_add(3).ok_or("Clipboard image dimensions overflow.")? & !3;
    let required_pixel_bytes = row_stride.checked_mul(height as usize).ok_or("Clipboard image dimensions overflow.")?;
    let mut required_total =
        pixel_offset.checked_add(required_pixel_bytes).ok_or("Clipboard image dimensions overflow.")?;
    // Longer headers hold the masks themselves. Windows still repeats them after a BITMAPV5HEADER (for
    // Print Screen, among others), while apps like Paint.NET don't. Skip a repeat only when it equals the
    // header's own masks and every pixel still fits after it: a wrong guess either way shifts the whole
    // image by three pixels.
    if compression == BI_BITFIELDS
        && header_size > BITMAPINFOHEADER_SIZE
        && dib.len().saturating_sub(required_total) >= MASKS_SIZE
        && dib[header_size..header_size + MASKS_SIZE] == dib[BITMAPINFOHEADER_SIZE..BITMAPINFOHEADER_SIZE + MASKS_SIZE]
    {
        pixel_offset += MASKS_SIZE;
        required_total += MASKS_SIZE;
    }
    if required_total > dib.len() {
        return Err("Clipboard image data is truncated.".into());
    }

    let rgba_len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or("Clipboard image dimensions overflow.")?;
    if rgba_len > MAX_CLIPBOARD_DECODED_BYTES {
        return Err("That clipboard image is too large to paste.".into());
    }

    // Parse channel masks for 32-bit BI_BITFIELDS (fallback to standard BGRA for BI_RGB).
    let (r_mask, g_mask, b_mask, a_mask) = if bit_count == 32 && compression == BI_BITFIELDS {
        let mask_off = if header_size >= 56 { 40 } else { BITMAPINFOHEADER_SIZE };
        if mask_off + 12 > dib.len() {
            return Err("Clipboard image bitfield masks are incomplete.".into());
        }
        let a = if header_size >= 56 { read_u32(52) } else { 0 };
        (read_u32(mask_off), read_u32(mask_off + 4), read_u32(mask_off + 8), a)
    } else {
        (0x00FF_0000, 0x0000_FF00, 0x0000_00FF, 0xFF00_0000)
    };

    let mut pixels = vec![0u8; rgba_len];
    let mut any_nonzero_alpha = false;
    let src_pixels = &dib[pixel_offset..required_total];

    for dst_y in 0..(height as usize) {
        let src_y = if top_down { dst_y } else { (height as usize) - 1 - dst_y };
        let src_row = &src_pixels[src_y * row_stride..src_y * row_stride + raw_row];
        let dst_row = &mut pixels[dst_y * (width as usize) * 4..(dst_y + 1) * (width as usize) * 4];
        if bit_count == 24 {
            for x in 0..(width as usize) {
                let s = x * 3;
                let d = x * 4;
                dst_row[d] = src_row[s + 2];
                dst_row[d + 1] = src_row[s + 1];
                dst_row[d + 2] = src_row[s];
                dst_row[d + 3] = 255;
            }
            any_nonzero_alpha = true;
        } else {
            for x in 0..(width as usize) {
                let s = x * 4;
                let d = x * 4;
                let px = u32::from_le_bytes([src_row[s], src_row[s + 1], src_row[s + 2], src_row[s + 3]]);
                let r = extract_channel(px, r_mask);
                let g = extract_channel(px, g_mask);
                let b = extract_channel(px, b_mask);
                let a = if a_mask == 0 { 255 } else { extract_channel(px, a_mask) };
                if a != 0 {
                    any_nonzero_alpha = true;
                }
                dst_row[d] = r;
                dst_row[d + 1] = g;
                dst_row[d + 2] = b;
                dst_row[d + 3] = a;
            }
        }
    }

    // Standard Windows GDI 32-bit RGBX DIBs leave the alpha byte zeroed for fully opaque images.
    if bit_count == 32 && !any_nonzero_alpha {
        for chunk in pixels.as_chunks_mut::<4>().0 {
            chunk[3] = 255;
        }
    }

    Ok(ClipboardImage::Rgba { width, height, pixels })
}

fn extract_channel(pixel: u32, mask: u32) -> u8 {
    if mask == 0 {
        return 0;
    }
    let shift = mask.trailing_zeros();
    let shifted = (pixel & mask) >> shift;
    let max_val = mask >> shift;
    if max_val == 255 {
        shifted as u8
    } else if max_val == 0 {
        0
    } else {
        ((u64::from(shifted) * 255 + u64::from(max_val) / 2) / u64::from(max_val)) as u8
    }
}

/// Writer that fails closed as soon as the output would exceed `limit` bytes.
struct BoundedVecWriter {
    buf: Vec<u8>,
    limit: usize,
    exceeded: bool,
}

impl BoundedVecWriter {
    fn new(limit: usize) -> Self {
        Self { buf: Vec::new(), limit, exceeded: false }
    }
}

impl Write for BoundedVecWriter {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let next = self.buf.len().saturating_add(data.len());
        if next > self.limit {
            self.exceeded = true;
            return Err(io::Error::other("size limit exceeded"));
        }
        self.buf.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Validates a [`ClipboardImage`] and returns attachment-ready image bytes (<= 10 MiB) without
/// silently resizing or recompressing already-valid encoded images.
pub fn prepare_clipboard_image_bytes(image: ClipboardImage) -> Result<Vec<u8>, String> {
    match image {
        ClipboardImage::Encoded(bytes) => {
            if bytes.is_empty() {
                return Err("Clipboard image data is empty.".into());
            }
            if bytes.len() > MAX_ATTACHMENT_BYTES {
                return Err("That image is larger than 10 MB.".into());
            }
            let mime = attachments::sniff_mime(&bytes)
                .filter(|m| attachments::can_preview(m))
                .ok_or("Clipboard doesn't contain a supported image (PNG, JPEG, GIF or WebP).")?;
            let _ = mime;

            // Validate actual image structure and bounds (dimensions + decoded memory) before persisting.
            let mut reader = ImageReader::new(Cursor::new(&bytes))
                .with_guessed_format()
                .map_err(|_| "Clipboard image data is malformed.".to_string())?;
            let mut limits = Limits::default();
            limits.max_image_width = Some(MAX_CLIPBOARD_IMAGE_SIDE);
            limits.max_image_height = Some(MAX_CLIPBOARD_IMAGE_SIDE);
            limits.max_alloc = Some(MAX_CLIPBOARD_DECODED_BYTES as u64);
            reader.limits(limits);
            let decoder = reader.into_decoder().map_err(|_| "Clipboard image data is malformed.".to_string())?;
            let _decoded =
                DynamicImage::from_decoder(decoder).map_err(|_| "Clipboard image data is malformed.".to_string())?;
            Ok(bytes)
        }
        ClipboardImage::Rgba { width, height, pixels } => {
            if width == 0 || height == 0 {
                return Err("Clipboard image dimensions are invalid.".into());
            }
            if width > MAX_CLIPBOARD_IMAGE_SIDE || height > MAX_CLIPBOARD_IMAGE_SIDE {
                return Err("That clipboard image is too large to paste.".into());
            }
            let expected_len = (width as usize)
                .checked_mul(height as usize)
                .and_then(|n| n.checked_mul(4))
                .ok_or("Clipboard image dimensions overflow.")?;
            if expected_len > MAX_CLIPBOARD_DECODED_BYTES {
                return Err("That clipboard image is too large to paste.".into());
            }
            if pixels.len() != expected_len {
                return Err("Clipboard image pixel data length doesn't match its dimensions.".into());
            }
            let mut writer = BoundedVecWriter::new(MAX_ATTACHMENT_BYTES);
            let encoder = PngEncoder::new(&mut writer);
            if encoder.write_image(&pixels, width, height, ColorType::Rgba8.into()).is_err() {
                if writer.exceeded {
                    return Err("That image is larger than 10 MB.".into());
                }
                return Err("Couldn't encode clipboard image.".into());
            }
            Ok(writer.buf)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_png(width: u32, height: u32) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(width, height, image::Rgba([40, 120, 200, 255]));
        let mut out = Vec::new();
        img.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
        out
    }

    fn build_dib_32(width: i32, height: i32, bgra_pixels: &[u8]) -> Vec<u8> {
        let mut dib = vec![0u8; 40];
        dib[0..4].copy_from_slice(&40u32.to_le_bytes()); // biSize
        dib[4..8].copy_from_slice(&width.to_le_bytes());
        dib[8..12].copy_from_slice(&height.to_le_bytes());
        dib[12..14].copy_from_slice(&1u16.to_le_bytes()); // biPlanes
        dib[14..16].copy_from_slice(&32u16.to_le_bytes()); // biBitCount
        dib[16..20].copy_from_slice(&0u32.to_le_bytes()); // BI_RGB
        dib.extend_from_slice(bgra_pixels);
        dib
    }

    /// 32-bit `BI_BITFIELDS` DIB whose 124-byte `BITMAPV5HEADER` holds the BGRA masks. `repeat_masks`
    /// adds the second copy of the red, green and blue masks that Windows writes after that header.
    fn build_dibv5_bitfields(width: i32, height: i32, repeat_masks: bool, bgra_pixels: &[u8]) -> Vec<u8> {
        let mut dib = build_dib_32(width, height, &[]);
        dib.resize(124, 0);
        dib[0..4].copy_from_slice(&124u32.to_le_bytes()); // bV5Size
        dib[16..20].copy_from_slice(&3u32.to_le_bytes()); // BI_BITFIELDS
        dib[40..44].copy_from_slice(&0x00FF_0000u32.to_le_bytes()); // bV5RedMask
        dib[44..48].copy_from_slice(&0x0000_FF00u32.to_le_bytes()); // bV5GreenMask
        dib[48..52].copy_from_slice(&0x0000_00FFu32.to_le_bytes()); // bV5BlueMask
        dib[52..56].copy_from_slice(&0xFF00_0000u32.to_le_bytes()); // bV5AlphaMask
        if repeat_masks {
            dib.extend_from_within(40..52);
        }
        dib.extend_from_slice(bgra_pixels);
        dib
    }

    fn decoded_pixels(dib: &[u8]) -> Vec<u8> {
        let ClipboardImage::Rgba { pixels, .. } = decode_dib_to_rgba(dib).unwrap() else {
            panic!("expected RGBA");
        };
        pixels
    }

    #[test]
    fn encoded_png_validates_and_preserves_original_bytes() {
        let png = valid_png(16, 12);
        let prepared = prepare_clipboard_image_bytes(ClipboardImage::Encoded(png.clone())).unwrap();
        assert_eq!(prepared, png, "valid encoded image is not silently recompressed");
    }

    #[test]
    fn rejects_empty_unsupported_malformed_and_oversized_encoded_images() {
        assert!(prepare_clipboard_image_bytes(ClipboardImage::Encoded(vec![])).is_err());
        assert!(prepare_clipboard_image_bytes(ClipboardImage::Encoded(b"https://example.com/a.png".to_vec())).is_err());
        assert!(prepare_clipboard_image_bytes(ClipboardImage::Encoded(b"<img src=x>".to_vec())).is_err());
        // Valid PNG magic header followed by corrupted payload must be rejected.
        let mut corrupt = valid_png(8, 8);
        corrupt.truncate(16);
        assert!(prepare_clipboard_image_bytes(ClipboardImage::Encoded(corrupt)).is_err());
        // Payload strictly over 10 MiB is rejected cleanly.
        let mut oversized = valid_png(4, 4);
        oversized.resize(MAX_ATTACHMENT_BYTES + 1, 0);
        assert_eq!(
            prepare_clipboard_image_bytes(ClipboardImage::Encoded(oversized)).unwrap_err(),
            "That image is larger than 10 MB."
        );
    }

    #[test]
    fn rgba_encodes_losslessly_and_rejects_invalid_dimensions_or_lengths() {
        let pixels = vec![10, 20, 30, 255, 40, 50, 60, 255];
        let png = prepare_clipboard_image_bytes(ClipboardImage::Rgba { width: 2, height: 1, pixels }).unwrap();
        assert_eq!(attachments::sniff_mime(&png), Some("image/png"));
        let decoded = image::load_from_memory(&png).unwrap().to_rgba8();
        assert_eq!(decoded.dimensions(), (2, 1));
        assert_eq!(decoded.get_pixel(0, 0).0, [10, 20, 30, 255]);
        assert_eq!(decoded.get_pixel(1, 0).0, [40, 50, 60, 255]);

        // Zero, excessive, overflow, and mismatched pixel lengths are rejected.
        assert!(prepare_clipboard_image_bytes(ClipboardImage::Rgba { width: 0, height: 1, pixels: vec![] }).is_err());
        assert!(
            prepare_clipboard_image_bytes(ClipboardImage::Rgba {
                width: MAX_CLIPBOARD_IMAGE_SIDE + 1,
                height: 1,
                pixels: vec![],
            })
            .is_err()
        );
        assert!(
            prepare_clipboard_image_bytes(ClipboardImage::Rgba { width: 2, height: 2, pixels: vec![0; 12] }).is_err()
        );
    }

    #[test]
    fn dib_decoder_handles_bottom_up_rgbx_and_rejects_overflow_or_truncation() {
        // 1x2 bottom-up 32-bit RGBX (alpha=0 treated as opaque 255):
        // Row 0 in DIB = bottom row (B=1, G=2, R=3, A=0), Row 1 in DIB = top row (B=4, G=5, R=6, A=0).
        let dib = build_dib_32(1, 2, &[1, 2, 3, 0, 4, 5, 6, 0]);
        let ClipboardImage::Rgba { width, height, pixels } = decode_dib_to_rgba(&dib).unwrap() else {
            panic!("expected RGBA");
        };
        assert_eq!((width, height), (1, 2));
        assert_eq!(&pixels[0..4], &[6, 5, 4, 255], "top row flipped into top-down order");
        assert_eq!(&pixels[4..8], &[3, 2, 1, 255], "bottom row");

        // Truncated, i32::MIN height, and excessive dimensions fail closed without panicking.
        assert!(decode_dib_to_rgba(&dib[..20]).is_err());
        assert!(decode_dib_to_rgba(&build_dib_32(1, i32::MIN, &[])).is_err());
        assert!(decode_dib_to_rgba(&build_dib_32(20_000, 1, &[])).is_err());
        assert!(decode_dib_to_rgba(&build_dib_32(4, 4, &[0; 8])).is_err());
    }

    #[test]
    fn dib_decoder_handles_24bit_padded_and_top_down_32bit_alpha() {
        // 1x1 24-bit BGR row padded to 4-byte boundary: B=10, G=20, R=30, pad=0.
        let mut dib24 = vec![0u8; 40];
        dib24[0..4].copy_from_slice(&40u32.to_le_bytes());
        dib24[4..8].copy_from_slice(&1i32.to_le_bytes());
        dib24[8..12].copy_from_slice(&1i32.to_le_bytes());
        dib24[12..14].copy_from_slice(&1u16.to_le_bytes());
        dib24[14..16].copy_from_slice(&24u16.to_le_bytes());
        dib24.extend_from_slice(&[10, 20, 30, 0]);
        let ClipboardImage::Rgba { width, height, pixels } = decode_dib_to_rgba(&dib24).unwrap() else {
            panic!("expected RGBA");
        };
        assert_eq!((width, height), (1, 1));
        assert_eq!(pixels, vec![30, 20, 10, 255]);

        // Top-down (negative height) 1x2 32-bit BGRA with real non-zero alpha preserved.
        let dib_td = build_dib_32(1, -2, &[1, 2, 3, 128, 4, 5, 6, 200]);
        let ClipboardImage::Rgba { pixels, .. } = decode_dib_to_rgba(&dib_td).unwrap() else {
            panic!("expected RGBA");
        };
        assert_eq!(&pixels[0..4], &[3, 2, 1, 128]);
        assert_eq!(&pixels[4..8], &[6, 5, 4, 200]);
    }

    #[test]
    fn dib_decoder_reads_bitfield_images_in_every_mask_layout() {
        // Top-down 4x1 image with four different pixels, so a shift by any number of pixels shows.
        let bgra = [1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255, 10, 11, 12, 255];
        let rgba = [3, 2, 1, 255, 6, 5, 4, 255, 9, 8, 7, 255, 12, 11, 10, 255];

        // Windows repeats the masks after a V5 header, for example for Print Screen.
        assert_eq!(decoded_pixels(&build_dibv5_bitfields(4, -1, true, &bgra)), rgba, "masks repeated after V5");
        // Paint.NET and others keep them only inside the V5 header.
        assert_eq!(decoded_pixels(&build_dibv5_bitfields(4, -1, false, &bgra)), rgba, "masks only inside V5");

        // A 40-byte header has no mask fields, so the masks always follow it.
        let mut dib40 = build_dib_32(4, -1, &[0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0]);
        dib40[16..20].copy_from_slice(&3u32.to_le_bytes()); // BI_BITFIELDS
        dib40.extend_from_slice(&bgra);
        assert_eq!(decoded_pixels(&dib40), rgba, "masks after a 40-byte header");
    }

    #[test]
    fn dib_decoder_never_drops_v5_pixels_as_repeated_masks() {
        // The first three pixels have the same bytes as the masks, but nothing is left over for a repeat.
        let mask_like = [0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 10, 11, 12, 255];
        assert_eq!(
            decoded_pixels(&build_dibv5_bitfields(4, -1, false, &mask_like)),
            [255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 12, 11, 10, 255]
        );

        // Clipboard memory can be larger than the image: spare bytes at the end are not a repeat either.
        let mut padded =
            build_dibv5_bitfields(4, -1, false, &[1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255, 10, 11, 12, 255]);
        padded.extend_from_slice(&[0; 16]);
        assert_eq!(decoded_pixels(&padded), [3, 2, 1, 255, 6, 5, 4, 255, 9, 8, 7, 255, 12, 11, 10, 255]);
    }
}
