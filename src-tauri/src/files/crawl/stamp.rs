//! 机戳查询只使用单次请求内的 Cookie。所有跳转和图片都按原始站点重新校验。
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use reqwest::header::{COOKIE, SET_COOKIE, HOST, LOCATION, CONTENT_TYPE};

const IP: &str = "119.37.199.25";
const SOURCE: &str = "s.uprins.com";
type Cookies = BTreeMap<String, String>;

fn error(status: StatusCode, message: impl ToString) -> Response {
    reply(status, json!({"ok":false,"error":message.to_string()}))
}

pub(super) async fn parse(raw: &str) -> Response {
    let bad = |s: &str| error(StatusCode::BAD_REQUEST,s);
    if raw.trim().is_empty() { return bad("链接不能为空"); }
    let Ok(mut url) = Url::parse(raw.trim()) else { return bad("链接格式不正确") };
    if !matches!(url.scheme(),"http"|"https") { return bad("仅支持 HTTP 和 HTTPS 链接"); }
    if !url.username().is_empty() || url.password().is_some() { return bad("链接包含不支持的认证信息"); }
    let hz = match url.host_str() {
        Some(SOURCE) => false,
        Some("m.hzrxsm.com"|"www.hzrxsm.com"|"hzrxsm.com") => true,
        host => return bad(&format!("不支持的链接域名：{}",host.unwrap_or("(空)"))),
    };
    let code = url.query_pairs().find(|(k,_)|k=="code").map(|(_,v)|v.trim().to_owned()).unwrap_or_default();
    if hz && code.is_empty() { return bad("链接缺少 code 参数"); }
    let client = net::client().redirect(reqwest::redirect::Policy::none())
        .resolve(SOURCE, std::net::SocketAddr::from(([119,37,199,25],0)))
        .timeout(Duration::from_secs(15)).build();
    let client = match client { Ok(c)=>c, Err(e)=>return error(StatusCode::INTERNAL_SERVER_ERROR,e) };
    let result = if hz {
        hzrxsm(&client, url, &code).await
    } else {
        let _ = url.set_port(None);
        uprins(&client, url).await
    };
    match result {
        Ok(v) => ok(v),
        Err(e) if e.is::<Unrecognized>() => error(StatusCode::UNPROCESSABLE_ENTITY,e),
        Err(e) => error(StatusCode::BAD_GATEWAY,e),
    }
}

#[derive(Debug,thiserror::Error)]
#[error("解析失败：未识别到支持的页面结构")]
struct Unrecognized;

fn allowed(url:&Url, hz:bool) -> Result<()> {
    ensure!(matches!(url.scheme(),"http"|"https"),"跳转地址只支持 HTTP 和 HTTPS");
    ensure!(url.username().is_empty() && url.password().is_none(),"跳转地址包含不支持的认证信息");
    let host = url.host_str().unwrap_or("");
    let valid = if hz { host=="hzrxsm.com" || host.ends_with(".hzrxsm.com") }
        else { matches!(host,SOURCE|"card.uprins.com"|IP) };
    ensure!(valid,"跳转地址域名不受支持：{host}");
    Ok(())
}

enum Kind { Page, Image, Api }
struct Page { data:Vec<u8>, mime:String, url:Url, details:Vec<Value> }

