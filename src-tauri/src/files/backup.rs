//! R7：备份包和快照沿用 backup.js 的 v1 格式。恢复分为预览与确认，表由前端导入。
use super::*;
use anyhow::Result;
use std::io::{Read, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const MB: usize = 1024 * 1024;
const TABLES: [&str; 16] = ["records", "meters", "mails", "returns", "wishes", "scenics", "offices", "images",
    "trash", "trashMeters", "trashMails", "trashReturns", "trashWishes", "trashScenics", "trashOffices", "trashImages"];
static BACKUP_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Debug, thiserror::Error)]
#[error("{1}")]
struct RequestError(StatusCode, String);

fn bad(message: impl ToString) -> anyhow::Error {
    RequestError(StatusCode::BAD_REQUEST, message.to_string()).into()
}

fn large() -> anyhow::Error {
    RequestError(StatusCode::PAYLOAD_TOO_LARGE, "备份包内容超过大小限制".into()).into()
}

fn limit(key: &str, default: usize) -> usize {
    std::env::var(key).ok().and_then(|v| v.parse().ok()).filter(|n| *n > 0).unwrap_or(default)
}

pub(super) async fn handle(site: Arc<Site>, path: &str, method: Method, body: Body) -> Response {
    let op = path.trim_start_matches("/api/backup/");
    let post = matches!(op, "snapshot" | "create" | "inspect" | "apply" | "discard" | "delete");
    if method != Method::GET && !(method == Method::POST && post) {
        return (StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed").into_response();
    }
    if !post && op != "files" {
        return (StatusCode::NOT_FOUND, "Not Found").into_response();
    }
    let max = limit("POSTMARK_BACKUP_MAX_BYTES", 2048 * MB);
    let mut upload = None;
    let mut bytes = None;
    if op == "inspect" {
        match upload::receive(body, &site.paths.tmp, max).await {
            Ok(temp) => upload = Some(temp),
            Err(e) => return fail(match e.kind() {
                io::ErrorKind::FileTooLarge => StatusCode::PAYLOAD_TOO_LARGE,
                io::ErrorKind::ConnectionAborted => StatusCode::BAD_REQUEST,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            }, e),
        }
    } else if post {
        let size = if matches!(op, "snapshot" | "create") { 128 * MB } else { MB };
        match axum::body::to_bytes(body, size).await {
            Ok(b) if !b.is_empty() => bytes = Some(b),
            Ok(_) => {}
            Err(_) => return fail(StatusCode::PAYLOAD_TOO_LARGE, "请求体过大"),
        }
    }
    let op = op.to_owned();
    blocking(move || {
        let paths = &site.paths;
        // 串行化暂存目录与快照保留操作，避免同一令牌同时应用和丢弃。
        let _guard = BACKUP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let body = match bytes.as_deref().map(serde_json::from_slice::<Value>).transpose() {
            Ok(v) => v.unwrap_or_else(|| json!({})),
            Err(_) => return fail(StatusCode::BAD_REQUEST, "请求体不是合法 JSON"),
        };
        let result = match op.as_str() {
            "files" => list(&paths.backups),
            "snapshot" | "create" => create(&site, body, op == "snapshot"),
            "inspect" => inspect(paths, &upload.unwrap().0, max as u64),
            "apply" | "discard" => restore(paths, body, op == "discard"),
            "delete" => delete(&paths.backups, body),
            _ => unreachable!(),
        };
        match result {
            Ok(v) => ok(v),
            Err(e) => fail(e.downcast_ref::<RequestError>()
                .map_or(StatusCode::INTERNAL_SERVER_ERROR, |err| err.0), e),
        }
    }).await
}

fn download_url(name: &str) -> String {
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
    const SET: percent_encoding::AsciiSet = NON_ALPHANUMERIC.remove(b'.').remove(b'-').remove(b'_').remove(b'~');
    format!("/data/backups/{}", utf8_percent_encode(name, &SET))
}

fn list(dir: &Path) -> Result<Value> {
    no_link(dir)?;
    let mut files = vec![];
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || no_link(&entry.path()).is_err() { continue; }
        let lower = name.to_ascii_lowercase();
        let kind = if lower.ends_with(".zip") { "package" }
            else if lower.ends_with(".json") { "snapshot" } else { continue };
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() { continue; }
        let mtime = meta.modified()?.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        files.push(json!({"name":name,"size":meta.len(),"mtime":mtime,"kind":kind,"downloadUrl":download_url(&name)}));
    }
    files.sort_by_key(|v| std::cmp::Reverse(v["mtime"].as_u64()));
    Ok(json!({"files":files,"backupDir":dir}))
}

