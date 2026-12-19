# 改进待办（Backlog）

> 2026-12-19 复核。**P0 框架与数据底座**先于一切功能，顺序为 A SQLite 迁移 → B 数据统一到 `data/` → C 统一启动方式 → D Rust 服务端 → E 重构完成后由用户区分开发版和日常使用版。**P3 新增功能与体验改进**等框架稳定后再做。UI 改动不单列，随框架调整一并处理。
> 状态：未做 / 部分 / 暂缓 / 待评估。工作量：小 = 单文件改动；中 = 多文件或需设计；大 = 新模块 / 重构。
> 未启动应用、未运行测试，完成一项后请在真实应用中验证。

## P0 · 框架与数据底座（当前只做这一组）

### 已定方向（2026-12-19）

- **只保留一种启动方式：Tauri。** Electron 外壳与浏览器启动器退役。SQLite 迁移期间先保留随包的 Node 服务；迁移稳定后由 **P0-D 用 Rust 全量重写服务端**、去掉 `node.exe`，不再只是评估，也不保留 Node 兜底或混合运行。
- **所有写在 `localStorage` 的内容都迁到 SQLite。** 包括业务表、回收站、历史、成就、配置、密钥与界面偏好；迁完后浏览器 `localStorage` 不再承载数据。
- **读写方式：同步读 + 异步写。** 启动时把各表加载进前端内存，页面照旧同步读；写操作走接口落库，界面先更新、失败再提示回滚。若将来要多窗口并发写，再改全异步。
- **旧数据先保留。** 迁移完成后 `localStorage` 原数据至少保留一个版本周期，不删除，作为回退。
- **数据统一放 `data/`，并分三层。** 用户数据（不可重建、必须备份）、应用数据（运行需要、可重建）、缓存（可随时删除、自动重建）各自有固定位置；数据根目录可配置。`base/`、`geo/` 是随程序分发的只读参考库，留在 `resources/`，不放进 `data/`，避免升级时覆盖用户数据。
- **程序目录只留程序。** 分发后程序目录只有 `postmark.exe` 与只读的 `resources/`，运行数据全部进 `data/`；不再有 `js/`、`css/`、`images/`、`output/`、`node_modules/` 等散落目录。
- **SQLite 文件跨语言共用。** Node 过渡期与 P0-D 的 Rust 版读写同一份 `data/postmark.db`、同一套表结构与版本号，P0-D 不做二次数据迁移。

### P0-A · SQLite 迁移（重中之重）

目标：业务数据的唯一权威来源是 `data/postmark.db`，备份、恢复、导入导出都从库走；旧 `localStorage` 只作只读回退。

| 编号 | 事项 | 做法 / 边界 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| A0 | 定存储方案 | Node 过渡期驱动二选一（`node:sqlite` / `better-sqlite3`）；表结构、ID 与时间字段、`user_version` 版本迁移脚本的位置一次定好，保证 P0-D 的 `rusqlite` 能直接接手同一文件 | `server.js`、新数据层 | 小 | 已完成（2026-12-19，`node:sqlite`，见 `db.js` 头部约定） |
| A1 | 数据库与表结构 | 单文件 `data/postmark.db`；记录、机戳、邮件、退信、愿望、回收站、成就、编辑历史各成表；常用筛选 / 排序字段（省市区、机构号、状态、日期、外键）建索引，其余字段用 JSON 列；图片仍按文件存 `data/images/`，库里只存相对路径 | 新数据层、`js/store.js` 等 | 大 | 已完成（2026-12-19） |
| A2 | 服务端数据层与接口 | 按表读取、单条增删改、批量替换（导入 / 恢复用）、事务写入；单一写入者；沿用现有 `/api/` 风格并做本地来源校验；接口契约在 P0-D 由 Rust 原样实现 | `server.js`、新数据层 | 大 | 已完成（2026-12-19） |
| A3 | 前端存储适配 | `RecordStore` / `MeterStore` / `MailStore` / `ReturnStore` / `WishStore` / `Achievements` 对外方法名与返回结构不变；启动时一次加载进内存，写入排队走接口，失败提示并回滚内存副本；去掉对 `storage` 事件的依赖 | `js/store.js`、`js/meterstore.js`、`js/mailstore.js`、`js/returnstore.js`、`js/wishstore.js`、`js/achievements.js`、`js/app.js` 启动流程 | 大 | 已完成（2026-12-19） |
| A4 | 一次性迁移工具 | 首次启动读取现有 `localStorage` 各 key 写入对应表；逐表记录迁移前后条数与校验和，不一致即停止并保留原数据；迁移完成标记写库，保证重复启动不重复导入；生成迁移报告 | 新迁移模块、`js/maintenance.js` | 中 | 已完成（2026-12-19） |
| A5 | 备份 / 恢复 / 快照切到库 | 备份包由数据库导出生成，恢复写回数据库；旧备份包（JSON 六表 + 回收站 + 愿望 / 成就）仍可恢复；快照、自动快照元信息、回收站、历史版本一起迁；导出 / 导入（JSON / Excel）继续可用 | `backup.js`、`js/maintenance.js`、`js/store.js` | 大 | 已完成（2026-12-19） |
| A6 | 逐表切换顺序 | 先低风险：成就 → 回收站 → 编辑历史；再日戳 → 邮资机戳 / 邮件 / 退信 / 愿望（有关联关系，最后迁，写入时校验 `wishId` / `mailId` / `recordId` 引用）；每迁完一表，相关页面、导出、统计切到新数据源 | 各业务存储模块 | 大 | 已完成（2026-12-19，首次迁移一次事务整批写入，写入时校验新增 / 变更的引用） |
| A7 | 配置、密钥与界面偏好 | `postmark_crawler_settings`、`postmark_amap_js_key`、`postmark_amap_security_code`、`postmark_stats_goals` 与全部排序 / 主题 / 侧栏 / 地图底图 / 搜索历史 / 录入草稿迁入库的设置表；主题等首屏要用的值在页面启动时同步注入，避免闪烁；密钥仍只存本机 | `js/theme.js`、`js/app.js`、`js/amap-map.js`、`js/crawler.js` 等 | 中 | 已完成（2026-12-19） |
| A8 | 清理旧读写 | 迁移稳定并过一个版本周期后，删除已迁 key 的 `localStorage` 读写、`storage` 事件监听与缓存失效逻辑，避免两处都能写同一张表；删除前保留回退开关 | 各模块、`js/maintenance.js` | 中 | 已完成（2026-12-19，按要求标记，保留回退开关） |
| A9 | 验收清单 | 见下方「P0 需要用户验证的点」 | — | — | 未做 |