async fn fetch(client:&Client, mut url:Url, hz:bool, kind:Kind, jar:&mut Cookies) -> Result<Page> {
    let (redirects,accept) = match kind {
        Kind::Page => (6,"text/html,application/xhtml+xml,application/xml;q=0.9,image/*;q=0.8,*/*;q=0.7"),
        Kind::Image => (5,"image/*,*/*;q=0.8"),
        Kind::Api => (0,"application/json,*/*;q=0.8"),
    };
    let mut details = vec![];
    for hop in 0..=redirects {
        allowed(&url,hz)?;
        if !hz {
            // HTTPS 保留业务域名供 TLS 校验证书，DNS 固定到 IP，HTTP Host 沿用旧版。
            let host = if url.scheme()=="https" { SOURCE } else { IP };
            url.set_host(Some(host))?;
        }
        let mut request = client.get(url.clone()).header("Accept",accept)
            .header("Accept-Language","zh-CN,zh;q=0.9").header("Cache-Control","no-cache")
            .header("Accept-Encoding","identity").header("Pragma","no-cache");
        if !hz {
            request = request.header(HOST,url.port().map_or_else(||IP.to_string(),|p|format!("{IP}:{p}")));
        }
        if !jar.is_empty() {
            request = request.header(COOKIE,jar.iter().map(|(k,v)|format!("{k}={v}")).collect::<Vec<_>>().join("; "));
        }
        let mut res = request.send().await.map_err(|e|anyhow!("网络请求失败：{}",e.without_url()))?;
        for cookie in res.headers().get_all(SET_COOKIE).iter().filter_map(|v|v.to_str().ok()) {
            if let Some((k,v)) = cookie.split(';').next().unwrap_or("").split_once('=') {
                jar.insert(k.trim().into(),v.trim().into());
            }
        }
        let status = res.status();
        let location = res.headers().get(LOCATION).and_then(|v|v.to_str().ok()).unwrap_or("").to_owned();
        let mime = res.headers().get(CONTENT_TYPE).and_then(|v|v.to_str().ok()).unwrap_or("").to_owned();
        let mut data = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|e|anyhow!("网络请求失败：{}",e.without_url()))? {
            ensure!(data.len()+chunk.len()<=5*1024*1024,"页面内容过大，已停止解析");
            data.extend_from_slice(&chunk);
        }
        if matches!(kind,Kind::Page) && details.is_empty() { details = token(url.as_str()); }
        if !matches!(kind,Kind::Api) && matches!(status.as_u16(),301|302|303|307|308) {
            ensure!(!location.is_empty(),"服务器返回跳转但缺少 Location");
            url = url.join(&location).context("服务器返回了无效的跳转地址")?;
            if matches!(kind,Kind::Page) && details.is_empty() {
                details = token(&location);
                if hop==0 && details.is_empty() { details = token(&decode(&data,&mime)); }
            }
            continue;
        }
        let message = match kind {
            Kind::Api=>"查询接口访问失败",
            Kind::Page if hop==0=>"原始入口未返回预期跳转",
            _=>"页面访问失败",
        };
        ensure!(status.is_success(),"{message}，HTTP {}",status.as_u16());
        return Ok(Page{data,mime,url,details});
    }
    bail!("跳转次数过多，已停止解析")
}