fn delete(dir: &Path, body: Value) -> Result<Value> {
    let valid = regex::Regex::new(r"^[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.(?i:zip|json)$")?;
    let remove = |name: &str| -> Result<Value> {
        if !valid.is_match(name) || !valid_component(name) { return Err(bad("备份文件名不合法")); }
        let deleted = match fs::remove_file(child(dir, name)?) {
            Ok(()) => true,
            Err(e) if e.kind() == io::ErrorKind::NotFound => false,
            Err(e) => return Err(e.into()),
        };
        Ok(json!({"name":name,"deleted":deleted}))
    };
    let Some(names) = body["names"].as_array() else {
        let mut result = remove(body["name"].as_str().unwrap_or(""))?;
        result["ok"] = json!(true);
        return Ok(result);
    };
    if names.is_empty() { return Err(bad("没有指定要删除的备份文件")); }
    let mut seen = std::collections::HashSet::new();
    let names: Vec<_> = names.iter().map(|n| n.as_str().unwrap_or("")).filter(|s| seen.insert(*s)).collect();
    if names.len() > 500 { return Err(bad("一次最多删除 500 个备份文件")); }
    let files: Vec<_> = names.into_iter().map(|name| remove(name).unwrap_or_else(|e|
        json!({"name":name,"deleted":false,"error":e.to_string()}))).collect();
    let deleted = files.iter().filter(|v| v["deleted"] == true).count();
    Ok(json!({"ok":true,"deleted":deleted,"total":files.len(),"files":files}))
}

fn normalize(mut src: Value) -> Value {
    let mut out = json!({"hasAchievements":src["achievements"].is_object() && src["hasAchievements"] != false,
        "achievements":null,"history":null});
    for key in TABLES {
        // 旧包经二次规范化仍要区分缺表和明确保存的空表。
        let flag = format!("has{}{}", key[..1].to_ascii_uppercase(), &key[1..]);
        let present = src[key].is_array() && src[flag.as_str()] != false;
        out[flag.as_str()] = json!(present);
        out[key] = if present { src[key].take() } else { json!([]) };
    }
    if src["achievements"].is_object() { out["achievements"] = src["achievements"].take(); }
    if src["history"]["entries"].is_object() {
        out["history"] = json!({"v":1});
        out["history"]["entries"] = src["history"]["entries"].take();
    }
    out
}

fn image_name(name: &str) -> bool {
    matches!(name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str(),
        "jpg" | "jpeg" | "jpe" | "jfif" | "png" | "bmp" | "webp") && name.contains('.')
}

fn walk(root: &Path) -> io::Result<Vec<(String, u64)>> {
    no_link(root)?;
    let mut files = vec![];
    if !root.try_exists()? { return Ok(files); }
    let mut dirs = vec![(String::new(), 0)];
    while let Some((prefix, depth)) = dirs.pop() {
        for entry in fs::read_dir(child(root, &prefix)?)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || !valid_component(&name) || no_link(&entry.path()).is_err() { continue; }
            let rel = format!("{prefix}{name}");
            let meta = entry.metadata()?;
            if meta.is_dir() && depth < 8 {
                dirs.push((format!("{rel}/"), depth + 1));
            } else if meta.is_file() && image_name(&name) {
                files.push((rel, meta.len()));
            }
        }
    }
    Ok(files)
}

