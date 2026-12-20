//! 横向对比。匹配阶段和前端分组与 crawler-match.js、crawler-engine.js 一致。
use super::*;

const NAME_SUFFIXES: &[&str] = &["（假期暂停）", "(假期暂停)", "（暂停）", "(暂停)", "（装修中）", "(装修中)", "（临时停业）", "(临时停业)", "邮政便民服务站", "邮政便民服务点", "邮政综合服务中心", "邮政营业厅", "邮政服务中心", "邮政支局所", "邮政代办点", "邮政代办所", "邮政营业部", "邮政局所", "营业中心", "营业局所", "邮电支局", "营业部", "营业所", "营业厅", "代办所", "代办点", "邮电所", "邮电局", "邮政支局", "邮政局", "邮政所", "邮政营业", "邮政", "支局"];
const COMPANY_TOKENS: &[&str] = &["中国邮政集团有限公司有限公司", "中国邮政集团公司有限公司", "中国邮政局集团有限公司", "中国邮政邮政集团有限公司", "中国邮政集团有限公司", "中国邮政集团有险公司", "中国邮政集团冇险公司", "中国邮政集有限公司", "中国邮政集团公司", "邮政集团有限公司", "集团公司有限公司", "中国邮政集团", "中国邮政", "邮政集团", "集团公司", "有限公司", "集团"];
const OPPOSITE: &str = "东西南北中上下前后左右新老大小一二三四五六七八九十";
const GENERIC_WORDS: &[&str] = &["大厦", "广场", "中心", "大道", "大街", "路", "街", "花园", "小区", "市场", "车站", "学校", "学院", "大学", "医院", "政府", "社区", "园区", "工业园", "新城", "新区", "开发区", "营业", "邮政", "支局", "邮政所", "门市", "营业厅", "超市", "商城", "宾馆", "酒店", "公园", "新村", "大院", "宿舍", "公寓", "大楼", "写字楼", "综合楼", "商场"];

fn norm(name: &str) -> String {
    let stripped = re!(r"[（(][^）)]*[）)]").replace_all(name, "");
    let mut n = stripped.trim();
    for suffix in NAME_SUFFIXES {
        if let Some(rest) = n.strip_suffix(*suffix).filter(|r|!r.is_empty()) {
            n = rest.trim();
            break;
        }
    }
    n.trim_end_matches(['，', ',', ' ']).into()
}

fn chinese(s: &str) -> String { s.chars().filter(|c|('一'..='鿿').contains(c)).collect() }

// 与旧实现一样，同长度时按第一串、第二串中的位置择首。
fn longest(a: &[char], b: &[char]) -> (usize, usize) {
    let mut dp = vec![0usize; b.len()+1];
    let (mut start, mut size) = (0, 0);
    for (i, c) in a.iter().enumerate() {
        let mut prev = 0;
        for (j, d) in b.iter().enumerate() {
            let k = if c == d { prev+1 } else { 0 };
            prev = std::mem::replace(&mut dp[j+1], k);
            if k > size { (start, size) = (i+1-k, k); }
        }
    }
    (start, size)
}

pub(super) fn substring(a: &str, b: &str) -> String {
    let a: Vec<_> = a.chars().collect();
    let b: Vec<_> = b.chars().collect();
    let (x, n) = longest(&a, &b);
    if n<2 { String::new() } else { a[x..x+n].iter().collect() }
}

pub(super) fn special(district: &str) -> bool {
    district != "新城区" && !district.ends_with("市新城区") &&
    ["新区", "新城", "开发区", "示范区", "聚集区", "管理区"].iter().any(|s|district.contains(*s))
}

fn len(s: &str) -> usize { s.chars().count() }

