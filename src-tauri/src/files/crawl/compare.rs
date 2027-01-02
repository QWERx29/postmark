//! 同源比对与历史归档。预览和确认共用计算过程，只有确认才更新工作库。
use super::*;
use storage::Rows;
use std::collections::BTreeSet;

fn norm(name: &str) -> String {
    let stripped = re!(r"[（(][^）)]*[）)]").replace_all(name, "");
    let mut result = stripped.trim();
    for suffix in ["邮政营业厅","邮政服务中心","邮政便民服务点","邮政代办所","代办所",
        "邮电支局","邮电所","营业所","邮政支局","邮政所","邮政营业","邮政","支局"] {
        if let Some(core) = result.strip_suffix(suffix).filter(|s| !s.is_empty()) {
            result = core.trim();
            break;
        }
    }
    result.trim_end_matches(['，',',',' ']).into()
}

fn chinese(name: &str) -> String {
    norm(name).chars().filter(|c| ('一'..='鿿').contains(c)).collect()
}

fn status(name: &str) -> (String, String) {
    // 「（停业）」暂时等价于「（暂停）」，统一按「暂停营业」标记。
    let markers = re!(r"[（(](暂停|停业|假期暂停|假期营业|装修中|临时停业|撤销)[）)]");
    let mut tags = vec![];
    for (key, label) in [("暂停","暂停营业"),("停业","暂停营业"),("假期暂停","假期暂停"),("假期营业","假期营业"),
        ("装修中","装修中"),("临时停业","临时停业"),("撤销","已撤销")] {
        if markers.captures_iter(name).any(|c| &c[1] == key) { tags.push(label); }
    }
    if tags.is_empty() { tags.push("正常"); }
    (markers.replace_all(name,"").trim().into(), tags.join(", "))
}

fn clean(name: &str) -> String {
    let s = status(name).0;
    if s.is_empty() { name.into() } else { s }
}

fn record(row: &[String], post: bool) -> Value {
    let mut v = json!({"province":row[0],"city":row[1],"district":row[2],"name":row[3]});
    if post {
        v["postcode"] = json!(row[4]);
        v["address"] = json!(row[5]);
    } else {
        v["services"] = json!(row[4]);
        v["detail_link"] = json!(row[5]);
    }
    v
}

fn change(i: usize, j: usize, a: &[String], b: &[String], level: &str, post: bool) -> Option<Value> {
    if a == b { return None; }
    let (x, sx) = status(&a[3]);
    let (y, sy) = status(&b[3]);
    let mut details = json!({});
    let mut cats = vec![];
    let mut add = |label: &'static str, key: &str, new: &str, old: &str| {
        cats.push(label);
        details[format!("{key}_old")] = json!(old);
        details[format!("{key}_new")] = json!(new);
    };
    if x != y { add("名称变化","name",&a[3],&b[3]); }
    if post {
        if a[4] != b[4] { add("邮编变化","postcode",&a[4],&b[4]); }
        if a[5] != b[5] { add("地址变化","address",&a[5],&b[5]); }
    }
    if a[1] != b[1] { add("区划变化(市)","city",&a[1],&b[1]); }
    if a[2] != b[2] { add("区划变化(区县)","district",&a[2],&b[2]); }
    if sx != sy { add("营业状态变化","status",&sx,&sy); }
    if !post {
        if a[4] != b[4] { add("开办业务变化","services",&a[4],&b[4]); }
        if a[5] != b[5] { add("详情链接变化","link",&a[5],&b[5]); }
    }
    if cats.is_empty() { return None; }
    if cats.len() >= 3 { cats.push("⚠综合变化(疑似不同网点被错误匹配)"); }
    Some(json!({"idx1":i,"idx2":j,"rec1":record(a,post),"rec2":record(b,post),
        "matchLevel":level,"categories":cats,"details":details}))
}

