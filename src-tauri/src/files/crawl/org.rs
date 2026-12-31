//! 11185 网点、机构号、营业信息及主题邮局查询。
use super::*;

const BASE: &str = "https://dey.11185.cn/ZxptRestDeyWECHAT/dey/wechat";
const SEARCH: &str = "findWddNetPointByLocation";
const DETAIL: &str = "findNetPointByLocationDetail";

type Point = (f64, f64); // 经度、纬度
type Areas = HashMap<String, (String, Option<Point>)>;
static GEO: LazyLock<Mutex<HashMap<PathBuf, Arc<Areas>>>> = LazyLock::new(Default::default);

fn areas(root: &Path, code: &str) -> Arc<Areas> {
    let Ok(path) = child(root, &format!("geo/{code}_full.json")) else { return Arc::default() };
    if let Some(found) = GEO.lock().unwrap().get(&path) { return found.clone(); }
    let mut map = Areas::new();
    if let Some(data) = fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
        for feature in array(&data["features"]) {
            let p = &feature["properties"];
            let xy = if p["center"].is_array() { &p["center"] } else { &p["centroid"] };
            let lng = number(&xy[0], f64::NAN);
            let lat = number(&xy[1], f64::NAN);
            let point = (lng.is_finite() && lat.is_finite()).then_some((lng, lat));
            map.insert(text(&p["name"]), (text(&p["adcode"]), point));
        }
    }
    let map = Arc::new(map);
    GEO.lock().unwrap().insert(path, map.clone());
    map
}

fn center(root: &Path, province: &str, city: &str, district: &str) -> Option<Point> {
    let national = areas(root, "100000");
    let (code, fallback) = national.get(province)?;
    let local = areas(root, code);
    [city, district].into_iter().filter(|name| !name.is_empty())
        .find_map(|name| local.get(name)?.1).or(*fallback)
}

fn cached(site: &Site, key: &str) -> Option<Value> {
    site.crawler.lookup.lock().unwrap().iter()
        .find(|(k, t, _)| k == key && t.elapsed() < Duration::from_secs(1800))
        .map(|(_, _, value)| value.clone())
}

fn remember(site: &Site, key: String, value: Value) -> Value {
    let mut cache = site.crawler.lookup.lock().unwrap();
    cache.retain(|(k, _, _)| *k != key);
    if cache.len() >= 500 { cache.pop_front(); }
    cache.push_back((key, Instant::now(), value.clone()));
    value
}

async fn request(site: &Site, route: &str, body: Option<Value>) -> Result<Value> {
    let url = format!("{BASE}/{route}");
    let client = &site.crawler.client;
    let req = match body {
        Some(v) => client.post(url).header("content-type", "application/json;charset=UTF-8").json(&v),
        None => client.get(url),
    };
    let timeout = |e: reqwest::Error| if e.is_timeout() {
        anyhow!("网点接口请求超时")
    } else { anyhow!(e.without_url()) };
    let res = req.timeout(Duration::from_secs(12))
        .header("accept", "application/json, text/plain, */*")
        .header("accept-encoding", "identity")
        .header("user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36")
        .send().await.map_err(timeout)?;
    ensure!(res.status().as_u16() == 200, "网点接口返回 HTTP {}", res.status().as_u16());
    let bytes = res.bytes().await.map_err(timeout)?;
    serde_json::from_slice(&bytes).context("网点接口返回的不是 JSON")
}

async fn offices(site: &Site, route: &str, payload: Value) -> Result<Value, Value> {
    let data = request(site, route, Some(payload)).await.map_err(|e| {
        let message = e.to_string();
        let reason = if message.contains("HTTP 429") { "throttled" } else { "request-failed" };
        json!({"ok":false,"matched":false,"reason":reason,"message":message})
    })?;
    if text(&data["retCode"]) == "-1" {
        let mut msg = text(&data["retMessage"]);
        if msg.is_empty() { msg = "前方拥挤，请稍后重试".into(); }
        return Err(json!({"ok":false,"matched":false,"reason":"throttled","message":msg}));
    }
    Ok(data)
}

fn search_body((lng, lat): Point, distance: f64, name: &str, types: &[&str]) -> Value {
    json!({"orgClassify":"A","transPlace":"","distance":distance,"latitude":lat,"longitude":lng,
        "orgTypes":types,"onlineProductTags":[],"hotStoreTags":[],"specialEventTags":[],
        "orgName":name,"pageSize":100,"pageNo":1})
}

fn candidate(row: &Value) -> Value {
    json!({"orgCode":text(&row["orgCode"]),"orgName":text(&row["orgName"]),
        "orgAddress":text(&row["orgAddress"]),"provName":text(&row["provName"]),
        "latitude":number(&row["latitude"],f64::NAN),"longitude":number(&row["longitude"],f64::NAN)})
}