#[derive(Default)]
struct Record {
    province: String, city: String, district: String, name: String, postcode: String, address: String, link: String,
    normalized: String, cn: String, core: String, unitless: String, special: bool, used: bool,
}
impl Record {
    fn read(file: &Path, post: bool) -> Result<Vec<Self>> {
        let mut out = vec![];
        for row in storage::read(file)?.into_iter().skip(1).filter(|row|row.len() >= 6) {
            let field = |i: usize|row[i].trim().to_owned();
            let district = field(2);
            let special = special(&district);
            let name = field(3);
            let normalized = norm(&name);
            let cn = chinese(&normalized);
            let mut r = Self { province: field(0), city: field(1), district, special, name, normalized, cn, ..Default::default() };
            if post { r.postcode = field(4); r.address = field(5); } else { r.link = field(5); }
            out.push(r);
        }
        Ok(out)
    }
    fn area(&self) -> &str { if self.district.is_empty() { &self.city } else { &self.district } }
    fn same(&self, s: &Self) -> bool { self.district.is_empty() || s.district.is_empty() || self.district == s.district }
    fn note(&self, s: &Self) -> String { if self.same(s) { String::new() } else { format!("【{}↔{}】", self.district, s.district) } }
    fn forms(&self) -> Vec<String> {
        let mut forms = vec![self.normalized.clone()];
        let province = self.province.as_str();
        let city = self.city.as_str();
        let district = self.district.as_str();
        for prefix in ["中国邮政集团有限公司", "中国邮政集团公司"] {
            let Some(work) = self.name.strip_prefix(prefix) else { continue };
            let mut candidates = vec![];
            if prefix == "中国邮政集团有限公司" && !province.is_empty() {
                if let Some(rest) = work.strip_prefix(province) {
                    if let Some(name) = rest.strip_prefix("分公司").or_else( || rest.strip_prefix("省分公司")) { candidates.push(name); }
                    let rest = rest.strip_prefix(city).unwrap_or(rest);
                    let rest = rest.strip_prefix(district).unwrap_or(rest);
                    if len(rest) >= 2 { candidates.push(rest); }
                }
            }
            for (loc, other) in [(city, district), (district, city)] {
                if loc.is_empty() { continue }
                if let Some(mut rest) = work.strip_prefix(loc) {
                    if other != loc { rest = rest.strip_prefix(other).unwrap_or(rest); }
                    if len(rest) >= 2 { candidates.push(rest); }
                }
            }
            if candidates.is_empty() && len(work) >= 2 { candidates.push(work); }
            forms.extend(candidates.into_iter().map(norm));
        }
        for loc in [city, district] {
            if loc.is_empty() { continue }
            if let Some(rest) = self.name.strip_prefix(loc) {
                if len(rest) >= 2 { forms.push(norm(rest)); }
                if let Some(tail) = rest.strip_prefix("邮政局").filter(|s|len(s) >= 2) { forms.push(norm(tail)); }
            }
        }
        forms.retain(|s|!s.is_empty());
        forms
    }
    fn prepare(&mut self, tokens: &[String]) {
        let mut core = self.cn.as_str();
        for _ in 0..8 {
            let branch = re!(r"^[一-鿿]{1,8}分公司").find(core).map(|m|&core[m.end()..]).filter(|r|len(r) >= 2);
            let rest = branch.or_else( || COMPANY_TOKENS.iter().filter_map(|s|core.strip_prefix(*s)).find(|r|len(r) >= 2))
            .or_else( || tokens.iter().find_map(|t|core.strip_prefix(t)).filter(|r|len(r) >= 3 || len(r) == 2 && !GENERIC_WORDS.contains(r)))
            .or_else( || re!(r"^.{1,6}?(镇|乡|街道|办事处|开发区|新区|园区|工业园|林场|农场|牧场|分场|苏木|嘎查)").find(core).map(|m|&core[m.end()..]).filter(|r|len(r) >= 2));
            let Some(rest) = rest else { break };
            core = rest;
        }
        self.core = core.into();
        self.unitless = re!(r"(镇|乡|街道|办事处|苏木|农场|牧场|分场|林场|嘎查|社区|新村|村)$").replace(core, "").into_owned();
    }
}

fn sorted(set: HashSet<String>) -> Vec<String> {
    let mut tokens: Vec<_> = set.into_iter().filter(|s|len(s) >= 2).collect();
    tokens.sort_by(|a, b|len(b).cmp(&len(a)).then_with( || a.cmp(b)));
    tokens
}
fn admin_tokens(post: &[Record], spb: &[Record]) -> Vec<String> {
    let mut names = HashSet::new();
    for r in post.iter().chain(spb) {
        for name in [&r.province, &r.city, &r.district] {
            names.insert(name.clone());
        }
    }
    let mut set = names.clone();
    for name in names {
        if let Some(m) = re!(r"^(.+?)(?:[一-鿿]{1,3}族)+(自治县|自治州|自治旗|县|旗|州)$").captures(&name) { set.insert(m[1].into()); }
        set.insert(re!(r"(特别行政区|自治区|自治州|自治县|自治旗|地区|林区|特区|街道|市辖区|省|市|县|区|旗|盟)$").replace(&name, "").into_owned());
    }
    sorted(set)
}