fn blocks(changes: &[Value], left: &[Value], right: &[Value]) -> Vec<Value> {
    let index = |v: &Value| v.as_u64().unwrap_or_default();
    let mut lines = BTreeSet::new();
    for row in left.iter().chain(right) { lines.insert(index(&row[0])); }
    for c in changes { lines.extend([index(&c["idx1"]),index(&c["idx2"])]); }
    let mut spans: Vec<(u64,u64)> = vec![];
    for i in lines {
        match spans.last_mut() {
            Some((_,end)) if i <= *end+2 => *end = i,
            _ => spans.push((i,i)),
        }
    }
    let mut result = vec![];
    for (start,end) in spans {
        let inside = |v: &Value| (start..=end).contains(&index(v));
        let changed: Vec<_> = changes.iter().filter(|c| inside(&c["idx1"]) || inside(&c["idx2"])).collect();
        let a: Vec<_> = left.iter().filter(|r| inside(&r[0])).collect();
        let b: Vec<_> = right.iter().filter(|r| inside(&r[0])).collect();
        if changed.len()+a.len()+b.len() < 2 { continue; }
        let mut districts = vec![];
        for row in changed.iter().flat_map(|c| [&c["rec1"],&c["rec2"]])
            .chain(a.iter().chain(&b).map(|r| &r[1])) {
            let d = text(&row["district"]);
            if !d.is_empty() && !districts.contains(&d) { districts.push(d); }
        }
        let mut fuzzy = vec![];
        let mut used = HashSet::new();
        for new in &a {
            let name = chinese(&text(&new[1]["name"]));
            let mut best = String::new();
            let mut pos = 0;
            for (i,old) in b.iter().enumerate() {
                if used.contains(&i) { continue; }
                let common = matching::substring(&name,&chinese(&text(&old[1]["name"])));
                if common.len() > best.len() { pos = i; best = common; }
            }
            if !best.is_empty() {
                used.insert(pos);
                fuzzy.push(json!([new[1],b[pos][1],best]));
            }
        }
        let mut parts = vec![];
        if !changed.is_empty() { parts.push(format!("{}个网点信息发生变化",changed.len())); }
        if !fuzzy.is_empty() { parts.push(format!("{}对疑似同一网点更名",fuzzy.len())); }
        if a.len()>fuzzy.len() { parts.push(format!("疑似{}个网点新增",a.len()-fuzzy.len())); }
        if b.len()>fuzzy.len() { parts.push(format!("疑似{}个网点撤下",b.len()-fuzzy.len())); }
        result.push(json!({"startLine":start,"endLine":end,"district":districts.join(", "),
            "changesInBlock":changed,"onlyIn1":a,"onlyIn2":b,"fuzzyMatchesInBlock":fuzzy,
            "judgment":parts.join("；")}));
    }
    result
}

struct Analysis {
    changes: Vec<Value>,
    left: Vec<usize>,
    right: Vec<usize>,
}

fn analyze(job: &Job, new: &Rows, old: &Rows, post: bool) -> Result<Analysis> {
    let mut exact = HashMap::<_,VecDeque<usize>>::new();
    let mut remaining = BTreeSet::new();
    for (j,b) in old.iter().enumerate() {
        exact.entry((&b[2],norm(&b[3]))).or_default().push_back(j);
        remaining.insert(j);
    }
    let mut changes = vec![];
    let mut left = vec![];
    for (i,a) in new.iter().enumerate() {
        if let Some(j) = exact.get_mut(&(&a[2],norm(&a[3]))).and_then(VecDeque::pop_front) {
            remaining.remove(&j);
            changes.extend(change(i,j,a,&old[j],"exact",post));
        } else { left.push(i); }
    }
    let names: HashMap<_,_> = remaining.iter().map(|&j| (j,chinese(&old[j][3]))).collect();
    for level in ["suspected","postcode"] {
        if !post && level == "postcode" { break; }
        for i in std::mem::take(&mut left) {
            job.check()?;
            let a = &new[i];
            let name = chinese(&a[3]);
            let mut best = None;
            let mut score = 0;
            for &j in &remaining {
                let b = &old[j];
                let same = a[2].is_empty() || b[2].is_empty() || a[2] == b[2];
                if level == "postcode" {
                    if same && a[4].len()==6 && a[4]==b[4] { best=Some(j); break; }
                } else if same || matching::special(&a[2]) || matching::special(&b[2]) {
                    let n = matching::substring(&name,&names[&j]).len();
                    if n > score { best=Some(j); score=n; }
                }
            }
            if let Some(j) = best {
                remaining.remove(&j);
                changes.extend(change(i,j,a,&old[j],level,post));
            } else { left.push(i); }
        }
    }
    Ok(Analysis { changes, left, right:remaining.into_iter().collect() })
}

