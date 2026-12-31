#![cfg_attr(windows, windows_subsystem = "windows")]

mod db;
mod files;
mod logs;
mod server;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result};
use tauri::webview::PageLoadEvent;
use tauri::window::Color;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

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

/// 主窗口内两个加载阶段的共享状态。
/// 服务句柄在后台启动完成后才放进来；窗口销毁时先置 closed 再取走句柄停服。
#[derive(Default)]
struct StartupState {
    service: Option<server::ServerHandle>,
    closed: bool,
    shown: bool,
    loaded: bool,
    navigated: bool,
    error: Option<String>,
}

fn startup_error_script(message: &str) -> String {
    format!(
        "window.startupError = {}; if (window.showStartupError) window.showStartupError();",
        serde_json::to_string(message).unwrap_or_else(|_| "\"\"".to_owned())
    )
}

fn startup_failure_message(log: &logs::Log, err: &anyhow::Error) -> String {
    let reason = format!("{err:#}");
    let status = match log.append(format!("[tauri] {reason}\n").as_bytes()) {
        Ok(()) => "日志文件".to_owned(),
        Err(e) => format!("日志写入失败（{e}）"),
    };
    format!("{reason}\n\n{status}：{}", log.path.display())
}

fn show_startup_error(app: &AppHandle, message: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(startup_error_script(message));
    }
}

/// 服务启动失败：沿用原有原因与日志路径，并让启动页停止动画、切到错误提示。
/// 若启动页还没加载完成，则把错误留在共享状态里，等页面加载完成后再显示。
fn fail_startup(app: &AppHandle, state: &Arc<Mutex<StartupState>>, log: &logs::Log, err: &anyhow::Error) {
    let message = startup_failure_message(log, err);
    let loaded = {
        let mut guard = state.lock().unwrap();
        if guard.closed {
            return;
        }
        guard.error = Some(message.clone());
        guard.loaded
    };
    if loaded {
        show_startup_error(app, &message);
    }
}

/// 在事件循环主线程处理服务启动结果。
fn finish_startup(app: &AppHandle, state: &Arc<Mutex<StartupState>>, log: &logs::Log, result: Result<server::ServerHandle>) {
    let service = match result {
        Ok(service) => service,
        Err(err) => {
            fail_startup(app, state, log, &err);
            return;
        }
    };
    let url = service.url();
    {
        let mut guard = state.lock().unwrap();
        if guard.closed {
            // 启动期间窗口已关闭：立即停服，不留监听。
            drop(guard);
            service.stop();
            return;
        }
        guard.service = Some(service);
    }
    let Some(window) = app.get_webview_window("main") else {
        let service = state.lock().unwrap().service.take();
        if let Some(service) = service {
            service.stop();
        }
        return;
    };
    let target = match url.parse::<tauri::Url>() {
        Ok(url) => url,
        Err(err) => {
            let service = state.lock().unwrap().service.take();
            if let Some(service) = service {
                service.stop();
            }
            fail_startup(app, state, log, &anyhow::anyhow!("无法解析主界面地址：{err}"));
            return;
        }
    };
    let _ = window.show();
    if let Err(err) = window.navigate(target) {
        let service = state.lock().unwrap().service.take();
        if let Some(service) = service {
            service.stop();
        }
        fail_startup(app, state, log, &anyhow::anyhow!("无法打开主界面：{err}"));
        return;
    }
    state.lock().unwrap().navigated = true;
}

/// 启动页主题尚未读取 SQLite 设置，按系统浅色 / 深色偏好给窗口和 WebView 打底，
/// 颜色与 style.css 的 --bg（#f7f8fa / #141816）一致，避免页面首次绘制前出现黑底白块。
#[cfg(windows)]
fn system_prefers_dark() -> bool {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};

    let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\0"
        .encode_utf16()
        .collect();
    let value: Vec<u16> = "AppsUseLightTheme\0".encode_utf16().collect();
    let mut light: u32 = 1;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            &mut light as *mut u32 as *mut core::ffi::c_void,
            &mut size,
        )
    };
    // 读取失败时沿用浅色，与启动页 CSS 的默认值一致。
    status == ERROR_SUCCESS && light == 0
}

#[cfg(not(windows))]
fn system_prefers_dark() -> bool {
    false
}

fn startup_background() -> Color {
    if system_prefers_dark() {
        Color(20, 24, 22, 255)
    } else {
        Color(247, 248, 250, 255)
    }
}