const GROUPS: [(&str, &str); 12] = [
    ("exact", "精确匹配"), ("normalized", "归一化匹配"), ("sameName", "同名异区"), ("extended", "扩展匹配"), ("address", "地址匹配"),
    ("near", "近似匹配"), ("suspected", "疑似匹配"), ("weakSuspected", "弱疑似匹配"), ("addressNear", "地址相近"),
    ("crossDistrict", "跨区县匹配"), ("postOnly", "仅邮政官网"), ("spbOnly", "仅邮管局备案")
];

struct Pair {
    post: usize, spb: usize, method: String, note: String,
}
struct ProvinceResult {
    province: &'static Province, post_file: PathBuf, spb_file: PathBuf,
    post: Vec<Record>, spb: Vec<Record>, tokens: Vec<String>,
    pairs: BTreeMap<&'static str, Vec<Pair>>,
}

struct Candidate {
    score: f64, spb: usize, group: &'static str, method: String, note: String,
}

fn extended(p: &Record, s: &Record) -> Option<(f64, &'static str, String, String)> {
    let a = &p.core;
    let b = &s.core;
    if a == b {
        if p.same(s) { return Some((30., "extended", "剥离前缀".into(), String::new())) }
        if p.special || s.special { return Some((29., "sameName", String::new(), format!("剥离前缀后同名:{a} {}", p.note(s)))) }
    }
    if !p.same(s) { return None }
    if let Some(head) = b.strip_suffix(a).filter(|h|len(h) <= 4) {
        return Some(((20+len(a).min(9)) as f64, "extended", "包含".into(), format!("邮管前缀:{head}")))
    }
    if let Some(head) = a.strip_suffix(b).filter(|h|len(h) <= 4 && len(b) <= 6) {
        return Some(((20+len(b)) as f64, "extended", "包含".into(), format!("邮政前缀:{head}")))
    }
    if len(&p.unitless) >= 2 && p.unitless == s.unitless {
        let tail = |r: &Record| match &r.core[r.unitless.len()..] { "" => "-".to_owned(), v => v.into() };
        return Some(((10+len(&p.unitless).min(9)) as f64, "extended", "行政词尾".into(), format!("词尾:{}/{}", tail(p), tail(s))))
    }
    None
}

fn near(p: &Record, s: &Record) -> Option<(f64, &'static str, String, String)> {
    if !p.same(s) || p.core.len() != s.core.len() || len(&p.core)<3 { return None }
    let mut count = 0;
    for (a, b) in p.core.chars().zip(s.core.chars()) {
        if a == b { continue }
        count += 1;
        if OPPOSITE.contains(a) || OPPOSITE.contains(b) || count>2 { return None }
    }
    if count == 0 || count == 2 && len(&p.core)<5 { return None }
    Some((3.-count as f64, "near", format!("{}/{}", p.core, s.core), String::new()))
}

fn suspected(p: &Record, s: &Record, tokens: &[String]) -> Option<(f64, &'static str, String, String)> {
    if !p.same(s) && !p.special && !s.special { return None }
    let part = substring(&p.core, &s.core);
    if part.is_empty() { return None }
    let n = len(&part);
    let shorter = len(&p.core).min(len(&s.core));
    let mut note = p.note(s);
    let ratio = n as f64/shorter as f64;
    if n<shorter && tokens.iter().any(|t|len(t)>n && t.contains(&part)) {
        note = format!("仅地名相同:{part}{note}");
    } else if n<shorter && GENERIC_WORDS.contains(&part.as_str()) {
        note = format!("仅通用词相同:{part}{note}");
    } else if ratio >= 0.5 {
        // 强疑似按覆盖率，弱疑似按字数。分开区间以确保强疑似优先。
        return Some((ratio, "suspected", part, note))
    }
    Some((-(1./n as f64), "weakSuspected", part, note))
}