#### 需要迁移的 `localStorage` key（已盘点，2026-12-19）

| 分类 | key | 去向 |
| --- | --- | --- |
| 业务表 | `postmark_records`、`postmark_meter_records`、`postmark_mail_items`、`postmark_return_items`、`postmark_wish_items` | 各自表 |
| 回收站 | `postmark_trash_records`、`postmark_trash_meters`、`postmark_trash_mails`、`postmark_trash_returns`、`postmark_trash_wishes` | 回收站表（按表分） |
| 历史与成就 | `postmark_record_history`、`postmark_achievements` | 历史表、成就表 |
| 运行状态 | `postmark_mail_archive`、`postmark_meter_seeded`、`postmark_autosnapshot_meta`、`postmark_records_corrupt`、`postmark_records_corrupt_at` | 设置 / 状态表 |
| 配置与密钥 | `postmark_crawler_settings`、`postmark_amap_js_key`、`postmark_amap_security_code`、`postmark_stats_goals` | 设置表 |
| 界面偏好与草稿 | `postmark_theme`、`postmark_sidebar_collapsed`、`postmark_nav_groups`、`postmark_office_map_basemap`、`postmark_gallery_sort`、`postmark_records_sort`、`postmark_meter_sort`、`postmark_return_sort`、`postmark_wish_sort`、`postmark_unfiled_hint`、`postmark_entry_draft`、`postmark_global_search_recent` | 设置表 |

> 2026-12-19 P0-A 实现备注（未运行测试、未启动应用）：数据层 `db.js`，前端客户端 `js/dbclient.js`；首次启动迁移后逐表条数与校验和写在数据库 `meta`，维护页「备份」标签可看迁移报告。回退开关：在控制台执行 `localStorage.setItem('postmark_db_disabled','1')` 后重启，回到旧的 localStorage 读写（原数据不删除）。`postmark_unfiled_hint` 实为 sessionStorage 的一次性提示，不迁。

### P0-B · 目录收口与数据分层

原则：程序目录只放程序；运行数据按「用户数据 / 应用数据 / 缓存」三层分开，各层可独立备份或清理。

#### 三层定义

| 类别 | 判定 | 能否删除 | 是否进备份 |
| --- | --- | --- | --- |
| 用户数据 | 用户产生、不可重建：业务表、关联、历史、回收站、成就、邮戳原图、备份包、导出产物 | 不能 | 必须 |
| 应用数据 | 程序运行需要、非用户内容：日志、爬虫会话 / cookie、运行状态；设置与密钥存 SQLite，但不进共享备份包 | 丢失影响体验，可重建或重新配置 | 可选（默认不带密钥） |
| 缓存 | 纯派生：地图 GeoJSON、坐标缓存、WebView profile、上传 / 备份 staging、缩略图、参考库解析结果 | 可随时整目录删除，自动重建 | 不备份 |

#### 目标布局

```
程序目录（分发后）
  postmark.exe
  resources/              只读、随程序：前端静态文件、base/、geo/
  data/                   唯一可写目录（可配置到别处）
    postmark.db           用户数据：业务表、关联、历史、回收站、成就、设置
    images/               用户数据：邮戳原图（含 _unfiled/）
    backups/              用户数据：手动备份包、自动快照、manifest
    exports/              用户数据：导出产物（可再生）
    app/                  应用数据
      logs/               运行日志
      sessions/           爬虫 cookie / 会话
      state/              非用户运行状态
    cache/                缓存，可整体删除
      maps/               地图 GeoJSON
      coords/             11185 坐标缓存
      webview/            WebView2 profile
      tmp/                上传 / 备份 staging、缩略图
```

源码仓库的 `js/`、`css/`、`postal/`、`scripts/`、`src-tauri/`、`node_modules/`、`build/`、`docs/` 等不进分发；Rust 构建可把前端静态资源嵌入 exe，最终程序目录只剩 `postmark.exe`、`resources/` 与 `data/`。

| 编号 | 事项 | 做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| D1 | 数据根与程序目录收口 | 分发后程序目录只有 `postmark.exe` 与只读 `resources/`；唯一可写目录 `data/`，便携版放程序同级，安装版或程序目录不可写时放用户数据目录；可用环境变量（如 `POSTMARK_DATA_DIR`）覆盖 | `server.js`、`src-tauri/src/server.rs`、`launch.js` | 中 | 已完成（2026-12-19，待用户验收） |
| D2 | 用户数据层 | `data/postmark.db`、`data/images/`、`data/backups/`、`data/exports/`。备份只覆盖这一层（DB 中的业务表 + 图片），设置与密钥不进共享备份包；导出默认落 `data/exports/`，用户也可另选位置 | `server.js`、`backup.js`、`img-export.js` | 中 | 已完成（2026-12-19，待用户验收） |
| D3 | 应用数据层 | `data/app/logs/`、`data/app/sessions/`（爬虫 cookie / 会话）、`data/app/state/`（非用户运行状态）。丢失后可重建或重新登录，不随备份迁移；日志限制大小与保留份数 | `server.js`、`crawler-engine.js`、`src-tauri/` | 中 | 已完成（2026-12-19，待用户验收） |
| D4 | 缓存层 | `data/cache/maps/`（GeoJSON）、`data/cache/coords/`（11185 坐标）、`data/cache/webview/`（WebView2 profile）、`data/cache/tmp/`（staging、缩略图）；参考库解析结果（`poref_data_*` / `poref_meta` / `poref_base_signature`）也归缓存，由随包 `base/` 重建；维护页加「清空缓存」，只删 `data/cache/` | `js/map.js`、`js/office-refs.js`、`js/idb.js`、`js/postodb.js`、`js/maintenance.js` | 中 | 已完成（2026-12-19，待用户验收） |
| D5 | 旧目录拆分与迁移 | 现有 `output/` 是混合目录：`output/backup/` → `data/backups/`；报告 / CSV / 导出 → `data/exports/`；`_refstage`、`_crop_*.png` 等临时文件 → `data/cache/tmp/` 或丢弃。根目录 `images/` → `data/images/`；`data/browser-chrome` 随浏览器外壳退役删除。迁移先复制后校验，失败不删源 | `server.js`、`js/maintenance.js`、`backup.js` | 中 | 已完成（2026-12-19，待用户验收） |
| D6 | WebView 与 Tauri 路径 | WebView2 profile 指到 `data/cache/webview/`；不再用 `%LOCALAPPDATA%\com.postmark.system\output`；Tauri 自身的本地数据也收敛进 `data/`，不另留目录 | `src-tauri/src/main.rs`、`src-tauri/src/server.rs`、`src-tauri/tauri.conf.json` | 中 | 已完成（2026-12-19，待用户验收） |
| D7 | 路径常量收口 | 所有路径由一处配置（数据根 + 三个子目录）派生，Node 过渡期与 Rust 版共用同一份布局；各模块不得自己拼 `output/`、`images/` 路径 | `server.js`、`backup.js`、`img-export.js`、`src-tauri/src/` | 中 | 已完成（2026-12-19，待用户验收） |
| D8 | 文档与说明 | README 写清三层分类、目录表、可配置项、备份范围（只备份用户数据层）；`base/`、`geo/` 仍随程序分发 | `README.md` | 小 | 已完成（2026-12-19，待用户验收） |

