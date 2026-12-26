//! R6：内嵌采集服务。作业与其日志同生命周期，不向其他本机进程转发请求。
mod mainland;
mod postal;
mod compare;
mod diff;
mod matching;
mod org;
mod stamp;
mod net;
mod storage;

use super::*;
use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::{Local, Utc};
use futures_util::{stream, StreamExt};
use regex::Regex;
use reqwest::{Client, Url};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    sync::{LazyLock, Mutex, atomic::{AtomicBool, Ordering}},
    time::{Duration, Instant},
};
use tokio::time::sleep;

macro_rules! re {
    ($pattern:literal) => {{
        static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).unwrap());
        &*RE
    }};
}
pub(super) use re;

#[derive(serde::Deserialize, serde::Serialize, Clone)]
struct Province { name: String, abbr: String, code: String }
static PROVINCES: LazyLock<Vec<Province>> = LazyLock::new(||
    serde_json::from_str(include_str!("provinces.json")).expect("省份表"));
fn now() -> String { Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true) }
fn date() -> String { Local::now().format("%Y%m%d").to_string() }
fn stamp_time() -> String { Local::now().format("%Y%m%d_%H%M%S").to_string() }
fn text(v: &Value) -> String {
    match v { Value::String(s) => s.trim().into(), Value::Number(n) => n.to_string(), _ => String::new() }
}
fn first(row: &Value, fields: &[&str]) -> String {
    fields.iter().map(|k| text(&row[*k])).find(|s| !s.is_empty()).unwrap_or_default()
}
fn array(v: &Value) -> &[Value] { v.as_array().map(Vec::as_slice).unwrap_or_default() }
fn number(v: &Value, default: f64) -> f64 {
    v.as_f64().or_else(|| v.as_str()?.parse().ok()).filter(|n| n.is_finite()).unwrap_or(default)
}
fn seconds(n: f64) -> Duration { Duration::from_secs_f64(n.clamp(0., 86400.)) }

type Shared = Arc<Job>;
struct Progress {
    state: &'static str,
    publishing: bool,
    lines: Vec<String>,
    progress: Value,
    result: Value,
    error: Option<String>,
    ended: Option<(Instant, String)>,
}
struct Job {
    kind: String,
    id: String,
    started: Instant,
    at: String,
    status: Mutex<Progress>,
    cancelled: AtomicBool,
    wake: tokio::sync::Notify,
    log_file: Option<PathBuf>,
}

fn job_log(paths: &Paths, postal: bool) -> io::Result<PathBuf> {
    let dir = child(&paths.data, layout("logs="))?;
    fs::create_dir_all(&dir)?;
    let prefix = if postal { "postal-crawl" } else { "crawler" };
    let name = format!("{prefix}-{}.log", stamp_time());
    let mut logs = vec![];
    for entry in fs::read_dir(&dir)?.flatten() {
        let file = entry.file_name().to_string_lossy().into_owned();
        if file != name && file.starts_with(prefix)
            && re!(r"^(crawler|postal-crawl)-[0-9]{8}_[0-9]{6}\.log$").is_match(&file) {
            logs.push(file);
        }
    }
    logs.sort_unstable();
    for file in logs.iter().rev().skip(9) {
        let _ = child(&dir,file).and_then(fs::remove_file);
    }
    child(&dir,&name)
}

