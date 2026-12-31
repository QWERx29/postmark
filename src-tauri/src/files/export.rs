//! 生成文件内容；保存到 exports 时仍复用原始字节上传的校验和防重名逻辑。
use super::*;
use anyhow::{ensure, Context, Result};
use calamine::{Data, Reader, Xls, Xlsx};
use rust_xlsxwriter::Workbook;
use std::{collections::HashSet, io::Cursor};

const MAX_BYTES: usize = 256 * 1024 * 1024;
const MAX_CELLS: usize = 2_000_000;

pub(super) async fn handle(
    _site: Arc<Site>, path: &str, params: &str, method: Method, body: Body,
) -> Response {
    if method != Method::POST {
        return fail(StatusCode::METHOD_NOT_ALLOWED, "请使用 POST");
    }
    let path = path.to_owned();
    let preview = query(params, "preview") == "1";
    let data = match axum::body::to_bytes(body, MAX_BYTES).await {
        Ok(bytes) => bytes,
        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
    };
    blocking(move || convert(&path, &data, preview).unwrap_or_else(|e| fail(StatusCode::BAD_REQUEST, e))).await
}

fn convert(path: &str, data: &[u8], preview: bool) -> Result<Response> {
    if path == "/api/import/excel" {
        return Ok(ok(read_excel(data, preview)?));
    }
    let data = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(data);
    if path == "/api/import/csv" {
        return Ok(ok(read_csv(std::str::from_utf8(data).context("请使用 UTF-8 编码的 CSV 文件")?)?));
    }
    let input: Value = serde_json::from_slice(data)?;
    let (mime, bytes) = match path {
        "/api/import/json" if preview => return Ok(ok(json_rows(data, input)?)),
        "/api/import/json" => return Ok(ok(input)),
        "/api/export/json" => ("application/json;charset=utf-8", serde_json::to_vec_pretty(&input)?),
        "/api/export/csv" => ("text/csv;charset=utf-8", csv(&input)?),
        "/api/export/xlsx" => (
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            xlsx(&input)?,
        ),
        _ => return Ok(fail(StatusCode::NOT_FOUND, "不支持的文件格式")),
    };
    Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "no-store")], bytes).into_response())
}

fn text(cell: &Value) -> String {
    match cell {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        _ => cell.to_string(),
    }
}

fn table(input: &Value) -> Result<impl Iterator<Item = &Value>> {
    let rows = input["rows"].as_array().context("缺少数据行")?;
    Ok(input.get("headers").filter(|v| v.is_array()).into_iter().chain(rows))
}

fn csv(input: &Value) -> Result<Vec<u8>> {
    let mut output = String::from("\u{feff}");
    for row in table(input)? {
        let cells = row.as_array().context("CSV 行必须为数组")?;
        for (i, cell) in cells.iter().enumerate() {
            if i > 0 { output.push(','); }
            let s = text(cell);
            if s.contains([',', '"', '\r', '\n']) {
                output.push('"');
                output.push_str(&s.replace('"', "\"\""));
                output.push('"');
            } else {
                output.push_str(&s);
            }
        }
        output.push_str("\r\n");
    }
    Ok(output.into_bytes())
}

fn sheet<'a>(
    book: &mut Workbook, name: &str, rows: impl Iterator<Item = &'a Value>, columns: usize,
) -> Result<()> {
    let ws = book.add_worksheet();
    ws.set_name(name.chars().take(31).collect::<String>())?;
    let mut widths = vec![8usize; columns];
    for (r, row) in rows.enumerate() {
        let cells = row.as_array().context("Excel 行必须为数组")?;
        ensure!(r < 1_048_576 && cells.len() <= 16_384, "超出 Excel 行列限制");
        for (c, cell) in cells.iter().enumerate() {
            if let Some(width) = widths.get_mut(c) {
                let len: usize = text(cell).chars().map(|ch| {
                    if r > 0 && ('一'..='龥').contains(&ch) { 2 } else { ch.len_utf16() }
                }).sum();
                *width = (*width).max((len + 2).min(48));
            }
            let (r, c) = (r as u32, c as u16);
            match cell {
                Value::Null => continue,
                Value::Bool(b) => ws.write_boolean(r, c, *b)?,
                Value::Number(n) => ws.write_number(r, c, n.as_f64().context("无效数字")?)?,
                // 邮编、机构号等字符串始终写作文本，保留前导零。
                _ => ws.write_string(r, c, text(cell))?,
            };
        }
    }
    for (i, width) in widths.into_iter().enumerate() {
        ws.set_column_width(i as u16, width as f64)?;
    }
    Ok(())
}