注意：WebView profile 归缓存，但旧 `localStorage` 回退数据在迁移后仍留在 profile 里。迁移稳定、回退数据过了保留期之前，「清空缓存」要先提示会丢掉回退数据；过了保留期再正常清空。

### P0-C · 统一启动方式（只保留 Tauri）

| 编号 | 事项 | 做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| F1 | 定最终外壳 | Tauri 唯一入口，一个窗口；开发期可保留命令行起服务，但不再作为用户启动方式 | `src-tauri/` | 小 | 未做 |
| F2 | 删 Electron 外壳 | 删除 `main.js`、`preload.js`、`electron` / `electron-builder` 开发依赖与 `start` / `build` / `build:installer` 脚本；确认没有 Tauri 侧引用 | `main.js`、`preload.js`、`package.json` | 小 | 未做 |
| F3 | 删浏览器启动器 | 删除 `启动.cmd`、`启动(浏览器).cmd`；移除 `launch.js` 里 Chrome / Edge `--app` 启动与 `data/browser-chrome` profile；只留开发用起服务方式 | `启动.cmd`、`启动(浏览器).cmd`、`launch.js` | 小 | 未做 |
| F4 | 单窗口与启动失败可见 | 确认过渡期 Node 子进程无控制台窗口；服务起不来时在 Tauri 窗口内给出错误提示与日志路径，而不是静默空白（P0-D 后无子进程） | `src-tauri/src/server.rs`、`src-tauri/src/main.rs` | 小 | 未做 |
| F5 | 日志落盘 | 服务端日志写 `data/app/logs/`，限制文件大小 / 保留份数；P0-D 后由 Rust 侧沿用同一日志目录 | `server.js`、`src-tauri/src/server.rs` | 小 | 未做 |
| F6 | 过渡期随包 Node | P0-D 完成前继续带 `resources/node/node.exe`；P0-D 完成后删除随包 Node 与打包脚本里的 Node 拷贝步骤 | `src-tauri/`、`scripts/stage-tauri-resources.js` | 小 | 未做 |
| F7 | 构建脚本收口 | 只保留 Tauri 构建链，清理不再使用的打包脚本与依赖；版本号仍在 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 同步（若保留根锁文件，一并同步） | `package.json`、`scripts/` | 小 | 未做 |

### P0-D · Rust 服务端（全量重写，取代 Node 服务端）

目标：**整个服务端全部用 Rust 重写**，不是只接 SQLite 数据层。HTTP 与静态托管、SQLite 数据层、爬虫与解析、备份 / 恢复 / 快照、导出 / 导入、图片处理全部由 `src-tauri` 实现；不保留 Node 服务端、不混合运行、不做逐接口代理。前端、`/api/` 契约、`data/postmark.db` 与 `data/` 布局保持不变。开始前先产出 `server.js` 的接口与功能对照清单（约 39 个 `/api/` 路由，另含静态托管、爬虫、图片、备份、导出），作为 Rust 实现与验收的基准。

| 编号 | 事项 | 做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| R1 | 范围与接口清单 | 逐项列出 `server.js` 现有路由、请求参数、返回结构、错误码与静态资源行为，作为 Rust 实现和对照的基准；前端不改调用方式 | `server.js`、`src-tauri/src/` | 中 | 未做 |
| R2 | 选型 | HTTP 用 `axum`（或同类，tokio 运行时）；SQLite 用 `rusqlite`（bundled）；HTTP 客户端 `reqwest`；GBK 用 `encoding_rs`；zip 用 `zip`；Excel 读写用 Rust 库替代 SheetJS，不留 JS 导出路径；其余 `serde` / `serde_json` / `sha2` / `chrono`。核对许可证、编译时间与产物体积 | `src-tauri/Cargo.toml` | 中 | 未做 |
| R3 | 进程与生命周期 | HTTP 服务作为 Tauri 主进程内嵌任务（tokio runtime），不起子进程；固定 `127.0.0.1:19876`（与现有端口、来源校验一致）；窗口关闭即停；单实例；服务启动失败在窗口内提示 | `src-tauri/src/main.rs`、`src-tauri/src/server.rs` | 中 | 未做 |
| R4 | 数据层移植 | `rusqlite` 直接打开 `data/postmark.db`，表结构、索引、`user_version` 与 A 完全一致；事务与单写者；实现 A2 的读取、单条增删改、批量替换、设置项接口 | 新 Rust 数据层模块 | 大 | 未做 |
| R5 | 静态资源与基础接口 | 托管前端静态资源（`index.html`、`css/`、`js/`，最终来自 `resources/` 或嵌入 exe）、`base/`、`geo/`、`data/images/`；实现记录 / 机戳 / 邮件 / 退信 / 愿望 / 回收站 / 成就 / 历史的读取与写入接口；上传、下载、图片读取的流式处理；返回结构、编码、错误码与 Node 版一致 | 新 Rust 模块 | 大 | 未做 |
| R6 | 爬虫与解析 | 移植 `crawler-engine.js`、`crawler-match.js`、`crawler-intelligent.js`、`crawler-cities.js`、`uprins.js`、`orgcode.js`、`postal/`；保留重试、退避、取消、并发限制、GBK 解码、cookie / 会话、证书处理等原有怪癖；结果与 Node 版一致 | `crawler-*.js`、`uprins.js`、`orgcode.js`、`postal/` → Rust | 大 | 未做 |
| R7 | 备份、导出与图片 | 移植 `backup.js`、`img-export.js`、`zip-lite.js`、`export-utils.js` 相关服务端逻辑：备份包格式与旧包兼容、快照与自动快照、图片命名与 `_unfiled`、JSON / Excel / CSV 导出；目录按 P0-B 的 `data/` 布局 | `backup.js`、`img-export.js`、`zip-lite.js` | 大 | 未做 |
| R8 | 移除 Node 运行时 | 对照验收通过后删除 `server.js` 及全部服务端 JS 模块、`resources/node/node.exe`、`scripts/stage-tauri-resources.js` 里的 Node 拷贝、`node_modules` 中仅服务端使用的依赖；保留的构建期依赖写明用途；不保留 Node 兜底 | `server.js`、`scripts/`、`package.json`、`src-tauri/` | 中 | 未做 |
| R9 | 发布构建与体积 | 设置 release 构建（LTO、strip 等）并记录安装包与可执行文件体积，对比现状（随包 Node 约 83 MB）；确认 WebView2 依赖不变 | `src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` | 小 | 未做 |
| R10 | 验收对照 | 逐接口对照 R1 清单；爬虫查询、图片上传与查看、备份 / 恢复 / 快照、导出、导入、数据体检；删除 `node.exe` 后仍可启动；全部数据仍在 `data/` | — | 中 | 未做 |