fn key(src: &str, row: &[String], loose: bool) -> String {
    let mut name = clean(&row[3]);
    if loose {
        name = re!(r"[（(]\s*已?撤销\s*[）)]").replace_all(&name,"").trim().into();
    }
    [src,&row[0],&row[1],&row[2],&name].join("\x01")
}

// 供前端与个人收藏交叉匹配。保留两侧原始列，不受智能报告展示条数限制。
fn collect_impacts(prefix: &str, src: &str, new: &Rows, old: &Rows, analysis: &Analysis,
                   known: &HashSet<String>, impacts: &mut Vec<Value>) {
    if analysis.changes.is_empty() && analysis.left.is_empty() && analysis.right.is_empty() { return; }
    // 与 analyze 的精确配对键一致，未变动的同名行也可能造成歧义。
    let duplicates = |rows: &Rows| {
        let mut seen = HashSet::new();
        let mut repeated = HashSet::new();
        for r in rows {
            let k = (r[2].clone(), norm(&r[3]));
            if !seen.insert(k.clone()) { repeated.insert(k); }
        }
        repeated
    };
    let prior = duplicates(old);
    let current = duplicates(new);
    let mut push = |before: Option<&Vec<String>>, after: Option<&Vec<String>>, change: &Value| {
        let ambiguous = before.is_some_and(|r| prior.contains(&(r[2].clone(),norm(&r[3]))))
            || after.is_some_and(|r| current.contains(&(r[2].clone(),norm(&r[3]))));
        impacts.push(json!({"prefix":prefix,"source":src,"before":before,"after":after,
            "ambiguous":ambiguous,"level":change["matchLevel"],"categories":change["categories"]}));
    };
    for c in &analysis.changes {
        push(Some(&old[c["idx2"].as_u64().unwrap() as usize]),
             Some(&new[c["idx1"].as_u64().unwrap() as usize]),c);
    }
    for &i in &analysis.left {
        let r = &new[i];
        if r[3].contains("撤销") && known.contains(&key(src,r,true)) { continue; }
        push(None,Some(r),&Value::Null);
    }
    for &j in &analysis.right { push(Some(&old[j]),None,&Value::Null); }
}

fn details(prefix: &str, src: &str, new: &Rows, old: &Rows, analysis: &Analysis,
           known: &HashSet<String>, report: &mut String) -> Value {
    let post = src == "post";
    let mut left = vec![];
    let mut right = vec![];
    let mut counts = BTreeMap::new();
    let mut comprehensive = 0;
    let mut holiday_pause = 0usize;
    let mut holiday_resume = 0usize;
    let mut holiday_open = 0usize;
    let mut holiday_open_removed = 0usize;
    let mut preview = Vec::new();
    report.push_str(&format!("\n=== {prefix} 新表 {} 条，旧表 {} 条 ===\n",new.len(),old.len()));
    for c in &analysis.changes {
        let cats: Vec<_> = array(&c["categories"]).iter().map(text).collect();
        // 假期标注互换只计入新状态。仅假期变化的记录不占预览名额。
        let status = &c["details"];
        let holiday = match (status["status_old"].as_str(), status["status_new"].as_str()) {
            (Some("正常" | "假期营业"), Some("假期暂停")) => { holiday_pause += 1; true }
            (Some("假期暂停"), Some("正常")) => { holiday_resume += 1; true }
            (Some("正常" | "假期暂停"), Some("假期营业")) => { holiday_open += 1; true }
            (Some("假期营业"), Some("正常")) => { holiday_open_removed += 1; true }
            _ => false,
        };
        if preview.len() < 200 && (!holiday || cats.len() > 1) {
            preview.push(c);
        }
        for cat in &cats {
            if cat.starts_with('⚠') { comprehensive+=1; }
            else { *counts.entry(cat.clone()).or_insert(0usize)+=1; }
        }
        report.push_str(&format!("{}  {} → {}  {}\n",cats.join("、"),c["rec2"],c["rec1"],text(&c["matchLevel"])));
    }
    for &i in &analysis.left {
        let a = &new[i];
        if a[3].contains("撤销") && known.contains(&key(src,a,true)) {
            report.push_str(&format!("已归档撤销  {}\n",a.join("  ")));
            continue;
        }
        left.push(json!([i,record(a,post)]));
        report.push_str(&format!("疑似新增  {}\n",a.join("  ")));
    }
    for &j in &analysis.right {
        right.push(json!([j,record(&old[j],post)]));
        report.push_str(&format!("疑似撤下  {}\n",old[j].join("  ")));
    }
    let groups = blocks(&analysis.changes,&left,&right);
    for g in &groups {
        report.push_str(&format!("连续变化 {}–{}  {}  {}\n",g["startLine"],g["endLine"],
            text(&g["district"]),text(&g["judgment"])));
    }
    let cap = |a: &Vec<Value>| json!(&a[..a.len().min(200)]);
    json!({"prefix":prefix,"sourceType":src,"newCount":new.len(),"oldCount":old.len(),
        "ignoredNew":analysis.left.len()-left.len(),"summary":{"byCategory":counts,"new":left.len(),
        "removed":right.len(),"blocks":groups.len(),"comprehensive":comprehensive,
        "holidayPause":holiday_pause,"holidayResume":holiday_resume,
        "holidayOpen":holiday_open,"holidayOpenRemoved":holiday_open_removed},
        "changes":preview,"unmatched1":cap(&left),"unmatched2":cap(&right),"blocks":cap(&groups)})
}

