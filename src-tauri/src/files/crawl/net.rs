use super::*;
use reqwest::header::{COOKIE, SET_COOKIE, RETRY_AFTER};
use std::time::SystemTime;

pub(super) fn client() -> reqwest::ClientBuilder {
    Client::builder().no_proxy().timeout(Duration::from_secs(45))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .redirect(reqwest::redirect::Policy::limited(5))
}

pub(super) fn decode(bytes: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(bytes) { s.trim_start_matches('\u{feff}').into() }
    else { encoding_rs::GBK.decode(bytes).0.into_owned() }
}

pub(super) fn clean(html: &str) -> String {
    let plain = re!(r"(?s)<[^>]*>").replace_all(html,"");
    let decoded = re!(r"(?i)&#(x[0-9a-f]+|\d+);").replace_all(&plain, |c:&regex::Captures<'_>| {
        let n = if c[1].starts_with(['x','X']) { u32::from_str_radix(&c[1][1..],16) }
            else { c[1].parse() };
        n.ok().and_then(char::from_u32).unwrap_or('�').to_string()
    });
    decoded.replace("&nbsp;"," ").replace("&quot;","\"").replace("&apos;","'")
        .replace("&lt;","<").replace("&gt;",">").replace("&amp;","&")
        .split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(super) fn rows(html: &str) -> Vec<Vec<&str>> {
    re!(r"(?is)<tr\b[^>]*>(.*?)</tr>").captures_iter(html).map(|tr| {
        re!(r"(?is)<td\b[^>]*>(.*?)</td>").captures_iter(tr.get(1).unwrap().as_str())
            .map(|c| c.get(1).unwrap().as_str()).collect()
    }).collect()
}

#[derive(Default)]
pub(super) struct Session {
    jar: BTreeMap<String,(String,i64)>,
    file: Option<PathBuf>,
}