### P0-E · 区分开发版和日常使用版（暂缓）

等 P0-A 至 P0-D 全部完成后，由用户自行区分开发版和日常使用版，并决定各自使用的数据目录。当前保留 AppData 和项目 `data/` 下的两份数据库，暂不合并、覆盖或删除，也不预先指定 Debug 和 Release 各自的用途。

### P0 需要用户验证的点

- 迁移前后逐表条数一致；旧 `localStorage` 未删除且回退可用。
- 迁移中途失败或断电后重启，原数据不丢，可重新迁移。
- 用旧版本备份包恢复后，各表、回收站、历史、愿望关联都正确。
- 只有 Tauri 一个入口，启动后只有一个窗口、无控制台窗口；服务起不来时有可读提示。
- 所有运行数据都写在 `data/` 下，分发后的程序目录只有 exe、`resources/`、`data/`；删除 `data/` 后为全新状态（`base/`、`geo/` 不受影响）。
- 三层分明：清空 `data/cache/` 后应用仍可用、缓存自动重建；删掉 `data/app/` 只丢日志与会话；`data/backups/` 只包含用户数据层，不含密钥。
- 排序、主题、侧栏折叠、地图底图、录入草稿在重启后保持；首屏无明显闪烁。
- P0-D：删除 `node.exe` 后启动正常；各接口返回与 Node 版一致；爬虫、备份恢复、导出、图片功能不缺失。


## P3 · 新增功能与体验改进（框架稳定后再做）

> 以下全部为 P3。不单列 UI 调整：涉及界面的改动在 P0 框架调整时一并处理；这里只保留功能与体验项。
> 以下「排序记 localStorage」「多条行程存 localStorage」等表述，在 P0-A 完成后都指 SQLite 设置表。