fn xlsx(input: &Value) -> Result<Vec<u8>> {
    let mut book = Workbook::new();
    let name = input["sheetName"].as_str().unwrap_or("Sheet1");
    sheet(&mut book, name, table(input)?, input["headers"].as_array().map_or(0, Vec::len))?;
    if let Some(extra) = input["extraSheets"].as_array() {
        for item in extra {
            let rows = item["aoa"].as_array().context("附表数据无效")?;
            sheet(&mut book, item["name"].as_str().unwrap_or("说明"), rows.iter(), 0)?;
        }
    }
    Ok(book.save_to_buffer()?)
}

// JSON 已经由 serde_json 解析。只定位顶层数组各元素的起始行，忽略字符串里的括号和逗号。
fn json_rows(data: &[u8], input: Value) -> Result<Value> {
    let Value::Array(mut rows) = input else { anyhow::bail!("请选择日戳记录 JSON 数组") };
    let mut items = rows.iter_mut();
    let (mut depth, mut line) = (0usize, 1usize);
    let (mut quoted, mut escape, mut start) = (false, false, false);
    for (i, &b) in data.iter().enumerate() {
        if quoted {
            if escape { escape = false; }
            else if b == b'\\' { escape = true; }
            else if b == b'"' { quoted = false; }
            continue;
        }
        if b == b'\n' || (b == b'\r' && data.get(i + 1) != Some(&b'\n')) { line += 1; }
        if b.is_ascii_whitespace() { continue; }
        if start && b != b']' {
            let item = items.next().context("无法定位 JSON 数据行")?;
            let record = item.take();
            *item = json!({"line":line});
            item["record"] = record;
            start = false;
        }
        match b {
            b'"' => quoted = true,
            b'[' | b'{' => { depth += 1; start = depth == 1; }
            b']' | b'}' => depth -= 1,
            b',' if depth == 1 => start = true,
            _ => {}
        }
    }
    ensure!(items.next().is_none(), "JSON 数据行数不一致");
    Ok(Value::Array(rows))
}

// 与 csv() 对称。保留文本和引号内的原始换行，空白行只占文件行号。
fn read_csv(text: &str) -> Result<Value> {
    let mut rows = Vec::new();
    let mut cells = Vec::new();
    let mut field = String::new();
    let (mut quoted, mut closed) = (false, false);
    let (mut line, mut start, mut count) = (1usize, 1usize, 0usize);
    let mut error = "";
    let mut chars = text.chars().peekable();
    loop {
        let ch = chars.next();
        let newline = matches!(ch, Some('\r' | '\n'));
        let crlf = ch == Some('\r') && chars.peek() == Some(&'\n');
        if crlf { chars.next(); }
        if newline { line += 1; }
        if quoted {
            match ch {
                Some('"') if chars.peek() == Some(&'"') => { chars.next(); field.push('"'); }
                Some('"') => { quoted = false; closed = true; }
                Some(c) => { field.push(c); if crlf { field.push('\n'); } }
                None => error = "引号未闭合",
            }
            if ch.is_some() { continue; }
        }
        if newline || ch.is_none() || ch == Some(',') {
            count += 1;
            ensure!(count <= MAX_CELLS, "CSV 数据过大");
            cells.push(Value::String(std::mem::take(&mut field)));
            closed = false;
            if ch == Some(',') { continue; }
            if !error.is_empty() || cells.len() > 1 || !cells[0].as_str().unwrap_or("").trim().is_empty() {
                let mut row = json!({"line":start,"error":error});
                row["cells"] = Value::Array(std::mem::take(&mut cells));
                rows.push(row);
            }
            if ch.is_none() { break; }
            cells.clear();
            start = line;
            error = "";
        } else if ch == Some('"') && field.is_empty() && !closed {
            quoted = true;
        } else if let Some(c) = ch {
            if closed || c == '"' { error = "引号位置无效"; }
            field.push(c);
        }
    }
    Ok(Value::Array(rows))
}