/// WebView2 不响应 target="_blank" 的新窗口请求，webview 内的外链点击没有反应。
/// 前端 js/external-link.js 拦截 http(s) 外链点击后调用本命令，交给系统默认浏览器打开。
/// 仅放行 http/https，避免被当成任意程序启动器。
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("仅支持打开 http/https 外部链接".to_owned());
    }
    // Windows 下 explorer 会把 http(s) URL 转交默认浏览器；CreateProcess 不经 cmd 解析，
    // URL 里的 & 等字符不会被 shell 截断，也无需处理 cmd start 的引号规则。
    std::process::Command::new("explorer")
        .arg(trimmed)
        .spawn()
        .map_err(|e| format!("无法调用系统默认浏览器：{e}"))?;
    Ok(())
}

fn main() -> Result<()> {
    #[cfg(windows)]
    if !first_instance()? {
        return Ok(());
    }
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![open_external])
        .setup(|app| {
            let local = server::normalize_resource_dir(&app.path().app_local_data_dir()?);
            let mut log = logs::Log::new(&local.join("data"), layout("logs="));
            let prepared = (|| -> Result<(PathBuf, PathBuf)> {
                let data = server::normalize_resource_dir(&data_root(&local)?);
                log = logs::Log::new(&data, layout("logs="));
                log.append(b"\n[tauri] Starting server\n").context("无法写入服务日志")?;
                let resources = server::normalize_resource_dir(&app.path().resource_dir()?);
                Ok((data, resources))
            })();
            let profile = match &prepared {
                Ok((data, _)) => Some(data.join(layout("webview="))),
                Err(_) => None,
            };
            let (init, startup_error) = match &prepared {
                Ok(_) => ("window.__POSTMARK_TAURI__ = true;".to_owned(), None),
                Err(err) => {
                    let message = startup_failure_message(&log, err);
                    let init = format!(
                        "window.__POSTMARK_TAURI__ = true; window.startupError = {};",
                        serde_json::to_string(&message)?
                    );
                    (init, Some(message))
                }
            };
            let state = Arc::new(Mutex::new(StartupState { error: startup_error, ..StartupState::default() }));
            app.manage(state.clone());
            let page_state = state.clone();
            let background = startup_background();
            // 先建主窗口并加载本地启动页，服务初始化放到后台线程，避免阻塞窗口绘制。
            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .initialization_script(&init)
                .title("新一代集邮管理系统")
                .inner_size(1400.0, 900.0)
                .min_inner_size(1024.0, 700.0)
                .maximized(true)
                .center()
                .visible(false)
                .background_color(background)
                .on_page_load(move |window, payload| {
                    let (show, message) = {
                        let mut guard = page_state.lock().unwrap();
                        if guard.closed || guard.navigated {
                            return;
                        }
                        let event = payload.event();
                        let mut show = false;
                        if !guard.shown
                            && (event == PageLoadEvent::Finished
                                || (event == PageLoadEvent::Started && guard.error.is_none()))
                        {
                            guard.shown = true;
                            show = true;
                        }
                        let mut message = None;
                        if event == PageLoadEvent::Finished {
                            guard.loaded = true;
                            message = guard.error.clone();
                        }
                        (show, message)
                    };
                    if show {
                        let _ = window.show();
                    }
                    if let Some(message) = message {
                        let _ = window.eval(startup_error_script(&message));
                    }
                });
            if let Some(webview) = profile {
                std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview);
                window = window.data_directory(webview);
            } else {
                window = window.incognito(true);
            }
            window.build().context("创建主窗口失败")?;
            if let Ok((data, resources)) = prepared {
                let app_handle = app.handle().clone();
                let finish_state = state.clone();
                let start_log = log.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let result = server::start(&start_log, &data, &resources);
                    let finish_log = start_log.clone();
                    let finish_app = app_handle.clone();
                    let _ = app_handle.run_on_main_thread(move || {
                        finish_startup(&finish_app, &finish_state, &finish_log, result);
                    });
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // 只在主窗口确实销毁后停服，避免取消关闭时断开服务。
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                if let Some(state) = window.try_state::<Arc<Mutex<StartupState>>>() {
                    let service = {
                        let mut guard = state.lock().unwrap();
                        guard.closed = true;
                        guard.service.take()
                    };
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
