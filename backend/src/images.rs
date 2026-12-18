use crate::error::{AppError, AppResult};
use std::io::Cursor;

pub(crate) fn normalize_png(
    bytes: &[u8],
    limit: usize,
    dimensions: impl Fn(u32, u32) -> bool,
    message: &str,
) -> AppResult<Vec<u8>> {
    let invalid = || AppError::bad_request(message);
    let mut decoder =
        png::Decoder::new_with_limits(Cursor::new(bytes), png::Limits { bytes: limit });
    decoder.set_ignore_text_chunk(true);
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().map_err(|_| invalid())?;
    let info = reader.info();
    if !dimensions(info.width, info.height) || info.animation_control.is_some() {
        return Err(invalid());
    }
    // Expand palette and transparency, and preserve only decoded pixels.
    let size = reader
        .output_buffer_size()
        .filter(|&size| size <= limit)
        .ok_or_else(invalid)?;
    let mut pixels = vec![0; size];
    let frame = reader.next_frame(&mut pixels).map_err(|_| invalid())?;
    reader.finish().map_err(|_| invalid())?;
    let mut output = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut output, frame.width, frame.height);
        encoder.set_color(frame.color_type);
        encoder.set_depth(frame.bit_depth);
        let mut writer = encoder.write_header().map_err(AppError::internal)?;
        writer
            .write_image_data(&pixels[..frame.buffer_size()])
            .map_err(AppError::internal)?;
    }
    Ok(output)
}
