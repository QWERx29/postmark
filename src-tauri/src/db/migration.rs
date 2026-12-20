//! 只处理前端提交的首次 localStorage 导入，不在启动时搬动其他目录的数据库。
use super::*;
use rusqlite::params;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

const HISTORY: &str = "postmark_record_history";
const ACHIEVEMENTS: &str = "postmark_achievements";

fn parse(keys: &Object, key: &str) -> Result<Option<Value>> {
    let Some(value) = keys.get(key).filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let raw = write::string(value);
    if raw.is_empty() && matches!(key, HISTORY | ACHIEVEMENTS) {
        return Ok(None);
    }
    serde_json::from_str(&raw).map(Some)
        .map_err(|e| Error::Invalid(format!("迁移中止：{key} 不是合法 JSON（{e}）")))
}

fn input_rows(keys: &Object, key: &str) -> Result<Vec<Value>> {
    let Some(value) = parse(keys, key)? else { return Ok(Vec::new()) };
    let Value::Array(mut rows) = value else {
        return Err(Error::Invalid(format!("迁移中止：{key} 不是数组")));
    };
    // 旧版 Store 加载时忽略混入的 null、字符串和数组。
    rows.retain(Value::is_object);
    let mut ids = HashSet::new();
    for (i, row) in rows.iter().enumerate() {
        let id = row["id"].as_str().filter(|s| !s.is_empty())
            .ok_or_else(|| Error::Invalid(format!("迁移中止：{key} 第 {} 条缺少 id", i + 1)))?;
        if !ids.insert(id) {
            return Err(Error::Invalid(format!("迁移中止：{key} 出现重复 id（{id}）")));
        }
    }
    Ok(rows)
}

fn digest(count: usize, data: &impl serde::Serialize) -> Result<Value> {
    let mut hash = Sha256::new();
    serde_json::to_writer(&mut hash, data)?;
    Ok(json!({"count":count,"checksum":format!("{:x}", hash.finalize())}))
}

fn map_digest(map: &Object, is_history: bool) -> Result<Value> {
    let mut pairs: Vec<_> = map.iter().collect();
    // 对齐 JavaScript Object.keys(...).sort() 的 UTF-16 顺序。
    pairs.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    let count = if is_history {
        pairs.iter().filter_map(|(_, v)| v.as_array()).map(Vec::len).sum()
    } else {
        pairs.len()
    };
    digest(count, &pairs)
}

fn achievement_digest(value: &Value) -> Result<Value> {
    let mut map = Object::new();
    if !value.is_null() {
        map.insert("state".into(), Value::String(serde_json::to_string(value)?));
    }
    map_digest(&map, false)
}

fn compare(tables: &mut Object, name: &str, before: Value, after: Value) {
    let ok = before == after;
    tables.insert(name.to_owned(), json!({"before":before,"after":after,"ok":ok}));
}

pub(super) fn migrate(db: &mut Connection, body: &Value) -> Result<Value> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let status = migration_status(&tx)?;
    if status["done"] == true {
        tx.commit()?;
        return Ok(json!({"ok":true,"alreadyDone":true,"migration":status}));
    }

    let empty = Object::new();
    let keys = body["keys"].as_object().unwrap_or(&empty);
    let source = body["source"].as_str().filter(|s| !s.is_empty()).unwrap_or("localStorage");
    let at = now();
    let mut tables = Object::new();
    let mut reserved = HashSet::from([HISTORY.to_owned(), ACHIEVEMENTS.to_owned()]);

    // 每次解析一张表，读回后立即释放。后续任一错误都由同一事务回滚。
    tx.execute("DELETE FROM trash", [])?;
    for trash in [false, true] {
        for (kind, storage_key) in TABLES {
            let (name, key) = if trash {
                (format!("trash_{kind}"), format!("postmark_trash_{kind}"))
            } else {
                (kind.to_owned(), storage_key.to_owned())
            };
            let rows = input_rows(keys, &key)?;
            reserved.insert(key);
            let table = Table { kind, trash };
            let before = digest(rows.len(), &rows)?;
            table.put(&tx, "replace", &rows)?;
            drop(rows);
            let saved = table.rows(&tx)?;
            compare(&mut tables, &name, before, digest(saved.len(), &saved)?);
        }
    }

    let mut entries = match parse(keys, HISTORY)? {
        Some(Value::Object(mut obj)) => match obj.remove("entries") {
            Some(Value::Object(map)) => map,
            _ => Object::new(),
        },
        _ => Object::new(),
    };
    for (id, items) in &entries {
        if !items.is_array() {
            return Err(Error::Invalid(format!("迁移中止：{HISTORY} 的 {id} 条目不是数组")));
        }
    }
    entries.retain(|_, items| items.as_array().is_some_and(|items| !items.is_empty()));
    write::replace_history(&tx, &entries, &at)?;
    compare(&mut tables, "record_history", map_digest(&entries, true)?, map_digest(&history(&tx)?, true)?);

    let state = parse(keys, ACHIEVEMENTS)?.unwrap_or(Value::Null);
    if !state.is_null() && !state.is_object() {
        return Err(Error::Invalid(format!("迁移中止：{ACHIEVEMENTS} 不是对象")));
    }
    write::set_achievements(&tx, &state, &at)?;
    compare(&mut tables, "achievements", achievement_digest(&state)?, achievement_digest(&achievements(&tx)?)?);

    let mut values = Object::new();
    for (key, value) in keys {
        if !reserved.contains(key) && write::valid_setting(key) && !value.is_null() {
            values.insert(key.clone(), Value::String(write::string(value)));
        }
    }
    tx.execute("DELETE FROM settings", [])?;
    write::set_settings(&tx, &values, &at)?;
    compare(&mut tables, "settings", map_digest(&values, false)?, map_digest(&settings(&tx)?, false)?);

    let bad: Vec<_> = tables.iter().filter(|(_, v)| v["ok"] != true)
        .map(|(name, _)| name.as_str()).collect();
    if !bad.is_empty() {
        return Err(Error::Internal(format!("迁移校验不一致，已回滚，原数据未改动：{}", bad.join("、"))));
    }
    tx.execute("INSERT INTO migration_reports(at,source,report) VALUES (?,?, '{}')", params![at, source])?;
    let id = tx.last_insert_rowid();
    let report = json!({"id":id,"at":at,"source":source,"schemaVersion":VERSION,"tables":tables,"ok":true});
    tx.execute("UPDATE migration_reports SET report=? WHERE id=?", params![serde_json::to_string(&report)?, id])?;
    tx.execute("INSERT INTO meta(key,value) VALUES ('migration_v1_done',?)", [&at])?;
    let status = migration_status(&tx)?;
    tx.commit()?;
    Ok(json!({"ok":true,"migration":status}))
}
