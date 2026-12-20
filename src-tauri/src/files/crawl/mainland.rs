use super::*;
use storage::Rows;
static CITIES: LazyLock<Value> = LazyLock::new(||serde_json::from_str(include_str!("cities.json")).expect("区县表"));
const SPB:&str="https://zwfw.spb.gov.cn/";

fn post_page(data:&Value, name:&str) -> Rows {
    let mut rows=Vec::new();
    for item in array(&data["list"]) {
        let zip=text(&item["zipcode"]);
        if zip.len()!=6 || !zip.bytes().all(|b|b.is_ascii_digit()) {continue}
        let office=text(&item["sitename"])+&text(&item["sitenameSuffix"]);
        if office.is_empty(){continue}
        let district=text(&item["county"]);
        let mut province=first(item,&["province","provinceName","PROVINCE"]);
        if province.is_empty(){province=name.into();}
        let mut city=first(item,&["city","cityName","CITY"]);
        if city.is_empty() {
            let short=district.strip_suffix(['市','县','区']).unwrap_or(&district);
            city=first(&CITIES[&province],&[&district,short]);
        }
        if city.is_empty(){
            if district.ends_with('市'){city=district.clone();}
            else if matches!(name,"北京"|"上海"|"天津"|"重庆"){city=format!("{name}市");}
        }
        rows.push(vec![province,city,district,office,zip,text(&item["address"])]);
    }
    rows
}

async fn post(site:&Site, job:&Job, p:&Province) -> Result<Rows> {
    let mut session=net::Session::open(&site.paths,&format!("post-{}",p.abbr))?;
    let client=&site.crawler.client;
    let init=client.get("https://iframe.chinapost.com.cn/jsp/type/institutionalsite/SiteSearchJTApi.jsp")
        .query(&[("community","ChinaPostJT"),("prov",p.name.as_str())]).timeout(seconds(30.));
    if let Err(e)=session.fetch(job,init,5).await {job.log(format!("获取 cookies 失败：{e}"));}
    let mut rows=Vec::new();
    let mut total=None;
    for page in 1u64.. {
        let req=client.post("https://iframe.chinapost.com.cn/api/institutionalsite/findlist.do")
            .header("Accept-Language","zh-CN,zh;q=0.9").timeout(seconds(30.))
            .form(&[("act","list"),("page",&page.to_string()),("size","100"),("community","ChinaPostJT"),("province",&p.name)]);
        let fetched:Result<Value>=async {Ok(serde_json::from_str(&session.fetch(job,req,5).await?)?)}.await;
        let data=match fetched { Ok(v)=>v,Err(e)=>{job.log(format!("第{page}页请求失败：{e}"));break} };
        if data["success"]!=true && data["success"]!=1 && data["success"]!="true" {break}
        let mut list=post_page(&data,&p.name);
        if list.is_empty(){break}
        rows.append(&mut list);
        let count=*total.get_or_insert_with(||number(&data["total"],0.) as u64);
        if page*100>=count {break}
    }
    Ok(rows)
}

