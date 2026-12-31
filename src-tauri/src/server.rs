//! 只把本进程实际持有的监听地址交给 WebView。固定来源以保留浏览器数据。
use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result};
use axum::{response::{Html, IntoResponse}, routing::{get, post}, Router};
use tauri::async_runtime;
use tokio::net::{TcpListener, TcpSocket};
use tokio::sync::oneshot;

const ADDRESS: SocketAddr = SocketAddr::V4(std::net::SocketAddrV4::new(Ipv4Addr::LOCALHOST, 19876));

pub fn normalize_resource_dir(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    p.to_path_buf()
}

// Windows 允许其他进程通过 SO_REUSEADDR 抢占普通监听，须在 bind 前设置独占。
#[cfg(windows)]
fn exclusive(socket: &TcpSocket) -> io::Result<()> {
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Networking::WinSock::{
        setsockopt, WSAGetLastError, SOCKET_ERROR, SOL_SOCKET, SO_EXCLUSIVEADDRUSE,
    };

    let enabled = 1i32;
    // SAFETY: socket 与四字节 BOOL 在同步 setsockopt 调用期间均有效。
    unsafe {
        if setsockopt(
            socket.as_raw_socket() as _,
            SOL_SOCKET,
            SO_EXCLUSIVEADDRUSE,
            std::ptr::from_ref(&enabled).cast(),
            std::mem::size_of_val(&enabled) as i32,
        ) == SOCKET_ERROR {
            return Err(io::Error::from_raw_os_error(WSAGetLastError()));
        }
    }
    Ok(())
}

fn listen(address: SocketAddr) -> io::Result<TcpListener> {
    let socket = TcpSocket::new_v4()?;
    #[cfg(windows)]
    exclusive(&socket)?;
    // 不先探测再释放，也不向占用者发 HTTP 请求。绑定成功后直接移交同一套接字。
    socket.bind(address)?;
    socket.listen(128)
}

fn routes() -> Router {
    Router::new()
        .route("/status.html", get(|| async { Html(include_str!("status.html")) }))
        .route("/api/open-external", post(open_external_handler))
}

/// WebView2 不响应 target="_blank" 的新窗口请求，前端 js/external-link.js 拦截外链后
/// 改调本路由，由 Rust 端交给系统默认浏览器。页面由本服务同源提供
/// （http://127.0.0.1:19876），走 HTTP 而非 Tauri IPC：Tauri 把 navigate 后的 http
/// 来源视为「远程」，对自定义命令 open_external 返回 "not allowed by ACL"
/// （src-tauri 无 capability 放行远程来源），故外链改走这里。
async fn open_external_handler(request: axum::extract::Request) -> axum::response::Response {
    // 与数据库接口一致：只接受本机同源请求。
    if !crate::db::local(request.headers()) {
        return (axum::http::StatusCode::FORBIDDEN, "只接受本机同源请求").into_response();
    }
    let bytes = match axum::body::to_bytes(request.into_body(), 4096).await {
        Ok(b) => b,
        Err(_) => return (axum::http::StatusCode::BAD_REQUEST, "请求体过大").into_response(),
    };
    let url = String::from_utf8_lossy(&bytes).trim().to_string();
    let lower = url.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return (axum::http::StatusCode::BAD_REQUEST, "仅支持打开 http/https 外部链接").into_response();
    }
    // Windows 下 explorer 会把 http(s) URL 转交默认浏览器；CreateProcess 不经 cmd 解析，
    // URL 里的 & 等字符不会被 shell 截断。
    match std::process::Command::new("explorer").arg(&url).spawn() {
        Ok(_) => axum::http::StatusCode::OK.into_response(),
        Err(e) => (axum::http::StatusCode::INTERNAL_SERVER_ERROR, format!("无法调用系统默认浏览器：{e}")).into_response(),
    }
}

pub struct ServerHandle {
    shutdown: oneshot::Sender<()>,
    task: async_runtime::JoinHandle<io::Result<()>>,
    log: crate::logs::Log,
}

impl ServerHandle {
    pub fn url(&self) -> String {
        format!("http://{ADDRESS}")
    }

    pub fn stop(mut self) {
        let _ = self.shutdown.send(());
        let message = async_runtime::block_on(async {
            match tokio::time::timeout(Duration::from_secs(2), &mut self.task).await {
                Ok(Ok(Ok(()))) => "[http] stopped\n".to_owned(),
                Ok(Ok(Err(e))) => format!("[http] 服务错误：{e}\n"),
                Ok(Err(e)) => format!("[http] 任务异常：{e}\n"),
                Err(_) => {
                    self.task.abort();
                    "[http] 关闭超时，已取消监听任务\n".to_owned()
                }
            }
        });
        let _ = self.log.append(message.as_bytes());
    }
}

async fn serve(listener: TcpListener, app: Router, shutdown: oneshot::Receiver<()>) -> io::Result<()> {
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            // 启动途中窗口创建失败时，发送端随句柄释放也会触发停服。
            let _ = shutdown.await;
        })
        .await
}