fn read_excel(data: &[u8], preview: bool) -> Result<Value> {
    let source = Cursor::new(data);
    let range = if data.starts_with(b"PK") {
        let mut archive = zip::ZipArchive::new(source.clone())?;
        let mut total = 0;
        for i in 0..archive.len() {
            let size = archive.by_index(i)?.size();
            ensure!(size <= MAX_BYTES as u64 - total, "Excel 解压后超过 256 MB");
            total += size;
        }
        drop(archive);
        let mut book = Xlsx::new(source)?;
        let name = book.sheet_names().into_iter().next().context("没有工作表")?;
        // 只收集有值的单元格，防止稀疏工作表按极远的行列坐标分配内存。
        let mut reader = book.worksheet_cells_reader(&name)?;
        let mut cells = Vec::new();
        let (mut height, mut width) = (0usize, 0usize);
        while let Some(cell) = reader.next_cell()? {
            let value = Data::from(cell.get_value().clone());
            if matches!(value, Data::Empty) { continue; }
            let (r, c) = cell.get_position();
            height = height.max(r as usize + 1);
            width = width.max(c as usize + 1);
            ensure!(height.saturating_mul(width) <= MAX_CELLS
                && cells.len() < MAX_CELLS, "Excel 工作表过大");
            cells.push(calamine::Cell::new((r, c), value));
        }
        calamine::Range::from_sparse(cells)?
    } else {
        let mut book = Xls::new(source)?;
        book.worksheet_range_at(0).context("没有工作表")??
    };
    ensure!(range.width().saturating_mul(range.height()) <= MAX_CELLS, "Excel 工作表过大");
    if preview {
        let first_line = range.start().map_or(1, |(r, _)| r as usize + 1);
        let mut rows = Vec::new();
        for (i, row) in range.rows().enumerate() {
            if row.iter().all(|cell| matches!(cell, Data::Empty)) { continue; }
            let mut error = "";
            let cells: Vec<Value> = row.iter().map(|cell| match cell {
                Data::Empty => json!(""),
                Data::Error(_) => { error = "工作表含错误单元格"; json!("") }
                // 在工作簿内换算日期，兼容 Excel 的 1900 / 1904 两套日期基准。
                Data::DateTime(d) if d.is_datetime() => {
                    let (y, m, day, h, min, sec, _) = d.to_ymd_hms_milli();
                    json!(format!("{y:04}-{m:02}-{day:02}T{h:02}:{min:02}:{sec:02}"))
                }
                Data::Int(n) => json!(n),
                Data::Float(n) => json!(n),
                _ => Value::String(cell.to_string()),
            }).collect();
            let mut item = json!({"line":first_line + i, "error":error});
            item["cells"] = Value::Array(cells);
            rows.push(item);
        }
        return Ok(Value::Array(rows));
    }
    let mut rows = range.rows();
    let Some(first) = rows.next() else { return Ok(json!([])) };
    let mut used = HashSet::new();
    let mut keys = Vec::new();
    for cell in first {
        let base = if matches!(cell, Data::Empty) { "__EMPTY".to_owned() } else { cell.to_string() };
        let mut key = base.clone();
        let mut n = 0;
        while !used.insert(key.clone()) {
            n += 1;
            key = format!("{base}_{n}");
        }
        keys.push(key);
    }
    let mut records = Vec::new();
    for row in rows {
        if row.iter().all(|cell| matches!(cell, Data::Empty | Data::Error(_))) { continue; }
        let mut record = serde_json::Map::new();
        for (key, cell) in keys.iter().zip(row) {
            let value = match cell {
                Data::Int(i) => json!(i),
                Data::Float(f) => json!(f),
                Data::Bool(b) => json!(b),
                Data::DateTime(d) => json!(d.as_f64()),
                Data::Empty | Data::Error(_) => json!(""),
                _ => Value::String(cell.to_string()),
            };
            record.insert(key.clone(), value);
        }
        records.push(Value::Object(record));
    }
    Ok(Value::Array(records))
}
