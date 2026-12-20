use super::*;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use std::time::UNIX_EPOCH;

const URL_ENCODE_SET: &percent_encoding::AsciiSet =
    &NON_ALPHANUMERIC.remove(b'-').remove(b'.').remove(b'_');

struct Entry {
    name: String,
    size: u64,
    mtime: f64,
}

fn entries(dir: &Path) -> io::Result<Vec<Entry>> {
    no_link(dir)?;
    let mut files = Vec::new();
    for item in fs::read_dir(dir)? {
        let item = item?;
        let name = item.file_name().to_string_lossy().into_owned();
        if !name.to_ascii_lowercase().ends_with(".csv") || no_link(&item.path()).is_err() {
            continue;
        }
        let meta = item.metadata()?;
        if !meta.is_file() { continue; }
        let mtime = meta.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs_f64() * 1000.0;
        files.push(Entry { name, size: meta.len(), mtime });
    }
    files.sort_by_cached_key(|e| e.name.to_lowercase());
    Ok(files)
}

fn csv(dir: &Path) -> Value {
    Value::Array(entries(dir).unwrap_or_default().into_iter().map(|e| {
        json!({"name":e.name,"size":e.size,"mtime":e.mtime})
    }).collect())
}

fn postal(paths: &Paths) -> Value {
    let base = entries(&paths.base()).unwrap_or_default();
    let exports = entries(&paths.exports).unwrap_or_default();
    let mut files = Vec::new();
    let mut outputs = Vec::new();
    for (key, label, prefix) in [
        ("hk", "香港邮政", "posthk"), ("mo", "澳门邮电局", "postmo"),
        ("tw", "台湾普通邮局", "posttw"), ("agencytw", "台湾邮政代办所", "agencytw"),
    ] {
        let base_file = format!("{prefix}+base.csv");
        let reference = base.iter().find(|e| e.name.eq_ignore_ascii_case(&base_file));
        let latest = exports.iter().filter_map(|e| {
            let lower = e.name.to_ascii_lowercase();
            let suffix = lower.strip_suffix(".csv")?.strip_prefix(prefix)?;
            let date = if suffix.is_empty() { 0 } else {
                let digits = suffix.strip_prefix('-')?;
                if digits.len() != 8 || !digits.bytes().all(|b| b.is_ascii_digit()) { return None; }
                digits.parse::<u32>().ok()? + 1
            };
            Some((date, e))
        }).max_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.mtime.total_cmp(&b.1.mtime))).map(|(_, e)| e);
        let describe = |e: &Entry, source: &str| {
            let encoded = utf8_percent_encode(&e.name, URL_ENCODE_SET).to_string();
            json!({"key":key,"label":label,"name":e.name,"url":format!("/{source}/{encoded}"),
                "size":e.size,"mtime":e.mtime})
        };
        if let Some(e) = latest { outputs.push(describe(e, "output")); }
        let (source, mut item) = if let Some(e) = reference.filter(|e| e.size > 0) {
            ("base", describe(e, "base"))
        } else if let Some(e) = latest {
            ("output", describe(e, "output"))
        } else {
            ("none", json!({"key":key,"label":label,"name":null,"url":null,"size":0,"mtime":0}))
        };
        item["source"] = json!(source);
        item["baseFile"] = json!(base_file);
        item["baseExists"] = json!(reference.is_some());
        item["outputName"] = json!(latest.map(|e| &e.name));
        item["outputMtime"] = json!(latest.map_or(0.0, |e| e.mtime));
        files.push(item);
    }
    json!({"files":files,"outputs":outputs})
}

fn app_info(paths: &Paths) -> Value {
    let pkg: Value = fs::read(paths.root.join("package.json")).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null);
    let field = |key: &str| pkg[key].as_str().unwrap_or("");
    let name = [field("productName"),field("name"),"postmark-system"].into_iter().find(|s| !s.is_empty());
    let platform = match std::env::consts::OS { "windows" => "win32", "macos" => "darwin", s => s };
    let arch = match std::env::consts::ARCH { "x86_64" => "x64", "aarch64" => "arm64", "x86" => "ia32", s => s };
    json!({"name":name,"version":field("version"),"description":field("description"),
        "license":field("license"),"author":field("author"),"node":"","platform":platform,"arch":arch,
        "paths":{"root":paths.root,"base":paths.base(),"output":paths.exports,"images":paths.images,
                 "data":paths.data,"db":paths.db}})
}

pub(super) fn list(paths: &Paths, endpoint: &str) -> Response {
    ok(match endpoint {
        "/api/base-files" => csv(&paths.base()),
        "/api/output-files" => csv(&paths.exports),
        "/api/postal/files" => postal(paths),
        _ => app_info(paths),
    })
}