fn result(row: &Value) -> Value {
    let mut out = candidate(row);
    out["orgType"] = json!(text(&row["orgType"]));
    out["distCode"] = json!(text(&row["distCode"]));
    out["postalCode"] = json!(text(&row["orgCode"]).chars().take(6).collect::<String>());
    out
}

fn normalize(v: &Value) -> String { text(v).split_whitespace().collect() }
fn digits(v: &Value) -> String { text(v).chars().filter(char::is_ascii_digit).collect() }
fn core(name: &str) -> &str {
    ["邮政支局", "邮政所", "邮政局"].iter().find_map(|s| name.strip_suffix(*s)).unwrap_or(name)
}

fn miss(reason: &str, message: &str) -> Value {
    json!({"ok":true,"matched":false,"reason":reason,"message":message})
}

async fn by_name(site: &Site, input: &Value) -> Value {
    let [province, city, district, name] = ["province","city","district","name"].map(|k| normalize(&input[k]));
    let n = name.chars().count();
    if n < 2 { return miss("name-too-short", "网点名称至少需要 2 个字"); }
    if province.is_empty() { return miss("no-province", "请先选择省份"); }
    let radius = number(&input["radius"], 0.);
    let radius = if radius > 0. { radius.clamp(5000., 1000000.) } else { 500000. };
    let key = json!([province,city,district,name,radius]).to_string();
    // 核验工作台自行记录实际查询时间。强制重查不复用也不覆盖其它入口的会话缓存。
    let fresh = input["fresh"] == true;
    if !fresh {
        if let Some(v) = cached(site, &key) { return v; }
    }
    let finish = |value| if fresh { value } else { remember(site, key, value) };
    let root = site.paths.root.clone();
    let region = (province.clone(), city.clone(), district.clone());
    let point = tokio::task::spawn_blocking(move || center(&root, &region.0, &region.1, &region.2)).await;
    let Ok(Some(point)) = point else {
        return finish(miss("no-geo", "缺少该地区的中心点，无法定位查询范围"));
    };
    let mut tried = Vec::new();
    let mut candidates = Vec::new();
    let target = if district.is_empty() { &city } else { &district };
    for len in 2..=n.min(4) {
        let prefix: String = name.chars().take(len).collect();
        let payload = search_body(point, radius, &prefix, &["5","9"]);
        tried.push(prefix);
        let data = match offices(site, SEARCH, payload).await {
            Ok(data) => data,
            Err(mut e) => { e["tried"] = json!(tried); return e; }
        };
        if fresh && !data["data"]["orgInfo"].is_array() {
            return json!({"ok":false,"matched":false,"reason":"request-failed",
                "message":"11185 未返回有效的网点列表","tried":tried});
        }
        let rows = array(&data["data"]["orgInfo"]);
        let mut same: Vec<_> = rows.iter().filter(|r| normalize(&r["orgName"]) == name).collect();
        if same.is_empty() && core(&name).chars().count() >= 2 {
            same.extend(rows.iter().filter(|r| core(&normalize(&r["orgName"])) == core(&name)));
        }
        let matches: Vec<_> = same.iter().copied().filter(|r| {
            let prov = normalize(&r["provName"]);
            (prov.is_empty() || prov == province) && normalize(&r["orgAddress"]).contains(target.as_str())
        }).collect();
        if matches.len() == 1 {
            let mut out = result(matches[0]);
            out["ok"] = json!(true);
            out["matched"] = json!(true);
            out["tried"] = json!(tried);
            out["candidates"] = json!([]);
            return finish(out);
        }
        if matches.len() > 1 {
            let mut out = miss("ambiguous", &format!("该地区有 {} 个名称相近的网点，请从候选里选", matches.len()));
            out["tried"] = json!(tried);
            let limit = if fresh { matches.len() } else { 5 };
            out["candidates"] = Value::Array(matches.into_iter().take(limit).map(candidate).collect());
            return finish(out);
        }
        candidates = same.into_iter().take(5).map(candidate).collect();
    }
    let mut out = if candidates.is_empty() {
        miss("not-found", "没有在该地区的 11185 网点数据里找到这个名称")
    } else { miss("region-mismatch", "找到同名网点，但不在所选省 / 市 / 县") };
    out["tried"] = json!(tried);
    out["candidates"] = Value::Array(candidates);
    finish(out)
}

