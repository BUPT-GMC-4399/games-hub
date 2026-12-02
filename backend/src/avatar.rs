use std::io::Cursor;

use poem::{
    Body, Request, Response, handler,
    http::{StatusCode, header},
    web::{Data, Json, Path, cookie::CookieJar},
};
use tokio::io::AsyncReadExt;
use uuid::Uuid;

use crate::{
    auth::{UserPublic, require_user},
    error::{AppError, AppResult},
    state::AppState,
};

const AVATAR_SIDE: u32 = 128;
const MAX_AVATAR_BYTES: u64 = 128 * 1024;

fn normalize_png(bytes: &[u8]) -> AppResult<Vec<u8>> {
    let invalid = || AppError::bad_request("头像必须是有效的 128 × 128 PNG");
    let mut decoder =
        png::Decoder::new_with_limits(Cursor::new(bytes), png::Limits { bytes: 256 * 1024 });
    decoder.set_ignore_text_chunk(true);
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().map_err(|_| invalid())?;
    let info = reader.info();
    if info.width != AVATAR_SIDE || info.height != AVATAR_SIDE || info.animation_control.is_some() {
        return Err(invalid());
    }
    // Expand palette and transparency, and preserve only decoded pixels.
    let mut pixels = vec![0; reader.output_buffer_size().ok_or_else(invalid)?];
    let frame = reader.next_frame(&mut pixels).map_err(|_| invalid())?;
    reader.finish().map_err(|_| invalid())?;
    let mut output = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut output, AVATAR_SIDE, AVATAR_SIDE);
        encoder.set_color(frame.color_type);
        encoder.set_depth(frame.bit_depth);
        let mut writer = encoder.write_header().map_err(AppError::internal)?;
        writer
            .write_image_data(&pixels[..frame.buffer_size()])
            .map_err(AppError::internal)?;
    }
    Ok(output)
}

async fn save_avatar(
    state: &AppState,
    user_id: Uuid,
    png: Option<Vec<u8>>,
) -> AppResult<Json<UserPublic>> {
    let version = png.as_ref().map(|_| Uuid::new_v4());
    let user = sqlx::query_as::<_, UserPublic>(
        "UPDATE users SET avatar_png = $1, avatar_version = $2 WHERE id = $3
         RETURNING id, username, display_name, bio, avatar_hue, avatar_version, is_admin, github_login, created_at",
    )
    .bind(png)
    .bind(version)
    .bind(user_id)
    .fetch_one(&state.db)
    .await?;
    tracing::info!(event = "avatar_updated", custom = version.is_some());
    Ok(Json(user))
}

#[handler]
pub async fn upload(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    req: &Request,
    body: Body,
) -> AppResult<Json<UserPublic>> {
    let user = require_user(state, jar).await?;
    if req.content_type() != Some("image/png") {
        return Err(AppError::bad_request("请上传 PNG 头像"));
    }
    let mut bytes = Vec::new();
    body.into_async_read()
        .take(MAX_AVATAR_BYTES + 1)
        .read_to_end(&mut bytes)
        .await?;
    if bytes.len() as u64 > MAX_AVATAR_BYTES {
        return Err(AppError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "头像不能超过 128 KB",
        ));
    }
    save_avatar(state, user.id, Some(normalize_png(&bytes)?)).await
}

#[handler]
pub async fn remove(Data(state): Data<&AppState>, jar: &CookieJar) -> AppResult<Json<UserPublic>> {
    let user = require_user(state, jar).await?;
    save_avatar(state, user.id, None).await
}

#[handler]
pub async fn get(Data(state): Data<&AppState>, Path(id): Path<Uuid>) -> AppResult<Response> {
    let png: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT avatar_png FROM users WHERE id = $1 AND avatar_png IS NOT NULL")
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    let bytes = png.ok_or_else(|| AppError::not_found("avatar not found"))?;
    Ok(Response::builder()
        .content_type("image/png")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        .body(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_reencodes_avatar_pixels() {
        let encode = |side| {
            let mut bytes = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut bytes, side, side);
                encoder.set_color(png::ColorType::Rgba);
                let mut writer = encoder.write_header().unwrap();
                writer
                    .write_image_data(&vec![40; (side * side * 4) as usize])
                    .unwrap();
            }
            bytes
        };
        let normalized = normalize_png(&encode(AVATAR_SIDE)).unwrap();
        let mut reader = png::Decoder::new(Cursor::new(normalized))
            .read_info()
            .unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut pixels).unwrap();
        assert!(pixels.iter().all(|&pixel| pixel == 40));
        assert!(normalize_png(&encode(AVATAR_SIDE + 1)).is_err());
        assert!(normalize_png(b"not a PNG").is_err());
    }
}