fn decode(data:&[u8], mime:&str) -> String {
    let charset = re!(r#"(?i)charset\s*=\s*["']?\s*([\w-]+)"#);
    let head = String::from_utf8_lossy(&data[..data.len().min(4096)]);
    let enc = charset.captures(mime).or_else(||charset.captures(&head))
        .and_then(|c|encoding_rs::Encoding::for_label(c[1].as_bytes()));
    enc.map_or_else(||net::decode(data),|e|e.decode(data).0.into_owned())
}

fn image_url(data:&[u8]) -> Option<String> {
    let mime = if data.starts_with(b"\xff\xd8\xff") { "jpeg" }
        else if data.starts_with(b"\x89PNG\r\n\x1a\n") { "png" }
        else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") { "gif" }
        else if data.starts_with(b"BM") { "bmp" }
        else if data.starts_with(b"RIFF") && data.get(8..12)==Some(b"WEBP") { "webp" }
        else { return None };
    Some(format!("data:image/{mime};base64,{}",STANDARD.encode(data)))
}

async fn image(client:&Client, base:&Url, src:String, hz:bool, mut jar:Cookies) -> Option<(usize,String)> {
    let bytes = if !hz && re!(r"(?i)^data:image/(jpeg|jpg|png|gif|webp|bmp);base64,").is_match(&src) {
        STANDARD.decode(src.split_once(',')?.1.split_whitespace().collect::<String>()).ok()?
    } else {
        let url = base.join(&src).ok()?;
        tokio::time::timeout(Duration::from_secs(8),fetch(client,url,hz,Kind::Image,&mut jar))
            .await.ok()?.ok()?.data
    };
    Some((bytes.len(),image_url(&bytes)?))
}

fn field(key:&str,label:&str,value:&str)->Value {
    json!({"key":key,"label":label,"value":value})
}
fn output(text:&str, fields:Vec<Value>, image:Option<String>) -> Value {
    json!({"ok":true,"text":text,"fields":(!fields.is_empty()).then_some(fields),"image":image})
}
fn cents(s:&str)->String {
    match s.parse::<u64>() {
        Ok(n) if n<100=>format!("{n}分"),
        Ok(n)=>format!("{}.{:02}元",n/100,n%100),
        _=>s.into(),
    }
}

fn hz_fields(code:&str, data:&Value, plain:bool) -> Vec<Value> {
    let rows = array(&data["data"]);
    if !code.is_ascii() || data["code"]!=0 || rows.is_empty() { return vec![]; }
    let stamp = |v:&Value| format!("{}/{}",text(&v["FileCode"]),text(&v["Alias"]));
    if plain {
        let Some(m) = re!(r"Re[0-9]{21}$").find(code).filter(|m|m.start()>=30) else { return vec![] };
        let record = rows.iter().min_by_key(|v|(v["File_Number"]!=m.as_str(),v["FileType_Number"]!="FT0001")).unwrap();
        return vec![field("headerNo","邮资机编号",&code[..8]),field("stampNo","邮资机表头",&stamp(record)),
            field("verifyCode","验证码",&code[8..18]),field("promoNo","宣传戳编号",""),
            field("serialNo","流水号",""),field("promoName","宣传图名称","无"),field("amount","面额","")];
    }
    if code.len()<79 || rows.len()<2 { return vec![]; }
    let (model,ac) = if code.len()>=95 {
        let i = usize::from(code.len()>=96);
        let models = ["RH1600","RC850","RM60","RS10M","RS20","RL950","RL750","RH1600Pro"];
        let model = models.get(code.as_bytes()[94+i].wrapping_sub(b'0') as usize).copied().unwrap_or("RL750");
        (model, format!("{}{}",&code[37+i..45+i],&code[89+i..94+i]))
    } else { ("RL750",code[37..45].to_owned()) };
    let mut fields = vec![field("headerNo","邮资机编号",&code[..8]),field("machineModel","邮资机型号",model),
        field("stampNo","邮资机表头",&stamp(&rows[1])),field("verifyCode","验证码",&format!("{:0>6}",ac.trim())),
        field("promoNo","宣传戳编号",&text(&rows[0]["FileCode"]))];
    if let Some(c) = re!(r"([0-9]{7})...(I[0-9]{21})([0-9]{5})[0-9]{14}").captures(code) {
        let promo = rows.iter().min_by_key(|v|{
            if v["File_Number"]==&c[2] { 0 } else if re!(r"^I[0-9]{21}$").is_match(&text(&v["File_Number"])) { 1 }
            else if v["FileType_Number"]=="FT0002" { 2 } else { 3 }
        }).unwrap();
        fields.extend([field("serialNo","流水号",&c[1]),field("promoName","宣传图名称",
            &first(promo,&["Alias","Name","OldFileName","FileCode"])),field("amount","面额",&cents(&c[3]))]);
    }
    fields
}

async fn hzrxsm(client:&Client, url:Url, code:&str) -> Result<Value> {
    let plain = url.path().trim_end_matches('/').to_ascii_lowercase().ends_with("/c");
    let action = if plain {"GetAntiFake"} else {"GetBackImage"};
    let mut api = Url::parse(&format!("{}://m.hzrxsm.com:8005/api/PYZ/{action}",url.scheme()))?;
    api.query_pairs_mut().append_pair("ID",code);
    let page = fetch(client,api,true,Kind::Api,&mut Cookies::new()).await?;
    let raw = decode(&page.data,&page.mime);
    let Ok(data) = serde_json::from_str::<Value>(&raw) else { return Ok(output(&raw,vec![],None)) };
    let mut src = text(&data["msg"]).replace('\\',"/");
    let mut photo = None;
    if !plain && !src.is_empty() {
        if !re!(r"(?i)^(https?:)?//").is_match(&src) {
            src = src.strip_prefix("./").unwrap_or(&src).to_owned();
            if src.starts_with("../images") { src = src[2..].into(); }
            else if src.starts_with("images/") { src.insert(0,'/'); }
            else if !src.starts_with('/') { src = format!("/images/{src}"); }
            if re!(r"(?i)^/Image/").is_match(&src) { src = format!("/images{src}"); }
        }
        photo = image(client,&url,src,true,Cookies::new()).await.map(|p|p.1);
    }
    Ok(output(&serde_json::to_string_pretty(&data)?,hz_fields(code,&data,plain),photo))
}

fn token(s:&str) -> Vec<Value> {
    let decoded = percent_decode_str(s).decode_utf8_lossy();
    let decoded = re!("(?i)%5f").replace_all(&decoded,"_");
    for c in re!(r"(?:^|[^0-9A-Za-z])[0-9]{2}_[0-9A-Za-z]+_[0-9]+_[0-9]+_([0-9]{10})_([0-9]+)_[0-9]+_([0-9]+)_[0-9]+")
        .captures_iter(&decoded) {
        let rest = &decoded[c.get(0).unwrap().end()..];
        if rest.starts_with(|ch:char|ch.is_ascii_alphanumeric() || ch=='_') { continue; }
        let d = &c[1];
        if &d[..4]<"2000" || &d[..4]>"2100" || &d[8..]>"23" { continue; }
        let Ok(date) = chrono::NaiveDate::parse_from_str(&d[..8],"%Y%m%d") else { continue };
        let Ok(n) = c[3].parse::<u64>() else { continue };
        return vec![field("printDate","打印日期",&format!("{}{}时",date.format("%Y年%-m月%-d日"),&d[8..])),
            field("printAmount","打印金额",&cents(&c[2])),field("patternCount","当前图案过戳数",&format!("{n}件"))];
    }
    vec![]
}

fn fields(s:&str)->Vec<Value> {
    let labels = ["邮资机表头号","邮资戳号码","邮资机过资总件数","验证码","宣传戳编号"];
    let scope = s.split_once("已扫描到以下内容").map_or(s,|p|p.1);
    let mut values = vec![String::new();5];
    for line in scope.lines() {
        let mut matches = re!(r"(邮资机表头号|邮资戳号码|邮资机过资总件数|验证码|宣传戳编号)\s*[：:]").captures_iter(line).peekable();
        while let Some(c) = matches.next() {
            let idx = labels.iter().position(|label|*label==&c[1]).unwrap();
            let end = matches.peek().map_or(line.len(),|m|m.get(0).unwrap().start());
            if values[idx].is_empty() {
                values[idx] = line[c.get(0).unwrap().end()..end].trim().trim_end_matches(['，',',','；',';']).trim().into();
            }
        }
    }
    if values[..4].iter().any(String::is_empty) {
        let Some(parts) = scope.lines().chain(s.lines()).find_map(|line|{
            let line = line.trim().trim_start_matches(['：',':']).replace('／',"/");
            let parts:Vec<String> = line.splitn(5,'/').map(|v|v.trim().into()).collect();
            (parts.len()>=4 && !parts[..4].iter().any(String::is_empty)).then_some(parts)
        }) else { return vec![] };
        values = parts;
        values.resize(5,String::new());
    }
    let total = values[2].trim_start_matches('0');
    let total = if total.is_empty() { "0" } else { total };
    vec![field("headerNo","邮资机编号",&values[0]),field("stampNo","邮资机表头",&values[1]),
        field("totalCount","当前总过戳数",total),field("verifyCode","验证码",&values[3]),
        field("promoNo","宣传戳编号",&values[4])]
}

fn entities(s:&str)->String {
    re!(r"(?i)&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]+);").replace_all(s,|c:&regex::Captures<'_>|{
        let key = c[1].to_ascii_lowercase();
        if let Some(n) = key.strip_prefix('#') {
            let code = match n.strip_prefix('x') { Some(hex)=>u32::from_str_radix(hex,16),None=>n.parse() };
            if let Some(ch) = code.ok().filter(|n|*n>0).and_then(char::from_u32) {return ch.to_string();}
        }
        match key.as_str() {
            "amp"=>"&","lt"=>"<","gt"=>">","quot"=>"\"","apos"=>"'","sol"=>"/","bsol"=>"\\",
            "nbsp"=>" ","copy"=>"©","reg"=>"®","trade"=>"™","hellip"=>"…","mdash"=>"—","ndash"=>"–",
            "middot"=>"·","times"=>"×","divide"=>"÷","laquo"=>"«","raquo"=>"»","ldquo"=>"“","rdquo"=>"”",
            "lsquo"=>"‘","rsquo"=>"’","bull"=>"•","deg"=>"°","euro"=>"€","pound"=>"£","yen"=>"¥",
            "sect"=>"§","para"=>"¶","plusmn"=>"±","frac12"=>"½","frac14"=>"¼","frac34"=>"¾",_=>&c[0],
        }.to_string()
    }).into_owned()
}