fn history(path: &Path) -> Result<Rows> {
    if !path.try_exists()? { return Ok(vec![]); }
    let rows = storage::read(path)?;
    let Some(header) = rows.first() else { return Ok(vec![]); };
    let has = header.first().is_some_and(|s| s.trim()=="来源");
    let cols: Vec<_> = storage::OLD.iter().enumerate().map(|(i,k)|
        header.iter().position(|s| s.trim()==*k).unwrap_or(i)).collect();
    let mut result = vec![];
    for r in rows.iter().skip(has as usize) {
        let mut row: Vec<_> = cols.iter().map(|&i| r.get(i).map(|s| s.trim().to_owned()).unwrap_or_default()).collect();
        if !has || row[0]!="spb" { row[0]="post".into(); }
        row[4]=clean(&row[4]);
        if !row[1].is_empty() && !row[4].is_empty() { result.push(row); }
    }
    Ok(result)
}

fn scan(dir: &Path) -> Result<BTreeMap<String,String>> {
    no_link(dir)?;
    let mut files = BTreeMap::new();
    if !dir.try_exists()? { return Ok(files); }
    for item in fs::read_dir(dir)? {
        let entry = item?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.to_ascii_lowercase().ends_with(".csv") || !entry.file_type()?.is_file() { continue; }
        let Some(m) = re!(r"^(post|spb)[a-z]+").find(&name) else { continue };
        let prefix = m.as_str();
        if matches!(prefix,"posthk"|"postmo"|"posttw") { continue; }
        let file = files.entry(prefix.to_string()).or_insert_with(String::new);
        if *file < name { *file = name; }
    }
    Ok(files)
}

fn rows(dir: &Path, file: Option<&String>) -> Result<Rows> {
    let Some(name) = file else { return Ok(vec![]); };
    let rows = storage::read(&child(dir,name)?)?;
    ensure!(rows.first().is_some_and(|h| h.len()>=6),"{name} 缺少六列表头");
    rows.into_iter().skip(1).map(|r| {
        ensure!(r.len()>=6,"{name} 存在不完整的记录，已停止更新");
        Ok(r.iter().take(6).map(|s| s.trim().into()).collect())
    }).collect()
}

struct Output {
    name: String,
    src: &'static str,
    file: PathBuf,
    filtered: Option<Rows>,
}

