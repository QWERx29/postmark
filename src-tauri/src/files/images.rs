//! 录入页和编辑器使用的图片上传接口。命名规则与 js/img-naming.js 一致。
use super::*;
use base64::{engine::general_purpose::STANDARD, read::DecoderReader};
use std::io::{Read, Seek, SeekFrom, Write};

const MAX: usize = 50 * 1024 * 1024;
const BODY_LIMIT: usize = (MAX * 4).div_ceil(3) + 2 * 1024 * 1024;
const UNFILED: &str = "_unfiled";

pub(super) fn config(paths: &Paths) -> Response {
    ok(json!({"imagesDir":paths.images,"legacyDir":"","legacyExists":false,
        "custom":std::env::var_os("POSTMARK_DATA_DIR").is_some_and(|p| !p.is_empty()),
        "maxFileBytes":MAX,"unfiledDir":UNFILED}))
}

pub(super) fn list(paths: &Paths, all: bool, dir: &str, limit: usize) -> Response {
    let mut stack = vec![if all { String::new() } else { subdir(dir) }];
    let mut files = Vec::new();
    'walk: while let Some(dir) = stack.pop() {
        let Ok(entries) = child(&paths.images, &dir).and_then(fs::read_dir) else { continue };
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else { continue };
            if name.starts_with('.') || !valid_component(&name) { continue; }
            let rel = relative(&dir, &name);
            let Ok(path) = child(&paths.images, &rel) else { continue };
            let Ok(meta) = fs::metadata(&path) else { continue };
            if all && meta.is_dir() && rel.split('/').count() < 8 {
                stack.push(rel);
                continue;
            }
            let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
            if !meta.is_file() || !matches!(ext.as_str(), "jpg"|"jpeg"|"jfif"|"jpe"|"png"|"webp"|"bmp") {
                continue;
            }
            let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0., |d| d.as_secs_f64() * 1000.);
            let mut file = json!({"name":name,"relPath":rel,"mtime":mtime,"size":meta.len(),"source":"current"});
            if all { file["subdir"] = json!(dir); }
            files.push(file);
            if all && limit > 0 && files.len() >= limit { break 'walk; }
        }
    }
    files.sort_by(|a,b| b["mtime"].as_f64().partial_cmp(&a["mtime"].as_f64()).unwrap_or(std::cmp::Ordering::Equal));
    if all { return ok(json!({"imagesDir":paths.images,"legacyDir":"","files":files})); }
    files.truncate(if limit == 0 { 500 } else { limit });
    ok(json!({"imagesDir":paths.images,"files":files}))
}

pub(super) async fn manage(site: Arc<Site>, delete: bool, body: Body) -> Response {
    let Ok(bytes) = axum::body::to_bytes(body, 1024 * 1024).await else {
        return fail(StatusCode::PAYLOAD_TOO_LARGE, "请求体过大");
    };
    let Ok(data) = serde_json::from_slice::<Value>(if bytes.is_empty() { b"{}" } else { &bytes }) else {
        return error(invalid("请求体不是合法 JSON"));
    };
    if !delete {
        return ok(json!({"ok":true,"moved":0,"skipped":0,"failed":0,"bytes":0,
            "target":site.paths.images,"legacyDir":"","empty":true}));
    }
    if data["legacy"] == true { return error(invalid("没有可用的旧图片目录")); }
    let rel = match data["relPath"].as_str().filter(|s| !s.is_empty()) {
        Some(path) => path.split(['/', '\\']).filter(|s| !s.is_empty()).collect::<Vec<_>>().join("/"),
        None => {
            let name = data["fileName"].as_str().unwrap_or("").rsplit(['/', '\\']).next().unwrap_or("");
            relative(&subdir(data["subdir"].as_str().unwrap_or("")), name)
        }
    };
    if !rel.split('/').all(valid_component) { return error(invalid("图片路径不合法")); }
    blocking(move || {
        let deleted = match child(&site.paths.images, &rel).and_then(fs::remove_file) {
            Ok(()) => true,
            Err(e) if e.kind() == io::ErrorKind::NotFound => false,
            Err(e) => return error(e),
        };
        ok(json!({"ok":true,"deleted":deleted,"relPath":rel}))
    }).await
}