fn retain_snapshots(dir: &Path, keep: usize, newest: &str) -> Result<usize> {
    let pattern = regex::Regex::new(r"^autosnapshot-[0-9]{8}-[0-9]{6}(-[0-9a-f]+)?\.json$")?;
    let mut names: Vec<_> = fs::read_dir(dir)?.flatten().filter_map(|entry| {
        let name = entry.file_name().to_str()?.to_owned();
        (pattern.is_match(&name) && entry.file_type().ok()?.is_file()).then_some(name)
    }).collect();
    names.sort();
    let mut kept = names.len();
    for name in names {
        if kept <= keep { break; }
        if name != newest && child(dir, &name).and_then(fs::remove_file).is_ok() { kept -= 1; }
    }
    Ok(kept)
}

fn create(site: &Site, mut body: Value, snapshot: bool) -> Result<Value> {
    let source = db::backup_tables(&site.database)?.unwrap_or_else(|| body.get_mut("tables").map(Value::take).unwrap_or_default());
    let tables = normalize(source);
    let mut counts = json!({"achievements":tables["achievements"]["unlocked"].as_object().map_or(0, |o| o.len())});
    for key in TABLES {
        counts[key] = json!(tables[key].as_array().map_or(0, Vec::len));
    }
    let images = if snapshot { vec![] } else { walk(&site.paths.images)? };
    let protective = snapshot && matches!(body["reason"].as_str(), Some("before-restore" | "before-restore-snapshot"));
    if !protective && images.is_empty() && TABLES.iter().all(|key| counts[*key] == 0)
        && counts["achievements"] == 0 && tables["history"]["entries"].as_object().is_none_or(|o| o.is_empty()) {
        return Err(bad(if snapshot { "当前没有可保存的数据" } else { "当前没有可备份的数据" }));
    }
    let dir = &site.paths.backups;
    no_link(dir)?;
    fs::create_dir_all(dir)?;
    let (prefix, ext) = if snapshot { ("autosnapshot","json") } else { ("postmark-backup","zip") };
    let stem = format!("{prefix}-{}", chrono::Local::now().format("%Y%m%d-%H%M%S"));
    let mut name = format!("{stem}.{ext}");
    if child(dir, &name)?.try_exists()? {
        name = format!("{stem}-{}.{ext}", &uuid::Uuid::new_v4().simple().to_string()[..4]);
    }
    let created = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let mut result = json!({"ok":true,"name":name,"createdAt":created,"counts":counts});
    let (tmp, file) = upload::Temp::create(dir)?;
    let mut file = io::BufWriter::new(file);
    if snapshot {
        let reason = body["reason"].as_str().filter(|s| !s.is_empty()).unwrap_or("manual");
        let mut data = json!({"format":"postmark-snapshot","version":1,"createdAt":created,"reason":reason,"counts":counts});
        data["tables"] = tables;
        serde_json::to_writer(&mut file, &data)?;
    } else {
        let mut zip = ZipWriter::new(file);
        let deflate = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let store = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        result["downloadUrl"] = json!(download_url(&name));
        result["images"] = json!({"count":images.len(),"bytes":images.iter().map(|p| p.1).sum::<u64>()});
        let note: String = body["note"].as_str().unwrap_or("").chars().take(200).collect();
        let manifest = json!({"format":"postmark-backup","version":1,"app":"新一代集邮管理系统",
            "createdAt":created,"counts":counts,"images":result["images"],"base":body["base"],
            "note":note,"tablesFile":"tables.json","imagesRoot":"images/"});
        zip.start_file("manifest.json", deflate)?;
        serde_json::to_writer(&mut zip, &manifest)?;
        zip.start_file("tables.json", deflate)?;
        serde_json::to_writer(&mut zip, &tables)?;
        if !body["base"].is_null() {
            zip.start_file("base.json", deflate)?;
            serde_json::to_writer(&mut zip, &body["base"])?;
        }
        for (rel, len) in images {
            let mut src = fs::File::open(child(&site.paths.images, &rel)?)?;
            zip.start_file(format!("images/{rel}"), store)?;
            anyhow::ensure!(io::copy(&mut src, &mut zip)? == len, "备份时图片长度发生变化");
        }
        file = zip.finish()?;
    }
    file.flush()?;
    result["size"] = json!(file.get_ref().metadata()?.len());
    drop(file);
    tmp.publish(&child(dir, &name)?, false)?;
    if snapshot {
        let keep = body["keep"].as_u64().and_then(|n| usize::try_from(n).ok()).filter(|n| *n > 0)
            .unwrap_or_else(|| limit("POSTMARK_BACKUP_KEEP", 20));
        result["kept"] = json!(retain_snapshots(dir, keep, &name)?);
    }
    Ok(result)
}