pub fn start(log: &crate::logs::Log, data: &Path, resources: &Path) -> Result<ServerHandle> {
    let runtime = async_runtime::handle();
    let _guard = runtime.inner().enter();
    let listener = listen(ADDRESS).map_err(|e| {
        let hint = match e.kind() {
            io::ErrorKind::AddrInUse => "端口已被占用。请先退出旧版集邮管理系统或关闭占用该端口的程序。",
            io::ErrorKind::PermissionDenied => "系统拒绝绑定。请检查其他程序的独占监听、系统保留端口及网络权限。",
            _ => "无法启动本地 HTTP 服务。",
        };
        anyhow::Error::new(e).context(format!("{ADDRESS} {hint}"))
    })?;
    // 先独占监听，再打开数据库。端口冲突时不触碰业务库。
    let app = application(log, data, resources)?;
    log.append(format!("[http] listening on {ADDRESS}\n").as_bytes())
        .context("无法写入服务日志")?;
    let (shutdown, receiver) = oneshot::channel();
    let task = runtime.spawn(serve(listener, app, receiver));
    Ok(ServerHandle { shutdown, task, log: log.clone() })
}

fn application(log: &crate::logs::Log, data: &Path, resources: &Path) -> Result<Router> {
    let files = crate::files::Paths::prepare(data, resources)?;
    let db = crate::db::connect(&files.db, log);
    Ok(routes()
        .merge(crate::db::routes(db.clone()))
        .merge(crate::files::routes(files, db)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    // 只编入测试目标。前端脚本用独立目录和回环端口，父进程退出时管道关闭。
    #[test]
    #[ignore = "由 scripts/lib/rust-test.js 启动"]
    fn frontend_fixture() -> Result<()> {
        let dir = PathBuf::from(std::env::var("POSTMARK_TEST_SITE")?);
        let data = PathBuf::from(std::env::var("POSTMARK_DATA_DIR")?);
        let port = std::env::var("POSTMARK_TEST_PORT")?.parse::<u16>()?;
        let log = crate::logs::Log::new(&data, crate::layout("logs="));
        async_runtime::block_on(async {
            let listener = listen((Ipv4Addr::LOCALHOST, port).into())?;
            let app = application(&log, &data, &dir)?;
            let (tx, rx) = oneshot::channel();
            std::thread::spawn(move || {
                let _ = std::io::stdin().read_line(&mut String::new());
                let _ = tx.send(());
            });
            println!("POSTMARK_READY={}", listener.local_addr()?.port());
            serve(listener, app, rx).await?;
            Ok(())
        })
    }

    #[test]
    fn rust_routes_serve_static_data_and_reject_traversal() -> Result<()> {
        async_runtime::block_on(async {
            let temp = std::env::temp_dir().join(format!("postmark-http-{}", uuid::Uuid::new_v4()));
            let data = temp.join("data");
            std::fs::create_dir_all(&data)?;
            let log = crate::logs::Log::new(&data, crate::layout("logs="));
            let app = application(&log, &data, Path::new(env!("CARGO_MANIFEST_DIR")))?;
            let socket = listen((Ipv4Addr::LOCALHOST, 0).into())?;
            let addr = socket.local_addr()?;
            let (tx, rx) = oneshot::channel();
            let task = tokio::spawn(serve(socket, app, rx));
            let client = reqwest::Client::builder().no_proxy().build()?;
            for (route, status) in [
                ("/", 200), ("/css/style.css", 200), ("/js/app.js", 200),
                ("/geo/110000_full.json", 200), ("/api/crawl/provinces", 200),
                ("/api/base-files", 200), ("/api/images/config", 200),
                ("/server.js", 404), ("/base/..%2findex.html", 403),
                ("/output/..%2fpostmark.db", 403),
            ] {
                let res = client.get(format!("http://{addr}{route}")).send().await?;
                assert_eq!(res.status().as_u16(), status, "{route}");
                if route == "/api/crawl/provinces" {
                    assert!(res.text().await?.contains("北京"));
                }
            }
            drop(client);
            let _ = tx.send(());
            task.await??;
            std::fs::remove_dir_all(temp)?;
            Ok(())
        })
    }

    #[test]
    fn exclusive_listener_releases_on_shutdown() {
        async_runtime::block_on(async {
            let listener = listen((Ipv4Addr::LOCALHOST, 0).into()).unwrap();
            let addr = listener.local_addr().unwrap();
            let error = listen(addr).unwrap_err();
            assert!(matches!(error.kind(), io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied));

            let (tx, rx) = oneshot::channel();
            let task = tokio::spawn(serve(listener, routes(), rx));
            let response = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(3))
                .build().unwrap().get(format!("http://{addr}/status.html")).send().await.unwrap();
            assert_eq!(response.status(), 200);
            assert!(response.text().await.unwrap().contains("服务已启动"));
            tx.send(()).unwrap();
            tokio::time::timeout(Duration::from_secs(3), task).await.unwrap().unwrap().unwrap();
            drop(listen(addr).unwrap());
        });
    }

    #[test]
    #[ignore = "仅在确认固定端口已有监听时手动执行"]
    fn occupied_fixed_port_is_rejected() {
        async_runtime::block_on(async {
            let error = listen(ADDRESS).unwrap_err();
            eprintln!("{ADDRESS}: {error}");
            assert!(matches!(error.kind(), io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied));
        });
    }
}
