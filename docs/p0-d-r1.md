# P0-D R1 · Node 服务端接口与功能对照清单

基准取自 2026-12-19 工作区的 [server.js](https://github.com/QWERx29/postmark/blob/95aab50/server.js) 和下列业务模块。按路径模板计 40 项，同一路径的不同方法合并，动态表名和瓦片坐标各算一项。编号用于 R10 对照。本文记录源码行为，未运行服务。R1 保持前端调用、数据目录和运行时代码不变。

## 读取规则

- 当前 Tauri 固定访问 `http://127.0.0.1:19876`。端口占用不随机换端口。[server.rs](../src-tauri/src/server.rs) 的探测依赖第 12 项。[main.rs](../src-tauri/src/main.rs) 负责单实例、数据根、WebView 目录及启动失败提示。[data-layout.conf](../data-layout.conf) 中的相对目录都以实际数据根 D 为基准。应用资源根记为 R。
- 先切掉第一个 `?` 后的查询串，用 URLSearchParams 取首值。路径单次 decodeURIComponent，失败保留原串。路径匹配区分大小写。表中 `?` 开头表示查询串，花括号表示 JSON 字段，`字段?` 表示可省略，方括号表示数组。size、bytes 为字节，mtime 为毫秒时间戳。
- 表中列出正常调用方法。**标有 ★ 的 POST 也接受 GET 并执行同一逻辑**，包括可能写盘的操作。其余 POST 只允许缓存、导出和 `/api/db/` 分支中列明的写入。全局方法不符（含 HEAD、OPTIONS）返回纯文本 405 Method Not Allowed。DB 前缀内 GET/POST 用错返回 JSON 404。缓存清理和导出 GET 在来源检查后返回 JSON 405。
- JSON 响应默认 200，`Content-Type: application/json; charset=utf-8`，`Cache-Control: no-store`。JSON 请求按 UTF-8 去首尾空白，空体当作 `{}`，默认上限 1 MiB。除单列例外，解析失败 400，超限 413，业务异常取 statusCode，未指定时 500。超限或流式接收失败会销毁请求，客户端可能只见断连。表内只补充各项特有错误。
- 默认错误体 `{error}`（字符串），其他形状见分组。postal、crawl、backup、images 前缀内未知 GET 返回纯文本 404 Not Found。其余未匹配 GET 继续静态分发，未统一返回 JSON。
- **本机检查**仅用于 01–03 和 07–11。Host 去端口和方括号后限 localhost、127.0.0.1、::1。优先取非空 Origin，否则取 Referer，需能解析且 URL.host 与原始 Host 相等（含端口，不比较协议），两者缺省可通过。01–03 额外拒绝 Sec-Fetch-Site 为 cross-site。失败均为 403。

## 缓存、导出与应用信息

依据 [data-paths.js](https://github.com/QWERx29/postmark/blob/95aab50/data-paths.js)、[前端导出](../js/export-utils.js)。01–03 捕获的异常统一转 400，包括文件错误和超限。

| 编号 | 方法与路径 | 输入与作用 | 成功响应 | 特有错误 |
| --- | --- | --- | --- | --- |
| 01 | GET / POST `/api/cache/file` | `?key=oref_coords` 或 `geojson_cache_` 加 6 位数字，分存 D/cache/coords、maps 下同名 JSON。POST `{value}` 上限 64 MiB，先写 .part 再改名 | GET `{value}`，缺文件为 null。POST `{ok:true}` | 400 未知键、坏文件或写入失败 |
| 02 | POST `/api/cache/clear` | 不读体，写 D/app/state/clear-cache 标志 1，延后清理 | `{ok:true}` | 409 库未开或迁移未完成，GET 405 |
| 03 | POST `/api/export` | `?name=文件名`，原始字节流 ≤256 MiB，非 multipart。临时落盘后独占复制到 D/exports，重名依次加 -1、-2 | `{file}` 为最终完整路径 | 400 非法名、接收或复制失败，GET 405 |
| 04 | GET `/api/app-info` | 无 | `{name,version,description,license,author,node,platform,arch,paths:{root,base,output,images,data,db}}` | package.json 读取失败仍 200，name 回退 postmark-system，其余包信息为空串 |
| 05 | GET `/api/base-files` | 当前参考库顶层 CSV | `[{name,size,mtime}]`，按名称 localeCompare 排序 | 不可读返回空数组 |
| 06 | GET `/api/output-files` | D/exports 顶层 CSV | 同 05，扩展名忽略大小写 | 不可读返回空数组 |

03 文件名须有非空主名，扩展名限 json、csv、xlsx、png、jpg、jpeg、webp、svg（忽略大小写），排除 Windows 非法字符、控制字符及 CON、PRN、AUX、NUL、COM数字、LPT数字等设备名前缀。现状由前端生成内容。普通导入、数据体检没有独立 HTTP 路由，读写沿用下列数据库接口。

**R7 增量**。以上保留 R1 时的 Node 基线。Rust 新增以下本机同源 POST 接口，前端将返回的文件字节交给原有 `/api/export?name=…` 落盘或另存。

| 接口 | 请求体 | 响应 |
| --- | --- | --- |
| `/api/export/json` | 原始 JSON | 格式化的 UTF-8 JSON |
| `/api/export/csv` | `{headers,rows}` | UTF-8 BOM、CRLF 的 CSV |
| `/api/export/xlsx` | `{sheetName,headers,rows,extraSheets?:[{name,aoa}]}` | XLSX 文件 |
| `/api/import/excel` | 原始 XLS 或 XLSX 字节 | 首张工作表的对象数组 |
| `/api/import/json` | 原始 JSON 文件字节 | 解析出的 JSON 值 |

## SQLite

依据 [db.js](https://github.com/QWERx29/postmark/blob/95aab50/db.js)、[dbclient.js](../js/dbclient.js)。共用 D/postmark.db，userVersion 为 1。错误体 `{ok:false,error}`。先检查来源，再检查库是否打开（503），再匹配路径和方法。业务表 T 为 records、meters、mails、returns、wishes。回收站表名为 `trash_<T>`。

| 编号 | 方法与路径 | 输入 | 成功响应 | 特有错误 |
| --- | --- | --- | --- | --- |
| 07 | GET `/api/db/bootstrap` | 无 | `{ok:true,userVersion,tables,trash,history,achievements,settings,migration}`，tables 和 trash 分别按 T 映射到行数组 | 500 存储数据解析失败 |
| 08 | GET `/api/db/migration` | 无 | `{ok:true,migration,userVersion}` | 共用错误 |
| 09 | GET `/api/db/table/{name}` | T 或其回收站表名 | `{ok:true,table,rows}`，按 rowid 顺序返回原始行对象 | 404 未知表，包括 history、settings、achievements |
| 10 | POST `/api/db/tx` | `{ops:[操作]}` ≤64 MiB，整批一个事务 | `{ok:true,results:[{table,op,count?}]}`，按输入顺序 | 400 非法操作、数据或引用，500 如 insert 主键冲突，失败回滚 |
| 11 | POST `/api/db/migrate` | `{keys?,source?}` ≤128 MiB，keys 为旧键到字符串的映射，source 默认 localStorage | `{ok:true,migration}`，已完成时另带 `alreadyDone:true`，不重写 | 400 非法来源数据，500 写入或校验不一致，失败回滚 |

### 10 的操作对象

| table | op 与载荷 | 处理 |
| --- | --- | --- |
| T | replace、upsert、insert 带 rows，delete 带 ids | 行须为带非空字符串 id 的对象，replace 全表替换且拒绝重复 id。count 为输入项数 |
| trash_ 加 T | replace、upsert、delete，同上 | 只影响该类回收站，不支持 insert |
| history | replace 或 set，带 entries（记录 id 到历史数组） | 全量替换，仅写非空数组，结果 op 为 replace，无 count。读取为 `{v:1,entries}` |
| achievements | set，带 value | 对象写入，null 清除，count 为 1 或 0，读取为对象或 null |
| settings | set，带 values 对象 | 键符合 `^postmark_[A-Za-z0-9_]+$` 且非保留键。null 删除，其他转字符串，count 为键数 |

rows、ids 非数组按空数组处理，replace 因而可能清表。提交前仅检查新增或改变的非空引用，包括 records 和 mails 的 wishId、wishes 的 mailId 和 recordId。现有悬空引用不阻止无关写入。

### 11 的迁移数据

首次迁移先解析，再在事务内清空旧内容并按输入重建，缺省 keys 按空映射处理。五个业务键依次为 `postmark_records`、`postmark_meter_records`、`postmark_mail_items`、`postmark_return_items`、`postmark_wish_items`。另有 `postmark_trash_<T>`、`postmark_record_history`、`postmark_achievements` 和合法设置键。业务及回收站值为 JSON 数组字符串，缺 id 或重复 id 拒绝。migration 未完成为 `{done:false,report:null}`，完成为 `{done:true,at,report}`。报告 `{at,source,schemaVersion,tables,ok}`，各表含 `{before,after,ok}`，前后比较 count 和 checksum。

## 大陆采集、对比与清理

依据 [crawler-engine.js](https://github.com/QWERx29/postmark/blob/95aab50/crawler-engine.js)、[output-clean.js](https://github.com/QWERx29/postmark/blob/95aab50/output-clean.js)、[js/crawler.js](../js/crawler.js)。两种作业轮询均将 cursor 限在 0 到日志总行数之间，缺省 0。返回增量日志及新的总行数。启动成功只表示创建了作业，异步错误由轮询返回。

| 编号 | 方法与路径 | 输入 | 成功响应 | 特有错误 |
| --- | --- | --- | --- | --- |
| 12 | GET `/api/crawl/provinces` | 无 | `[{name,abbr,code}]`，含北京。响应头 `X-Postmark-Root` 为 D 路径 UTF-8 字节的小写十六进制 | 当前外壳按原始文本检查 200、北京和完整头行 |
| 13 | POST★ `/api/crawl/start` | `{kind?,…}` 见下表 | `{jobId,kind}` | 400 未知类型，409 同 kind 运行中 |
| 14 | GET `/api/crawl/status` | `?job=ID&cursor=0` | `{id,kind,state,lines,cursor,progress,result,error,elapsedMs}`，state 为 running、done、cancelled、error，运行中 result 为 null，进度含 done、total、label | 404 未知或过期作业 |
| 15 | POST★ `/api/crawl/cancel` | `{job}` | `{cancelled:boolean}`，请求取消 | 未知或已结束仍 200，值为 false |
| 16 | POST★ `/api/crawl/output-cleanup` | `{apply?}`，仅布尔 true 删除，其他预览 | `{ok:true,applied,today,total,bytes,categories,…}` | 409 任一大陆或港澳台作业运行中 |

| kind | 13 附加参数 | 14 的 result |
| --- | --- | --- |
| crawl（默认） | provinces 省名数组，空为全部。doPost、doSpb 仅 false 禁用。delay、interDelay 默认 1、2 秒，spbConcurrency 默认 2，取整限制 1–4 | `{date,outputDir,results,totalPost,totalSpb,okCount,provinceCount,spbConcurrency,files}`，results 逐省含 province、abbr、postCount、spbCount、postFile、spbFile |
| compare | 无 | `{compared,added,missing,reportPath,reportText,pairs,intelligentReportPath,intelligentReportText,intelligent,outputFileCount,baseFileCount,canApply,plan?,refLibrary?}` |
| apply-base | 无，先准备可写参考库 | `{updated,deleted,copied,rewritten,archived,archiveByReason,archiveAdded?,archiveRestored?,archivePath,baseDir}` |
| cross | useBase、addressMatch 默认关，provinces 省名数组空为全部，addressConcurrency 默认 6，上限 8 | `{provinceCount,reportPath,reportText,dataDir?,useBase?,summary,details?,grand?}` |

- compare 的 pairs 项含 prefix、outFile、baseFile、status（compared、new、missing、error）及对应 report 或 error。intelligent 项含 prefix、sourceType、newCount、oldCount、ignoredNew、summary、changes、unmatched1、unmatched2、blocks。plan 含 currentTotal、revokedTotal、archiveTotal、archiveAdded、archiveRestored、archiveByReason、byPrefix（prefix、current、revoked、renamed、removed）。refLibrary 可为 null，成功时含 stageDir、files（name、sourceType）、archivePath、archiveRelPath 和上述总数、archiveAdded、archiveByReason。
- cross 的 summary 逐省含 province、abbr、postCount、spbCount、matchCount、pendingCount、matchRate 及各类计数。details 逐省含 province、abbr、counts、buckets。分组为 exact、normalized、sameName、extended、address、near、suspected、weakSuspected、addressNear、crossDistrict（summary 用 cross）、postOnly、spbOnly。每组最多展示 100 项，counts 保留实际总数。grand 为汇总。无匹配文件时仅返回 provinceCount 为 0、reportPath 为 null、reportText 为空串和空 summary。
- 16 仅处理 D/exports 内可识别的数据、报告、日志，按类别与组保留当天及最新文件。categories 按 data、report、log 映射到 `{count,bytes,label}`。预览另有 `{keptToday,keptLatest,files:[{name,size,category,group,date}]}`。执行另有 `{removed:[文件名],failed:[{name,error}]}`，total 和 bytes 只算实际删除。

## 港澳台采集

依据 [postal/index.js](https://github.com/QWERx29/postmark/blob/95aab50/postal/index.js)、[base-updater.js](https://github.com/QWERx29/postmark/blob/95aab50/postal/base-updater.js)。站点键 hk、mo、tw、agencytw。独立于大陆作业，全组同时只跑一个，保留最近 10 个。

| 编号 | 方法与路径 | 输入 | 成功响应 | 特有错误 |
| --- | --- | --- | --- | --- |
| 17 | POST★ `/api/postal/crawl/start` | `{only?,delay?,timeout?,attempts?,dryRun?}`。only 数组或逗号串。间隔默认 0.4 秒且 ≥0，超时默认 30 秒且 ≥1，尝试默认 3 次且至少 1 次。dryRun 接受 true、字符串 true 或数字 1 | `{jobId}` | 409 已有作业 |
| 18 | GET `/api/postal/crawl/status` | `?job=ID&cursor=0` | `{jobId,state,logs,cursor,startedAt,finishedAt,summary,outputDir,logFile,error}`，时间为 ISO 字符串，未结束时 finishedAt 为 null。state 为 running、done、failed | 404 未知或过期作业 |
| 19 | POST★ `/api/postal/apply-base` | `{jobId}`，只复制非 failed 且有文件的项 | `{updated,files:[{key,source,baseFile,target}],errors:[字符串],baseDir}`，逐项写入失败也可返回 200 | 400 无摘要，404 未知作业，409 本组仍有作业运行 |
| 20 | GET `/api/postal/files` | 无 | `{files,outputs}` | 无来源仍 200 |

18 的 summary 初始为 null，完成后每项含 key、label、prefix、baseFile、fileName、status、count、file、elapsedMs。ok 或 warning 另带 dropped、duplicates、warnings，failed 带 error。20 的 outputs 项为 `{key,label,name,url,size,mtime}`，仅列有产出的站点。files 每站一项，另带 source、baseFile、baseExists、outputName、outputMtime。优先非空 base，再取 output 中日期最新的 prefix-YYYYMMDD.csv（同日期按 mtime，兼容 prefix.csv）。source 为 none 时 name、url 为 null，size、mtime 为 0。

## 机戳、机构号和地图

依据 [uprins.js](https://github.com/QWERx29/postmark/blob/95aab50/uprins.js)、[orgcode.js](https://github.com/QWERx29/postmark/blob/95aab50/orgcode.js) 和 server.js 的 serveOsmTile。21 异常体为 `{ok:false,error}`，22–25 抛错时为 `{ok:false,matched:false,error}`。机构号模块的业务失败通常仍是 HTTP 200，需检查 ok、reason 和对应业务字段。

| 编号 | 方法与路径 | 输入 | 成功或业务响应 | 错误或 reason |
| --- | --- | --- | --- | --- |
| 21 | POST★ `/api/tools/uprins` | `{url}`，HTTP(S) 的 s.uprins.com 或 hzrxsm.com（含 m、www，需 code） | `{ok:true,text,fields,image}`，fields 为 `[{key,label,value}]` 或 null，image 为图片 data URL 或 null | 400 链接非法，422 页面无法识别，502 上游、跳转、超时或页面过大 |
| 22 | POST★ `/api/orgcode/lookup` | `{province,city?,district?,name,radius?}`，名称至少两字，半径默认 200000 米，正数限 5000–1000000 | `{ok,matched,tried?,candidates?,reason?,message?}`，命中时展开网点字段。tried 为查询前缀数组 | name-too-short、no-province、no-root、no-geo、ambiguous、region-mismatch、not-found、request-failed、throttled |
| 23 | POST★ `/api/orgcode/lookup-code` | `{orgCode,orgTypes?}`，去非数字后 8 位，默认依次查字符串 5、9 | `{ok,matched,reason?,message?}`，命中展开网点字段并带 cityName | bad-code、not-found、request-failed、throttled |
| 24 | POST★ `/api/orgcode/status` | `{orgCode}`，同 23 | `{ok,hasData,reason?,message?}`，有数据另含 managerName、managerPhone、contactName、contactPhone、branchProvince、branchCity、branchCounty、businessHours、raw | bad-code、request-failed，查无数据 hasData 为 false |
| 25 | POST★ `/api/orgcode/theme-by-postal` | `{postalCode,latitude,longitude}`，去非数字后 6 位，坐标可转有限数 | `{ok,items:[网点],reason?,message?}`，只保留机构号以该邮编开头的项 | bad-code、no-coords、request-failed、throttled |
| 26 | GET `/api/osm/{z}/{x}/{y}.png` | 十进制 z 为 1–2 位，x、y 各 1–7 位，0≤z≤19，0≤x,y<2^z | 瓦片字节，沿用上游类型或 image/png，带 Content-Length | 纯文本 400 Bad tile path 或 Bad tile coords，502 tile upstream 加状态码或 tile fetch failed，502 禁缓存 |

网点字段为 orgCode、orgName、orgAddress、orgType、provName、distCode、postalCode、latitude、longitude，坐标可为 null。候选不含 orgType、distCode、postalCode。request-failed、throttled 时 ok 为 false。26 代理 tile.openstreetmap.org，超时 15 秒，使用专用 User-Agent，内存按先入先出最多 400 张。成功带 `Cache-Control: public, max-age=604800`，命中另带 `X-Tile-Cache: hit`。

## 备份、快照与恢复

依据 [backup.js](https://github.com/QWERx29/postmark/blob/95aab50/backup.js)、[zip-lite.js](https://github.com/QWERx29/postmark/blob/95aab50/zip-lite.js)、[js/maintenance.js](../js/maintenance.js)。28、29 的 JSON 上限均为 128 MiB。数据库已打开且完成迁移时由数据库导出，忽略请求内的 tables，否则使用请求表。备份目录为 D/backups，暂存位于 D/cache/tmp/_staging，服务启动时清理残留暂存。

| 编号 | 方法与路径 | 输入与作用 | 成功响应 | 特有错误 |
| --- | --- | --- | --- | --- |
| 27 | GET `/api/backup/files` | 无，列出非点开头的 zip、json 普通文件，mtime 降序 | `{backupDir,files:[{name,size,mtime,kind,downloadUrl}]}`，kind 为 package 或 snapshot | 读目录失败回空列表 |
| 28 | POST★ `/api/backup/snapshot` | `{tables?,reason?,keep?}`，reason 默认 manual，keep 正整数，默认 POSTMARK_BACKUP_KEEP 或 20，仅轮换 autosnapshot 文件 | `{ok:true,name,size,createdAt,counts,kept}` | 400 五张业务表均空 |
| 29 | POST★ `/api/backup/create` | `{tables?,base?,note?}`，base 为参考库签名，note 截至 200 字符 | `{ok:true,name,size,createdAt,counts,images:{count,bytes},downloadUrl}` | 400 五张业务表均空且无图片 |
| 30 | POST★ `/api/backup/inspect` | 原始 zip 字节流，默认上限 2 GiB，可用 POSTMARK_BACKUP_MAX_BYTES 指定字节数。只暂存 | `{token,manifest,tables,base,images:{count,bytes},warnings}`，无 ok | 400 空包、中断、格式或路径非法、版本过高、缺清单或表、图片超 20 万张，413 上传或受限条目超限 |
| 31 | POST★ `/api/backup/apply` | `{token,images?}`，仅 overwrite 覆盖，默认 skip。只搬图片，表由前端另行恢复 | `{ok:true,images:{copied,overwritten,skipped,failed},imagesDir,mode,stagingDir}`，失败项存在时保留暂存路径，否则为空串 | 400 非法或过期 token，逐图失败看 failed |
| 32 | POST★ `/api/backup/discard` | `{token}`，清理暂存和上传包 | `{ok:true,discarded:true}` | 400 非法 token |
| 33 | POST★ `/api/backup/delete` | `{name}` 或优先 `{names:[文件名]}`，去重后 1–500 个 | 单个 `{ok:true,deleted:boolean,name}`，不存在为 false。批量 `{ok:true,deleted:数量,total,files:[{name,deleted,error?}]}` | 400 单个非法名或批量数量越界，批内错误逐项返回 |

- tables 包含五张业务数组、trash、trashMeters、trashMails、trashReturns、trashWishes、achievements、history 和兼容标记 hasWishes、hasAchievements。缺数组补空数组，成就和历史可为 null。counts 统计各数组长度和已解锁成就数，不含历史和标记。
- 快照 JSON 为 `{format,version,createdAt,reason,counts,tables}`，格式 postmark-snapshot，版本 1。ZIP 含 manifest.json、tables.json、可选 base.json 和 images/。清单为 `{format,version,app,createdAt,counts,images,base,note,tablesFile,imagesRoot}`，格式 postmark-backup，版本 1。读取清单限 2 MiB、表限 512 MiB，base.json 可选，读取失败可忽略。仅解出允许的图片，数量不足或版本差异见 warnings。token 为 16 位小写十六进制。删除文件名限字母、数字、下划线、点、连字符，不能以点开头，仅 zip 或 json。
- **下载地址存在差异**。27、29 的 downloadUrl 是 `/data/backups/<编码文件名>`，通用静态规则会拒绝并返回 403。维护页实际按文件名拼出 `/output/backup/<编码文件名>`。R10 应分别记录字段值与真实下载结果。

## 图片

依据 [img-export.js](https://github.com/QWERx29/postmark/blob/95aab50/img-export.js)、[js/image-upload.js](../js/image-upload.js)。异常体为 `{error,conflict,fileName}`，后两项默认 false、空串。当前只配置 D/images，legacyDir 为空。文件项 F 为 `{name,relPath,size,mtime,source}`，source 为 current 或 legacy，relPath 用正斜杠。列表按 mtime 降序。

| 编号 | 方法与路径 | 输入 | 成功响应 | 特有错误 |
| --- | --- | --- | --- | --- |
| 34 | GET `/api/images/config` | 无 | `{imagesDir,legacyDir,legacyExists,custom,maxFileBytes,unfiledDir}`，custom 取决于 POSTMARK_DATA_DIR，未归档目录为 _unfiled | 共用错误 |
| 35 | GET `/api/images/all` | 可选 `?limit=N`，非正整数或缺省不限，递归时先限量再排序 | `{imagesDir,legacyDir,files:[F 加 subdir]}` | 共用错误 |
| 36 | POST★ `/api/images/migrate-legacy` | `{}`，迁移旧图并保留相对路径 | `{ok:true,moved,skipped,failed,bytes,target,legacyDir,empty}`，当前无旧目录时 empty 为 true，计数为 0 | 共用错误 |
| 37 | GET `/api/images/exists` | `?name=文件名&subdir=子目录`，subdir 可省 | `{exists,fileName,relPath,size}`，不存在 size 为 0 | 400 缺名只回 `{error}`，400 非法名，403 越界 |
| 38 | GET `/api/images/list` | 可选 `?subdir=子目录&limit=N`，默认根目录，非正整数或缺省按 500，单层排序后截取 | `{imagesDir,files:[F]}` | 共用错误 |
| 39 | POST★ `/api/images/save` | `{dataUrl,fileName,subdir?,conflict?}`，见下 | `{ok:true,imagesDir,relPath,fileName,size,renamed,overwritten}` | 400 数据、名称或签名非法，403 越界或无权限，409 重名或编号耗尽，413 超限，500 建目录失败，507 磁盘满 |
| 40 | POST★ `/api/images/delete` | `{fileName,subdir?}` 或优先 `{relPath,legacy?}`，仅 true 选旧目录 | `{ok:true,deleted,relPath}`，不存在为 false | 400 名称、路径非法或无旧目录，403 越界或无权限 |

39 请求上限为 `ceil(50 MiB × 4/3) + 2 MiB`，解码后最多 50 MiB。支持 base64 或百分号编码的 data URL。清洗文件名和单层子目录，缺扩展名按 MIME 补齐，校验 JPEG（含 jpeg、jpg、jfif、jpe）、PNG、WebP、BMP 文件头。重名默认 409 并带 conflict 为 true 和 fileName，rename 尝试 _1 至 _999，overwrite 覆盖。先写临时文件并核对长度，再改名。

## 静态资源与下载

下表按分发优先级列出 GET 行为。专用目录按解码后的相对路径 resolve，再校验目录边界，越界为纯文本 403 Forbidden。成功均为 200、`Cache-Control: no-cache`，瓦片走 26 的独立规则。

| 路径 | 文件来源与响应 |
| --- | --- |
| `/output/backup/*` | D/backups，流式下载 |
| `/output/_refstage/*` | D/cache/tmp/_refstage，对比生成的参考库快照，流式下载 |
| `/output/*` | D/exports，流式下载。以上三项均要求目标在对应目录内部，目录根本身返回 403。SVG 另加 `Content-Disposition: attachment` |
| `/images/*` | D/images，普通文件读取。允许目标等于目录根，随后按读目录处理。当前没有旧目录回退 |
| `/base/*` | D/exports/reference 存在时整目录优先，否则 R/base。首次准备可写库时校验复制随包库再改名并重配爬虫。目录根本身 403，普通文件读取 |
| `/`、`/index.html`、通用目录及其 index.html | 根映射 R/index.html，目录尝试 index.html。文件名忽略大小写匹配 index.html 时读 UTF-8，替换首个 `/*__POSTMARK_SETTINGS__*/null` 为数据库设置 JSON。库不可读时用空对象，转义小于号、U+2028、U+2029，缺标记原样返回。读文件失败 404 |
| 其余路径（含 `/css/*`、`/js/*`、`/geo/*`） | 规范化后从 R 读取。拒绝 R 之外、D 自身及其内部、以及首段忽略大小写为 data、images、output、.userdata 的路径，返回 403。无 SPA 回退 |

- 普通文件整文件读取，ENOENT、EISDIR 返回 404 Not Found，其他读取错误为 500 Internal Server Error。流式下载先 stat，失败或非普通文件返回 404，成功带 Content-Length，中途读取失败断开连接。没有 Range 分支。
- 扩展名转小写。带 `charset=utf-8` 的类型为 html → text/html、css → text/css、js → application/javascript、json → application/json、svg → image/svg+xml。其余为 csv → text/csv、zip → application/zip、png → image/png、jpg/jpeg/jfif/jpe → image/jpeg、webp → image/webp、bmp → image/bmp、ico → image/x-icon、woff/woff2 → font/woff 或 font/woff2。未列类型（含 xlsx、txt）为 application/octet-stream。

## R10 对照步骤（待用户执行）

1. 用相同初始数据的独立副本分别记录 Node 与 Rust 结果。逐项比较方法、查询串、请求体、状态码、响应头、字段类型、缺省值、空数组、null 与字段缺失。动态路径、时间、作业 ID 和 token 比较格式及后续引用关系。
2. 核对 01–11 的来源拒绝、缓存命中与缺失、重名导出、空库与已迁移库、重复迁移、批量事务失败回滚。核对首屏设置、静态目录边界、中文文件名、下载字节及 12 的启动探测。
3. 核对 13–26 的并发冲突、增量轮询、取消、部分失败、参考库更新、清理预览与执行、机构号未命中及限流、瓦片缓存与上游失败。
4. 核对 27–40 的旧包兼容、快照轮换、暂存取消、跳过与覆盖、表恢复、重名图片、超限和删除不存在文件。结合前端走完导入、导出、数据体检，再对照去掉 Node 后的启动和数据位置。
