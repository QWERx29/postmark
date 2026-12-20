//! R5：静态资源和文件接口。资源目录只读，所有写入相对于外壳选定的数据根。
mod download;
mod upload;
mod images;
mod catalog;
mod crawl;
mod backup;
mod export;

use crate::{db, layout};
use axum::{
    body::Body,
    extract::{Request, State},
    http::{header, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use percent_encoding::percent_decode_str;
use serde_json::{json, Value};
use std::{fs, io, path::{Path, PathBuf}, sync::Arc};

pub struct Paths {
    root: PathBuf,
    data: PathBuf,
    pub db: PathBuf,
    images: PathBuf,
    backups: PathBuf,
    exports: PathBuf,
    tmp: PathBuf,
    maps: PathBuf,
    coords: PathBuf,
    clear: PathBuf,
}

fn no_link(path: &Path) -> io::Result<()> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    #[cfg(windows)]
    let linked = {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let linked = meta.is_symlink();
    if linked {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "不允许链接或目录联接"));
    }
    Ok(())
}

fn valid_component(name: &str) -> bool {
    let device = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    !name.is_empty() && !name.ends_with(['.', ' '])
        && !name.chars().any(|c| c < ' ' || r#"<>:"/\|?*"#.contains(c))
        && !matches!(device.as_str(), "CON" | "AUX" | "PRN" | "NUL" | "CONIN$" | "CONOUT$")
        && !["COM", "LPT"].iter().any(|p| device.strip_prefix(*p)
            .is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit()))
}

// 路径已按 URL 解码一次。逐段检查，禁止盘符、备用数据流、父目录和重解析点。
fn child(root: &Path, relative: &str) -> io::Result<PathBuf> {
    no_link(root)?;
    let mut target = root.to_owned();
    for part in relative.split('/') {
        if part.is_empty() || part == "." { continue; }
        if !valid_component(part) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "文件路径不合法"));
        }
        target.push(part);
        no_link(&target)?;
    }
    Ok(target)
}

impl Paths {
    pub fn prepare(data: &Path, resources: &Path) -> anyhow::Result<Self> {
        let root = [resources.join("resources/app"), resources.join("app")]
            .into_iter().find(|p| p.join("index.html").is_file())
            .ok_or_else(|| anyhow::anyhow!("找不到前端资源 resources/app/index.html，请重新暂存资源"))?;
        let root = crate::server::normalize_resource_dir(&root.canonicalize()?);
        let data = crate::server::normalize_resource_dir(&data.canonicalize()?);
        anyhow::ensure!(!root.starts_with(&data) && !data.starts_with(&root), "应用资源与数据目录不能互相包含");
        let paths = Self {
            root,
            db: data.join(layout("db=")),
            images: child(&data, layout("images="))?,
            backups: child(&data, layout("backups="))?,
            exports: child(&data, layout("exports="))?,
            tmp: child(&data, layout("tmp="))?,
            maps: child(&data, layout("maps="))?,
            coords: child(&data, layout("coords="))?,
            clear: child(&data, &format!("{}/clear-cache", layout("state=")))?,
            data,
        };
        child(&paths.data, layout("webview="))?;
        Ok(paths)
    }

    fn base(&self) -> PathBuf {
        let working = self.exports.join("reference");
        if working.exists() { working } else { self.root.join("base") }
    }
}

struct Site {
    paths: Paths,
    database: db::Database,
    crawler: crawl::Engine,
}

// 清理前遍历检查所有层级。发现联接就保留原目录，不能沿联接清理外部文件。
fn check_cache_tree(dir: &Path) -> io::Result<()> {
    no_link(dir)?;
    for item in fs::read_dir(dir)? {
        let entry = item?;
        no_link(&entry.path())?;
        if entry.file_type()?.is_dir() {
            check_cache_tree(&entry.path())?;
        }
    }
    Ok(())
}

