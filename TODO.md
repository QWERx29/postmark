# 改进待办（Backlog）

> 2026-12-07 按「当前页面」重排：先列各页面要改的地方；跨页面的归入「全局 / 大范围修改」；新页面 / 新模块单列「新增」。
> 已完成项不再列入待办，只在文末归档；未启动应用、未运行测试，完成一项后请在真实应用中验证。
> 工作量：小 = 单文件改动；中 = 多文件或需设计；大 = 新模块 / 重构。

## 数据安全（维护）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 备份加固 | 备份固定在 `output/backup/`，无异地副本、无提醒、无校验和、无加密 | 目录可选或备份后复制到 OneDrive；超期提醒；manifest + sha256；可选密码；恢复前记录级 diff | [backup.js](backup.js)、[js/maintenance.js](js/maintenance.js) | 中 | 未做 |
| 回收站旧码 | 1 条旧随机码（长寿路邮政支局 `35000447`） | 恢复时按名称重查一次 | [js/store.js](js/store.js)、[js/maintenance.js](js/maintenance.js) | 小 | 未做 |
| 愿望清单纳入备份 | 愿望清单存在 localStorage，四表备份 / 快照不含它 | 备份包与快照加 wishes 表；恢复时合并 / 覆盖 | [backup.js](backup.js)、[js/maintenance.js](js/maintenance.js)、[js/wishstore.js](js/wishstore.js) | 中 | 未做 |