impl ProvinceResult {
    fn new(province: &'static Province, post_file: PathBuf, spb_file: PathBuf) -> Result<Self> {
        let post = Record::read(&post_file, true)?;
        let spb = Record::read(&spb_file, false)?;
        let tokens = admin_tokens(&post, &spb);
        Ok(Self { province, post_file, spb_file, post, spb, tokens, pairs: Default::default() })
    }
    fn pair(&mut self, post: usize, c: Candidate) {
        self.post[post].used = true;
        self.spb[c.spb].used = true;
        self.pairs.entry(c.group).or_default().push(Pair { post, spb: c.spb, method: c.method, note: c.note });
    }
    fn match_names(&mut self, job: &Job) -> Result<()> {
        // 严格同区先匹配原名、归一化及增强名称，最后才允许特殊功能区同名。
        for (phase, group) in ["exact", "normalized", "normalized", "sameName"].into_iter().enumerate() {
            let mut index: HashMap<String, Vec<usize>> = HashMap::new();
            for (i, r) in self.spb.iter().enumerate().filter(|(_, r)|!r.used) {
                let forms = match phase { 0 => vec![r.name.clone()], 2 => r.forms(), _ => vec![r.normalized.clone()] };
                for name in forms { index.entry(name).or_default().push(i); }
            }
            for pi in 0..self.post.len() {
                job.check()?;
                let p = &self.post[pi];
                if p.used || phase != 0 && p.normalized.is_empty() { continue }
                let Some(bucket) = index.get(if phase == 0 { &p.name } else { &p.normalized }) else { continue };
                if let Some(&si) = bucket.iter().find(|&&i| {
                    let s = &self.spb[i];
                    !s.used && (p.same(s) || phase == 3 && (p.special || s.special))
                }) {
                    let note = p.note(&self.spb[si]);
                    self.pair(pi, Candidate { score: 0., spb: si, group, method: String::new(), note });
                }
            }
        }
        for r in self.post.iter_mut().chain(&mut self.spb).filter(|r|!r.used) { r.prepare(&self.tokens); }
        for phase in 0..4 {
            // 兼容旧版跨区县末轮。归一化表始终取首行，只有子串命中才从子串候选中移除。
            let mut consumed = HashSet::new();
            let remaining: Vec<_> = self.spb.iter().enumerate().filter(|(_, r)|!r.used).map(|(i, _)|i).collect();
            let mut forms: HashMap<String, Vec<usize>> = HashMap::new();
            // 疑似与跨区县子串均要求至少两个连续汉字。先按相邻两字筛选，
            // 避免对全省所有剩余组合都分配动态规划表。等分时保持 CSV 行序。
            let mut by_pair: HashMap<(char, char), Vec<usize>> = HashMap::new();
            if phase >= 2 {
                for &i in &remaining {
                    let r = &self.spb[i];
                    let name = if phase == 2 { &r.core } else { &r.cn };
                    for key in name.chars().zip(name.chars().skip(1)) {
                        by_pair.entry(key).or_default().push(i);
                    }
                }
            }
            if phase == 3 {
                for &i in &remaining {
                    for form in self.spb[i].forms() { forms.entry(form).or_default().push(i); }
                }
            }
            for pi in 0..self.post.len() {
                job.check()?;
                let p = &self.post[pi];
                if p.used { continue }
                if phase == 3 {
                    if let Some(&si) = forms.get(&p.normalized).filter(|_| !p.normalized.is_empty()).and_then(|ids| ids.first()) {
                        let note = p.note(&self.spb[si]);
                        self.pair(pi, Candidate { score: 0., spb: si, group: "crossDistrict", method: "归一化".into(), note });
                        continue
                    }
                }
                if len(if phase == 3 { &p.cn } else { &p.core })<2 { continue }
                let mut best: Option<Candidate> = None;
                let mut selected = Vec::new();
                let candidates = if phase >= 2 {
                    let name = if phase == 2 { &p.core } else { &p.cn };
                    for key in name.chars().zip(name.chars().skip(1)) {
                        if let Some(ids) = by_pair.get(&key) { selected.extend_from_slice(ids); }
                    }
                    selected.sort_unstable();
                    selected.dedup();
                    &selected
                } else {
                    &remaining
                };
                for &si in candidates {
                    let s = &self.spb[si];
                    if phase == 3 {
                        if consumed.contains(&si) { continue }
                    } else if s.used || len(&s.core)<2 { continue }
                    let hit = match phase {
                        0 => extended(p, s),
                        1 => near(p, s),
                        2 => suspected(p, s, &self.tokens),
                        _ => {
                            let part = substring(&p.cn, &s.cn);
                            if part.is_empty() { continue }
                            Some((len(&part) as f64, "crossDistrict", format!("子串:{part}"), p.note(s)))
                        }
                    };
                    if let Some((score, group, method, note)) = hit {
                        if best.as_ref().is_none_or(|b|score>b.score) {
                            best = Some(Candidate { score, spb: si, group, method, note });
                        }
                    }
                }
                if let Some(c) = best {
                    if phase == 3 { consumed.insert(c.spb); }
                    self.pair(pi, c);
                }
            }
        }
        Ok(())
    }
}

fn address_tokens(tokens: &[String]) -> Vec<String> {
    let mut set = HashSet::new();
    for token in tokens {
        let ethnic = re!(r"^(.{2,}?)(?:[一-鿿]{1,3}族)+(?:自治县|自治州|自治旗|县|旗|州)?$").captures(token);
        for base in std::iter::once(token.as_str()).chain(ethnic.as_ref().map(|m|&m[1])) {
            for suff in ["", "省", "市", "区", "县", "旗", "盟", "州"] {
                set.insert(format!("{base}{suff}"));
            }
        }
    }
    sorted(set)
}

