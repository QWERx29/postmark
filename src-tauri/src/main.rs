// 发布版不弹控制台窗口；调试版保留，方便看 Node 服务器的日志。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! 新一代集邮管理系统 — Tauri 2 外壳
//! ====================================
//! 职责刻意压到最小：拉起已存在的 Node 服务器，然后把窗口指向它。
//! 之所以能这么薄，是因为服务器逻辑早已从 Electron 的 main.js 抽到 server.js，
//! 与外壳完全解耦 —— 换外壳不需要碰任何业务代码。
//!
//! 窗口加载的是 **http://127.0.0.1:19876**，而不是 Tauri 的自定义协议。
//! 这一点是刚需：Local Storage 按 origin 隔离，只有让页面跑在真正的
//! http://127.0.0.1:19876 上，既有记录才是可见的；用 tauri:// 之类的
//! 自定义协议会得到另一个 origin，数据会"变成空的"。

mod server;

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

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

fn main() -> Result<()> {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle();

            let local = server::normalize_resource_dir(&handle.path().app_local_data_dir()?);
            let data = server::normalize_resource_dir(&data_root(&local)?);
            let resource_dir = server::normalize_resource_dir(&handle.path().resource_dir()?);
            let profile = include_str!("../../data-layout.conf")
                .lines().find_map(|line| line.strip_prefix("webview="))
                .context("缺少 WebView 缓存路径")?;
            let webview = data.join(profile);
            let server = server::start(&resource_dir, &data, &local)?;
            std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview);
            println!(
                "[tauri] 服务器{}: {}",
                if server.reused() { "（复用已有实例）" } else { "" },
                server.url()
            );

            // ---- 建窗口 ----
            let url = server.url();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.parse()?))
                .data_directory(webview)
                .title("新一代集邮管理系统")
                .inner_size(1400.0, 900.0)
                .min_inner_size(1024.0, 700.0)
                // 启动即最大化；inner_size 只是还原时的窗口尺寸
                .maximized(true)
                .center()
                .build()
                .map_err(|err| {
                    eprintln!("[tauri] 创建主窗口失败：{err:?}");
                    err
                })
                .context("创建主窗口失败")?;

            // 交给 Tauri 托管：应用退出时 ServerHandle::drop 会结束 node 进程。
            app.manage(server);

            Ok(())
        })
        .run(tauri::generate_context!())
        .context("Tauri 应用启动失败")?;

    Ok(())
}