impl Session {
    pub(super) fn open(paths:&Paths, scope:&str) -> Result<Self> {
        let file = child(&paths.data,&format!("{}/{scope}.json",layout("sessions=")))?;
        let mut jar = BTreeMap::new();
        if let Some(rows) = fs::read(&file).ok().and_then(|s|serde_json::from_slice::<Vec<(String,String,i64)>>(&s).ok()) {
            for (k,v,t) in rows { if t > Utc::now().timestamp_millis() { jar.insert(k,(v,t)); } }
        }
        Ok(Self {jar,file:Some(file)})
    }
    pub(super) fn cookies(&self) -> String {
        let now = Utc::now().timestamp_millis();
        self.jar.iter().filter(|(_,(_,t))| *t==0 || *t>now)
            .map(|(k,(v,_))|format!("{k}={v}")).collect::<Vec<_>>().join("; ")
    }
    pub(super) fn store(&mut self, res:&reqwest::Response) {
        let now = Utc::now().timestamp_millis();
        if !res.headers().contains_key(SET_COOKIE) {return}
        for line in res.headers().get_all(SET_COOKIE).iter().filter_map(|v| v.to_str().ok()) {
            let Some((k,v)) = line.split(';').next().unwrap_or("").split_once('=') else {continue};
            let expires = re!(r"(?i);\s*max-age=(-?\d+)").captures(line)
                .and_then(|c| c[1].parse::<i64>().ok()).map(|age|now.saturating_add(age.saturating_mul(1000)))
                .or_else(|| re!(r"(?i);\s*expires=([^;]+)").captures(line)
                    .and_then(|c|httpdate::parse_http_date(&c[1]).ok())
                    .map(|t|t.duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().as_millis() as i64));
            if expires.is_some_and(|t|t<=now) { self.jar.remove(k.trim()); }
            else { self.jar.insert(k.trim().into(),(v.trim().into(),expires.unwrap_or(0))); }
        }
        if let Some(file) = &self.file {
            let rows = self.jar.iter().filter(|(_,(_,t))|*t>now).map(|(k,(v,t))|(k,v,t)).collect::<Vec<_>>();
            if let Ok(bytes) = serde_json::to_vec(&rows) { let _ = storage::atomic(file,&bytes); }
        }
    }
    pub(super) async fn fetch(&mut self, job:&Job, req:reqwest::RequestBuilder, attempts:usize) -> Result<String> {
        for attempt in 1..=attempts {
            job.check()?;
            let mut request = req.try_clone().context("请求体无法重试")?;
            let ck = self.cookies();
            if !ck.is_empty() { request = request.header(COOKIE,ck); }
            let mut wait = None;
            let mut retry = true;
            let result: Result<String> = async {
                let res = request.send().await?;
                self.store(&res);
                let code = res.status().as_u16();
                if job.kind=="postal" {
                    retry = matches!(code,408|429|500|502|503|504);
                    if let Some(v) = res.headers().get(RETRY_AFTER).and_then(|v|v.to_str().ok()) {
                        wait = v.parse::<u64>().ok().map(Duration::from_secs)
                            .or_else(|| httpdate::parse_http_date(v).ok().map(|t|t.duration_since(SystemTime::now()).unwrap_or_default()))
                            .map(|t|t.min(Duration::from_secs(60)));
                    }
                } else if res.url().host_str()!=Some("zwfw.spb.gov.cn") {
                    retry = matches!(code,429|500|502|503|504);
                }
                ensure!(res.status().is_success(),"HTTP {code}");
                let charset = res.headers().get("content-type").and_then(|v|v.to_str().ok())
                    .and_then(|v|re!(r#"(?i)charset=["']?([\w-]+)"#).captures(v))
                    .and_then(|c|encoding_rs::Encoding::for_label(c[1].as_bytes()));
                let bytes = res.bytes().await?;
                Ok(match charset { Some(enc) => enc.decode(&bytes).0.into_owned(), None => decode(&bytes) })
            }.await;
            match result {
                Ok(s) => return Ok(s),
                Err(e) if !retry || attempt == attempts => return Err(e),
                Err(e) => {
                    let delay = wait.unwrap_or_else(||if job.kind=="postal" {
                        Duration::from_millis((800u64 << (attempt-1).min(4)).min(5000))
                    } else { Duration::from_secs(1u64 << attempt.min(5)) });
                    job.log(format!("[重试 {attempt}/{attempts}] {e}，{delay:?} 后重试"));
                    sleep(delay).await;
                }
            }
        }
        bail!("请求失败")
    }
}

pub(super) async fn tile(engine:&Engine, path:&str) -> Response {
    let Some(m) = re!(r"^/api/osm/([0-9]{1,2})/([0-9]{1,7})/([0-9]{1,7})\.png$").captures(path) else {
        return (StatusCode::BAD_REQUEST,"Bad tile path").into_response()
    };
    let [z,x,y] = [1,2,3].map(|i:usize|m[i].parse::<u32>().unwrap());
    if z>19 || x>=1<<z || y>=1<<z {return (StatusCode::BAD_REQUEST,"Bad tile coords").into_response()}
    let key = format!("{z}/{x}/{y}");
    let render = |mime:String,bytes:axum::body::Bytes,hit:bool| {
        let mut res = ([(header::CONTENT_TYPE,mime),(header::CACHE_CONTROL,"public, max-age=604800".to_owned())],bytes).into_response();
        if hit { res.headers_mut().insert("x-tile-cache", header::HeaderValue::from_static("hit")); }
        res
    };
    if let Some((_,mime,bytes)) = engine.tiles.lock().unwrap().iter().find(|row| row.0==key) {
        return render(mime.clone(),bytes.clone(),true);
    }
    let bad = |s:String| (StatusCode::BAD_GATEWAY,[(header::CACHE_CONTROL,"no-store")],s).into_response();
    let Ok(res) = engine.client.get(format!("https://tile.openstreetmap.org/{key}.png"))
        .timeout(Duration::from_secs(15)).header("User-Agent","PostmarkCollector/1.1 (local desktop app)")
        .header("Accept","image/png,image/*;q=0.8").send().await else { return bad("tile fetch failed".into()) };
    if res.status()!=StatusCode::OK {return bad(format!("tile upstream {}",res.status().as_u16()))}
    let mime = res.headers().get(header::CONTENT_TYPE).and_then(|v|v.to_str().ok()).unwrap_or("image/png").to_owned();
    let Ok(bytes)=res.bytes().await else {return bad("tile fetch failed".into())};
    let mut cache=engine.tiles.lock().unwrap();
    if cache.len()>=400 {cache.pop_front();}
    cache.push_back((key,mime.clone(),bytes.clone()));
    render(mime,bytes,false)
}