pub(super) fn run(site: &Site, job: &Job) -> Result<Value> {
    let _guard = site.crawler.base_lock.blocking_lock();
    job.check()?;
    let apply = job.kind=="apply-base";
    let paths = &site.paths;
    let base = paths.base();
    let output = &paths.exports;
    let current = scan(output)?;
    let previous = scan(&base)?;
    let at = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    if current.is_empty() {
        if apply {
            return Ok(json!({"updated":0,"deleted":[],"copied":[],"rewritten":[],"archived":0,
                "archiveByReason":{},"archivePath":null,"baseDir":base,"impactRows":[],"impactAt":at}));
        }
        if previous.is_empty() {
            return Ok(json!({"compared":0,"added":0,"missing":0,"reportPath":null,"reportText":"",
                "pairs":[],"intelligentReportPath":null,"intelligentReportText":"","intelligent":[],
                "outputFileCount":0,"baseFileCount":0,"canApply":false,"impactRows":[],"impactAt":at}));
        }
    }
    let prefixes: BTreeSet<_> = current.keys().chain(previous.keys()).collect();
    let mut archive = history(&child(&base,"base_old.csv")?)?;
    let known = archive.iter().map(|r| key(&r[0],&r[1..],true)).collect();
    let mut archived = HashSet::new();
    archive.retain(|r| archived.insert(key(&r[0],&r[1..],false)));
    let before = archive.len();
    let mut live = HashSet::new();
    let mut report = format!("对比报告 — {at}\n新文件目录 {}\n参考库 {}\n",output.display(),base.display());
    let mut smart = String::new();
    let (mut compared,mut added,mut missing) = (0,0,0);
    let (mut total,mut revoked_total) = (0,0);
    let mut pairs = vec![];
    let mut intelligent = vec![];
    let mut impacts = vec![];
    let mut by_prefix = vec![];
    let mut files = vec![];
    let mut obsolete = vec![];
    for (index,&prefix) in prefixes.iter().enumerate() {
        job.check()?;
        job.progress(index,prefixes.len(),prefix);
        let post = prefix.starts_with("post");
        let src = if post { "post" } else { "spb" };
        let out = current.get(prefix);
        let prior = previous.get(prefix);
        let old = rows(&base,prior)?;
        let mut pair = json!({"prefix":prefix,"outFile":out,"baseFile":prior});
        report.push_str(&format!("\n--- {prefix} ---\n"));
        let Some(name) = out else {
            missing+=1;
            pair["status"]=json!("missing");
            pairs.push(pair);
            report.push_str("本次未采集，保留参考库原文件\n");
            for r in &old { live.insert(key(src,r,false)); }
            if !apply {
                let name = prior.context("缺少参考库文件")?;
                files.push(Output{name:name.clone(),src,file:child(&base,name)?,filtered:None});
            }
            continue;
        };
        let new = rows(output,out)?;
        let file = child(output,name)?;
        let target = format!("{prefix}+base.csv");
        let mut save = |r: &[String],reason: &str| {
            if !archived.insert(key(src,r,false)) { return; }
            let mut entry = vec![src.to_owned(),r[0].clone(),r[1].clone(),r[2].clone(),clean(&r[3]),
                String::new(),String::new(),String::new(),String::new(),reason.into(),at.clone()];
            let offset = if post { 5 } else { 7 };
            entry[offset..offset+2].clone_from_slice(&r[4..6]);
            archive.push(entry);
        };
        let revoked = |r: &[String]| re!(r"[（(]撤销[）)]").is_match(&r[3]);
        let mut count = 0;
        for r in &new {
            if revoked(r) { save(r,"撤销"); count+=1; }
            else { live.insert(key(src,r,false)); }
        }
        let (mut renamed,mut removed) = (0,0);
        if let Some(old_name) = prior {
            if *old_name!=target { obsolete.push(old_name); }
            let analysis = analyze(job,&new,&old,post)?;
            collect_impacts(prefix,src,&new,&old,&analysis,&known,&mut impacts);
            for c in &analysis.changes {
                if c["details"]["name_old"].is_string() {
                    save(&old[c["idx2"].as_u64().unwrap() as usize],"名称变化");
                    renamed+=1;
                }
            }
            for &j in &analysis.right { save(&old[j],"疑似撤下"); removed+=1; }
            if !apply {
                match diff::report(&file,&child(&base,old_name)?) {
                    Ok(s) => {
                        report.push_str(&s);
                        pair["report"]=json!(s);
                        pair["status"]=json!("compared");
                        compared+=1;
                    }
                    Err(e) => {
                        pair["status"]=json!("error");
                        pair["error"]=json!(e.to_string());
                        report.push_str(&format!("文件对比失败 {e}\n"));
                    }
                }
                intelligent.push(details(prefix,src,&new,&old,&analysis,&known,&mut smart));
            }
        } else {
            added+=1;
            report.push_str(&format!("新增文件 {name}\n"));
            pair["status"]=json!("new");
        }
        pairs.push(pair);
        let n = new.len()-count;
        total+=n;
        revoked_total+=count;
        job.log(format!("{prefix} 当前 {n} 条，撤销 {count}，更名 {renamed}，疑似撤下 {removed}"));
        by_prefix.push(json!({"prefix":prefix,"current":n,"revoked":count,"renamed":renamed,"removed":removed}));
        let filtered = (count>0).then(|| new.into_iter().filter(|r| !revoked(r)).collect());
        files.push(Output{name:target,src,file,filtered});
    }

    job.check()?;
    let archive_added = archive.len()-before;
    let size = archive.len();
    archive.retain(|r| !live.contains(&key(&r[0],&r[1..],false)));
    let restored = size-archive.len();
    let mut reasons = BTreeMap::new();
    for r in &archive {
        let reason = if r[9].is_empty() { "未标注" } else { &r[9] };
        *reasons.entry(reason).or_insert(0usize)+=1;
    }
    let mut plan = json!({"currentTotal":total,"revokedTotal":revoked_total,"archiveTotal":archive.len(),
        "archiveAdded":archive_added,"archiveRestored":restored,"archiveByReason":reasons});
    // 开始发布后不再接受取消，避免已写入的更新显示为「已取消」。
    job.begin_publish()?;
    let dest = if apply { storage::writable(paths)? } else { child(&paths.tmp,"_refstage")? };
    let mut copied = vec![];
    let mut rewritten = vec![];
    let mut names = vec![];
    let mut publish = || -> Result<Option<PathBuf>> {
        fs::create_dir_all(&dest)?;
        let old_path = child(&dest,"base_old.csv")?;
        // 先保存归档再替换当前文件，单文件均通过同目录临时文件发布。
        let write_old = !apply || !archive.is_empty() || old_path.try_exists()?;
        if write_old { storage::save(&old_path,storage::OLD,&archive,false)?; }
        for item in &files {
            let path = child(&dest,&item.name)?;
            if let Some(rows) = &item.filtered {
                storage::save(&path,if item.src=="post" { storage::POST } else { storage::SPB },rows,false)?;
                rewritten.push(&item.name);
            } else {
                no_link(&item.file)?;
                storage::atomic(&path,&fs::read(&item.file)?)?;
                copied.push(&item.name);
            }
            names.push(json!({"name":item.name,"sourceType":item.src}));
        }
        Ok(write_old.then_some(old_path))
    };
    let published = publish();
    job.progress(prefixes.len(),prefixes.len(),"完成");
    if apply {
        let path = published?;
        for name in &obsolete { fs::remove_file(child(&dest,name)?)?; }
        return Ok(json!({"updated":files.len(),"deleted":obsolete,"copied":copied,"rewritten":rewritten,
            "archived":archive.len(),"archiveByReason":reasons,"archiveAdded":archive_added,
            "archiveRestored":restored,"archivePath":path,"baseDir":dest,
            "impactRows":impacts,"impactAt":at}));
    }
    let library = match published {
        Ok(path) => {
            let mut info = plan.clone();
            info["stageDir"]=json!(dest);
            info["files"]=json!(names);
            info["archivePath"]=json!(path);
            info["archiveRelPath"]=json!("_refstage/base_old.csv");
            info
        }
        Err(e) => {
            job.log(format!("生成参考库快照失败，本次不刷新应用内参考库 {e}"));
            Value::Null
        }
    };
    plan["byPrefix"]=json!(by_prefix);
    let stamp = stamp_time();
    report.push_str(&format!("\n对比 {compared} 对，新增 {added}，缺失 {missing}\n更新方案\n当前 {total} 条，撤销 {revoked_total} 条，归档 {} 条，新增归档 {archive_added} 条，恢复 {restored} 条\n",archive.len()));
    let path = child(output,&format!("compare_report_{stamp}.txt"))?;
    storage::atomic(&path,report.as_bytes())?;
    let mut smart_path = None;
    if !smart.is_empty() {
        smart.insert_str(0,&format!("智能判别报告 — {at}\n"));
        let file = child(output,&format!("intelligent_report_{stamp}.txt"))?;
        storage::atomic(&file,smart.as_bytes())?;
        smart_path=Some(file);
    }
    Ok(json!({"compared":compared,"added":added,"missing":missing,"reportPath":path,
        "reportText":report,"pairs":pairs,"intelligentReportPath":smart_path,"intelligentReportText":smart,
        "intelligent":intelligent,"outputFileCount":current.len(),"baseFileCount":previous.len(),
        "canApply":!current.is_empty(),"plan":plan,"refLibrary":library,
        "impactRows":impacts,"impactAt":at}))
}
