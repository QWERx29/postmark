#![cfg_attr(windows, windows_subsystem = "windows")]

mod db;
mod files;
mod logs;
mod server;

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

fn data_root(local: &Path) -> Result<PathBuf> {
    if let Some(dir) = std::env::var_os("POSTMARK_DATA_DIR").filter(|p| !p.is_empty()) {
        let root = std::env::current_dir()?.join(dir);
        std::fs::create_dir_all(&root)?;
        return Ok(root.canonicalize()?);
    }
    let exe = std::env::current_exe()?;
    let program = exe.parent().context("无法确定程序目录")?;
    let portable = program.join("data");
    // NSIS 安装及开发构建沿用应用数据根，避免旧库被空库遮蔽。
    if cfg!(debug_assertions) || program.join("uninstall.exe").is_file() {
        return Ok(local.join("data"));
    }
    if std::fs::create_dir_all(&portable).is_ok() {
        let probe = portable.join(format!(".write-{}", std::process::id()));
        if std::fs::File::create_new(&probe).is_ok() {
            std::fs::remove_file(probe)?;
            return Ok(portable);
        }
    }
    Ok(local.join("data"))
}

#[cfg(windows)]
fn first_instance() -> Result<bool> {
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_ALREADY_EXISTS},
        System::Threading::CreateMutexW,
    };
    let name: Vec<u16> = "Local\\com.postmark.system\0".encode_utf16().collect();
    // 保留句柄直到进程退出，Windows 会在异常退出后自动释放。
    unsafe {
        let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if handle.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(GetLastError() != ERROR_ALREADY_EXISTS)
    }
}

fn layout(key: &str) -> &'static str {
    include_str!("../../data-layout.conf").lines()
        .find_map(|line| line.strip_prefix(key)).expect("缺少目录配置")
}

fn main() -> Result<()> {
    #[cfg(windows)]
    if !first_instance()? {
        return Ok(());
    }
    tauri::Builder::default()
        .setup(|app| {
            let local = server::normalize_resource_dir(&app.path().app_local_data_dir()?);
            let mut log = logs::Log::new(&local.join("data"), layout("logs="));
            let mut profile = None;
            let startup = (|| -> Result<server::ServerHandle> {
                let data = server::normalize_resource_dir(&data_root(&local)?);
                log = logs::Log::new(&data, layout("logs="));
                log.append(b"\n[tauri] Starting server\n").context("无法写入服务日志")?;
                let resources = server::normalize_resource_dir(&app.path().resource_dir()?);
                let service = server::start(&log, &data, &resources)?;
                profile = Some(data.join(layout("webview=")));
                Ok(service)
            })();

            let (url, init) = match startup {
                Ok(service) => {
                    let url = WebviewUrl::External(service.url().parse()?);
                    app.manage(std::sync::Mutex::new(Some(service)));
                    (url, "window.__POSTMARK_TAURI__ = true;".to_owned())
                }
                Err(err) => {
                    let reason = format!("{err:#}");
                    let status = match log.append(format!("[tauri] {reason}\n").as_bytes()) {
                        Ok(()) => "日志文件".to_owned(),
                        Err(e) => format!("日志写入失败（{e}）"),
                    };
                    let message = format!("{reason}\n\n{status}：{}", log.path.display());
                    (WebviewUrl::App("index.html".into()),
                     format!("window.startupError = {};", serde_json::to_string(&message)?))
                }
            };
            let mut window = WebviewWindowBuilder::new(app, "main", url)
                .initialization_script(&init)
                .title("新一代集邮管理系统")
                .inner_size(1400.0, 900.0)
                .min_inner_size(1024.0, 700.0)
                .maximized(true)
                .center();
            if let Some(webview) = profile {
                std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview);
                window = window.data_directory(webview);
            } else {
                window = window.incognito(true);
            }
            window.build().context("创建主窗口失败")?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // 只在主窗口确实销毁后停服，避免取消关闭时断开服务。
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                if let Some(state) = window.try_state::<std::sync::Mutex<Option<server::ServerHandle>>>() {
                    let service = state.lock().unwrap().take();
                    if let Some(service) = service {
                        service.stop();
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .context("Tauri 应用启动失败")?;
    Ok(())
}
