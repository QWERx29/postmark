use super::*;
use http_body_util::BodyExt;
use tokio::io::AsyncWriteExt;

pub(super) struct Temp(pub PathBuf);

impl Temp {
    pub(super) fn create(dir: &Path) -> io::Result<(Self, fs::File)> {
        no_link(dir)?;
        let path = dir.join(format!("{}.part", uuid::Uuid::new_v4()));
        let file = fs::File::create_new(&path)?;
        Ok((Self(path), file))
    }

    // Windows 的 rename 会覆盖已存在的文件。无覆盖模式用 MoveFileW 同时判重和发布。
    pub(super) fn publish(&self, target: &Path, overwrite: bool) -> io::Result<()> {
        no_link(target)?;
        if overwrite { return fs::rename(&self.0, target); }
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Storage::FileSystem::MoveFileW;
            let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
            let src = wide(&self.0);
            let dst = wide(target);
            // SAFETY: 两个路径均为以 NUL 结尾的 UTF-16 缓冲区，调用期间保持有效。
            if unsafe { MoveFileW(src.as_ptr(), dst.as_ptr()) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let mut src = fs::File::open(&self.0)?;
            let mut dst = fs::File::create_new(target)?;
            if let Err(e) = io::copy(&mut src, &mut dst) {
                let _ = fs::remove_file(target);
                return Err(e);
            }
            Ok(())
        }
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub(super) async fn receive(mut body: Body, dir: &Path, limit: usize) -> io::Result<Temp> {
    let (tmp, file) = Temp::create(dir)?;
    let mut out = tokio::io::BufWriter::new(tokio::fs::File::from_std(file));
    let mut size = 0usize;
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|e| io::Error::new(io::ErrorKind::ConnectionAborted, e.to_string()))?;
        let Ok(chunk) = frame.into_data() else { continue };
        size = size.saturating_add(chunk.len());
        if size > limit {
            return Err(io::Error::new(io::ErrorKind::FileTooLarge, format!("请求体过大（上限 {} MB）", limit.div_ceil(1048576))));
        }
        out.write_all(&chunk).await?;
    }
    out.flush().await?;
    drop(out);
    Ok(tmp)
}

pub(super) async fn export(site: Arc<Site>, name: String, body: Body) -> Response {
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return fail(StatusCode::BAD_REQUEST, "不支持的导出文件名");
    };
    if stem.is_empty() || !valid_component(&name) || !matches!(ext.to_ascii_lowercase().as_str(),
        "json" | "csv" | "xlsx" | "png" | "jpg" | "jpeg" | "webp" | "svg") {
        return fail(StatusCode::BAD_REQUEST, "不支持的导出文件名");
    }
    let tmp = match receive(body, &site.paths.tmp, 256 * 1024 * 1024).await {
        Ok(tmp) => tmp,
        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
    };
    let (stem, ext) = (stem.to_owned(), ext.to_owned());
    blocking(move || {
        for n in 0u64.. {
            let filename = if n == 0 { name.clone() } else { format!("{stem}-{n}.{ext}") };
            let result = child(&site.paths.exports, &filename)
                .and_then(|path| tmp.publish(&path, false).map(|_| path));
            match result {
                Ok(file) => return ok(json!({"file":file})),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return fail(StatusCode::BAD_REQUEST, e),
            }
        }
        fail(StatusCode::BAD_REQUEST, "导出文件重名过多")
    }).await
}

pub(super) fn clear(site: &Site) -> Response {
    if !db::migrated(&site.database) {
        return fail(StatusCode::CONFLICT, "请先完成数据库迁移");
    }
    let result = child(&site.paths.data, &format!("{}/clear-cache", layout("state=")))
        .and_then(|path| fs::write(path, b"1"));
    match result {
        Ok(()) => ok(json!({"ok":true})),
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

pub(super) async fn cache(site: Arc<Site>, key: String, post: bool, body: Body) -> Response {
    let dir = if key == "oref_coords" {
        &site.paths.coords
    } else if key.strip_prefix("geojson_cache_").is_some_and(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_digit())) {
        &site.paths.maps
    } else {
        return fail(StatusCode::BAD_REQUEST, "未知缓存项");
    };
    let path = match child(dir, &format!("{key}.json")) {
        Ok(p) => p,
        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
    };
    let input = if post {
        match receive(body, &site.paths.tmp, 64 * 1024 * 1024).await {
            Ok(file) => Some(file),
            Err(e) => return fail(StatusCode::BAD_REQUEST, e),
        }
    } else { None };
    blocking(move || {
        let result: anyhow::Result<Value> = (|| {
            if let Some(input) = input {
                let payload: Value = serde_json::from_reader(io::BufReader::new(fs::File::open(&input.0)?))?;
                let value = payload.get("value").ok_or_else(|| anyhow::anyhow!("缺少缓存值"))?;
                let (tmp, file) = Temp::create(&site.paths.tmp)?;
                let mut out = io::BufWriter::new(file);
                serde_json::to_writer(&mut out, value)?;
                io::Write::flush(&mut out)?;
                drop(out);
                tmp.publish(&path, true)?;
                Ok(json!({"ok":true}))
            } else {
                let value: Value = match fs::read(path) {
                    Ok(bytes) => serde_json::from_slice(&bytes)?,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => Value::Null,
                    Err(e) => return Err(e.into()),
                };
                Ok(json!({"value":value}))
            }
        })();
        match result {
            Ok(data) => ok(data),
            Err(e) => fail(StatusCode::BAD_REQUEST, e),
        }
    }).await
}
