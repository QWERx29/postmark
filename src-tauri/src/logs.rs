use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const LIMIT: u64 = 2 * 1024 * 1024;
const ARCHIVES: usize = 4;

#[derive(Clone)]
pub struct Log {
    pub path: PathBuf,
    root: PathBuf,
    lock: Arc<Mutex<()>>,
}

impl Log {
    pub fn new(root: &Path, dir: &str) -> Self {
        Self {
            root: root.to_owned(),
            path: root.join(dir).join("server.log"),
            lock: Arc::default(),
        }
    }

    // HTTP 任务与外壳共用一把锁。每次写完关闭文件，允许 Windows 重命名。
    pub fn append(&self, bytes: &[u8]) -> io::Result<()> {
        let _guard = self.lock.lock().unwrap();
        // 不能沿联接写到数据根之外。
        for path in self.path.ancestors().take_while(|p| *p != self.root.as_path()) {
            if let Ok(meta) = path.symlink_metadata() {
                #[cfg(windows)]
                let linked = {
                    use std::os::windows::fs::MetadataExt;
                    meta.file_attributes() & 0x400 != 0 // FILE_ATTRIBUTE_REPARSE_POINT
                };
                #[cfg(not(windows))]
                let linked = meta.is_symlink();
                if linked {
                    return Err(io::Error::new(io::ErrorKind::InvalidInput, "日志路径不能是链接"));
                }
            }
        }
        fs::create_dir_all(self.path.parent().unwrap())?;
        let size = self.path.metadata().map_or(0, |m| m.len());
        if size + bytes.len() as u64 > LIMIT {
            let mut dest = self.path.with_extension(format!("log.{ARCHIVES}"));
            for i in (1..ARCHIVES).rev() {
                let src = self.path.with_extension(format!("log.{i}"));
                if src.exists() {
                    fs::rename(&src, &dest)?;
                }
                dest = src;
            }
            fs::rename(&self.path, dest)?;
        }
        OpenOptions::new().create(true).append(true).open(&self.path)?.write_all(bytes)
    }
}
