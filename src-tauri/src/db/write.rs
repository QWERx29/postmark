use super::*;
use rusqlite::params;
use std::collections::{HashMap, HashSet};

pub(super) fn valid_setting(key: &str) -> bool {
    key != "postmark_db_disabled" && key.strip_prefix("postmark_").is_some_and(|s| {
        !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}

// 与旧客户端 String(value) 的常用输入保持一致。设置值在 SQLite 中始终存字符串。
pub(super) fn string(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Object(_) => "[object Object]".into(),
        Value::Array(items) => items.iter()
            .map(|v| if v.is_null() { String::new() } else { string(v) })
            .collect::<Vec<_>>().join(","),
        Value::Number(n) if n.is_f64() => n.as_f64().unwrap().to_string(),
        _ => value.to_string(),
    }
}

impl Table {
    pub(super) fn put(self, db: &Connection, action: &str, rows: &[Value]) -> Result<()> {
        let name = if self.trash { format!("trash_{}", self.kind) } else { self.kind.to_owned() };
        if action == "replace" {
            if self.trash {
                db.execute("DELETE FROM trash WHERE kind=?", [self.kind])?;
            } else {
                db.execute(&format!("DELETE FROM {}", self.kind), [])?;
            }
        }
        let mut sql = if self.trash {
            "INSERT INTO trash(id,data,kind) VALUES (?1,?2,?3)".to_owned()
        } else {
            format!("INSERT INTO {}(id,data) VALUES (?1,?2)", self.kind)
        };
        if action == "upsert" {
            sql.push_str(" ON CONFLICT DO UPDATE SET data=excluded.data");
        }
        let mut stmt = db.prepare(&sql)?;
        let mut seen = HashSet::new();
        for row in rows {
            if !row.is_object() {
                return Err(Error::Invalid(format!("{name} 的数据行不是对象")));
            }
            let id = row["id"].as_str().filter(|s| !s.is_empty())
                .ok_or_else(|| Error::Invalid(format!("{name} 的数据行缺少 id")))?;
            if action == "replace" && !seen.insert(id) {
                return Err(Error::Invalid(format!("{name} 出现重复 id: {id}")));
            }
            let data = serde_json::to_string(row)?;
            if self.trash {
                stmt.execute(params![id, data, self.kind])?;
            } else {
                stmt.execute(params![id, data])?;
            }
        }
        Ok(())
    }

    fn delete(self, db: &Connection, ids: &[Value]) -> Result<()> {
        let sql = if self.trash {
            "DELETE FROM trash WHERE id=?1 AND kind=?2".to_owned()
        } else {
            format!("DELETE FROM {} WHERE id=?1", self.kind)
        };
        let mut stmt = db.prepare(&sql)?;
        for id in ids {
            if self.trash {
                stmt.execute(params![string(id), self.kind])?;
            } else {
                stmt.execute([string(id)])?;
            }
        }
        Ok(())
    }
}

pub(super) fn replace_history(db: &Connection, entries: &Object, at: &str) -> Result<()> {
    db.execute("DELETE FROM record_history", [])?;
    let mut stmt = db.prepare("INSERT INTO record_history(record_id,entries,updated_at) VALUES (?,?,?)")?;
    for (id, items) in entries {
        if items.as_array().is_some_and(|items| !items.is_empty()) {
            stmt.execute(params![id, serde_json::to_string(items)?, at])?;
        }
    }
    Ok(())
}

pub(super) fn set_achievements(db: &Connection, value: &Value, at: &str) -> Result<usize> {
    if value.is_null() {
        db.execute("DELETE FROM achievements", [])?;
        return Ok(0);
    }
    if !value.is_object() {
        return Err(Error::Invalid("achievements 的状态必须是对象".into()));
    }
    db.execute("INSERT INTO achievements(id,data,updated_at) VALUES ('state',?,?)
        ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at",
        params![serde_json::to_string(value)?, at])?;
    Ok(1)
}

pub(super) fn set_settings(db: &Connection, values: &Object, at: &str) -> Result<()> {
    let mut put = db.prepare("INSERT INTO settings(key,value,updated_at) VALUES (?,?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")?;
    let mut del = db.prepare("DELETE FROM settings WHERE key=?")?;
    for (key, value) in values {
        if !valid_setting(key) {
            return Err(Error::Invalid(format!("非法的设置键: {key}")));
        }
        if value.is_null() {
            del.execute([key])?;
        } else {
            put.execute(params![key, string(value), at])?;
        }
    }
    Ok(())
}

fn apply(db: &Connection, op: &Value) -> Result<Value> {
    if !op.is_object() {
        return Err(Error::Invalid("无效的写操作".into()));
    }
    let table = op["table"].as_str().unwrap_or("");
    let action = op["op"].as_str().unwrap_or("");
    let count = match table {
        // 核验结果可能来自较早打开的页面。持写事务逐条比对原版本，禁止覆盖新编辑或复活已删记录。
        "records" if action == "update-if-unchanged" => {
            let rows = op["rows"].as_array().ok_or_else(|| Error::Invalid("缺少待更新记录".into()))?;
            let expected = op["expected"].as_array().filter(|v| v.len() == rows.len())
                .ok_or_else(|| Error::Invalid("缺少对应的原记录".into()))?;
            let mut read = db.prepare("SELECT data FROM records WHERE id=?")?;
            let mut update = db.prepare("UPDATE records SET data=? WHERE id=?")?;
            for (row, old) in rows.iter().zip(expected) {
                let id = row["id"].as_str().filter(|id| !id.is_empty())
                    .ok_or_else(|| Error::Invalid("待更新记录缺少 id".into()))?;
                let raw = read.query_row([id], |r| r.get::<_, String>(0)).optional()?;
                if old["id"] != id || json_or_null(raw) != *old {
                    return Err(Error::Invalid(format!("记录 {id} 已变化或被删除，请重新载入数据后核验")));
                }
                update.execute(params![serde_json::to_string(row)?, id])?;
            }
            rows.len()
        }
        "history" => {
            if !matches!(action, "replace" | "set") {
                return Err(Error::Invalid("history 只支持 replace".into()));
            }
            replace_history(db, op["entries"].as_object().unwrap_or(&Object::new()), &now())?;
            return Ok(json!({"table":table,"op":"replace"}));
        }
        "achievements" if action == "set" => set_achievements(db, &op["value"], &now())?,
        "settings" if action == "set" => {
            let values = op["values"].as_object().ok_or_else(|| Error::Invalid("settings.values 必须是对象".into()))?;
            set_settings(db, values, &now())?;
            values.len()
        }
        "achievements" | "settings" => return Err(Error::Invalid(format!("{table} 只支持 set"))),
        _ => {
            let target = Table::parse(table).ok_or_else(|| Error::Invalid(format!("未知的数据表: {table}")))?;
            if action == "delete" {
                let ids = op["ids"].as_array().map(Vec::as_slice).unwrap_or_default();
                target.delete(db, ids)?;
                ids.len()
            } else if matches!(action, "replace" | "upsert") || (action == "insert" && !target.trash) {
                let rows = op["rows"].as_array().map(Vec::as_slice).unwrap_or_default();
                target.put(db, action, rows)?;
                rows.len()
            } else {
                return Err(Error::Invalid(format!("不支持的写操作: {action}")));
            }
        }
    };
    Ok(json!({"table":table,"op":action,"count":count}))
}

// 取生成列的旧值。提交前检查最终状态，允许同批先写引用再写目标，
// 旧库中的悬空关系以及只删除目标的操作均不被追溯拒绝。
const REFS: [(&str, &str, &str, &str); 4] = [
    ("records", "wish_id", "wishId", "wishes"),
    ("mails", "wish_id", "wishId", "wishes"),
    ("wishes", "mail_id", "mailId", "mails"),
    ("wishes", "record_id", "recordId", "records"),
];

fn references(db: &Connection, table: &str, column: &str) -> Result<HashMap<String, String>> {
    let mut stmt = db.prepare(&format!("SELECT id,{column} FROM {table} WHERE {column} <> ''"))?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn transaction(db: &mut Connection, payload: &Value) -> Result<Value> {
    let ops = payload["ops"].as_array().ok_or_else(|| Error::Invalid("ops 必须是数组".into()))?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let check_refs = ops.iter().any(|op| matches!(op["table"].as_str(), Some("records" | "mails" | "wishes")));
    let mut before = Vec::new();
    if check_refs {
        for (table, column, _, _) in REFS {
            before.push(references(&tx, table, column)?);
        }
    }
    let results = ops.iter().map(|op| apply(&tx, op)).collect::<Result<Vec<_>>>()?;
    for ((table, column, field, target), old) in REFS.into_iter().zip(before) {
        let mut stmt = tx.prepare(&format!(
            "SELECT s.id,s.{column} FROM {table} s LEFT JOIN {target} t ON t.id=s.{column}
             WHERE s.{column} <> '' AND t.id IS NULL"
        ))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let value: String = row.get(1)?;
            if old.get(&id) != Some(&value) {
                return Err(Error::Invalid(format!(
                    "引用校验失败：{table}.{field} 指向不存在的 {target} 记录（{id} → {value}）"
                )));
            }
        }
    }
    tx.commit()?;
    Ok(json!({"ok":true,"results":results}))
}