pub fn routes(paths: Paths, database: db::Database) -> anyhow::Result<Router> {
    // 仅消费维护页确认后生成的标记。数据库不可用时保留回退数据。
    if paths.clear.is_file() && fs::read(&paths.clear)? == b"1" && db::migrated(&database) {
        let cache = child(&paths.data, layout("cache="))?;
        anyhow::ensure!(cache == paths.data.join("cache"), "缓存目录与预期不符，取消清理");
        if cache.is_dir() {
            check_cache_tree(&cache)?;
            fs::remove_dir_all(cache)?;
        }
        fs::remove_file(&paths.clear)?;
    }
    for dir in [&paths.images, &paths.backups, &paths.exports, &paths.tmp, &paths.maps, &paths.coords] {
        fs::create_dir_all(dir)?;
    }
    fs::create_dir_all(paths.data.join(layout("state=")))?;
    let crawler = crawl::Engine::new(&paths)?;
    backup::prune(&paths);
    Ok(Router::new().fallback(handle).with_state(Arc::new(Site { paths, database, crawler })))
}

fn reply(status: StatusCode, data: Value) -> Response {
    (status, [
        (header::CONTENT_TYPE, "application/json; charset=utf-8"),
        (header::CACHE_CONTROL, "no-store"),
    ], data.to_string()).into_response()
}

fn ok(data: Value) -> Response {
    reply(StatusCode::OK, data)
}

fn fail(status: StatusCode, reason: impl ToString) -> Response {
    reply(status, json!({"error":reason.to_string()}))
}

fn query(raw: &str, key: &str) -> String {
    tauri::Url::parse(&format!("http://localhost/?{raw}")).ok()
        .and_then(|url| url.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned()))
        .unwrap_or_default()
}

async fn blocking(job: impl FnOnce() -> Response + Send + 'static) -> Response {
    tokio::task::spawn_blocking(job).await.unwrap_or_else(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e))
}

async fn handle(State(site): State<Arc<Site>>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let raw = parts.uri.path();
    let path = percent_decode_str(raw).decode_utf8().map(|s| s.into_owned()).unwrap_or_else(|_| raw.to_owned());
    let params = parts.uri.query().unwrap_or("");
    let post = parts.method == Method::POST;
    let backup = path.starts_with("/api/backup/");
    let convert = path.starts_with("/api/export/") || path.starts_with("/api/import/");
    let write = matches!(path.as_str(), "/api/cache/file" | "/api/cache/clear" | "/api/export"
        | "/api/images/save" | "/api/images/delete" | "/api/images/migrate-legacy");
    if (write || backup || convert || (post && crawl::handles(&path)))
        && (!db::local(&parts.headers) || parts.headers.get("sec-fetch-site").is_some_and(|v| v == "cross-site")) {
        return fail(StatusCode::FORBIDDEN, "仅允许本机请求");
    }
    if backup { return backup::handle(site, &path, parts.method, body).await; }
    if convert { return export::handle(site, &path, params, parts.method, body).await; }
    if crawl::handles(&path) {
        return crawl::handle(site, &path, params, parts.method, body).await;
    }
    if parts.method != Method::GET && !(post && write) {
        return (StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed").into_response();
    }
    match path.as_str() {
        "/api/cache/file" => upload::cache(site, query(params, "key"), post, body).await,
        "/api/cache/clear" | "/api/export" if !post => fail(StatusCode::METHOD_NOT_ALLOWED, "需要 POST"),
        "/api/cache/clear" => blocking(move || upload::clear(&site)).await,
        "/api/export" => upload::export(site, query(params, "name"), body).await,
        "/api/images/config" => images::config(&site.paths),
        "/api/images/all" | "/api/images/list" => {
            let all = path.ends_with("/all");
            let dir = query(params, "subdir");
            let limit = query(params, "limit").parse().unwrap_or(0);
            blocking(move || images::list(&site.paths, all, &dir, limit)).await
        }
        "/api/images/delete" | "/api/images/migrate-legacy" if post =>
            images::manage(site, path.ends_with("/delete"), body).await,
        "/api/images/delete" | "/api/images/migrate-legacy" => fail(StatusCode::METHOD_NOT_ALLOWED, "需要 POST"),
        "/api/images/exists" => {
            let name = query(params, "name");
            let subdir = query(params, "subdir");
            blocking(move || images::exists(&site.paths, &name, &subdir)).await
        }
        "/api/images/save" => images::save(site, body).await,
        "/api/app-info" | "/api/base-files" | "/api/output-files" | "/api/postal/files" => {
            let endpoint = path.clone();
            blocking(move || catalog::list(&site.paths, &endpoint)).await
        }
        _ if path.starts_with("/api/") => (StatusCode::NOT_FOUND, "Not Found").into_response(),
        _ => download::serve(&site, &path, &parts.headers).await,
    }
}