impl Job {
    fn new(kind: &str, paths: &Paths) -> Self {
        Self {
            kind: kind.into(), id: format!("{kind}-{}", uuid::Uuid::new_v4()),
            started: Instant::now(), at: now(),
            status: Mutex::new(Progress { state:"running",publishing:false,lines:vec![],progress:json!({"done":0,"total":0,"label":""}),
                result:Value::Null,error:None,ended:None }),
            cancelled: AtomicBool::new(false), wake: Default::default(),
            log_file: job_log(paths,kind=="postal").ok(),
        }
    }
    fn log(&self, s: impl AsRef<str>) {
        use std::io::Write;
        let line = s.as_ref();
        if let Some(file) = &self.log_file {
            let entry = format!("[{}] [INFO] {line}",Local::now().format("%Y-%m-%d %H:%M:%S"));
            if no_link(file).is_ok() && file.metadata().map_or(0,|m|m.len()) + (entry.len() as u64) < 5*1024*1024 {
                if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(file) {
                    let _ = writeln!(f,"{entry}");
                }
            }
        }
        self.status.lock().unwrap().lines.push(line.into());
    }
    fn progress(&self, done:usize, total:usize, label:&str) {
        self.status.lock().unwrap().progress = json!({"done":done,"total":total,"label":label});
    }
    fn running(&self) -> bool { self.status.lock().unwrap().state == "running" }
    fn cancel(&self) -> bool {
        let status = self.status.lock().unwrap();
        if status.state != "running" || status.publishing { return false; }
        self.cancelled.store(true,Ordering::Release);
        self.wake.notify_one();
        true
    }
    fn begin_publish(&self) -> Result<()> {
        let mut status = self.status.lock().unwrap();
        self.check()?;
        status.publishing = true;
        Ok(())
    }
    fn check(&self) -> Result<()> {
        ensure!(!self.cancelled.load(Ordering::Acquire),"作业已取消");
        Ok(())
    }
    fn poll(&self, cursor: usize) -> Value {
        let s = self.status.lock().unwrap();
        let lines = &s.lines[cursor.min(s.lines.len())..];
        if self.kind == "postal" {
            json!({"jobId":self.id,"state":s.state,"logs":lines,"cursor":s.lines.len(),
                "startedAt":self.at,"finishedAt":s.ended.as_ref().map(|e| &e.1),
                "summary":s.result["summary"],"outputDir":s.result["outputDir"],"logFile":s.result["logFile"],"error":s.error})
        } else {
            json!({"id":self.id,"kind":self.kind,"state":s.state,"lines":lines,"cursor":s.lines.len(),
                "progress":s.progress,"result":s.result,"error":s.error,
                "elapsedMs":s.ended.as_ref().map_or_else(Instant::now,|e| e.0).duration_since(self.started).as_millis() as u64})
        }
    }
    fn finish(&self, result: Result<Value>) {
        let mut s = self.status.lock().unwrap();
        let failed = if self.kind == "postal" { "failed" } else { "error" };
        match result {
            _ if self.cancelled.load(Ordering::Acquire) => s.state = "cancelled",
            Ok(v) => {
                if self.kind=="postal" && v["ok"] == false {
                    s.state = failed;
                    s.error = Some("部分站点采集失败，详见运行摘要".into());
                } else { s.state="done"; }
                s.result = v;
            }
            Err(e) => {
                s.state = failed;
                s.lines.push(format!("[错误] {e:#}"));
                s.error = Some(format!("{e:#}"));
            }
        }
        s.ended = Some((Instant::now(), now()));
    }
}

pub(super) struct Engine {
    jobs: Mutex<VecDeque<Shared>>,
    client: Client,
    lookup: Mutex<VecDeque<(String, Instant, Value)>>,
    tiles: Mutex<VecDeque<(String, String, axum::body::Bytes)>>,
    base_lock: tokio::sync::Mutex<()>,
}

impl Engine {
    pub(super) fn new(paths: &Paths) -> Result<Self> {
        fs::create_dir_all(child(&paths.data,layout("sessions="))?)?;
        Ok(Self { jobs: Default::default(), client: net::client().build()?,
            lookup: Default::default(), tiles: Default::default(), base_lock: Default::default() })
    }

    fn start(&self, site: Arc<Site>, kind: &str, body: Value) -> Response {
        let mut jobs = self.jobs.lock().unwrap();
        jobs.retain(|j| j.kind=="postal" || j.status.lock().unwrap().ended.as_ref()
            .is_none_or(|(t,_)| t.elapsed() < Duration::from_secs(1800)));
        if jobs.iter().any(|j| j.kind == kind && j.running()) {
            return fail(StatusCode::CONFLICT,"已有同类作业正在运行，请等待其结束或先取消");
        }
        if kind=="postal" && jobs.iter().filter(|j| j.kind=="postal").count() >= 10 {
            if let Some(i) = jobs.iter().position(|j| j.kind=="postal") { jobs.remove(i); }
        }
        let job = Arc::new(Job::new(kind,&site.paths));
        jobs.push_back(job.clone());
        let answer = if kind=="postal" { json!({"jobId":job.id}) } else { json!({"jobId":job.id,"kind":kind}) };
        tokio::spawn(async move {
            let result = match job.kind.as_str() {
                "crawl" | "cross" => {
                    // 取消时直接释放在途 HTTP 请求、退避计时器和有界并发流。
                    tokio::select! {
                        _ = job.wake.notified() => Err(anyhow!("已取消")),
                        r = async {
                            if job.kind=="crawl" { mainland::crawl(&site,&job,&body).await }
                            else { matching::cross(&site,&job,&body).await }
                        } => r,
                    }
                }
                "postal" => postal::run(&site,&job,&body).await,
                _ => {
                    let task = job.clone();
                    tokio::task::spawn_blocking(move || compare::run(&site,&task)).await
                        .unwrap_or_else(|e| Err(e.into()))
                }
            };
            job.finish(result);
        });
        ok(answer)
    }
}

