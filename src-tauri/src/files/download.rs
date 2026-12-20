use super::*;
use axum::http::HeaderMap;
use tokio_util::io::ReaderStream;

fn mime(ext: &str) -> &'static str {
    match ext {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" => "application/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "csv" => "text/csv",
        "zip" => "application/zip",
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" | "jpe" => "image/jpeg",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml; charset=utf-8",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

struct Target {
    file: PathBuf,
    index: bool,
    output: bool,
}

fn resolve(paths: &Paths, url: &str) -> io::Result<Target> {
    let invalid = || io::Error::from(io::ErrorKind::PermissionDenied);
    if url.contains('\\') { return Err(invalid()); }
    let output = url.starts_with("/output/");
    let (root, rel, general) = if let Some(rel) = url.strip_prefix("/output/backup/") {
        (&paths.backups, rel, false)
    } else if url.starts_with("/output/_refstage/") {
        (&paths.tmp, &url["/output/".len()..], false)
    } else if let Some(rel) = url.strip_prefix("/output/") {
        (&paths.exports, rel, false)
    } else if let Some(rel) = url.strip_prefix("/images/") {
        (&paths.images, rel, false)
    } else if let Some(rel) = url.strip_prefix("/base/") {
        let base = paths.base();
        let file = child(&base, rel)?;
        if file == base { return Err(invalid()); }
        return Ok(Target { file, index: false, output: false });
    } else {
        let rel = url.trim_start_matches('/');
        let first = rel.split('/').find(|s| !s.is_empty() && *s != ".").unwrap_or("");
        if matches!(first.to_ascii_lowercase().as_str(), "data" | "images" | "output" | ".userdata") {
            return Err(invalid());
        }
        (&paths.root, rel, true)
    };
    let mut file = child(root, rel)?;
    if output && (file == *root || file == paths.tmp.join("_refstage")) {
        return Err(invalid());
    }
    if general && file.is_dir() {
        file = child(&file, "index.html")?;
    } else if !general && file.is_dir() {
        return Err(io::ErrorKind::NotFound.into());
    }
    let index = general && file.file_name().is_some_and(|s| s.eq_ignore_ascii_case("index.html"));
    Ok(Target { file, index, output })
}

fn inject(html: &str, settings: Value) -> String {
    let safe = settings.to_string().replace('<', "\\u003c")
        .replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029");
    html.replacen("/*__POSTMARK_SETTINGS__*/null", &safe, 1)
}

fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "Not Found").into_response()
}

pub(super) async fn serve(site: &Arc<Site>, url: &str, headers: &HeaderMap) -> Response {
    let state = site.clone();
    let path = url.to_owned();
    let target = match tokio::task::spawn_blocking(move || resolve(&state.paths, &path)).await {
        Ok(Ok(target)) => target,
        Ok(Err(e)) if e.kind() == io::ErrorKind::PermissionDenied =>
            return (StatusCode::FORBIDDEN, "Forbidden").into_response(),
        Ok(Err(e)) if e.kind() == io::ErrorKind::NotFound => return not_found(),
        _ => return (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response(),
    };
    let ext = target.file.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let mut response = if target.index {
        // 首屏设置含用户配置，只在本机页面中注入。
        if !db::local(headers) {
            return (StatusCode::FORBIDDEN, "Forbidden").into_response();
        }
        let Ok(html) = tokio::fs::read_to_string(target.file).await else { return not_found() };
        Response::new(Body::from(inject(&html, db::initial_settings(&site.database).await)))
    } else {
        let file = match tokio::fs::File::open(target.file).await {
            Ok(file) => file,
            Err(e) if target.output || matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::IsADirectory) =>
                return not_found(),
            Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response(),
        };
        let Ok(meta) = file.metadata().await else { return not_found() };
        if !meta.is_file() { return not_found(); }
        let mut res = Response::new(Body::from_stream(ReaderStream::with_capacity(file, 64 * 1024)));
        res.headers_mut().insert(header::CONTENT_LENGTH, meta.len().into());
        if target.output && ext == "svg" {
            res.headers_mut().insert(header::CONTENT_DISPOSITION, header::HeaderValue::from_static("attachment"));
        }
        res
    };
    response.headers_mut().insert(header::CONTENT_TYPE, header::HeaderValue::from_static(mime(&ext)));
    response.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-cache"));
    response
}