## 工具箱

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 随机网点「排除已收集」 | 只从有效网点抽，不排除已收集 | 加开关；与愿望清单联动 | [js/tools.js](js/tools.js#L1960) | 小 | 未做 |
| 机戳查询一键入表 | 只支持复制字段 | 解析结果存入「邮资机戳」表 | [js/tools.js](js/tools.js#L396-L566)、[js/meterstore.js](js/meterstore.js) | 小 | 暂缓（先不做） |

## 网点分布

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 旧记录批量回填坐标 | 新记录已随 11185 查询写坐标；旧记录只能在「未定位记录」里逐条补 | 按名称批量查 11185 回填，带进度 / 取消 / diff | [js/office-map.js](js/office-map.js)、[js/coord-dialog.js](js/coord-dialog.js)、[orgcode.js](orgcode.js) | 中 | 部分（新记录已写入） |

## 统计

暂无待办（2026-12-07 完成戳种构成图表、年度总结入口，见文末归档）。

## 成就

暂无待办（2026-12-07 完成市级 / 县级地图下钻、半省阶梯、年度总结海报，见文末归档）。

## 全局 / 大范围修改

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 空码记录的去重 | `planImport` 只按 id / 机构号判重，空码只能靠 id | 空码时回退「省 + 市 + 县 + 网点名 + 盖销日期」 | [js/store.js](js/store.js#L724-L752)、[js/app.js](js/app.js) | 中 | 未做 |
| 收藏业务字段 | 无来源 / 价格 / 复品 / 让品字段 | 先评估字段膨胀；复品清单可导出 Excel，按需再加 | [js/store.js](js/store.js)、[js/form.js](js/form.js)、[js/app.js](js/app.js) | 中 | 未做 |
| 统计页分子口径统一 | 统计页用「营业中记录数」，成就页用「不同网点数」 | 统一为不同网点数，或两页都注明口径 | [js/statistics.js](js/statistics.js)、[js/achievements.js](js/achievements.js) | 中 | 暂缓（2026-12-07 决定先不动） |
| 成就纳入备份 | v1 不写进备份包，恢复后成就状态不随包走 | `backup.js` 加 achievements 表；恢复后可重新评估 | [backup.js](backup.js)、[js/achievements.js](js/achievements.js)、[js/maintenance.js](js/maintenance.js) | 中 | 未做 |

## 新增（新页面 / 新模块）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 机构号核验工作台 | 待核只能靠离线 CSV；导入逐条串行、不可取消；限流被当未匹配 | 新页面：查询落盘、批量核验、进度 / 取消 / 退避重试、diff、变更日志；记录列表加「待核」筛选 | [js/app.js](js/app.js)、[orgcode.js](orgcode.js)、[scripts/fix-instcode.js](scripts/fix-instcode.js)、[scripts/analyze-instcode-pending.js](scripts/analyze-instcode-pending.js) | 中 | 未做 |
| 数据体检页 | 问题记录靠离线脚本 | 新页面：重复、空码、前缀≠邮编、名称不符、照片缺失 / 孤儿、日期非法、重复戳号、机戳字段不全、回收站超期；安全项一键修 | [scripts/export-problem-records.js](scripts/export-problem-records.js)、[scripts/apply-problem-fixes.js](scripts/apply-problem-fixes.js) | 中 | 未做 |
| 记录合并向导 | 同网点多条只能逐条手改 | 新流程：选主记录，合并戳号（去重）/ 照片 / 备注 / 机戳，保留变更日志 | [js/store.js](js/store.js)、[js/app.js](js/app.js)、[js/record-detail.js](js/record-detail.js) | 中 | 未做 |
| 愿望清单 | 手动记录页面已完成（名称 / 地址 / 内容 / 状态 / 日期），并支持省 / 市 / 县三级筛选、从本地 base 网点库匹配、自动填入地址 / 邮编；尚未做「从 base 选未收集网点」的独立清单、地图高亮、与随机网点联动 | 在现有页面上补：从 base 选未收集网点、地图高亮、与随机网点联动 | [js/wish-list.js](js/wish-list.js)、[js/wishstore.js](js/wishstore.js)、[js/postodb.js](js/postodb.js)、[js/tools.js](js/tools.js) | 中 | 部分 |

> 建议先做：机构号核验工作台 + 数据体检页（共用 11185 查询与问题记录），再补空码去重 / 表单暂存两个小口子。

## 不建议现在做

- 云同步 / 账号体系：与本地隐私定位冲突，成本高。
- 泛泛增加统计图表：具体项（戳种构成等）已单列，其余边际收益低。
- 自动更新：便携版分发场景收益有限。
- 成就等级 / 排行榜 / 签到 / 每日任务：已决定不做。

## 已完成（归档，不再列入待办）

- 2026-11-30：README 校正、图标与关于页、深色模式、存储缓存、损坏恢复、对比去 exe、临时文件清理、`npm test` 聚合。
- 2026-12-05：成就 v1（37 枚徽章、徽章墙 / 点亮地图 / 年度总结、[设计文档](docs/achievements-design.md)）。
- 2026-12-07：录入日戳保存不再因机构号为空被拦——按名称查不到时用邮编生成兜底码并标待核（`js/form.js`）；
  「全部记录」导出跟随选中 / 当前筛选，导入导出合并为「导入 / 导出」弹窗（`js/app.js`、`index.html`）；
  批量编辑增加邮局类型 / 状态与机构号（8 位校验，`js/app.js`、`index.html`、`css/style.css`）。
- 2026-12-07（统计 / 成就）：统计页加戳种构成环形图、顶部「年度总结」入口（带当前年份跳到成就页，`js/statistics.js`、`js/app.js`、`index.html`）；
  成就页点亮地图支持省 → 市 → 县逐级下钻与返回（`js/achievement-page.js`、`js/geo-points.js`、`js/profile.js`）；
  新增「半壁」「半城」两枚 50% 阶梯徽章（徽章总数 37 → 39，`js/achievements.js`）；
  年度总结可导出 PNG 长图，勾选分享版隐藏网点名（`js/achievement-page.js`、`index.html`、`css/style.css`）。
- 2026-12-07（全局搜索）：新增 Ctrl+K 全局搜索面板（`js/global-search.js`、`index.html`、`css/style.css`），
  统一检索日戳记录 / 网点参考库 / 邮件 / 国际退信 / 愿望清单 / 邮资机戳 / 国家（地区）/ 页面功能；
  智能识别机构号、邮件号、邮编、国家代码与日期，支持「北京 主题邮局」「2024 有照片」「美国 退信」等自然语言筛选，
  以及错字 / 漏字容错、按相关度分组排序、最近搜索与无结果近似建议；
  顶栏增加搜索入口，↑ / ↓ / Enter / Ctrl+Enter / Esc 键盘操作；
  搜索结果可跳到「全部记录」并带筛选（`js/app.js` 的 `AppNav.showRecords`）。
- 同期：11185 坐标入库、Markdown 备注预览、网点分布页、画廊戳种筛选。
