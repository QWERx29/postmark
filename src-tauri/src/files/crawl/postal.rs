use super::*;
use storage::Rows;

const AGENCY:&str="https://www.post.gov.tw/post/internet/I_location/index.jsp?ID=1906";
const TW:&str="https://www.post.gov.tw/post/internet/I_location/index_all.html";
const HK:&str="https://webapp.hongkongpost.hk/api1/v1/postOffice/all-post-office";
const MO:&str="https://www.ctt.gov.mo/apis/web/post-office/list?culture=zh-CN&mode=None";

struct Source {
    key:&'static str, label:&'static str, prefix:&'static str,
    columns:&'static [&'static str], min:usize, reference:usize,
}
const SOURCES:[Source;4]=[
    Source{key:"hk",label:"香港邮政",prefix:"posthk",columns:&["地区","局名","代号","地址"],min:50,reference:0},
    Source{key:"mo",label:"澳门邮电局",prefix:"postmo",columns:&["名称","地址"],min:5,reference:0},
    Source{key:"tw",label:"台湾普通邮局",prefix:"posttw",columns:&["邮递区号","局名","电脑局名","地址"],min:100,reference:1277},
    Source{key:"agencytw",label:"台湾邮政代办所",prefix:"agencytw",columns:&["邮递区号","局名","地址","管辖邮局"],min:50,reference:377},
];

struct Fetcher<'a> {
    job:&'a Job, client:&'a Client, session:net::Session, delay:Duration, timeout:Duration,
    last:Option<Instant>, attempts:usize,
}
impl Fetcher<'_> {
    async fn request(&mut self,req:reqwest::RequestBuilder) -> Result<String>{
        if let Some(t)=self.last {sleep(self.delay.saturating_sub(t.elapsed())).await;}
        self.last=Some(Instant::now());
        self.session.fetch(self.job,req.timeout(self.timeout),self.attempts).await
    }
    async fn collect(&mut self,key:&str)->Result<(Rows,Option<usize>)> {
        let mut rows=Rows::new();
        if key=="hk" {
            let req=self.client.post(HK).json(&json!({})).header("Accept","application/json")
                .header("Origin","https://webapp.hongkongpost.hk")
                .header("Referer","https://webapp.hongkongpost.hk/sc/about_us/network/post_offices2/index.html#list");
            let v:Value=serde_json::from_str(&self.request(req).await?)?;
            for r in array(&v["region"]){
                for d in array(&r["district"]){
                    for o in array(&d["office"]){
                        rows.push(vec![first(r,&["region_name_sc","region_name_tc","region_name_en"]),
                            first(o,&["office_name_sc","office_name_tc","office_name_en"]),text(&o["office_code"]),
                            first(o,&["office_addr_sc","office_addr_tc","office_addr_en"])]);
                    }
                }
            }
            return Ok((rows,None))
        }
        if key=="mo" {
            let req=self.client.get(MO).header("X-Web-Code","FIL").header("Accept","application/json")
                .header("Referer","https://www.ctt.gov.mo/Contents/branches?tab=macaupost");
            let v:Value=serde_json::from_str(&self.request(req).await?)?;
            let items=&v["data"]["itemListElement"];
            for item in items.as_array().map(Vec::as_slice).unwrap_or_else(||std::slice::from_ref(items)) {
                rows.push(vec![first(item,&["legalName","alternateName"]),text(&item["address"])]);
            }
            return Ok((rows,None))
        }
        let agency=key=="agencytw";
        let req=self.client.get(if agency{AGENCY}else{TW}).header("Accept-Language","zh-TW,zh;q=0.9")
            .header("Accept","text/html,application/xhtml+xml").header("Referer","https://www.post.gov.tw/post/internet/I_location/");
        let first=self.request(req).await?;
        let mut seen=HashSet::new();
        let total=tw_page(&first,agency,&mut rows,&mut seen)?;
        if agency {
            let pages=total.filter(|n|*n>0).context("无法读取代办所总笔数")?.div_ceil(10).min(200);
            let mut pending:Vec<_>=(2..=pages).collect();
            for pass in 0..2 {
                for page in std::mem::take(&mut pending) {
                    let req=self.client.post(AGENCY).header("Referer",AGENCY)
                        .header("Content-Type","application/x-www-form-urlencoded")
                        .body(format!("topage={page}&PreRowDatas=10&search_text=%25&city=&city_area=&keyword=&county_cdesc=&style=&st_7=&st_6=&is_night=&st_1_5=&mid_area_sn=&Arry_S=&Arry_ST=&ID=1906"));
                    let result=self.request(req).await.and_then(|s|tw_page(&s,true,&mut rows,&mut seen));
                    match result {
                        Ok(n)=>{
                            if n.is_some() && n!=total {self.job.log("站点总笔数发生变化");}
                            self.job.log(format!("[agencytw] 第 {page}/{pages} 页，累计 {} 条",rows.len()));
                        }
                        Err(e)=>{pending.push(page);self.job.log(format!("第 {page} 页失败：{e}"));}
                    }
                }
                if pending.is_empty(){break}
                if pass==0 {self.job.log(format!("补抓 {} 页",pending.len()));}
            }
            ensure!(pending.is_empty(),"仍有 {} 页失败，保留已有文件",pending.len());
        }
        Ok((rows,total))
    }
}

