//! CSV 原文按物理行比较，保留行尾与文件编码信息。与 csv-compare.js 的报告格式一致。
use super::*;

const LIMIT: usize = 2000;

fn read(path: &Path) -> Result<(String, &'static str)> {
    no_link(path)?;
    let bytes = fs::read(path)?;
    if let Some(data) = bytes.strip_prefix(b"\xef\xbb\xbf") {
        return Ok((String::from_utf8_lossy(data).into_owned(), "UTF-8"));
    }
    Ok(match String::from_utf8(bytes) {
        Ok(s) => (s, "UTF-8"),
        Err(e) => (encoding_rs::GBK.decode(e.as_bytes()).0.into_owned(), "GBK"),
    })
}

#[derive(PartialEq)]
struct Line<'a> {
    body: &'a str,
    eol: &'static str,
}

fn lines(mut s: &str) -> Vec<Line<'_>> {
    let mut out = Vec::new();
    while !s.is_empty() {
        let (body, tail) = s.split_at(s.find(['\r', '\n']).unwrap_or(s.len()));
        let (eol, width) = if tail.starts_with("\r\n") {
            ("<CR><LF>", 2)
        } else if tail.starts_with('\r') {
            ("<CR>", 1)
        } else if tail.starts_with('\n') {
            ("<LF>", 1)
        } else {
            ("<EOF>", 0)
        };
        out.push(Line { body, eol });
        s = &tail[width..];
    }
    out
}

fn visible(s: &str) -> String {
    s.replace('\t', "<TAB>").replace('\x1b', "<ESC>").replace('\0', "<NUL>")
}

fn describe(left: Option<&Line>, right: Option<&Line>) -> String {
    let mut parts = vec![];
    let mut segment = None;
    match (left, right) {
        (None, _) => parts.push("文件1 缺少该行".to_owned()),
        (_, None) => parts.push("文件2 缺少该行".to_owned()),
        (Some(a), Some(b)) if a.body == b.body => {
            parts.push(format!("行尾符不同：{} → {}", a.eol, b.eol));
        }
        (Some(a), Some(b)) => {
            // JS 的列号按 UTF-16 代码单元计算。裁掉公共前后缀，保留中间差异。
            let a: Vec<_> = a.body.encode_utf16().collect();
            let b: Vec<_> = b.body.encode_utf16().collect();
            let start = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
            let end = a[start..].iter().rev().zip(b[start..].iter().rev())
                .take_while(|(x, y)| x == y).count();
            let slice = |s: &[u16]| visible(&String::from_utf16_lossy(&s[start..s.len() - end]));
            parts.push(format!("第[{}]个字符开始有差异", start + 1));
            segment = Some(format!("差异 : 文件1「{}」 → 文件2「{}」", slice(&a), slice(&b)));
        }
    }
    for (id, line) in [(1, left), (2, right)] {
        if let Some(line) = line {
            parts.push(format!("文件{id} : {}{}", visible(line.body), line.eol));
        }
    }
    if let Some(s) = segment {
        parts.push(s);
    }
    parts.join("\n")
}

pub(super) fn report(out: &Path, base: &Path) -> Result<String> {
    let (out, encoding1) = read(out)?;
    let (base, encoding2) = read(base)?;
    let (a, b) = (lines(&out), lines(&base));
    let total = a.len().max(b.len());
    let mut detail = vec![];
    let mut count = 0;
    for i in 0..total {
        let (left, right) = (a.get(i), b.get(i));
        if left == right {
            continue;
        }
        count += 1;
        if count <= LIMIT {
            detail.push(format!("第[{} / {total}]行\n{}", i + 1, describe(left, right)));
        }
    }
    let mut result = vec!["比较结果输出：".to_owned(), "=".repeat(80)];
    if count == 0 {
        result.push("在指定检查条件下完全一致.".to_owned());
    } else {
        result.push(detail.join("\n\n"));
        if count > LIMIT {
            result.push(format!("\n（差异行过多，仅显示前 {LIMIT} 条；其余 {} 条只计数。）", count - LIMIT));
        }
        result.push(String::new());
        result.push("=".repeat(80));
        result.push(format!("在指定检查条件下共{count}行有差异."));
        if a.len() != b.len() {
            result.push(format!("其中：文件1 多出 {} 行，文件2 多出 {} 行。", total - b.len(), total - a.len()));
        }
        result.push("说明：行号按两个文件的行位置对齐；行内容与行尾符都参与比较。".to_owned());
    }
    result.push("=".repeat(80));
    result.push(format!("编码：文件1 {encoding1}，文件2 {encoding2}"));
    Ok(result.join("\n"))
}