async fn by_code(site: &Site, input: &Value) -> Value {
    let code = digits(&input["orgCode"]);
    if code.len() != 8 { return miss("bad-code", "机构号应为 8 位数字"); }
    let mut types: Vec<_> = array(&input["orgTypes"]).iter().map(text).filter(|s| !s.is_empty()).collect();
    if types.is_empty() { types = vec!["5".into(), "9".into()]; }
    let key = json!([code, types]).to_string();
    let fresh = input["fresh"] == true;
    if !fresh {
        if let Some(v) = cached(site, &key) { return v; }
    }
    let mut candidates = Vec::new();
    for kind in types {
        let payload = json!({"distance":2000,"filters":["postmark"],"latitude":null,
            "longitude":null,"orgType":kind,"orgCode":code,"transPlace":""});
        let data = match offices(site, DETAIL, payload).await {
            Ok(data) => data,
            Err(e) => return e,
        };
        // 批量定位要看全同号的营业网点与主题邮局，不能把首个返回的点当作唯一匹配。
        if fresh {
            let Some(rows) = data["data"]["orgInfo"].as_array() else {
                // 有一类查询异常就无法判定唯一性，也不能把异常缓存成「未找到」。
                return json!({"ok":false,"matched":false,"reason":"request-failed",
                    "message":"11185 未返回有效的网点列表，请稍后重试"});
            };
            for row in rows {
                if normalize(&row["orgCode"]) != code { continue; }
                let item = candidate(row);
                if !candidates.contains(&item) { candidates.push(item); }
            }
            continue;
        }
        let row = &data["data"]["orgInfo"][0];
        if row.is_object() {
            let mut out = result(row);
            out["ok"] = json!(true);
            out["matched"] = json!(true);
            out["cityName"] = json!(text(&row["cityName"]));
            if out["orgType"] == "" { out["orgType"] = json!(kind); }
            return remember(site, key, out);
        }
    }
    let mut out = miss("not-found", "没有找到该机构号对应的网点");
    if !fresh { return remember(site, key, out); }
    if candidates.len() == 1 {
        out = candidates.remove(0);
        out["ok"] = json!(true);
        out["matched"] = json!(true);
    } else if candidates.len() > 1 {
        out = miss("ambiguous", "该机构号有多个网点候选，请核对名称和地址");
        out["candidates"] = Value::Array(candidates);
    }
    out
}

async fn themes(site: &Site, input: &Value) -> Value {
    let code = digits(&input["postalCode"]);
    if code.len() != 6 { return json!({"ok":true,"items":[],"reason":"bad-code"}); }
    let lng = number(&input["longitude"], f64::NAN);
    let lat = number(&input["latitude"], f64::NAN);
    if !lng.is_finite() || !lat.is_finite() { return json!({"ok":true,"items":[],"reason":"no-coords"}); }
    let payload = search_body((lng, lat), 20000., "", &["9"]);
    let data = match offices(site, SEARCH, payload).await {
        Ok(data) => data,
        Err(e) => return json!({"ok":false,"items":[],"reason":e["reason"],"message":e["message"]}),
    };
    let items: Vec<_> = array(&data["data"]["orgInfo"]).iter()
        .filter(|r| text(&r["orgCode"]).starts_with(&code)).map(result).collect();
    json!({"ok":true,"items":items})
}

async fn status(site: &Site, input: &Value) -> Value {
    let code = digits(&input["orgCode"]);
    if code.len() != 8 {
        return json!({"ok":true,"hasData":false,"reason":"bad-code","message":"机构号应为 8 位数字"});
    }
    let data = match request(site, &format!("queryyyztcx?netPointId={code}"), None).await {
        Ok(data) => data,
        Err(e) => return json!({"ok":false,"hasData":false,"reason":"request-failed","message":e.to_string()}),
    };
    let row = &data["content"][0];
    if !row.is_object() {
        let mut msg = text(&data["reason"]);
        if msg.is_empty() || msg == "成功" { msg = "没有该网点的营业信息".into(); }
        return json!({"ok":true,"hasData":false,"message":msg});
    }
    let mut hours = first(row, &["V_BZYYSJ_YYJTSJD","V_YYSJ"]);
    if hours == "-" { hours.clear(); }
    json!({"ok":true,"hasData":true,"managerName":text(&row["V_FZRXM"]),
        "managerPhone":text(&row["V_FZRDH"]),"contactName":text(&row["V_RYXM"]),
        "contactPhone":text(&row["V_RYDH"]),"branchProvince":text(&row["V_SFMC"]),
        "branchCity":text(&row["V_DSMC"]),"branchCounty":text(&row["V_XSMC"]),
        "businessHours":hours,"raw":row})
}

pub(super) async fn lookup(site: &Site, path: &str, body: &Value) -> Value {
    match path {
        "/api/orgcode/lookup-code" => by_code(site, body).await,
        "/api/orgcode/theme-by-postal" => themes(site, body).await,
        "/api/orgcode/status" => status(site, body).await,
        _ => by_name(site, body).await,
    }
}
