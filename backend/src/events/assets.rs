use super::*;
use poem::web::Multipart;
use std::{collections::BTreeSet, io::Cursor};

const MAX_ASSET: usize = 10 * 1024 * 1024;

fn media_type(kind: &str, data: &[u8]) -> AppResult<&'static str> {
    if kind == "attachment" {
        return if data.starts_with(b"%PDF-") {
            Ok("application/pdf")
        } else if data.starts_with(b"PK\x03\x04") {
            Ok("application/zip")
        } else {
            Err(AppError::bad_request("附件仅支持 PDF 或 ZIP"))
        };
    }
    if !matches!(kind, "image" | "banner") || data.len() > MAX_ASSET / 2 {
        return Err(AppError::bad_request("图片不得超过 5 MiB"));
    }
    let bad = || AppError::bad_request("请上传有效的 PNG、JPEG 或 WebP 图片");
    let reader = image::ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .map_err(|_| bad())?;
    let mime = match reader.format() {
        Some(image::ImageFormat::Png) => "image/png",
        Some(image::ImageFormat::Jpeg) => "image/jpeg",
        Some(image::ImageFormat::WebP) => "image/webp",
        _ => return Err(bad()),
    };
    let (w, h) = reader.into_dimensions().map_err(|_| bad())?;
    if w == 0 || h == 0 || w > 8192 || h > 8192 || u64::from(w) * u64::from(h) > 24_000_000 {
        return Err(bad());
    }
    if kind == "banner" && (w, h) != (1600, 600) {
        return Err(AppError::bad_request("活动头图须为 1600 × 600 像素"));
    }
    Ok(mime)
}

#[handler]
pub(super) async fn upload(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(kind): Path<String>,
    mut form: Multipart,
) -> AppResult<Json<Saved>> {
    let owner = require_admin(state, jar).await?.id;
    let field = form
        .next_field()
        .await
        .ok()
        .flatten()
        .ok_or_else(|| AppError::bad_request("请选择文件"))?;
    let data = crate::games::read_bounded_field(field, "event_asset", MAX_ASSET).await?;
    let mime = media_type(&kind, &data)?;
    let id = Uuid::new_v4();
    sqlx::query("DELETE FROM event_assets WHERE event_id IS NULL AND created_at < NOW()-INTERVAL '24 hours'").execute(&state.db).await?;
    sqlx::query(
        "INSERT INTO event_assets(id,owner_id,media_type,is_banner,content) VALUES($1,$2,$3,$4,$5)",
    )
    .bind(id)
    .bind(owner)
    .bind(mime)
    .bind(kind == "banner")
    .bind(data)
    .execute(&state.db)
    .await?;
    Ok(Json(Saved { id }))
}

// Claim pending uploads inside the same transaction as the event edit.
pub(super) async fn bind(
    db: &mut sqlx::PgConnection,
    owner: Uuid,
    event: Uuid,
    input: &EventInput,
) -> AppResult<()> {
    let mut ids = BTreeSet::new();
    for text in [&input.description, &input.rules] {
        for rest in text.split("/api/event-assets/").skip(1) {
            if let Some(id) = rest.get(..36).and_then(|raw| Uuid::parse_str(raw).ok()) {
                ids.insert(id);
            }
        }
    }
    if let Some(id) = input.banner_id {
        ids.insert(id);
    }
    if ids.len() > 32 {
        return Err(AppError::bad_request("每场活动最多使用 32 个文件"));
    }
    let ids: Vec<_> = ids.into_iter().collect();
    let result = sqlx::query(
        "UPDATE event_assets SET event_id=$1 WHERE id=ANY($2)
        AND (event_id=$1 OR (event_id IS NULL AND owner_id=$3))
        AND (id IS DISTINCT FROM $4 OR is_banner)",
    )
    .bind(event)
    .bind(&ids)
    .bind(owner)
    .bind(input.banner_id)
    .execute(&mut *db)
    .await?;
    if result.rows_affected() != ids.len() as u64 {
        return Err(AppError::bad_request("活动文件无效或已过期，请重新上传"));
    }
    sqlx::query("DELETE FROM event_assets WHERE event_id=$1 AND NOT (id=ANY($2))")
        .bind(event)
        .bind(&ids)
        .execute(db)
        .await?;
    Ok(())
}

#[handler]
pub(super) async fn serve(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
) -> AppResult<Response> {
    let admin = current_user_opt(state, jar)
        .await?
        .filter(|u| u.is_admin)
        .map(|u| u.id);
    let (mime,data):(String,Vec<u8>)=sqlx::query_as(
        "SELECT a.media_type,a.content FROM event_assets a LEFT JOIN events e ON e.id=a.event_id
         WHERE a.id=$1 AND (e.published OR ($2::uuid IS NOT NULL AND (a.event_id IS NOT NULL OR a.owner_id=$2)))")
        .bind(id).bind(admin).fetch_optional(&state.db).await?.ok_or_else(not_found)?;
    let disposition = match mime.as_str() {
        "application/pdf" => "attachment; filename=event.pdf",
        "application/zip" => "attachment; filename=event.zip",
        _ => "inline",
    };
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_DISPOSITION, disposition)
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(data))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_file_signatures_and_banner_dimensions() {
        assert!(media_type("image", b"<svg/>").is_err());
        assert!(media_type("attachment", b"<html>").is_err());
        assert!(media_type("attachment", b"%PDF-1.4").is_ok());
        for width in [80, 1600] {
            let mut bytes = Cursor::new(vec![]);
            image::GrayImage::new(width, 600)
                .write_to(&mut bytes, image::ImageFormat::Png)
                .unwrap();
            assert!(media_type("image", bytes.get_ref()).is_ok());
            assert_eq!(media_type("banner", bytes.get_ref()).is_ok(), width == 1600);
        }
    }
}