fn stem(raw: &str, max: usize, fallback: &str) -> String {
    let mut cleaned = String::new();
    for c in raw.trim().chars() {
        let c = if c < ' ' || r#"<>:"/\|?*"#.contains(c) { '_' } else { c };
        if c != '_' || !cleaned.ends_with('_') { cleaned.push(c); }
    }
    let s = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace()).trim_matches('_').trim();
    let mut units = 0;
    let short: String = s.chars().take_while(|c| {
        units += c.len_utf16();
        units <= max
    }).collect();
    match short.trim_end_matches('_') {
        "" | "." | ".." => fallback.to_owned(),
        s => s.to_owned(),
    }
}

fn subdir(raw: &str) -> String {
    if raw.is_empty() { return String::new(); }
    let name = raw.trim().rsplit(['/', '\\']).next().unwrap_or("");
    if name == UNFILED { UNFILED.into() } else { stem(name, 60, UNFILED) }
}

fn relative(dir: &str, name: &str) -> String {
    if dir.is_empty() { name.to_owned() } else { format!("{dir}/{name}") }
}

fn error(e: io::Error) -> Response {
    let status = match e.kind() {
        io::ErrorKind::InvalidInput | io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof |
        io::ErrorKind::ConnectionAborted => StatusCode::BAD_REQUEST,
        io::ErrorKind::PermissionDenied => StatusCode::FORBIDDEN,
        io::ErrorKind::FileTooLarge => StatusCode::PAYLOAD_TOO_LARGE,
        io::ErrorKind::StorageFull => StatusCode::INSUFFICIENT_STORAGE,
        io::ErrorKind::AlreadyExists => StatusCode::CONFLICT,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    reply(status, json!({"error":e.to_string(),"conflict":false,"fileName":""}))
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_owned())
}