fn attr<'a>(attrs:&'a str, name:&str)->&'a str {
    for c in re!(r#"(?:^|\s)([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#).captures_iter(attrs) {
        if c[1].eq_ignore_ascii_case(name) {
            return (2..=4).find_map(|i|c.get(i)).unwrap().as_str();
        }
    }
    ""
}

fn elements(html:&str, tag:&str, class:&str)->Vec<String> {
    let mut results = vec![];
    let mut depth = 0;
    let mut start = 0;
    for c in re!(r"(?i)<(/?)(p|div)\b([^>]*)>").captures_iter(html) {
        if !c[2].eq_ignore_ascii_case(tag) { continue; }
        let m = c.get(0).unwrap();
        if depth==0 {
            if c[1].is_empty() && attr(&c[3],"class").split_whitespace().any(|k|k==class) {
                depth=1;
                start=m.end();
            }
        } else if c[1].is_empty() { depth+=1; }
        else {
            depth-=1;
            if depth==0 {
                let pieces = re!(r"<[^>]*>").split(&html[start..m.start()]).map(entities).collect::<Vec<_>>();
                results.push(pieces.iter().map(|v|v.trim()).filter(|v|!v.is_empty()).collect::<Vec<_>>().join(" "));
            }
        }
    }
    results
}