fn spb_page(html:&str) -> Rows {
    let mut rows=Vec::new();
    for cells in net::rows(html).into_iter().skip(1) {
        let mut row=vec![];
        let mut detail=String::new();
        for cell in cells.iter().take(5) {
            let Some(a)=re!(r"(?is)<a\b([^>]*)>(.*?)</a>").captures(cell) else {break};
            if row.is_empty() {
                let href=re!(r#"(?i)href\s*=\s*['"]?([^'"\s>]*)"#).captures(&a[1]).map(|c|c[1].to_string()).unwrap_or_default();
                detail=Url::parse(SPB).and_then(|u|u.join(&href)).map(|u|u.to_string()).unwrap_or(href);
            }
            row.push(net::clean(&a[2]));
        }
        if row.len()==5 {row.push(detail); rows.push(row);}
    }
    rows
}

async fn spb(site:&Site, job:&Job, p:&Province) -> Result<Rows> {
    let mut session=net::Session::open(&site.paths,&format!("spb-{}",p.abbr))?;
    let mut rows=vec![];
    let mut empty=0;
    for page in 1.. {
        let req=site.crawler.client.get(format!("{SPB}sj/{}/pfyycsml?currentPage={page}",p.code))
            .header("Referer",SPB).header("Accept-Language","zh-CN,zh;q=0.9")
            .header("Accept","text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
        let mut list=match session.fetch(job,req,3).await {
            Ok(html)=>spb_page(&html),
            Err(e)=>{job.log(format!("[{}] 第{page}页请求失败：{e}",p.name));vec![]}
        };
        if list.is_empty() {empty+=1; if empty>=3 {break}}
        else {empty=0;rows.append(&mut list);}
        sleep(Duration::from_millis(300)).await;
    }
    Ok(rows)
}

async fn fetch(site:&Site,job:&Job,p:&Province,day:&str,kind:&str) -> (usize,Option<PathBuf>) {
    job.log(format!("[{}] 开始采集 {kind}",p.name));
    let result:Result<_>=async {
        let rows=if kind=="post"{post(site,job,p).await?}else{spb(site,job,p).await?};
        job.check()?;
        if rows.is_empty(){return Ok((0,None))}
        // 采集可与比对并行。等待比对完成后再替换 CSV，避免报告和应用取到两份数据。
        let _guard = site.crawler.base_lock.lock().await;
        job.check()?;
        let path=child(&site.paths.exports,&format!("{kind}{}-{day}.csv",p.abbr))?;
        storage::save(&path,if kind=="post"{storage::POST}else{storage::SPB},&rows,false)?;
        Ok((rows.len(),Some(path)))
    }.await;
    match result {
        Ok(pair)=>{job.log(format!("[{}] {kind} 共 {} 条",p.name,pair.0));pair}
        Err(e)=>{job.log(format!("[{}] {kind} 失败：{e}",p.name));(0,None)}
    }
}

pub(super) async fn crawl(site:&Site,job:&Job,body:&Value) -> Result<Value> {
    let mut wanted=Vec::new();
    for item in array(&body["provinces"]){
        let name=text(item);
        if let Some(p)=PROVINCES.iter().find(|p|p.name==name) {
            if !wanted.iter().any(|v:&&Province|v.name==name){wanted.push(p);continue}
        }
        job.log(format!("[跳过] 重复或未知省份：{name}"));
    }
    if array(&body["provinces"]).is_empty(){wanted.extend(PROVINCES.iter());}
    let n=wanted.len();
    let day=date();
    let mut results:Vec<_>=wanted.iter().map(|p|json!({"province":p.name,"abbr":p.abbr,
        "postCount":0,"spbCount":0,"postFile":null,"spbFile":null})).collect();
    let (mut total_post,mut total_spb)=(0,0);
    let interval=seconds(number(&body["interDelay"],2.));
    let do_post=body["doPost"]!=false;
    let do_spb=body["doSpb"]!=false;
    job.progress(0,n,"");
    if do_post {
        for (i,p) in wanted.iter().enumerate() {
            if i>0 {sleep(interval).await;}
            job.progress(if do_spb{0}else{i},n,&p.name);
            let (count,file)=fetch(site,job,p,&day,"post").await;
            results[i]["postCount"]=json!(count);
            results[i]["postFile"]=json!(file);
            total_post+=count;
        }
    }
    let concurrency=if do_spb {(number(&body["spbConcurrency"],2.) as usize).clamp(1,4).min(n)} else {0};
    if concurrency>0 {
        if do_post {sleep(seconds(number(&body["delay"],1.))).await;}
        let date_ref=&day;
        let provinces=&wanted;
        let mut requests=stream::iter(0..n).map(|i|async move {
            let result=fetch(site,job,provinces[i],date_ref,"spb").await;
            if i+1<n {sleep(interval).await;}
            (i,result)
        }).buffer_unordered(concurrency);
        let mut done=0;
        while let Some((i,(count,file)))=requests.next().await {
            results[i]["spbCount"]=json!(count);
            results[i]["spbFile"]=json!(file);
            total_spb+=count;
            done+=1;
            job.progress(done,n,&wanted[i].name);
        }
    }
    let files:Vec<_>=results.iter().flat_map(|r|[&r["postFile"],&r["spbFile"]]).filter(|v|!v.is_null()).collect();
    let success=results.iter().filter(|r|r["postCount"]!=0 || r["spbCount"]!=0).count();
    job.progress(n,n,"完成");
    job.log(format!("爬取完成：{success}/{n} 个省份有数据"));
    Ok(json!({"date":day,"outputDir":site.paths.exports,"results":results,"totalPost":total_post,
        "totalSpb":total_spb,"okCount":success,"provinceCount":n,"spbConcurrency":concurrency,"files":files}))
}