struct Address { core: String, no: String }
impl Address {
    fn parse(addr: &str, tokens: &[String]) -> Option<Self> {
        let half: String = addr.chars().map(|c|if ('！'..='～').contains(&c) { char::from_u32(c as u32-0xfee0).unwrap() } else { c }).collect();
        let plain = re!(r"[（(][^）)]*[）)]").replace_all(&half, "");
        let clean = re!(r#"[\s，,。.、；;：:．·—\-_/\\"“”']"#).replace_all(&plain, "");
        let mut core = clean.as_ref();
        for _ in 0..6 {
            let Some(rest) = tokens.iter().filter_map(|s|core.strip_prefix(s)).find(|s|len(s) >= 4) else { break };
            core = if len(rest) >= 5 { rest.strip_prefix(['省', '市', '区', '县', '旗', '盟', '州']).unwrap_or(rest) } else { rest };
        }
        if len(core)<4 { return None }
        let no = re!(r"([0-9]+)号").captures(core).map(|m|m[1].to_owned()).unwrap_or_default();
        Some(Self { core: core.into(), no })
    }
}

fn detail(html: &str) -> Option<Value> {
    let scope = re!(r"(?is)<table\b.*?</table>").find(html).map_or(html, |m|m.as_str());
    let cells: Vec<_> = re!(r"(?is)<td\b[^>]*>(.*?)</td>").captures_iter(scope).map(|m|net::clean(&m[1])).collect();
    let mut value = json!({ "address": "", "postcode": "", "name": "", "at": now() });
    for pair in cells.chunks_exact(2) {
        let key = match re!(r"[\s:：]").replace_all(&pair[0], "").as_ref() {
            "地址" => "address", "邮政编码" => "postcode", "营业场所" => "name", _ => continue,
        };
        value[key] = json!(pair[1]);
    }
    (!text(&value["address"]).is_empty()).then_some(value)
}

// 取消作业时异步 future 可能直接被丢弃，仍保留已获取的有效详情。
struct Cache<'a> { path: PathBuf, job: &'a Job, values: HashMap<String, Value>, dirty: bool }
impl Drop for Cache<'_> {
    fn drop(&mut self) {
        if self.dirty {
            let res = serde_json::to_vec(&self.values).map_err(anyhow::Error::from).and_then(|data|storage::atomic(&self.path, &data));
            if let Err(e) = res { self.job.log(format!("地址缓存写入失败：{e}")); }
        }
    }
}

impl ProvinceResult {
    fn match_addresses(&mut self, job: &Job, cache: &HashMap<String, Value>) -> Result<()> {
        let tokens = address_tokens(&self.tokens);
        let post: Vec<_> = self.post.iter().enumerate().filter(|(_, r)|!r.used).filter_map(|(i, r)|Some((i, Address::parse(&r.address, &tokens)?))).collect();
        let mut candidates = vec![];
        for (si, s) in self.spb.iter_mut().enumerate().filter(|(_, s)|!s.used && !s.link.is_empty()) {
            job.check()?;
            let Some(info) = cache.get(&s.link) else { continue };
            s.address = text(&info["address"]);
            s.postcode = text(&info["postcode"]);
            let Some(b) = Address::parse(&s.address, &tokens) else { continue };
            for (pi, a) in &post {
                let numbered = !a.no.is_empty() && !b.no.is_empty();
                if numbered && a.no != b.no { continue }
                let exact = a.core == b.core;
                let ratio = if exact { 1. } else { len(&substring(&a.core, &b.core)) as f64/len(&a.core).min(len(&b.core)) as f64 };
                if ratio<0.7 { continue }
                let score = ratio*100.+if numbered { 20. } else { 0. };
                let p = &self.post[*pi];
                let strong = exact && p.same(s) && (len(&b.core) >= 6 || !b.no.is_empty());
                let group = if strong { "address" } else { "addressNear" };
                let method = if exact { "地址一致" } else { "地址相近" };
                let pct = if exact { String::new() } else { format!(" {}%", (ratio*100.).round()) };
                let mut note = format!("{method}{pct}：{}{}", b.core, p.note(s));
                if !s.postcode.is_empty() { note.push_str(&format!(" · 邮管邮编 {}", s.postcode)); }
                candidates.push((*pi, Candidate { spb: si, score, group, method: method.into(), note }));
            }
        }
        candidates.sort_by(|a, b|b.1.score.total_cmp(&a.1.score));
        for (pi, c) in candidates {
            if !self.post[pi].used && !self.spb[c.spb].used { self.pair(pi, c); }
        }
        job.log(format!("  {}: 地址匹配 {} 对 / 地址相近 {} 对", self.province.name, self.pairs.get("address").map_or(0, Vec::len), self.pairs.get("addressNear").map_or(0, Vec::len)));
        Ok(())
    }
}

