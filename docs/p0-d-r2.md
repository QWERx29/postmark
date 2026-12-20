# P0-D R2 · Rust 服务端选型

2026-12-19，目标平台为 Windows x86_64 MSVC。接口基准见 [R1 清单](p0-d-r1.md)。[Cargo.toml](../src-tauri/Cargo.toml) 声明依赖和功能，[Cargo.lock](../src-tauri/Cargo.lock) 固定实际版本。R2 只确定技术栈，当前仍运行原服务。R3–R7 实现后按 R10 对照，R8 移除 Node 及旧路径，不增加双服务、代理或运行时切换开关。

## 依赖和边界

版本和许可证取自锁文件及对应发布包的 Cargo 元数据。链接指向相应版本的库文档。

| 用途 | 库和锁定版本 | 许可证声明 | 选择依据及后续实现 |
| --- | --- | --- | --- |
| R3、R5 本地 HTTP | [axum 0.8.9](https://docs.rs/axum/0.8.9/axum/)、[tokio 1.53.1](https://docs.rs/tokio/1.53.1/tokio/) | 均为 MIT | 复用 Tauri 运行时，固定监听 127.0.0.1:19876。只启用 HTTP/1、Tokio、JSON、查询串支持。窗口退出时通知服务关闭 |
| R4 SQLite | [rusqlite 0.44.0](https://docs.rs/rusqlite/0.44.0/rusqlite/) | MIT | bundled 经 libsqlite3-sys 0.41.0 编译随附 SQLite 3.55.0，免依赖系统 SQLite DLL。单写者串行执行事务，阻塞工作移出异步请求线程。沿用 D/postmark.db、user_version 1 和既有 JSON 行 |
| R6 上游 HTTP | [reqwest 0.13.5](https://docs.rs/reqwest/0.13.5/reqwest/) | MIT OR Apache-2.0 | 复用锁定版本。Windows 选 native-tls，使用系统证书。启用 JSON、表单、查询、流、gzip、deflate、Brotli。按站点处理 Cookie、跳转、会话和超时，不全局放宽证书校验 |
| R6 文本解码 | [encoding_rs 0.8.44](https://docs.rs/encoding_rs/0.8.44/encoding_rs/) | (Apache-2.0 OR MIT) AND BSD-3-Clause | 从响应字节按站点解码 GBK 或 UTF-8，避免先转成有损字符串 |
| R7 备份 | [zip 9.10.0](https://docs.rs/zip/9.10.0/zip/) | MIT | 关闭默认特性，启用 deflate，支持旧包 Store 和 Deflate。保留清单、条目限额、路径校验、暂存确认与流式复制 |
| R7 Excel 读取 | [calamine 0.40.0](https://docs.rs/calamine/0.40.0/calamine/) | MIT | 读取 .xls 和 .xlsx。对照首工作表、首行表头、空单元格、数字与文本、日期及前导零 |
| R7 Excel 写入 | [rust_xlsxwriter 0.106.0](https://docs.rs/rust_xlsxwriter/0.106.0/rust_xlsxwriter/) | MIT OR Apache-2.0 | 生成 .xlsx 记录和模板，支持多工作表及列宽。与 calamine、备份共用同一个 zip 9，不需要安装 Office |
| 通用数据 | [serde 1.0.229](https://docs.rs/serde/1.0.229/serde/)、[serde_json 1.0.151](https://docs.rs/serde_json/1.0.151/serde_json/) | 均为 MIT OR Apache-2.0 | 请求和响应使用 derive，动态业务行保留未知字段，区分 null 与缺省 |
| 校验与时间 | [sha2 0.10.9](https://docs.rs/sha2/0.10.9/sha2/)、[chrono 0.4.45](https://docs.rs/chrono/0.4.45/chrono/) | 均为 MIT OR Apache-2.0 | 保留文件 SHA-256 校验及时间格式。区分 UTC ISO 时间、本地日期文件名和毫秒时间戳 |

### 迁移时需明确处理的差异

- R5 依据 R1 设置请求上限、错误体和缓存头。axum 的 JSON 提取器默认行为不能直接覆盖空体、缺 Content-Type、超限与自定义错误。原始上传和大文件下载按流处理，磁盘、压缩和 Excel 工作限制并发。
- R7 的 Excel 调用点为 [js/app.js](../js/app.js) 的导入与模板、[js/export-utils.js](../js/export-utils.js) 的工作簿生成。当前 R1 第 03 项接收成品字节，缺少表头、列宽、工作表等生成信息。迁移时保留原导出契约，另定义前端向 Rust 传递结构化数据及上传原始 Excel 的调用，并同步记录到清单。JSON、CSV、Excel 文件内容和落盘统一由 Rust 负责。切换后移除 SheetJS 调用、[index.html](../index.html) 引用、[资源暂存](../scripts/stage-tauri-resources.js) 中的 xlsx 和对应 JS 依赖，不保留 JS 导出兜底。
- 图片继续由前端编辑，R7 负责服务端字节校验、命名、目录和读写。当前范围无需额外图像编解码库。

## 依赖核对

- 既有 tauri 2.12.0、tauri-build 2.7.0 的包清单都声明最低 Rust 1.90，故项目声明从 1.77 对齐到 1.90。本次构建使用 rustc 1.98.1，未实测最低版本。Cargo 将锁文件格式从 3 更新到 4。没有升级应用版本。
- 从仓库根用 Cargo fetch 解析 Windows 目标，再用离线锁定的 cargo metadata 读取依赖图。图中共 313 个包（含项目、构建依赖及传递依赖），未发现声明高于 1.90 的 rust-version。未声明版本的包仍需实编。项目构建脚本从 src-tauri 使用本地镜像，首次构建可能仍需填充该镜像缓存。
- 原有直接依赖中 tauri、tauri-build、anyhow、thiserror、windows-sys 声明 MIT 或 Apache-2.0。上表保留 AND 组合。传递依赖另有 Unicode-3.0、Zlib、BSD 系列等，MPL-2.0 包包括 cssparser、cssparser-macros、dtoa-short、option-ext、selectors。此处统计 Cargo 声明，未判定所有包都会随 exe 分发。R9 发布前按实际分发内容整理第三方声明，另核对 bundled SQLite、资源及原生组件。

## 编译与体积基线

读取本机已有的 2026-12-19 Release 文件。以下均为 R2 前数据，资源目录已包含 Node 和 SheetJS，计算总量时不重复相加。

| 项目 | 字节或时间 | 口径 |
| --- | ---: | --- |
| postmark.exe | 2,752,000 | .rust/target/release 下的可执行文件 |
| resources | 133,740,627 | 558 个文件的逻辑长度合计 |
| exe 加 resources | 136,492,627 | 不含 PDB、用户 data 和安装包 |
| 其中 node.exe | 87,059,456 | resources/node/node.exe |
| 其中 SheetJS | 881,727 | resources/app/node_modules/xlsx/dist/xlsx.full.min.js |
| 主程序最终编译单元 | 约 42.9 秒 | 同次 Release 的 .fingerprint/postmark-4bce6732738ec043 中 invoked.timestamp 到 bin-postmark 的修改时间差，仅为估算，不能用作完整构建耗时 |

未找到旧版完整冷构建耗时或安装包。旧版 42.9 秒仅为单个编译单元的估计，不能用于计算冷构建增幅。R2 尚未接入服务端业务，未调用的库在 Release 优化时可能被裁剪，当前 exe 大小不能代表 R8 成品。

### R2 实测记录（2026-12-19）

Windows x86_64 MSVC，rustc 1.98.1。复用已下载的官方依赖和现有暂存资源，从仓库根以全新 `.rust/r2-measure` 为 CARGO_TARGET_DIR，连续执行两次 `cargo build --manifest-path src-tauri/Cargo.toml --offline --release --locked --timings`。两次退出码均为 0。各测一次，不含下载、重新暂存资源及打包。

- 冷构建的 Cargo 时间报告为 109.3 秒，506 个编译单元均需构建，其中主程序二进制单元为 46.1 秒。PowerShell 外部计时 109.42 秒。
- 无改动构建的 Cargo Finished 耗时为 42.41 秒，复用 504 个单元，重新运行 postmark 构建脚本并重编主程序。PowerShell 外部计时 42.48 秒。报告位于本机 `.rust/r2-measure/cargo-timings/`。
- exe 和 554 个资源文件合计 135,631,315 字节（129.35 MiB）。旧目录多出 txt_compare.exe 及 resources/app/data 下的 postmark.db、postmark.db-shm、postmark.db-wal，共 880,256 字节。排除这四项后，两边资源总字节数相同，exe 增加 18,944 字节（18.5 KiB，约 0.69%）。未改动旧目录。

### 后续复测方法

1. 用 R2 前独立副本和当前源码，保持工具链、Windows 目标、依赖缓存状态及 Release 配置一致。分别使用独立空目标目录，预先准备依赖与资源，避免清理现有构建或用户 data。
2. 在 src-tauri 下按项目环境配置 Cargo 和镜像，分别执行 `cargo build --release --locked --timings`，记录 Cargo 的 Finished 耗时和目标目录 cargo-timings 报告。首次记录冷构建，再原样执行一次记录无改动构建。下载、资源暂存、安装包生成单独计时。
3. 对照下表记录 exe 与 resources 字节数，R8 移除 Node 后再测，R9 另记安装包大小。比较同口径总量，并检查 WebView2 要求。

| 阶段 | 冷构建 | 无改动构建 | exe 字节 | resources 字节 |
| --- | --- | --- | ---: | ---: |
| R2 前 | 待测 | 待测 | 2,752,000 | 133,740,627 |
| R2 选型后 | 109.3 秒 | 42.41 秒 | 2,770,944 | 132,860,371 |
| R8 全量切换后 | 待测 | 待测 | 待测 | 待测 |