fn read_json(zip: &mut ZipArchive<fs::File>, name: &str, max: u64) -> Result<Value> {
    let file = zip.by_name(name).map_err(|_| bad(format!("备份包缺少 {name}")))?;
    let size = file.size();
    if size > max { return Err(large()); }
    let mut content = Vec::new();
    file.take(size + 1).read_to_end(&mut content).map_err(bad)?;
    if content.len() as u64 != size { return Err(bad("ZIP 条目长度不符")); }
    serde_json::from_slice(&content).map_err(|_| bad(format!("{name} 不是合法 JSON")))
}

fn extract(zip: &mut ZipArchive<fs::File>, dir: &Path, max: u64) -> Result<(usize, u64)> {
    fs::create_dir(dir)?;
    let mut count = 0;
    let mut bytes = 0;
    for index in 0..zip.len() {
        let file = zip.by_index(index).map_err(bad)?;
        let name = file.name()?;
        let Some(rel) = name.strip_prefix("images/") else { continue };
        if file.is_dir() || !image_name(rel) { continue; }
        if count >= 200_000 { return Err(bad("备份包内图片超过 200000 张")); }
        if file.is_symlink() || rel.split('/').count() > 9 ||
            rel.split('/').any(|part| part.starts_with('.') || !valid_component(part)) {
            return Err(bad("备份包内含非法路径"));
        }
        let size = file.size();
        if size > 512 * MB as u64 || size > max - bytes { return Err(large()); }
        let path = child(dir, rel).map_err(bad)?;
        fs::create_dir_all(path.parent().unwrap())?;
        let mut out = fs::File::create_new(path).map_err(bad)?;
        let written = io::copy(&mut file.take(size + 1), &mut out).map_err(bad)?;
        if written != size { return Err(bad("ZIP 条目长度不符")); }
        count += 1;
        bytes += written;
    }
    Ok((count, bytes))
}

fn inspect(paths: &Paths, source: &Path, max: u64) -> Result<Value> {
    let file = fs::File::open(source)?;
    if file.metadata()?.len() == 0 { return Err(bad("备份包为空")); }
    let mut zip = ZipArchive::new(file).map_err(bad)?;
    let manifest = read_json(&mut zip, "manifest.json", 2 * MB as u64)?;
    if manifest["format"] != "postmark-backup" { return Err(bad("备份包格式不匹配")); }
    let version = &manifest["version"];
    if version.as_f64().or_else(|| version.as_str()?.parse().ok()).unwrap_or_default() > 1.0 {
        return Err(bad(format!("备份包版本 {version} 高于当前程序支持的 1，请先升级程序")));
    }
    let name = manifest["tablesFile"].as_str().filter(|s| !s.is_empty()).unwrap_or("tables.json");
    let tables = normalize(read_json(&mut zip, name, 512 * MB as u64)?);
    let base = read_json(&mut zip, "base.json", 2 * MB as u64).unwrap_or_else(|_| manifest["base"].clone());
    let root = child(&paths.tmp, "_staging")?;
    fs::create_dir_all(&root)?;
    let token = uuid::Uuid::new_v4().simple().to_string()[..16].to_owned();
    let stage = child(&root, &token)?;
    fs::create_dir(&stage)?;
    let (count, bytes) = extract(&mut zip, &stage.join("images"), max).inspect_err(|_| {
        let _ = remove_stage(&stage);
    })?;
    let mut warnings = vec![];
    if let Some(expected) = manifest["images"]["count"].as_u64().filter(|n| *n > count as u64) {
        warnings.push(format!("备份包清单记录 {expected} 张图片，实际解出 {count} 张"));
    }
    if version != 1 { warnings.push(format!("备份包版本 v{version}，当前程序 v1")); }
    let mut result = json!({"token":token,"manifest":manifest,"base":base,"images":{"count":count,"bytes":bytes},"warnings":warnings});
    result["tables"] = tables;
    Ok(result)
}