async fn enrich(site: &Site, job: &Job, items: &mut [ProvinceResult], limit: usize) -> Result<()> {
    let mut links = HashSet::new();
    for item in items.iter().filter(|item|item.post.iter().any(|r|!r.used)) {
        links.extend(item.spb.iter().filter(|s|!s.used && !s.link.is_empty()).map(|s|s.link.clone()));
    }
    if links.is_empty() { return Ok(()) }
    let path = child(&site.paths.coords, "spb-detail-cache.json")?;
    fs::create_dir_all(&site.paths.coords)?;
    let values = fs::read(&path).ok().and_then(|data|serde_json::from_slice(&data).ok()).unwrap_or_default();
    let mut cache = Cache { path, job, values, dirty: false };
    let mut requests = vec![];
    let mut cached = 0;
    for link in links {
        if cache.values.get(&link).is_some_and(|v|!text(&v["address"]).is_empty()) { cached += 1; continue }
        // 详情链接来自本地 CSV，拒绝任意主机、端口、凭据及重定向。
        if let Ok(url) = Url::parse(&link) {
            if url.scheme() == "https" && url.host_str() == Some("zwfw.spb.gov.cn") && url.port().is_none() && url.username().is_empty() && url.password().is_none() {
                requests.push((link, url)); continue
            }
        }
        job.log("  [跳过] 非邮管局详情链接");
    }
    let total = requests.len();
    job.log(format!("  地址补配: 需抓取 {total} 条，缓存命中 {cached} 条（并发 {limit}）"));
    if total>0 {
        let client = net::client().redirect(reqwest::redirect::Policy::none()).build()?;
        let mut stream = stream::iter(requests).map(|(link, url)|{
                let req = client.get(url).header("Referer", "https://zwfw.spb.gov.cn/");
                async move {
                    let mut session = net::Session::default();
                    (link, session.fetch(job, req, 2).await)
                }
            }).buffer_unordered(limit);
        let mut done = 0;
        while let Some((link, result)) = stream.next().await {
            job.check()?;
            match result {
                Ok(html) => if let Some(v) = detail(&html) { cache.values.insert(link, v); cache.dirty = true; },
                Err(e) => job.log(format!("  [详情抓取失败] {e}")),
            }
            done += 1;
            job.progress(done, total, "地址补配");
        }
    }
    for item in items {
        if item.post.iter().any(|r|!r.used) && item.spb.iter().any(|s|!s.used && !s.link.is_empty()) {
            item.match_addresses(job, &cache.values)?;
        }
    }
    Ok(())
}

fn pair_row(group: &str, hit: &Pair, p: &Record, s: &Record) -> Value {
    if group == "crossDistrict" {
        return json!({ "method": hit.method, "postName": p.name, "spbName": s.name, "postDistrict": p.area(), "spbDistrict": s.area(), "postcode": p.postcode });
    }
    let mut row = json!({ "postName": p.name, "spbName": s.name, "district": p.area(), "postcode": p.postcode, "postAddress": p.address, "spbAddress": s.address });
    match group {
        "near" => row["diff"] = json!(hit.method),
        "sameName" => row["note"] = json!(hit.note),
        "exact"|"normalized" => (),
        _ => {
            let key = if matches!(group, "suspected"|"weakSuspected") { "common" } else { "method" };
            row[key] = json!(hit.method);
            row["note"] = json!(hit.note);
        }
    }
    row
}

fn pct(n: usize, total: usize) -> f64 { if total == 0 { 0. } else { 100.*n as f64/total as f64 } }