### P3 · 首页概览

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 统一待办中心 | 待核机构号、超期邮件、待寄 / 久未回愿望、备份超期、未定位记录、数据体检问题、base 影响、回收站到期分散在各页 | 首页加「需要处理」卡片，聚合计数 + 一键跳转；侧边栏用红点 | [js/app.js](js/app.js)、[js/store.js](js/store.js)、[js/mailstore.js](js/mailstore.js)、[js/wishstore.js](js/wishstore.js)、[js/maintenance.js](js/maintenance.js) | 中 | 未做 |
| 概览卡与省份排名可下钻 | 4 张概览卡只写 `textContent`，省份排名行只有文本；看到数字后要自己回「全部记录」再筛一遍 | 概览卡点击跳到对应筛选（如「覆盖省级」→ 按省分组视图）；排名行点击按该省筛「全部记录」 | [js/stats.js](js/stats.js#L22)、[js/app.js](js/app.js)、[index.html](index.html)、[css/style.css](css/style.css) | 小 | 已完成（2026-12-14） |

### P3 · 录入日戳（表单）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 新增记录命中愿望网点 | 录入时不知道这个网点是否在愿望清单里 | 保存后按网点键匹配愿望，提示「该网点在愿望清单中，标记已回 / 查看愿望」 | [js/form.js](js/form.js)、[js/wishstore.js](js/wishstore.js) | 小 | 已完成（2026-12-12） |
| EXIF 时间 / GPS 辅助录入 | 上传只读 EXIF 方向 | 读 `DateTimeOriginal` + GPS，建议盖销日期与所在地区 | [js/image.js](js/image.js#L124)、[js/image-upload.js](js/image-upload.js)、[js/form.js](js/form.js) | 中 | 待评估 |
| 粘贴上传（录入日戳） | 表单照片区已支持拖文件、Ctrl+V 粘贴截图（2026-12-14），缩略图可拖动排序 | 已完成 | [js/image-upload.js](js/image-upload.js)、[js/form.js](js/form.js#L2447) | 小 | 已完成（2026-12-14） |
| 粘贴上传（画廊） | 画廊没有粘贴 / 拖拽上传入口 | 先定「粘贴的图片挂到哪条记录」，再复用上传管线 | [js/gallery.js](js/gallery.js)、[js/image-upload.js](js/image-upload.js) | 小 | 未做 |

### P3 · 全部记录（列表）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 导入预览 + CSV 导入 | `planImport` 只给重复条数，不能逐行看差异；导入只支持 JSON / Excel | 导入前展示逐行新增 / 重复 / 错误；补 CSV 导入 | [js/app.js](js/app.js)、[js/store.js](js/store.js#L770)、[index.html](index.html) | 中 | 未做 |
| 列表状态列 | 表格只有机构号 / 省 / 市 / 县 / 名称 / 日期 / 戳号；营业 / 投递部 / 主题邮局 / 临时邮局只在高级筛选里可选，列表里看不出来（假邮局有标签、已撤销只有行变灰） | 加「状态」列，或用小标签标出非「营业」的状态 | [js/app.js](js/app.js#L850)、[index.html](index.html#L484) | 小 | 已完成（2026-12-14） |
| 每页条数 / 跳页 | 固定 20 条（[js/app.js](js/app.js#L523)），只能上一页 / 下一页；← / → 键已可翻页（2026-12-14） | 可选 20 / 50 / 100；补页码输入或直接跳末页 | [js/app.js](js/app.js#L523) | 小 | 部分（键盘翻页已完成） |

### P3 · 记录详情

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 已收集网点的历史沿革 | 依据地方志研究网点历史，目前将考证结果写在记录备注中 | 评估按网点整理沿革时间线，逐条记录年代、事件和方志出处（书名、卷次、页码），保留原备注，方便同一网点的多条收藏记录共用 | [js/record-detail.js](js/record-detail.js)、[js/store.js](js/store.js) | 中 | 待评估 |
| 实体藏品存放位置 | 需要从电子记录找到对应实物 | 考虑为实体藏品分配货架号、层号、册号、页码等位置字段，支持查看和检索 | [js/form.js](js/form.js)、[js/record-detail.js](js/record-detail.js)、[js/store.js](js/store.js) | 中 | 待评估 |
| 编辑历史 / 撤销 | 回收站只覆盖删除，`update` 直接覆盖，改错无法回退 | 记录最近 5 个版本或「撤销上次编辑」toast；详情加「历史」 | [js/store.js](js/store.js)、[js/record-detail.js](js/record-detail.js) | 中 | 已完成（2026-12-12：localStorage 最近 5 版 + 详情历史面板 / 恢复） |
| 详情上下条翻阅 | 详情弹窗只能看一条，看完要关掉再点下一条 | 弹窗内加「上一条 / 下一条」（沿用当前列表的筛选与排序），← / → 键切换 | [js/record-detail.js](js/record-detail.js)、[js/app.js](js/app.js) | 小 | 已完成（2026-12-14） |

### P3 · 邮戳图片（画廊）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 缩略图 | 画廊 `loading="lazy"` 但加载原图 | 上传生成 480px 缩略图；列表 / 画廊 / 详情用缩略图，看大图才取原图 | [js/gallery.js](js/gallery.js#L526)、[js/image-upload.js](js/image-upload.js)、[img-export.js](img-export.js) | 中 | 未做 |
| 照片去重 / 批量整理 | 同图重复上传无提示；戳种只能逐张改 | 内容 hash 判重；画廊多选后批量改戳种 / 挂接 / 删除（孤儿页已有） | [js/image-upload.js](js/image-upload.js)、[img-export.js](img-export.js)、[js/gallery.js](js/gallery.js) | 中 | 未做 |
| 图片下载 | 画廊只能看大图，没有下载入口；要存原图得去「数据安全 → 图片管理」 | 大图弹窗加「下载原图」；多选后打包 zip | [js/gallery.js](js/gallery.js)、[img-export.js](img-export.js) | 小 | 未做 |

### P3 · 数据安全（维护）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 备份加固 | 固定在 `data/backups/`，无异地副本、无提醒、无校验和、无加密 | 目录可选或备份后复制到 OneDrive；超期提醒；manifest + sha256；可选密码；恢复前记录级 diff | [backup.js](backup.js)、[js/maintenance.js](js/maintenance.js) | 中 | 未做 |
| 备份覆盖愿望清单 + 成就 | 愿望清单和成就状态都在 localStorage，原四表备份 / 快照不含 | 备份包与快照加 wishes / achievements；恢复时合并 / 覆盖 | [backup.js](backup.js)、[js/maintenance.js](js/maintenance.js)、[js/wishstore.js](js/wishstore.js)、[js/achievements.js](js/achievements.js) | 中 | 已完成（2026-12-12） |
| 回收站旧码 | 1 条旧随机码（长寿路邮政支局 `35000447`） | 恢复时按名称重查一次 | [js/store.js](js/store.js)、[js/maintenance.js](js/maintenance.js) | 小 | 未做 |
| 回收站只覆盖日戳 | 邮资机戳 / 邮件 / 国际退信 / 愿望删除都是「不可恢复」（[js/meter-list.js](js/meter-list.js#L526)、[js/mail-list.js](js/mail-list.js#L312)、[js/return-list.js](js/return-list.js#L218)） | 四张表也走软删除，回收站按表分组展示；或至少删除前自动落一份六表快照 | [js/meterstore.js](js/meterstore.js)、[js/mailstore.js](js/mailstore.js)、[js/returnstore.js](js/returnstore.js)、[js/wishstore.js](js/wishstore.js)、[js/maintenance.js](js/maintenance.js) | 中 | 已完成（2026-12-14：四表软删除 + 回收站按表分组，备份 / 快照带上五表回收站） |
| ~~localStorage 用量可见~~ | 已随 P0-A 迁移解决：数据不再整包存 localStorage，改用 SQLite；维护页改为显示数据库与 data/ 各目录占用 | — | — | 小 | 由 P0-A 取代 |
| 坐标缓存纳入备份 | 未收集网点坐标缓存在 `data/cache/coords/oref_coords.json`，换机或清缓存后要整省重查 | 备份包可选带 `oref_coords` / 地图 `geojson_cache` | [backup.js](backup.js)、[js/office-refs.js](js/office-refs.js#L26)、[js/map.js](js/map.js#L257) | 小 | 未做 |

### P3 · 工具箱

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 随机网点「排除已收集」 | 只从有效网点抽，不排除已收集 | 加开关；与愿望清单联动 | [js/tools.js](js/tools.js#L2097) | 小 | 已完成（2026-12-12，含愿望网点） |
| 机戳查询一键入表 | 只支持复制字段 | 解析结果存入「邮资机戳」表 | [js/tools.js](js/tools.js)、[js/meterstore.js](js/meterstore.js) | 小 | 暂缓（先不做） |

### P3 · 网点分布

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 旧记录批量回填坐标 | 新记录已随 11185 查询写坐标；旧记录只能在「未定位记录」里逐条补 | 按名称批量查 11185 回填，带进度 / 取消 / diff | [js/office-map.js](js/office-map.js)、[js/coord-dialog.js](js/coord-dialog.js)、[orgcode.js](orgcode.js) | 中 | 部分（新记录已写入） |
| 点位聚合 / 求戳路线 | 点多了会重叠；愿望清单没有坐标和路线 | 低 zoom 聚合；愿望补坐标后按最近邻排序，导出求戳顺序 | [js/office-map.js](js/office-map.js)、[js/geo-points.js](js/geo-points.js)、[js/wish-list.js](js/wish-list.js) | 中 | 部分（2026-12-14：排顺序由「行程规划」页承担，点位聚合仍未做） |
| 已撤销网点不可见 | 已撤销记录被整条排除出地图（[js/office-map.js](js/office-map.js#L262)），而 `STATUS_LABEL` 里有「已撤销」、状态下拉（[index.html](index.html#L2144)）却没有这个选项，筛不出来也看不到 | 下拉补「已撤销」；加开关用灰色点位显示，或至少在页脚注明这个口径 | [js/office-map.js](js/office-map.js#L262)、[index.html](index.html#L2144) | 小 | 未做 |

### P3 · 行程规划

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 行程规划页（P1 估算版） | 新页面：起点 → 若干邮局 → 终点，每段选步行 / 骑行 / 公交 / 驾车，给出用时、到达时刻、每站停留与总时长 | 用时按「直线距离 × 绕行系数 ÷ 平均速度」估算，不请求高德路线，换区县 / 拖顺序 / 改方式都立刻出结果；候选池取参考库，坐标优先用已收集记录，其次 11185 缓存，缺的在站点行里逐条补 | [js/trip-plan.js](js/trip-plan.js)、[index.html](index.html)、[js/app.js](js/app.js)、[css/style.css](css/style.css) | 中 | 已完成（2026-12-14） |
| 高德真实路线（P2） | P1 是估算，没有真实路况、公交线路与末班校验 | 「开始规划」按钮手动触发，逐段串行（上一段到达时刻作为下一段出发时刻，公交方案随时刻变）；公交先按最少时间要一次，单次步行超过 1.2 km 再按少步行要一次取步行更短的；结果按「起终点 / 方式 / 出发时刻（15 分钟取整）」缓存，改顺序只重算变了的段；末班已过标红；失败的段退回估算并标「估算」 | [js/trip-plan.js](js/trip-plan.js)、[js/amap-map.js](js/amap-map.js) | 中 | 已完成（2026-12-14） |
| 营业时间提示（P3） | 没有「到这儿可能已经关门」的提示 | 逐站查 11185 营业时间，与预计到达时刻比对，超出就标黄；结果只在页面会话里缓存 | [js/trip-plan.js](js/trip-plan.js)、[js/orgcode.js](js/orgcode.js)、[orgcode.js](orgcode.js) | 中 | 待评估 |
| 行程保存 / 锁定到达时间 | 刷新页面行程就没了；只能固定出发时刻 | 多条行程存 SQLite；锁定某站到达时刻反推出发 | [js/trip-plan.js](js/trip-plan.js) | 中 | 待评估 |

### P3 · 统计

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 求戳统计 | 统计页与年度总结都没有愿望清单维度 | 漏斗（待寄 / 已寄 / 已回 / 放弃）、平均回件天数；年度总结加「求戳」一节 | [js/statistics.js](js/statistics.js)、[js/achievement-page.js](js/achievement-page.js#L1019)、[js/wishstore.js](js/wishstore.js) | 中 | 已完成（2026-12-12：统计页漏斗 + KPI；年度总结「邮件、退信与求戳」含本年寄出 / 回件与平均天数） |
| 同比 / 完成预测 | 只有当月 / 当年，无同比；无完成时间预测 | 年度同比；按近 12 个月速度预测省份完成时间 | [js/statistics.js](js/statistics.js) | 中 | 待评估 |
| 明细表导出 | 只有「导出 PNG」截图表；分省页 4 张明细表、戳号分布表都不能导出 | 表格加「导出 CSV / Excel」，表头沿用当前列 | [js/statistics.js](js/statistics.js#L1654)、[js/export-utils.js](js/export-utils.js) | 小 | 未做 |

### P3 · 成就

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 求戳徽章 | 徽章墙原本没有愿望清单维度 | 首封求戳回件、10 封回件、5 个国家回件等 | [js/achievements.js](js/achievements.js)、[js/wishstore.js](js/wishstore.js) | 小 | 已完成（2026-12-12：5 枚，含回件率 / 五省） |
| 徽章详情「查看相关记录」 | 详情只有条件 / 进度 / 时间 | 加按钮跳到筛选后的记录 / 愿望 / 邮件 | [js/achievement-page.js](js/achievement-page.js) | 小 | 未做 |

### P3 · 愿望清单

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 横向对比结果一键导入愿望清单 | 单次邮政与邮管数据的差异不足以判断网点变化 | 在「横向对比」结果中结合前后两期数据列出「近期新增」和「撤销风险」，支持勾选网点后一键导入愿望清单。「撤销风险」仅指邮管局（SPB）已撤销、邮政（POST）同期记录无变化的网点 | [crawler-match.js](crawler-match.js)、[js/crawler.js](js/crawler.js)、[js/wishstore.js](js/wishstore.js) | 中 | 未做 |
| 愿望侧入口与状态联动 | 愿望与邮件 / 日戳互不写入（[js/wishstore.js](js/wishstore.js#L1-L10)） | 愿望行显示关联邮件 / 记录；已回一键建日戳；状态自动推进 | [js/wishstore.js](js/wishstore.js)、[js/mailstore.js](js/mailstore.js)、[js/store.js](js/store.js) | 中 | 已完成（2026-12-12） |
| 从 base 选未收集网点 + 地图 / 随机联动 | 现在只能手动填；没有「选未收集网点」入口 | 从 base 筛选未收集网点加入愿望；地图高亮；随机网点与愿望联动 | [js/wish-list.js](js/wish-list.js)、[js/wishstore.js](js/wishstore.js)、[js/postodb.js](js/postodb.js)、[js/tools.js](js/tools.js) | 中 | 部分（随机网点已联动） |
| 地址标签 / 求戳信导出 | 愿望清单没有导出 | 批量选中导出 CSV / Excel（邮编 / 地址 / 收件人 / 求戳内容）；可选 HTML / Word 模板 | [js/wish-list.js](js/wish-list.js)、[js/export-utils.js](js/export-utils.js) | 中 | 已完成（2026-12-12：CSV / Excel 地址标签） |
| 批量状态 + 提醒 | 只能逐行改状态；没有超期提醒 | 批量改待寄 / 已寄 / 已回 / 放弃；待寄 >30 天、已寄 >60 天未回提醒 | [js/wish-list.js](js/wish-list.js)、[js/wishstore.js](js/wishstore.js) | 小 | 已完成（2026-12-12） |

### P3 · 邮件管理

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 从愿望生成待发邮件 | 邮件与愿望不互通 | 愿望行「生成待发邮件」预填寄达地 / 内容；邮件行回链愿望 | [js/mail-list.js](js/mail-list.js)、[js/mailstore.js](js/mailstore.js)、[js/wishstore.js](js/wishstore.js) | 中 | 已完成（2026-12-12） |
| 17TRACK 在途自动刷新 | 只能手动批量查询 | 打开「在途」时自动刷新在途邮件；限流退避 | [js/mail-list.js](js/mail-list.js)、[index.html](index.html) | 小 | 未做 |
| 邮件列表排序 / 批量删除 | 只有搜索 + 只看超期，没有排序；删除只能逐条 | 按发出日期 / 号码排序并记住；加勾选批量删除（与记录页一致） | [js/mail-list.js](js/mail-list.js)、[index.html](index.html#L2774) | 小 | 未做 |
| 机戳只有 JSON 导出 | 邮件 / 退信 / 愿望都有「导出 Excel」，邮资机戳只有 JSON（[js/meter-list.js](js/meter-list.js#L777)） | 补「导出 Excel」，表头与列表列一致 | [js/meter-list.js](js/meter-list.js#L777)、[js/export-utils.js](js/export-utils.js) | 小 | 未做 |

### P3 · 全局 / 大范围修改

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 求戳链接的数据模型与迁移 | 三张表没有关联字段，状态各走各的 | 定义 `wishId` / `mailId` / `recordId` 与状态机（待寄 → 已寄 → 已回 / 放弃），备份 / 恢复兼容 | [js/wishstore.js](js/wishstore.js)、[js/mailstore.js](js/mailstore.js)、[js/store.js](js/store.js) | 中 | 已完成（2026-12-12） |
| base 变更影响报告 | 爬虫只更新 base，不告诉用户哪些记录 / 愿望受影响 | 对比后按省市区 + 名称匹配，列出更名 / 撤销 / 暂停 / 疑似撤下；可跳转、可更新 / 标记 | [crawler-engine.js](crawler-engine.js)、[js/crawler.js](js/crawler.js)、[js/postodb.js](js/postodb.js)、[js/wishstore.js](js/wishstore.js) | 中 | 未做 |
| 空码记录的去重 | `planImport` 只按 id / 机构号判重 | 空码回退「省 + 市 + 县 + 网点名 + 盖销日期」 | [js/store.js](js/store.js#L770)、[js/app.js](js/app.js) | 中 | 未做 |
| 对比报告导出 | 爬虫对比 / 横向对比的报告弹窗只能看和点按钮，没有导出或复制 | 报告加「导出 CSV」和「复制为 Markdown」，便于贴到笔记里 | [js/crawler.js](js/crawler.js#L1203)、[js/export-utils.js](js/export-utils.js) | 小 | 未做 |
| 列表排序偏好不统一 | 记录 / 机戳 / 愿望 / 退信都记住排序，邮件列表没有排序，画廊的筛选与排序是分开的两套 | 统一「排序记入 SQLite 设置表 + 表头点击切换」的写法，减少各页差异 | [js/mail-list.js](js/mail-list.js)、[js/gallery.js](js/gallery.js)、[js/app.js](js/app.js) | 小 | 未做 |
| 收藏业务字段 | 无来源 / 价格 / 复品 / 让品字段 | 先评估字段膨胀；复品清单导出 Excel，按需再加 | [js/store.js](js/store.js)、[js/form.js](js/form.js)、[js/app.js](js/app.js) | 中 | 未做 |
| 统计页分子口径 | 统计用营业中记录数，成就用不同网点数 | 统一或两页注明 | [js/statistics.js](js/statistics.js)、[js/achievements.js](js/achievements.js) | 中 | 暂缓 |
| 新模块测试 + CI | wishlist / global-search / achievements / profile / office-map 无对应测试；无 CI | 补 4 个离线测试；GitHub Actions 跑 `npm test` | `scripts/`、`.github/` | 中 | 部分（2026-12-12：补 wishstore 数据层测试 + GitHub Actions 离线测试工作流；其余模块测试未补，CI 未在远端运行） |
| 快捷键一览 | Ctrl+S 保存、Ctrl+K 搜索、Esc 关闭、← → 翻图都实现了，但界面上没有一览表，用户不知道有这些 | 关于页加「快捷键」小节；或首次打开时提示 Ctrl+K | [js/about.js](js/about.js)、[index.html](index.html) | 小 | 未做 |

### P3 · 新增（新页面 / 新模块）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 专题收藏 | 按主题寻找相关网点和藏品 | 计划用大模型辅助检索，根据专题描述查找候选网点和已有藏品，列出入选依据供人工筛选 | 新模块 | 大 | 未做 |
| 机构号核验工作台 | 待核只能靠离线 CSV；导入逐条串行、不可取消；限流被当未匹配 | 新页面：缓存落盘、批量核验、进度 / 取消 / 退避、diff、变更日志；记录列表加「待核」筛选 | [js/app.js](js/app.js)、[orgcode.js](orgcode.js)、[scripts/fix-instcode.js](scripts/fix-instcode.js) | 中 | 未做 |
| 数据体检页 | 问题记录靠离线脚本 | 新页面：重复、空码、前缀≠邮编、名称不符、照片缺失 / 孤儿、日期非法、重复戳号、机戳不全、回收站超期；安全项一键修 | [scripts/export-problem-records.js](scripts/export-problem-records.js)、[scripts/apply-problem-fixes.js](scripts/apply-problem-fixes.js) | 中 | 已完成（2026-12-14：数据安全 → 体检，13 项只读检查 + 导出 CSV + 查看记录；一键修未做） |
| 记录合并向导 | 同网点多条只能逐条手改 | 选主记录，合并戳号 / 照片 / 备注 / 机戳，保留变更日志 | [js/store.js](js/store.js)、[js/app.js](js/app.js)、[js/record-detail.js](js/record-detail.js) | 中 | 未做 |
| LAN / 手机现场录入 | 只监听 `127.0.0.1` | 可选局域网模式 + 一次性 token / 二维码；手机拍照进 `_unfiled`；默认关闭 | [server.js](server.js)、[launch.js](launch.js)、新移动页 | 大 | 待评估 |
| 邮集 / 展品编排 | 无 | 选记录、排序、写说明、导出目录（Excel / HTML） | 新模块 | 大 | 待评估 |
| OCR 识别日戳 / 信封 | 无 | 候选 + 人工确认；准确率不足就砍 | 新模块 | 大 | 待评估 |

### P4

发现问题，未收集网点显示，当前限制只有选定县级才可打开开关。新疆、海南等地的兵团城市、省辖县被放在地级筛选，无下属县级地区，也就无法使用该功能。你需要为这些特殊地区开白名单。

## 不建议现在做

- 云同步 / 账号体系：与本地隐私定位冲突，成本高。
- 泛泛增加统计图表：具体项（求戳统计等）已单列，其余边际收益低。
- 自动更新：便携版分发场景收益有限。
- 成就等级 / 排行榜 / 签到 / 每日任务：已决定不做。

## 已完成（归档，不再列入待办）

- 2026-12-14：行程规划接高德真实路线（P2）——「开始规划」按钮手动触发，逐段串行：上一段的到达时刻作为下一段的出发时刻（公交方案随时刻变化，不能并发）；公交先按最少时间要一次，某段步行超过 1.2 km 再按少步行要一次，取步行更短的；结果按「起终点 / 方式 / 出发时刻 15 分钟取整」缓存，改顺序只重算变了的段；路段行可展开看逐段换乘（线路名、上下车站、坐几站、首末班）；按推算的到站时刻与末班比对，赶不上就标红；某段失败退回估算并标「估算」。补 `js/amap-map.js` 的 `planRoute`。
- 2026-12-14：行程规划页（P1 估算版）——侧边栏「行程规划」：候选池取参考库（只取当前库、排除已撤销），第一个站点是起点、最后一个是终点，中间为途经；每段可选步行 / 骑行 / 公交 / 驾车，时间轴给出到达时刻、每站停留与总时长；站点可拖动排序，起点 / 终点可改成高德地点；坐标优先取已收集记录，其次 11185 缓存，缺的给「补齐坐标」批量查或行内「去定位 / 手动匹配」；用时按直线距离 × 绕行系数 ÷ 平均速度估算，不请求高德路线（真实路线留 P2）。补 `js/trip-plan.js`。
- 2026-12-14：回收站覆盖五张表——邮资机戳 / 邮件 / 国际退信 / 愿望清单删除改为软删除，回收站按表分组展示，单条恢复 / 彻底删除 / 清空；备份包、六表快照、恢复流程带上五表回收站（旧包缺字段按空处理）；图片「已引用」统计把回收站里的机戳也算进去；补 `js/trash.js`。
- 2026-12-14：数据体检——「数据安全 → 体检」标签页，13 项只读检查（重复机构号 / 机构号待补 / 前缀≠邮编 / 邮编格式 / 盖销日期无法识别 / 缺盖销日期 / 戳号材质冲突 / 机戳字段不全 / 照片缺失 / 未引用图片 / 愿望关联悬空 / 回收站超期 / 名称未匹配参考库），可打开对应记录、导出 CSV；结果缓存，数据变动后下次打开重算。补 `js/data-health.js`。
- 2026-12-14：方向键翻页——「全部记录」页 ← / → 翻上一页 / 下一页（输入框 / 下拉框聚焦、模态层打开、汇总视图时不抢键）；记录详情底部加「上一条 / 下一条」与位置计数，← / → 在同一次打开时列表的筛选 + 排序序列里翻，改完 / 删完现算序列，首尾禁用不循环；详情从其他页面（全局搜索、统计、地图、愿望）打开时不给序列，整组隐藏。
- 2026-12-14：列表状态列——「全部记录」不新增列，营业（含未填状态）不贴标签，其余状态在邮局名后贴一个与「假邮局」同形的小标签：投递部（蓝）/ 已撤销（红）/ 主题邮局（青）/ 临时邮局（橙）/ 假邮局（紫），悬停显示说明，深色主题单独取色；已撤销不再整行浅红底纹，改由标签区分。
- 2026-12-14：录入日戳表单粘贴上传 + 图片拖动排序——表单打开时 Ctrl/Cmd+V 直接读取剪贴板里的 `image/*` 文件，复用 `ImageUpload` 落盘管线（文本粘贴不受影响；确认框 / 图片编辑器打开时让给它们）；缩略图可拖动，拖动中实时换位，松手把 DOM 顺序写回 `photos`，戳种类 / 已停用标记按相对路径跟随；删除按钮不参与拖动。
- 2026-12-14：概览卡与省份排名下钻——「收集日戳」进「全部记录」清空筛选，「覆盖省级 / 地级 / 县级」进列表的汇总视图（按省 / 市 / 县分组，行内占比条 + 条数 + 网点数），点汇总行收起分组并按该组省 / 市 / 县筛明细；省份排名行点击按该省筛「全部记录」。汇总方式放在「高级筛选」里（`advancedFilter.group`），只改变列表怎么渲染，不改筛选条件、不影响导出与统计口径；「清除筛选」会退出分组；未填写省 / 市 / 县的记录归「未填写」组且不可下钻；分组超过 300 组时截断并提示先缩小范围。
- 2026-12-12：记录编辑历史——每条记录最近 5 个版本（localStorage，总上限 400），详情「历史」可逐条恢复，恢复前自动记当前状态；删除进回收站保留历史，彻底删除 / 清空 / 恢复备份清历史；补 `scripts/test-record-history.js`。
- 2026-12-12：求戳闭环主体——愿望 `mailId` / `recordId`、邮件 `wishId`、记录 `wishId` 关联与状态联动；愿望清单批量状态 / 超期筛选与侧边栏红点 / CSV·Excel 地址标签导出 / 关联邮件·日戳入口；从愿望生成待发邮件、一键建日戳；录入命中愿望提示；统计页求戳 KPI + 漏斗；5 枚求戳徽章；备份与快照纳入愿望清单 + 成就状态；随机网点排除已收集 / 愿望网点；补 `scripts/test-wishstore.js`。
- 2026-11-30：README 校正、图标与关于页、深色模式、存储缓存、损坏恢复、对比去 exe、临时文件清理、`npm test` 聚合。
- 2026-12-05：成就 v1（37 枚徽章、徽章墙 / 点亮地图 / 年度总结、[设计文档](docs/achievements-design.md)）。
- 2026-12-07：空码保存不再硬拦截（邮编兜底 + 待核）、导出跟随选中 / 当前筛选、批量编辑加状态与机构号；统计页戳种构成与年度总结入口、成就地图下钻与 50% 阶梯、年度总结 PNG、Ctrl+K 全局搜索。
- 同期：11185 坐标入库、Markdown 备注预览、网点分布页、画廊戳种筛选。
