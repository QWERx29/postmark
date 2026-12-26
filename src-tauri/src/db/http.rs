use super::*;
use axum::{
    body::{to_bytes, Bytes},
    extract::{Path as RoutePath, Request, State},
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use std::{collections::HashMap, sync::Arc};
use tokio::sync::Mutex;

// 一个数据库连接。等待连接时让出 Tokio 工作线程，持锁的 SQLite 操作在阻塞线程执行。
pub(crate) type Database = std::result::Result<Arc<Mutex<Connection>>, Arc<str>>;

pub(crate) fn connect(path: &Path, log: &crate::logs::Log) -> Database {
    open(path).map(|db| Arc::new(Mutex::new(db))).map_err(|e| {
        let _ = log.append(format!("[db] 打开数据库失败：{e:#}\n").as_bytes());
        Arc::from(format!("{e:#}"))
    })
}

pub(crate) async fn initial_settings(state: &Database) -> Value {
    let Ok(db) = state else { return json!({}) };
    let db = db.clone().lock_owned().await;
    tokio::task::spawn_blocking(move || Value::Object(settings(&db).unwrap_or_default()))
        .await.unwrap_or_else(|_| json!({}))
}

/// 读取单个设置项。数据库不可用或键不存在时返回 None。
pub(crate) async fn setting_get(state: &Database, key: &str) -> Option<String> {
    let Ok(db) = state else { return None };
    let db = db.clone().lock_owned().await;
    let key = key.to_owned();
    tokio::task::spawn_blocking(move || settings(&db).ok()?.get(&key)
        .and_then(|v| v.as_str()).map(String::from))
        .await.ok().flatten()
}

/// 写入单个设置项（UPSERT，值为空串时删除该行）。
pub(crate) async fn setting_set(state: &Database, key: &str, value: &str) -> anyhow::Result<()> {
    let Ok(db) = state else { anyhow::bail!("数据库不可用") };
    let db = db.clone().lock_owned().await;
    let key = key.to_owned();
    let value = value.to_owned();
    tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let mut values = Map::new();
        values.insert(key, Value::String(value));
        write::set_settings(&db, &values, &now())?;
        Ok(())
    }).await?
}

pub(crate) fn migrated(state: &Database) -> bool {
    let Ok(db) = state else { return false };
    migration_status(&db.blocking_lock()).is_ok_and(|s| s["done"] == true)
}

pub(crate) fn routes(state: Database) -> Router {
    Router::new()
        .route("/api/db/", any(handler))
        .route("/api/db/{*path}", any(handler))
        .with_state(state)
}

pub(crate) fn local(headers: &HeaderMap) -> bool {
    let Some(host) = headers.get(header::HOST).and_then(|h| h.to_str().ok()) else {
        return false;
    };
    let Ok(authority) = host.parse::<axum::http::uri::Authority>() else {
        return false;
    };
    if host.contains('@') || !matches!(authority.host().to_ascii_lowercase().as_str(), "localhost" | "127.0.0.1" | "[::1]") {
        return false;
    }
    for name in [header::ORIGIN, header::REFERER] {
        let Some(raw) = headers.get(name) else { continue };
        let Ok(value) = raw.to_str() else { return false };
        if value.is_empty() { continue; }
        let Ok(url) = tauri::Url::parse(value) else { return false };
        let Some(name) = url.host_str() else { return false };
        return match url.port() {
            Some(port) => format!("{name}:{port}") == host,
            None => name == host,
        };
    }
    true
}

fn response(status: StatusCode, value: Value) -> Response {
    (status, [
        (header::CONTENT_TYPE, "application/json; charset=utf-8"),
        (header::CACHE_CONTROL, "no-store"),
    ], value.to_string()).into_response()
}

fn failure(status: StatusCode, error: impl ToString) -> Response {
    response(status, json!({"ok":false,"error":error.to_string()}))
}

async fn handler(
    State(state): State<Database>,
    RoutePath(params): RoutePath<HashMap<String, String>>,
    request: Request,
) -> Response {
    let method = request.method().clone();
    if method != Method::GET && method != Method::POST {
        return (StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed").into_response();
    }
    if !local(request.headers()) {
        return failure(StatusCode::FORBIDDEN, "数据库接口只接受本机同源请求");
    }
    let db = match state {
        Ok(db) => db,
        Err(e) => return failure(StatusCode::SERVICE_UNAVAILABLE, e),
    };
    let path = params.get("path").cloned().unwrap_or_default();
    let limit = match (method.as_str(), path.as_str()) {
        ("POST", "tx") => 64,
        ("POST", "migrate") => 128,
        ("GET", "bootstrap" | "migration") => 0,
        ("GET", name) if name.starts_with("table/") => 0,
        _ => return failure(StatusCode::NOT_FOUND, format!("未知的数据库接口: /api/db/{path}")),
    };
    let body = if limit == 0 {
        Bytes::new()
    } else {
        match to_bytes(request.into_body(), limit * 1024 * 1024).await {
            Ok(bytes) => bytes,
            Err(_) => return failure(StatusCode::PAYLOAD_TOO_LARGE, format!("请求体过大（上限 {limit} MB）")),
        }
    };

    let mut db = db.lock_owned().await;
    let task = tokio::task::spawn_blocking(move || {
        let result = dispatch(&mut db, &path, &body);
        drop(db);
        match result {
            Ok(value) => response(StatusCode::OK, value),
            Err(e) => {
                let status = match &e {
                    Error::Invalid(_) => StatusCode::BAD_REQUEST,
                    Error::Missing(_) => StatusCode::NOT_FOUND,
                    _ => StatusCode::INTERNAL_SERVER_ERROR,
                };
                failure(status, e)
            }
        }
    });
    match task.await {
        Ok(response) => response,
        Err(e) => failure(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

fn dispatch(db: &mut Connection, path: &str, body: &[u8]) -> Result<Value> {
    match path {
        "bootstrap" => bootstrap(db),
        "migration" => Ok(json!({"ok":true,"migration":migration_status(db)?,"userVersion":user_version(db)?})),
        "tx" | "migrate" => {
            let raw = String::from_utf8_lossy(body);
            let text = raw.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
            let payload = if text.is_empty() {
                json!({})
            } else {
                serde_json::from_str(text).map_err(|_| Error::Invalid("请求体不是合法 JSON".into()))?
            };
            if path == "tx" {
                write::transaction(db, &payload)
            } else {
                migration::migrate(db, &payload)
            }
        }
        _ => {
            let name = path.strip_prefix("table/").unwrap_or("");
            let table = Table::parse(name).ok_or_else(|| Error::Missing(format!("未知的数据表: {name}")))?;
            let mut response = json!({"ok":true,"table":name});
            response["rows"] = Value::Array(table.rows(db)?);
            Ok(response)
        }
    }
}