impl ProvinceResult {
    fn report(&self, job: &Job, lines: &mut Vec<String>, grand: &mut Value) -> (Value, Value) {
        let Province { name, abbr, .. } = self.province;
        let post = self.post.len();
        let spb = self.spb.len();
        let mut counts = json!({});
        let mut buckets = json!({});
        let mut row = json!({ "province": name, "abbr": abbr, "postCount": post, "spbCount": spb });
        let mut totals = [0usize; 12];
        let mut records = BTreeMap::<&str, [Vec<&Record>; 2]>::new();
        lines.push(format!("\n省份: {name} ({abbr})\n{}\n文件: {} ({post}条) vs {} ({spb}条)\n\n=== 汇总 ===",
                "-".repeat(50), self.post_file.file_name().unwrap_or_default().to_string_lossy(), self.spb_file.file_name().unwrap_or_default().to_string_lossy()));
        for (i, (group, label)) in GROUPS.into_iter().enumerate() {
            let mut rows = vec![];
            if i<10 {
                let pairs = self.pairs.get(group).map(Vec::as_slice).unwrap_or_default();
                totals[i] = pairs.len();
                for pair in pairs.iter().take(100) {
                    rows.push(pair_row(group, pair, &self.post[pair.post], &self.spb[pair.spb]));
                }
            } else {
                let side = if i == 10 { &self.post } else { &self.spb };
                for r in side.iter().filter(|r|!r.used) {
                    records.entry(r.area()).or_default()[i-10].push(r);
                    totals[i] += 1;
                    if rows.len()<100 { rows.push(json!({ "name": r.name, "district": r.area(), "postcode": r.postcode, "address": r.address })); }
                }
            }
            let key = if group == "crossDistrict" { "cross" } else { group };
            row[key] = json!(totals[i]);
            counts[group] = json!(totals[i]);
            buckets[group] = Value::Array(rows);
            lines.push(format!("  {label}: {}", totals[i]));
        }
        // 跨区县只作参考，不计入确定或待确认。
        let matched: usize = totals[..5].iter().sum();
        let pending: usize = totals[5..9].iter().sum();
        let rate = pct(matched, post);
        row["matchCount"] = json!(matched);
        row["matchRate"] = json!(rate);
        row["pendingCount"] = json!(pending);
        for (key, v) in row.as_object().unwrap() {
            let field = match key.as_str() {
                "province"|"abbr"|"matchRate" => continue,
                "postCount" => "postTotal", "spbCount" => "spbTotal", "matchCount" => "match", "pendingCount" => "pending", s => s,
            };
            grand[field] = json!(grand[field].as_u64().unwrap_or(0)+v.as_u64().unwrap_or(0));
        }
        let summary = format!("{name} ({abbr}) POST {post}条 / SPB {spb}条 → 确定 {matched} (邮政 {rate:.1}% / 邮管 {:.1}%) / 待确认 {pending}", pct(matched, spb));
        job.log(&summary);
        lines.push(summary);
        if !records.is_empty() {
            lines.push("\n=== 按区县对齐的不匹配条目 ===\n区县\t邮政网点\t邮管网点\t邮政邮编\t邮政地址\t邮管地址".into());
            for (area, [left, right]) in records {
                for i in 0..left.len().max(right.len()) {
                    let p = left.get(i); let s = right.get(i);
                    lines.push(format!("{area}\t{}\t{}\t{}\t{}\t{}", p.map_or("(无)", |r|r.name.as_str()), s.map_or("(无)", |r|r.name.as_str()), p.map_or("", |r|r.postcode.as_str()), p.map_or("", |r|r.address.as_str()), s.map_or("", |r|r.address.as_str())));
                }
            }
        }
        for (group, label) in &GROUPS[1..10] {
            let Some(pairs) = self.pairs.get(group) else { continue };
            lines.push(format!("\n=== {label} ({}对) ===", pairs.len()));
            for pair in pairs {
                let p = &self.post[pair.post];
                let s = &self.spb[pair.spb];
                lines.push(format!("  {} / {}  {} → {}  {}  {}  {}", p.city, p.area(), p.name, s.name, p.postcode, pair.method, pair.note));
            }
        }
        (row, json!({ "province": name, "abbr": abbr, "counts": counts, "buckets": buckets }))
    }
}

fn source(dir: &Path, names: &[String], prefix: &str, base: bool) -> Result<Option<PathBuf>> {
    let file = if base { format!("{prefix}+base.csv") } else {
        let Some(name) = names.iter().filter(|name|name.strip_prefix(prefix).and_then(|s|s.strip_suffix(".csv")).is_some_and(|s|re!(r"^.[0-9]{8}$").is_match(s))).max() else { return Ok(None) };
        name.clone()
    };
    let path = child(dir, &file)?;
    Ok(path.is_file().then_some(path))
}