fn tw_page(page:&str,agency:bool,rows:&mut Rows,seen:&mut HashSet<String>)->Result<Option<usize>> {
    let marker=re!(r#"(?is)<div\b[^>]*\bid\s*=\s*["']table["'][^>]*>"#).find(page).context("未找到网点表格（#table）")?;
    let total=re!(r"共\s*([0-9,]+)\s*[筆笔]").captures(page).and_then(|c|c[1].replace(',',"").parse().ok());
    let scope=&page[marker.end()..];
    let end=re!(r"(?i)</table>").find(scope).map_or(scope.len(),|m|m.end());
    for cells in net::rows(&scope[..end]) {
        if cells.len() < if agency {8} else {6} {continue}
        let field=|i:usize|net::clean(cells[i]);
        let zip=field(1);
        if !re!(r"^[0-9]{3,6}$").is_match(&zip){continue}
        if agency {
            let key=[4,7,8].into_iter().find_map(|i|re!(r"(?i)G_id=(\d+)").captures(cells.get(i)?).map(|c|c[1].to_owned()))
                .unwrap_or_else(||format!("{}\u{1}{}",field(0),field(2)));
            if seen.insert(key){rows.push(vec![zip,field(0),field(2),field(5)]);}
        } else {
            let name=re!(r"(?is)<a\b[^>]*>(.*?)</a>").captures(cells[3]).map(|c|net::clean(&c[1])).unwrap_or_else(||field(3));
            rows.push(vec![zip,name,field(4),field(5)]);
        }
    }
    Ok(total)
}

async fn one(fetch:&mut Fetcher<'_>,source:&Source,target:&Path,dry:bool)->Result<Value>{
    let (mut rows,total)=fetch.collect(source.key).await?;
    let raw=rows.len();
    let required:&[usize]=match source.key {"hk"=>&[0,1,2,3],"mo"=>&[0,1],"tw"=>&[0,1,3],_=>&[0,1,2]};
    rows.retain(|row|required.iter().all(|&i|!row[i].trim().is_empty()));
    let dropped=raw-rows.len();
    let mut unique=HashSet::new();
    rows.retain(|row|unique.insert(match source.key {
        "hk"=>row[2].clone(),"mo"=>row.join("\u{1}"),"tw"=>format!("{}\u{1}{}",row[1],row[3]),
        _=>format!("{}\u{1}{}",row[1],row[2]),
    }));
    let count=rows.len();
    let mut warnings=Vec::new();
    ensure!(count>=source.min && count*10>=source.reference*9,"记录数 {count} 过低，拒绝写入");
    if let Some(n)=total {
        ensure!((count as f64)>=n as f64*0.95,"页面标注 {n} 条，实际仅 {count} 条，判定为不完整");
        if count!=n{warnings.push(format!("页面标注 {n} 条，实际 {count} 条"));}
    }
    if source.reference>0 && count.abs_diff(source.reference)*20>source.reference {
        warnings.push(format!("记录数 {count} 与参考值 {} 相差超过 5%",source.reference));
    }
    if !dry {storage::save(target,source.columns,&rows,true)?;}
    Ok(json!({"status":if warnings.is_empty(){"ok"}else{"warning"},"count":count,"file":(!dry).then_some(target),
        "dropped":dropped,"duplicates":raw-dropped-count,"warnings":warnings}))
}

pub(super) async fn run(site:&Site,job:&Job,body:&Value)->Result<Value>{
    let only=if let Some(items)=body["only"].as_array(){items.iter().map(text).collect::<Vec<_>>()}
        else {text(&body["only"]).split(',').map(|s|s.trim().to_string()).collect()};
    let only:HashSet<_>=only.into_iter().filter(|s|!s.is_empty()).collect();
    let dry=body["dryRun"]==true || body["dryRun"]=="true" || body["dryRun"]==1;
    let day=date();
    let mut summary=vec![];
    let mut fetch=Fetcher {job,client:&site.crawler.client,session:Default::default(),last:None,
        delay:seconds(number(&body["delay"],0.4)),timeout:seconds(number(&body["timeout"],30.).max(1.)),
        attempts:(number(&body["attempts"],3.) as usize).max(1)};
    job.log(format!("港澳台邮政网点采集 {day}，干跑：{dry}"));
    for source in SOURCES {
        if !only.is_empty() && !only.contains(source.key){continue}
        job.log(format!("开始采集 {}",source.label));
        fetch.session=Default::default();
        let started=Instant::now();
        let name=format!("{}-{day}.csv",source.prefix);
        let target=child(&site.paths.exports,&name)?;
        let mut item=one(&mut fetch,&source,&target,dry).await.unwrap_or_else(|e|{
            job.log(format!("[错误] {e:#}"));
            json!({"status":"failed","file":null,"count":0,"error":e.to_string()})
        });
        item["key"]=json!(source.key);
        item["label"]=json!(source.label);
        item["prefix"]=json!(source.prefix);
        item["baseFile"]=json!(format!("{}+base.csv",source.prefix));
        item["fileName"]=json!(name);
        item["elapsedMs"]=json!(started.elapsed().as_millis() as u64);
        job.log(format!("{}：{}，{} 条",source.label,item["status"],item["count"]));
        summary.push(item);
    }
    Ok(json!({"ok":!summary.is_empty()&&summary.iter().all(|s|s["status"]!="failed"),
        "summary":summary,"outputDir":site.paths.exports,"logFile":job.log_file}))
}

pub(super) fn apply(site:&Site,id:&str)->Response{
    let jobs=site.crawler.jobs.lock().unwrap();
    let Some(job)=jobs.iter().find(|j| j.kind=="postal" && j.id==id) else {return fail(StatusCode::NOT_FOUND,"作业不存在或已过期")};
    if jobs.iter().any(|j|j.kind=="postal"&&j.running()){return fail(StatusCode::CONFLICT,"已有港澳台采集作业正在运行")}
    let status=job.status.lock().unwrap();
    let Some(summary)=status.result["summary"].as_array() else {return fail(StatusCode::BAD_REQUEST,"该作业没有可用的运行摘要")};
    let _guard=site.crawler.base_lock.blocking_lock();
    let base=match storage::writable(&site.paths){Ok(p)=>p,Err(e)=>return fail(StatusCode::INTERNAL_SERVER_ERROR,e)};
    let mut files=vec![];
    let mut errors=vec![];
    for item in summary {
        if item["status"]=="failed" || item["file"].is_null(){continue}
        let result:Result<_>=(||{
            let src=child(&site.paths.exports,&text(&item["fileName"]))?;
            let dst=child(&base,&text(&item["baseFile"]))?;
            let bytes=fs::read(&src)?;
            ensure!(!bytes.is_empty(),"产出文件为空");
            storage::atomic(&dst,&bytes)?;
            Ok(json!({"key":item["key"],"source":src,"baseFile":item["baseFile"],"target":dst}))
        })();
        match result {Ok(v)=>files.push(v),Err(e)=>errors.push(e.to_string())}
    }
    ok(json!({"updated":files.len(),"files":files,"errors":errors,"baseDir":base}))
}
