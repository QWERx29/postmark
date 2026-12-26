//! R4：与 db.js 共用同一份 SQLite 文件，数据库结构版本与首次数据导入标记相互独立。
mod http;
mod migration;
mod write;
#[cfg(test)]
mod tests;

pub(crate) use http::{connect, initial_settings, local, migrated, routes, setting_get, setting_set, Database};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Map, Value};
use std::path::Path;

const VERSION: i64 = 3;
const TABLES: [(&str, &str); 8] = [
    ("records", "postmark_records"),
    ("meters", "postmark_meter_records"),
    ("mails", "postmark_mail_items"),
    ("returns", "postmark_return_items"),
    ("wishes", "postmark_wish_items"),
    ("scenics", "postmark_scenics"),
    ("offices", "postmark_offices"),
    ("images", "postmark_images"),
];

#[derive(Debug, thiserror::Error)]
enum Error {
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Missing(String),
    #[error("{0}")]
    Internal(String),
    #[error(transparent)]
    Sql(#[from] rusqlite::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}

type Result<T> = std::result::Result<T, Error>;
type Object = Map<String, Value>;

// 从同一个 SQLite 快照读取业务表，避免多次查询之间夹入写操作。仅供阻塞线程使用。
pub(crate) fn backup_tables(state: &Database) -> anyhow::Result<Option<Value>> {
    let Ok(db) = state else { return Ok(None) };
    let mut db = db.blocking_lock();
    let tx = db.transaction()?;
    if migration_status(&tx)?["done"] != true { return Ok(None); }
    let mut tables = json!({});
    let trash = ["trash", "trashMeters", "trashMails", "trashReturns", "trashWishes", "trashScenics", "trashOffices", "trashImages"];
    for ((kind, _), name) in TABLES.into_iter().zip(trash) {
        tables[kind] = Value::Array(Table { kind, trash: false }.rows(&tx)?);
        tables[name] = Value::Array(Table { kind, trash: true }.rows(&tx)?);
    }
    tables["achievements"] = achievements(&tx)?;
    tables["history"] = json!({"v":1, "entries":history(&tx)?});
    tx.commit()?;
    Ok(Some(tables))
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn open(path: &Path) -> anyhow::Result<Connection> {
    // 数据根由外壳选定。禁止通过链接将数据库或 WAL 写到另一目录。
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        match std::fs::symlink_metadata(&name) {
            Ok(meta) => {
                #[cfg(windows)]
                let linked = {
                    use std::os::windows::fs::MetadataExt;
                    meta.file_attributes() & 0x400 != 0
                };
                #[cfg(not(windows))]
                let linked = meta.is_symlink();
                anyhow::ensure!(!linked, "数据库路径不能是链接：{}", name.to_string_lossy());
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    configure(Connection::open(path)?)
}

fn configure(mut db: Connection) -> anyhow::Result<Connection> {
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    let version = user_version(&db)?;
    anyhow::ensure!(version <= VERSION, "数据库版本 {version} 高于当前程序支持的 {VERSION}，请升级程序");
    db.pragma_update(None, "journal_mode", "WAL")?;
    db.pragma_update(None, "synchronous", "NORMAL")?;
    db.pragma_update(None, "foreign_keys", true)?;
    if version < 1 {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(include_str!("v1.sql"))?;
        tx.pragma_update(None, "user_version", 1)?;
        tx.commit()?;
    }
    if version < 2 {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(include_str!("v2.sql"))?;
        tx.pragma_update(None, "user_version", 2)?;
        tx.commit()?;
    }
    if version < 3 {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(include_str!("v3.sql"))?;
        tx.pragma_update(None, "user_version", 3)?;
        tx.commit()?;
    }
    Ok(db)
}

fn user_version(db: &Connection) -> rusqlite::Result<i64> {
    db.pragma_query_value(None, "user_version", |r| r.get(0))
}

// 动态 SQL 的标识符只能来自 TABLES，回收站类型始终作为参数绑定。
#[derive(Clone, Copy)]
struct Table {
    kind: &'static str,
    trash: bool,
}

impl Table {
    fn parse(name: &str) -> Option<Self> {
        let (kind, trash) = match name.strip_prefix("trash_") {
            Some(kind) => (kind, true),
            None => (name, false),
        };
        TABLES.into_iter().find(|(t, _)| *t == kind)
            .map(|(kind, _)| Self { kind, trash })
    }

    fn rows(self, db: &Connection) -> Result<Vec<Value>> {
        let sql = if self.trash {
            "SELECT data FROM trash WHERE kind = ? ORDER BY rowid".to_owned()
        } else {
            format!("SELECT data FROM {} ORDER BY rowid", self.kind)
        };
        let mut stmt = db.prepare(&sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(self.trash.then_some(self.kind)))?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            out.push(serde_json::from_str(&row.get::<_, String>(0)?)?);
        }
        Ok(out)
    }
}

fn history(db: &Connection) -> Result<Object> {
    let mut stmt = db.prepare("SELECT record_id, entries FROM record_history")?;
    let mut rows = stmt.query([])?;
    let mut entries = Object::new();
    while let Some(row) = rows.next()? {
        let raw: String = row.get(1)?;
        if let Ok(Value::Array(items)) = serde_json::from_str(&raw) {
            if !items.is_empty() {
                entries.insert(row.get(0)?, Value::Array(items));
            }
        }
    }
    Ok(entries)
}

fn json_or_null(raw: Option<String>) -> Value {
    raw.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or(Value::Null)
}

fn achievements(db: &Connection) -> Result<Value> {
    Ok(json_or_null(db.query_row("SELECT data FROM achievements WHERE id='state'", [], |r| r.get(0)).optional()?))
}

fn settings(db: &Connection) -> Result<Object> {
    let mut stmt = db.prepare("SELECT key,value FROM settings")?;
    let mut rows = stmt.query([])?;
    let mut values = Object::new();
    while let Some(row) = rows.next()? {
        values.insert(row.get(0)?, Value::String(row.get(1)?));
    }
    Ok(values)
}

fn migration_status(db: &Connection) -> Result<Value> {
    let at: Option<String> = db.query_row(
        "SELECT value FROM meta WHERE key='migration_v1_done'", [], |r| r.get(0)
    ).optional()?;
    let Some(at) = at else {
        return Ok(json!({"done":false,"report":null}));
    };
    let report = db.query_row("SELECT report FROM migration_reports ORDER BY id DESC LIMIT 1", [], |r| r.get(0)).optional()?;
    Ok(json!({"done":true,"at":at,"report":json_or_null(report)}))
}

fn bootstrap(db: &mut Connection) -> Result<Value> {
    let tx = db.transaction()?;
    let mut result = json!({
        "ok":true, "userVersion":user_version(&tx)?, "tables":{}, "trash":{},
        "history":{"v":1,"entries":history(&tx)?}, "achievements":achievements(&tx)?,
        "settings":settings(&tx)?, "migration":migration_status(&tx)?
    });
    for (kind, _) in TABLES {
        for trash in [false, true] {
            let group = if trash { "trash" } else { "tables" };
            result[group][kind] = Value::Array(Table { kind, trash }.rows(&tx)?);
        }
    }
    tx.commit()?;
    Ok(result)
}