fn remove_stage(dir: &Path) -> io::Result<()> {
    no_link(dir)?;
    if dir.try_exists()? {
        check_cache_tree(dir)?;
        fs::remove_dir_all(dir)?;
    }
    Ok(())
}

fn token_valid(token: &str) -> bool {
    token.len() == 16 && token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(super) fn prune(paths: &Paths) {
    let Ok(root) = child(&paths.tmp, "_staging") else { return };
    let Ok(entries) = fs::read_dir(&root) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !token_valid(name.strip_suffix(".zip").unwrap_or(&name)) { continue; }
        let Ok(path) = child(&root, &name) else { continue };
        let Ok(modified) = entry.metadata().and_then(|m| m.modified()) else { continue };
        if modified.elapsed().is_ok_and(|age| age.as_secs() > 86400) {
            if name.ends_with(".zip") { let _ = fs::remove_file(path); }
            else { let _ = remove_stage(&path); }
        }
    }
}

// 写到目标同目录下的临时文件，再原子发布。失败时保留暂存图片，旧图片仍然可用。
fn apply_image(src: &Path, root: &Path, rel: &str, overwrite: bool) -> io::Result<&'static str> {
    let source = child(src, rel)?;
    let target = child(root, rel)?;
    let exists = target.try_exists()?;
    if exists && !overwrite { return Ok("skipped"); }
    let dir = target.parent().unwrap();
    fs::create_dir_all(dir)?;
    let (tmp, mut out) = upload::Temp::create(dir)?;
    io::copy(&mut fs::File::open(&source)?, &mut out)?;
    drop(out);
    tmp.publish(&target, overwrite)?;
    let _ = fs::remove_file(source);
    Ok(if exists { "overwritten" } else { "copied" })
}

fn restore(paths: &Paths, body: Value, discard: bool) -> Result<Value> {
    let token = body["token"].as_str().filter(|v| token_valid(v)).ok_or_else(|| bad("恢复会话标识不合法"))?;
    let root = child(&paths.tmp, "_staging")?;
    let stage = child(&root, token)?;
    if discard {
        remove_stage(&stage)?;
        let _ = fs::remove_file(child(&root, &format!("{token}.zip"))?);
        return Ok(json!({"ok":true,"discarded":true}));
    }
    let images = child(&stage, "images")?;
    if !images.is_dir() { return Err(bad("恢复会话已过期，请重新选择备份包")); }
    let overwrite = body["images"] == "overwrite";
    let mut stats = json!({"copied":0,"overwritten":0,"skipped":0,"failed":0});
    for (rel, _) in walk(&images)? {
        let key = apply_image(&images, &paths.images, &rel, overwrite).unwrap_or("failed");
        stats[key] = json!(stats[key].as_u64().unwrap_or_default() + 1);
    }
    let staging = if stats["failed"] == 0 {
        remove_stage(&stage)?;
        PathBuf::new()
    } else { stage };
    Ok(json!({"ok":true,"images":stats,"imagesDir":paths.images,
        "mode":if overwrite { "overwrite" } else { "skip" },"stagingDir":staging}))
}