fn page_text(html:&str) -> Option<String> {
    if let Some(title) = elements(html,"p","title").first() {
        let links = elements(html,"div","link");
        if !links.is_empty() {
            return Some(format!("{title}\n{}",links.into_iter().filter(|s|!s.is_empty()).collect::<Vec<_>>().join("\n")));
        }
    }
    let rows:Vec<_>=["a_a","a_b","a_c"].into_iter().flat_map(|class|elements(html,"p",class)).filter(|s|!s.is_empty()).collect();
    (!rows.is_empty()).then(||rows.join("\n"))
}

fn candidates(html:&str, need_hint:bool)->Vec<String> {
    let mut seen = HashSet::new();
    let mut items = vec![];
    for c in re!(r"(?i)<img\b([^>]*)>").captures_iter(html) {
        let attrs = &c[1];
        let Some(path) = ["src","data-src","data-original"].iter().map(|k|attr(attrs,k)).find(|s|!s.is_empty()) else { continue };
        let src = entities(path).trim().to_owned();
        if src.is_empty() || re!(r"(?i)^(#|javascript:|about:|blob:)").is_match(&src) || !seen.insert(src.clone()) { continue; }
        let sizes = ["width","height"].map(|k|attr(attrs,k).parse::<f64>().unwrap_or_default());
        if sizes.iter().any(|n|*n>0. && *n<60.) { continue; }
        let hint = re!(r"(?i)/a/|stamp|postmark|machine|photo|pic|upload").is_match(&src)
            || re!(r"(?i)stamp|postmark|machine|photo|pic").is_match(attrs);
        if !hint && re!(r"(?i)logo|icon|favicon|spacer|blank|pixel|loading|avatar|banner|background|qrcode|qr_|erweima").is_match(attrs) { continue; }
        let mut score = 10*sizes.iter().filter(|n|**n>=200.).count();
        if re!(r"(?i)/a/").is_match(&src) { score+=50; }
        if re!(r"(?i)stamp|postmark|machine|photo|image|pic|upload|file").is_match(&src) { score+=20; }
        if re!(r"(?i)stamp|postmark|machine|photo|image|pic").is_match(attrs) { score+=15; }
        if score>0 || !need_hint { items.push((score,src)); }
    }
    items.sort_by_key(|p|std::cmp::Reverse(p.0));
    let hinted = items.first().is_some_and(|p|p.0>0);
    items.into_iter().take(3).filter(|p|!hinted || p.0>0).map(|p|p.1).collect()
}

async fn uprins(client:&Client, url:Url)->Result<Value> {
    let mut jar=Cookies::new();
    let mut page=fetch(client,url,false,Kind::Page,&mut jar).await?;
    if let Some(data) = image_url(&page.data) { return Ok(output("",page.details,Some(data))); }
    let html = decode(&page.data,&page.mime);
    let cleaned = re!(r"(?is)<!--.*?-->|<script\b[^>]*>.*?</script\s*>|<style\b[^>]*>.*?</style\s*>").replace_all(&html," ");
    let body = page_text(&cleaned);
    let tasks = candidates(&cleaned,body.is_some()).into_iter().map(|src|image(client,&page.url,src,false,jar.clone()));
    let photo = futures_util::future::join_all(tasks).await.into_iter().flatten().max_by_key(|v|v.0).map(|v|v.1);
    if body.is_none() && photo.is_none() { return Err(Unrecognized.into()); }
    let content = body.unwrap_or_default();
    let mut values=fields(&content);
    if page.details.is_empty() { page.details=token(&html); }
    if page.details.is_empty() { page.details=token(&content); }
    values.extend(page.details);
    Ok(output(&content,values,photo))
}
