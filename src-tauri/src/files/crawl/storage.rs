use super::*;
use std::io::Write;

pub(super) const POST: &[&str] = &["省","市","区/市/县","网点名称","邮编","地址"];
pub(super) const SPB: &[&str] = &["所属省","所属市","所属县","场所名称","开办业务","详情链接"];
pub(super) const OLD: &[&str] = &["来源","省","市","区/市/县","网点名称","邮编","地址","开办业务","详情链接","归档原因","归档时间"];
pub(super) type Rows = Vec<Vec<String>>;

pub(super) fn atomic(path:&Path, data:&[u8]) -> Result<()> {
    let (tmp, mut file) = upload::Temp::create(path.parent().context("缺少输出目录")?)?;
    file.write_all(data)?;
    file.sync_all()?;
    drop(file);
    tmp.publish(path,true)?;
    Ok(())
}

pub(super) fn save(path:&Path, header:&[&str], rows:&Rows, utf8:bool) -> Result<()> {
    let mut data = if utf8 { String::from("\u{feff}") } else { String::new() };
    data.push_str(&header.join(","));
    data.push_str("\r\n");
    for row in rows {
        ensure!(row.len()==header.len(),"CSV 列数不正确");
        for (i,field) in row.iter().enumerate() {
            if i>0 {data.push(',');}
            if field.contains([',','\r','\n','"']) {
                data.push('"');
                data.push_str(&field.replace('"',"\"\""));
                data.push('"');
            } else {data.push_str(field)}
        }
        data.push_str("\r\n");
    }
    if utf8 { atomic(path,data.as_bytes()) }
    else {
        let (bytes,_,lossy) = encoding_rs::GBK.encode(&data);
        if !lossy { return atomic(path,&bytes); }
        // iconv-lite 对 GBK 无法表示的字符写问号，encoding_rs 默认写 HTML 实体。
        let compatible = data.chars().map(|c| if c.is_ascii() || !encoding_rs::GBK.encode(c.encode_utf8(&mut [0;4])).2 {c} else {'?'}).collect::<String>();
        atomic(path,&encoding_rs::GBK.encode(&compatible).0)
    }
}

pub(super) fn read(path:&Path) -> Result<Rows> {
    no_link(path)?;
    let text = net::decode(&fs::read(path)?);
    let mut rows=vec![];
    let mut current=vec![];
    let mut field=String::new();
    let mut quoted=false;
    let mut chars=text.chars().peekable();
    while let Some(c)=chars.next() {
        match c {
            '"' if quoted && chars.peek()==Some(&'"') => {field.push('"');chars.next();}
            '"' => quoted=!quoted,
            ',' if !quoted => current.push(std::mem::take(&mut field)),
            '\r'|'\n' if !quoted => {
                if !current.is_empty() || !field.is_empty() {
                    current.push(std::mem::take(&mut field));
                    rows.push(std::mem::take(&mut current));
                }
            }
            _ => field.push(c),
        }
    }
    ensure!(!quoted,"CSV 引号未闭合：{}",path.display());
    if !field.is_empty() || !current.is_empty() {current.push(field); rows.push(current);}
    Ok(rows)
}

// 只在用户明确执行更新时创建工作副本。暂存目录完整写好后才发布。
pub(super) fn writable(paths:&Paths) -> Result<PathBuf> {
    let dest=child(&paths.exports,"reference")?;
    if dest.is_dir() {return Ok(dest)}
    let stage=child(&paths.tmp,&format!("base-copy-{}",uuid::Uuid::new_v4()))?;
    fs::create_dir(&stage)?;
    copy_tree(&paths.root.join("base"),&stage)?;
    fs::rename(stage,&dest)?;
    Ok(dest)
}
fn copy_tree(src:&Path,dst:&Path) -> Result<()> {
    no_link(src)?;
    for entry in fs::read_dir(src)? {
        let entry=entry?;
        let path=entry.path();
        no_link(&path)?;
        let target=dst.join(entry.file_name());
        if path.is_dir() {fs::create_dir(&target)?; copy_tree(&path,&target)?;}
        else {
            fs::copy(&path,&target)?;
            ensure!(fs::read(&path)?==fs::read(&target)?,"参考库副本校验失败");
        }
    }
    Ok(())
}