pub(super) fn handles(path: &str) -> bool {
    path.starts_with("/api/crawl/") || path.starts_with("/api/orgcode/") ||
    path.starts_with("/api/osm/") || path == "/api/tools/uprins" ||
    (path.starts_with("/api/postal/") && path != "/api/postal/files")
}

pub(super) async fn handle(site: Arc<Site>, path:&str, params:&str, method:Method, body:Body) -> Response {
    let writable = matches!(path, "/api/crawl/start"|"/api/crawl/cancel"|"/api/crawl/output-cleanup"|"/api/crawl/spb-probe"|
        "/api/postal/crawl/start"|"/api/postal/apply-base"|"/api/tools/uprins"|"/api/orgcode/lookup"|
        "/api/orgcode/lookup-code"|"/api/orgcode/status"|"/api/orgcode/theme-by-postal");
    if method!=Method::GET && !(method==Method::POST && writable) {
        return (StatusCode::METHOD_NOT_ALLOWED,"Method Not Allowed").into_response();
    }
    let engine = &site.crawler;
    if path.starts_with("/api/osm/") { return net::tile(engine,path).await; }
    if path=="/api/crawl/provinces" {
        let mut res = ok(json!(&*PROVINCES));
        let root = site.paths.data.to_string_lossy().bytes().map(|b|format!("{b:02x}")).collect::<String>();
        if let Ok(value) = root.parse() { res.headers_mut().insert("x-postmark-root",value); }
        return res;
    }
    if matches!(path,"/api/crawl/status"|"/api/postal/crawl/status") {
        let id = query(params,"job");
        let cursor = query(params,"cursor").parse().unwrap_or(0);
        let jobs = engine.jobs.lock().unwrap();
        return match jobs.iter().find(|j| j.id==id && (j.kind=="postal")==path.contains("/postal/")) {
            Some(j) => ok(j.poll(cursor)),
            None => fail(StatusCode::NOT_FOUND,"作业不存在或已过期"),
        };
    }
    if !writable { return (StatusCode::NOT_FOUND,"Not Found").into_response(); }
    let error = |status, msg: &str| {
        if path.starts_with("/api/orgcode/") { reply(status,json!({"ok":false,"matched":false,"error":msg})) }
        else if path=="/api/tools/uprins" { reply(status,json!({"ok":false,"error":msg})) }
        else { fail(status,msg) }
    };
    let Ok(bytes) = axum::body::to_bytes(body,1048576).await else {
        return error(StatusCode::PAYLOAD_TOO_LARGE,"请求体过大（上限 1 MB）");
    };
    let raw = String::from_utf8_lossy(&bytes);
    let Ok(body) = serde_json::from_str::<Value>(if raw.trim().is_empty() {"{}"} else {raw.trim()}) else {
        return error(StatusCode::BAD_REQUEST,"请求体不是合法 JSON");
    };
    match path {
        "/api/crawl/start" => {
            let kind = body["kind"].as_str().filter(|k|!k.is_empty()).unwrap_or("crawl").to_owned();
            if !matches!(kind.as_str(),"crawl"|"compare"|"apply-base"|"cross") {
                return fail(StatusCode::BAD_REQUEST, format!("未知的作业类型: {kind}"));
            }
            engine.start(site.clone(), &kind, body)
        }
        "/api/crawl/cancel" => {
            let jobs = engine.jobs.lock().unwrap();
            let job = jobs.iter().find(|j| j.kind!="postal" && j.id==body["job"].as_str().unwrap_or("") && j.running());
            ok(json!({"cancelled":job.is_some_and(|j| j.cancel())}))
        }
        "/api/crawl/output-cleanup" => blocking(move || storage::cleanup(&site,body["apply"]==true)).await,
        "/api/crawl/spb-probe" => match mainland::probe(&site).await {
            Ok(v)=>ok(v),
            Err(e)=>fail(StatusCode::BAD_GATEWAY,format!("SPB 更新探查失败：{e:#}")),
        },
        "/api/postal/crawl/start" => engine.start(site.clone(),"postal",body),
        "/api/postal/apply-base" => blocking(move || postal::apply(&site,&text(&body["jobId"]))).await,
        "/api/tools/uprins" => stamp::parse(&text(&body["url"])).await,
        _ => ok(org::lookup(&site,path,&body).await),
    }
}
