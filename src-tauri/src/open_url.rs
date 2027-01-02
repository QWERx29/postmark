/// 用系统默认程序打开 http(s) 外链。
///
/// 之前用 `rundll32 url.dll,FileProtocolHandler`：`Command::spawn()` 只能确认
/// rundll32 进程创建成功，它随后打不开浏览器也会返回成功，前端拿不到失败原因。
/// 这里改用 ShellExecuteW，返回值直接反映系统是否接受了打开请求。
pub fn open_external_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("仅支持打开 http/https 外部链接".to_owned());
    }

    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;

        fn wide(value: &str) -> Vec<u16> {
            value.encode_utf16().chain(std::iter::once(0)).collect()
        }

        let operation = wide("open");
        let file = wide(trimmed);
        // SW_SHOWNORMAL = 1；参数全部走宽字符指针，不经过 shell 命令行解析。
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                operation.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        let code = result as usize;
        if code > 32 {
            Ok(())
        } else {
            Err(format!("无法打开系统默认浏览器（ShellExecuteW 返回 {code}）"))
        }
    }

    #[cfg(not(windows))]
    {
        Err("仅 Windows 桌面版支持从应用内打开外部链接".to_owned())
    }
}