pub(super) fn exists(paths: &Paths, name: &str, dir: &str) -> Response {
    if name.is_empty() { return fail(StatusCode::BAD_REQUEST, "缺少 name 参数"); }
    let name = name.rsplit(['/', '\\']).next().unwrap_or("");
    if !valid_component(name) { return error(invalid("文件名不合法")); }
    let rel = relative(&subdir(dir), name);
    let path = match child(&paths.images, &rel) {
        Ok(p) => p,
        Err(e) => return error(e),
    };
    let meta = fs::metadata(path).ok().filter(|m| m.is_file());
    ok(json!({"exists":meta.is_some(),"fileName":name,"relPath":rel,"size":meta.map_or(0, |m| m.len())}))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Upload {
    file_name: String,
    data_url: String,
    subdir: Option<String>,
    conflict: Option<String>,
}

// 前端 JSON.stringify 输出连续的 Base64。大图只读首尾元数据，
// 由 DecoderReader 从暂存文件分块解码中间区间，避免复制整张图片。
fn payload(mut file: fs::File) -> io::Result<(Upload, Option<io::Take<fs::File>>)> {
    const EDGE: usize = 64 * 1024;
    let size = file.metadata()?.len();
    if size > (2 * EDGE) as u64 {
        let mut head = vec![0; EDGE];
        let mut tail = vec![0; EDGE];
        file.read_exact(&mut head)?;
        file.seek(SeekFrom::End(-(EDGE as i64)))?;
        file.read_exact(&mut tail)?;
        let mark = b";base64,";
        if let (Some(i), Some(j)) = (
            head.windows(mark.len()).position(|s| s == mark),
            tail.iter().position(|b| *b == b'"'),
        ) {
            let start = i + mark.len();
            let end = size - EDGE as u64 + j as u64;
            if !head[start..].contains(&b'"') && !head[start..].contains(&b'\\')
                && !tail[..j].contains(&b'\\') {
                head.truncate(start);
                head.extend_from_slice(&tail[j..]);
                if let Ok(obj) = serde_json::from_slice::<Upload>(&head) {
                    if obj.data_url.ends_with(";base64,") {
                        file.seek(SeekFrom::Start(start as u64))?;
                        return Ok((obj, Some(file.take(end - start as u64))));
                    }
                }
            }
        }
        file.rewind()?;
    }
    let obj = serde_json::from_reader(io::BufReader::new(file))
        .map_err(|_| invalid("请求体不是合法 JSON 或缺少图片字段"))?;
    Ok((obj, None))
}

fn signature(ext: &str, bytes: &[u8; 12]) -> bool {
    match ext {
        "png" => bytes.starts_with(b"\x89PNG"),
        "webp" => bytes.starts_with(b"RIFF") && &bytes[8..] == b"WEBP",
        "bmp" => bytes.starts_with(b"BM"),
        _ => bytes.starts_with(b"\xff\xd8\xff"),
    }
}

fn write_image(paths: &Paths, input: upload::Temp) -> io::Result<Response> {
    let (obj, range) = payload(fs::File::open(&input.0)?)?;
    let (format, data) = obj.data_url.strip_prefix("data:").and_then(|s| s.split_once(','))
        .ok_or_else(|| invalid("图片数据格式不合法（期望 data URL）"))?;
    let mime = format.strip_suffix(";base64").unwrap_or(format);
    if mime.contains(';') { return Err(invalid("图片数据格式不合法")); }
    let name = obj.file_name.trim();
    if name.is_empty() { return Err(invalid("缺少文件名")); }
    let (raw, suffix) = name.rsplit_once('.').filter(|(s, e)| !s.is_empty() && !e.is_empty()).unwrap_or((name, ""));
    let base = stem(raw, 80, "image");
    let suffix = suffix.to_ascii_lowercase();
    let ext = match suffix.as_str() {
        "jpg" | "jpeg" | "jfif" | "jpe" | "png" | "webp" | "bmp" => suffix.as_str(),
        _ => match mime.to_ascii_lowercase().as_str() {
            "image/png" => "png", "image/webp" => "webp", "image/bmp" => "bmp", _ => "jpg",
        },
    };
    let dir = subdir(obj.subdir.as_deref().unwrap_or(""));
    let dest = child(&paths.images, &dir)?;
    let mut reader: Box<dyn Read + '_> = if let Some(range) = range {
        Box::new(DecoderReader::new(io::BufReader::new(range), &STANDARD))
    } else if format.ends_with(";base64") {
        Box::new(DecoderReader::new(data.as_bytes(), &STANDARD))
    } else {
        let text = percent_decode_str(data).decode_utf8().map_err(|_| invalid("图片数据无法解码"))?;
        Box::new(io::Cursor::new(text.encode_utf16().map(|n| n as u8).collect::<Vec<_>>()))
    };
    let mut header = [0u8; 12];
    reader.read_exact(&mut header)?;
    if !signature(ext, &header) { return Err(invalid("文件内容与扩展名不匹配，已拒绝写入")); }
    let (tmp, file) = upload::Temp::create(&paths.tmp)?;
    let mut writer = io::BufWriter::new(file);
    writer.write_all(&header)?;
    let size = 12 + io::copy(&mut reader.take((MAX + 1 - 12) as u64), &mut writer)?;
    if size > MAX as u64 {
        return Err(io::Error::new(io::ErrorKind::FileTooLarge, "图片文件过大，上限 50 MB"));
    }
    writer.flush()?;
    if writer.get_ref().metadata()?.len() != size { return Err(io::Error::other("临时文件大小校验失败")); }
    drop(writer);
    fs::create_dir_all(&dest)?;
    let conflict = obj.conflict.as_deref().unwrap_or("error");
    for n in 0..=999 {
        let name = if n == 0 { format!("{base}.{ext}") } else { format!("{base}_{n}.{ext}") };
        let target = child(&dest, &name)?;
        let overwrite = conflict == "overwrite";
        let existed = overwrite && target.exists();
        match tmp.publish(&target, overwrite) {
            Ok(()) => return Ok(ok(json!({"ok":true,"imagesDir":paths.images,
                "relPath":relative(&dir, &name),"fileName":name,"size":size,
                "renamed":n != 0,"overwritten":existed}))),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                if conflict == "rename" { continue; }
                return Ok(reply(StatusCode::CONFLICT, json!({"error":format!("文件已存在：{name}"),
                    "conflict":true,"fileName":name})));
            }
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "同名文件过多，无法自动编号"))
}

pub(super) async fn save(site: Arc<Site>, body: Body) -> Response {
    let input = match upload::receive(body, &site.paths.tmp, BODY_LIMIT).await {
        Ok(tmp) => tmp,
        Err(e) => return error(e),
    };
    blocking(move || write_image(&site.paths, input).unwrap_or_else(error)).await
}