pub(super) fn cleanup(site:&Site,apply:bool) -> Response {
    let jobs=site.crawler.jobs.lock().unwrap();
    if jobs.iter().any(|j|j.running()) {return fail(StatusCode::CONFLICT,"有采集或对比作业正在运行，请等待结束后再清理过期文件")}
    let today=date();
    let mut groups:BTreeMap<(&str,String),Vec<(String,String,u64)>>=BTreeMap::new();
    let dir=&site.paths.exports;
    let Ok(entries)=fs::read_dir(dir) else {return fail(StatusCode::INTERNAL_SERVER_ERROR,"无法读取产出目录")};
    for entry in entries.flatten() {
        let name=entry.file_name().to_string_lossy().into_owned();
        let Ok(path)=child(dir,&name) else {continue};
        let Ok(meta)=path.metadata() else {continue};
        if !meta.is_file(){continue}
        let (cat,group,key) = if let Some(c)=re!(r"^(compare_report|cross_compare|intelligent_report)_(\d{8}_\d{6})\.txt$").captures(&name) {
            ("report",c[1].to_owned(),c[2].to_owned())
        } else if let Some(c)=re!(r"^postal-crawl-([0-9]{8}_[0-9]{6})\.log$").captures(&name) {
            ("log","postal-crawl".into(),c[1].to_owned())
        } else if let Some(c)=re!(r"(?i)^([a-z]+)-([0-9]{8})\.csv$").captures(&name) {
            let prefix=c[1].to_ascii_lowercase();
            if !matches!(prefix.as_str(),"posthk"|"postmo"|"posttw"|"agencytw") &&
                !PROVINCES.iter().any(|p|prefix==format!("post{}",p.abbr)||prefix==format!("spb{}",p.abbr)) {continue}
            ("data",prefix,c[2].to_owned())
        } else {continue};
        if !key.is_ascii() || chrono::NaiveDate::parse_from_str(&key[..8],"%Y%m%d").is_err(){continue}
        groups.entry((cat,group)).or_default().push((key,name,meta.len()));
    }
    let (mut kept_today,mut kept_latest,mut bytes)=(0,0,0u64);
    let (mut files,mut removed,mut failed)=(vec![],vec![],vec![]);
    let mut categories=json!({});
    for ((category,group),mut list) in groups {
        list.sort();
        let newest=list.last().unwrap().0.clone();
        for (key,name,size) in list {
            if key.starts_with(&today) {kept_today+=1;continue}
            if key==newest {kept_latest+=1;continue}
            if apply {
                if let Err(e)=child(dir,&name).and_then(fs::remove_file) {
                    failed.push(json!({"name":name,"error":e.to_string()}));continue
                }
                removed.push(name);
            } else {files.push(json!({"name":name,"category":category,"size":size,"group":group,"date":&key[..8]}));}
            bytes+=size;
            let cat=&mut categories[category];
            cat["label"]=json!(match category {"data"=>"抓取数据","log"=>"抓取日志",_=>"报告"});
            cat["count"]=json!(cat["count"].as_u64().unwrap_or(0)+1);
            cat["bytes"]=json!(cat["bytes"].as_u64().unwrap_or(0)+size);
        }
    }
    if apply {ok(json!({"ok":true,"applied":true,"today":today,"total":removed.len(),"bytes":bytes,"categories":categories,"removed":removed,"failed":failed}))}
    else {ok(json!({"ok":true,"applied":false,"today":today,"total":files.len(),"bytes":bytes,"categories":categories,"files":files,"keptToday":kept_today,"keptLatest":kept_latest}))}
}