pub(super) async fn cross(site: &Site, job: &Job, body: &Value) -> Result<Value> {
    let base = body["useBase"] == true;
    let address = body["addressMatch"] == true;
    let wanted = array(&body["provinces"]);
    let dir = if base { site.paths.base() } else { site.paths.exports.clone() };
    no_link(&dir)?;
    let names = if !base && dir.is_dir() { fs::read_dir(&dir)?.filter_map(|e|e.ok()?.file_name().into_string().ok()).collect::<Vec<String>>() } else { vec![] };
    let mut sources = vec![];
    for p in PROVINCES.iter().filter(|p|wanted.is_empty() || wanted.iter().any(|v|v.as_str() == Some(p.name.as_str()))) {
        job.check()?;
        let post = source(&dir, &names, &format!("post{}", p.abbr), base)?;
        let spb = source(&dir, &names, &format!("spb{}", p.abbr), base)?;
        let missing = match (post, spb) {
            (Some(a), Some(b)) => { sources.push((p, a, b)); continue },
            (None, None) => "POST/SPB", (None, _) => "POST", _ => "SPB"
        };
        job.log(format!("  [跳过] {}({}): 缺少 {missing} 数据", p.name, p.abbr));
    }
    let total = sources.len();
    if total == 0 {
        job.log(format!("没有同时具备 POST 和 SPB 数据的省份，请先爬取两个数据源。数据目录: {}", dir.display()));
        return Ok(json!({ "provinceCount": 0, "reportPath": null, "reportText": "", "summary": [] }))
    }
    let mut items = vec![];
    job.log(format!("  找到 {total} 个可横向对比的省份"));
    for (idx, (p, a, b)) in sources.into_iter().enumerate() {
        job.check()?;
        job.progress(idx, total, &p.name);
        let mut item = ProvinceResult::new(p, a, b)?;
        if item.post.is_empty() && item.spb.is_empty() { job.log(format!("  {} 双方均无数据，跳过", p.name)); continue }
        item.match_names(job)?;
        items.push(item);
    }
    if address {
        let limit = number(&body["addressConcurrency"], 6.).clamp(1., 8.) as usize;
        if let Err(e) = enrich(site, job, &mut items, limit).await {
            job.check()?;
            job.log(format!("  [地址补配失败] {e}（按原单边结果继续）"));
        }
    }
    let mut lines = vec!["=".repeat(70), "横向对比报告 — 邮政(中国邮政官网) vs 邮管局(国家邮政局备案)".into(),
        format!("生成时间: {}", Local::now().format("%Y-%m-%d %H:%M:%S")), format!("数据目录: {}", dir.display()),
        format!("匹配模式: 精确 + 归一化 + 同名异区 + 扩展 + 近似 + 疑似(强/弱) + 跨区县末次{}", if address { " + 地址补配(仅单边)" } else { "" }), "=".repeat(70)];
    let mut summary = vec![];
    let mut details = vec![];
    let mut grand = json!({ "postTotal": 0, "spbTotal": 0, "match": 0, "pending": 0 });
    for (key, _) in GROUPS { grand[if key == "crossDistrict" { "cross" } else { key }] = json!(0); }
    for item in items {
        job.check()?;
        let (row, detail) = item.report(job, &mut lines, &mut grand);
        summary.push(row);
        details.push(detail);
    }
    if total>1 {
        lines.push("\n=== 多省汇总 ===\n省份\tPOST\tSPB\t确定\t匹配率\t待确认\t仅邮政\t仅邮管".into());
        for row in &summary {
            lines.push(format!("{}\t{}\t{}\t{}\t{:.1}%\t{}\t{}\t{}", text(&row["province"]), row["postCount"], row["spbCount"], row["matchCount"], number(&row["matchRate"], 0.), row["pendingCount"], row["postOnly"], row["spbOnly"]));
        }
    }
    let summary_line = format!("共对比 {total} 个省份，邮政总计 {} 条 / 邮管总计 {} 条 / 确定匹配 {} 条 / 待确认 {} 条 / 仅邮政 {} 条 / 仅邮管 {} 条", grand["postTotal"], grand["spbTotal"], grand["match"], grand["pending"], grand["postOnly"], grand["spbOnly"]);
    job.log(&summary_line);
    lines.push(summary_line);
    let report = lines.join("\n");
    job.check()?;
    let save = || -> Result<PathBuf> {
        let file = child(&site.paths.exports, &format!("cross_compare_{}.txt", stamp_time()))?;
        fs::create_dir_all(&site.paths.exports)?;
        storage::atomic(&file, report.as_bytes())?;
        Ok(file)
    };
    let path = match save() {
        Ok(path) => { job.log(format!("  横向对比报告已保存: {}", path.display())); Some(path) },
        Err(e) => { job.log(format!("报告写入失败：{e}")); None }
    };
    job.progress(total, total, "横向对比");
    Ok(json!({ "provinceCount": total, "reportPath": path, "reportText": report, "dataDir": dir, "useBase": base, "summary": summary, "details": details, "grand": grand }))
}
