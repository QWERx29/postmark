# 改进待办（Backlog）

> 2026-12-12 按「当前页面」重写：页面内修改 / 全局大范围 / 新增模块；状态列区分 未做 / 部分 / 暂缓 / 待评估。
> 已完成项只在文末归档；未启动应用、未运行测试，完成一项后请在真实应用中验证。
> 工作量：小 = 单文件改动；中 = 多文件或需设计；大 = 新模块 / 重构。

## 首页概览

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 统一待办中心 | 待核机构号、超期邮件、待寄 / 久未回愿望、备份超期、未定位记录、数据体检问题、base 影响、回收站到期分散在各页 | 首页加「需要处理」卡片，聚合计数 + 一键跳转；侧边栏用红点 | [js/app.js](js/app.js)、[js/store.js](js/store.js)、[js/mailstore.js](js/mailstore.js)、[js/wishstore.js](js/wishstore.js)、[js/maintenance.js](js/maintenance.js) | 中 | 未做 |

## 录入日戳（表单）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 新增记录命中愿望网点 | 录入时不知道这个网点是否在愿望清单里 | 保存后按网点键匹配愿望，提示「该网点在愿望清单中，标记已回 / 查看愿望」 | [js/form.js](js/form.js)、[js/wishstore.js](js/wishstore.js) | 小 | 未做 |
| EXIF 时间 / GPS 辅助录入 | 上传只读 EXIF 方向 | 读 `DateTimeOriginal` + GPS，建议盖销日期与所在地区 | [js/image.js](js/image.js#L124)、[js/image-upload.js](js/image-upload.js)、[js/form.js](js/form.js) | 中 | 待评估 |

## 全部记录（列表）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 导入预览 + CSV 导入 | `planImport` 只给重复条数，不能逐行看差异；导入只支持 JSON / Excel | 导入前展示逐行新增 / 重复 / 错误；补 CSV 导入 | [js/app.js](js/app.js)、[js/store.js](js/store.js#L770)、[index.html](index.html) | 中 | 未做 |

## 记录详情

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 编辑历史 / 撤销 | 回收站只覆盖删除，`update` 直接覆盖，改错无法回退 | 记录最近 5 个版本（IndexedDB）或「撤销上次编辑」toast；详情加「历史」 | [js/store.js](js/store.js)、[js/record-detail.js](js/record-detail.js) | 中 | 未做 |

## 邮戳图片（画廊）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 缩略图 | 画廊 `loading="lazy"` 但加载原图 | 上传生成 480px 缩略图；列表 / 画廊 / 详情用缩略图，看大图才取原图 | [js/gallery.js](js/gallery.js#L526)、[js/image-upload.js](js/image-upload.js)、[img-export.js](img-export.js) | 中 | 未做 |
| 照片去重 / 批量整理 | 同图重复上传无提示；戳种只能逐张改 | 内容 hash 判重；画廊多选后批量改戳种 / 挂接 / 删除（孤儿页已有） | [js/image-upload.js](js/image-upload.js)、[img-export.js](img-export.js)、[js/gallery.js](js/gallery.js) | 中 | 未做 |

## 数据安全（维护）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 备份加固 | 固定在 `output/backup/`，无异地副本、无提醒、无校验和、无加密 | 目录可选或备份后复制到 OneDrive；超期提醒；manifest + sha256；可选密码；恢复前记录级 diff | [backup.js](backup.js)、[js/maintenance.js](js/maintenance.js) | 中 | 未做 |
| 备份覆盖愿望清单 + 成就 | 愿望清单和成就状态都在 localStorage，四表备份 / 快照不含 | 备份包与快照加 wishes / achievements；恢复时合并 / 覆盖 | [backup.js](backup.js)、[js/maintenance.js](js/maintenance.js)、[js/wishstore.js](js/wishstore.js)、[js/achievements.js](js/achievements.js) | 中 | 未做 |
| 回收站旧码 | 1 条旧随机码（长寿路邮政支局 `35000447`） | 恢复时按名称重查一次 | [js/store.js](js/store.js)、[js/maintenance.js](js/maintenance.js) | 小 | 未做 |

## 工具箱

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 随机网点「排除已收集」 | 只从有效网点抽，不排除已收集 | 加开关；与愿望清单联动 | [js/tools.js](js/tools.js#L2097) | 小 | 未做 |
| 机戳查询一键入表 | 只支持复制字段 | 解析结果存入「邮资机戳」表 | [js/tools.js](js/tools.js)、[js/meterstore.js](js/meterstore.js) | 小 | 暂缓（先不做） |

## 网点分布

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 旧记录批量回填坐标 | 新记录已随 11185 查询写坐标；旧记录只能在「未定位记录」里逐条补 | 按名称批量查 11185 回填，带进度 / 取消 / diff | [js/office-map.js](js/office-map.js)、[js/coord-dialog.js](js/coord-dialog.js)、[orgcode.js](orgcode.js) | 中 | 部分（新记录已写入） |
| 点位聚合 / 求戳路线 | 点多了会重叠；愿望清单没有坐标和路线 | 低 zoom 聚合；愿望补坐标后按最近邻排序，导出求戳顺序 | [js/office-map.js](js/office-map.js)、[js/geo-points.js](js/geo-points.js)、[js/wish-list.js](js/wish-list.js) | 中 | 待评估 |

## 统计

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 求戳统计 | 统计页没有愿望清单维度；年度总结的邮件 / 退信一节没有愿望清单 | 漏斗（待寄 / 已寄 / 已回 / 放弃）、平均回件天数；年度总结加「求戳」一节 | [js/statistics.js](js/statistics.js)、[js/achievement-page.js](js/achievement-page.js#L883)、[js/wishstore.js](js/wishstore.js) | 中 | 未做 |
| 同比 / 完成预测 | 只有当月 / 当年，无同比；无完成时间预测 | 年度同比；按近 12 个月速度预测省份完成时间 | [js/statistics.js](js/statistics.js) | 中 | 待评估 |

## 成就

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 求戳徽章 | 39 枚徽章里没有愿望清单维度 | 首封求戳回件、10 封回件、5 个国家回件等 | [js/achievements.js](js/achievements.js)、[js/wishstore.js](js/wishstore.js) | 小 | 未做 |
| 徽章详情「查看相关记录」 | 详情只有条件 / 进度 / 时间 | 加按钮跳到筛选后的记录 / 愿望 / 邮件 | [js/achievement-page.js](js/achievement-page.js) | 小 | 未做 |

## 愿望清单

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 愿望侧入口与状态联动 | 愿望与邮件 / 日戳互不写入（[js/wishstore.js](js/wishstore.js#L1-L10)） | 愿望行显示关联邮件 / 记录；已回一键建日戳；状态自动推进 | [js/wishstore.js](js/wishstore.js)、[js/mailstore.js](js/mailstore.js)、[js/store.js](js/store.js) | 中 | 未做 |
| 从 base 选未收集网点 + 地图 / 随机联动 | 现在只能手动填；没有「选未收集网点」入口 | 从 base 筛选未收集网点加入愿望；地图高亮；随机网点与愿望联动 | [js/wish-list.js](js/wish-list.js)、[js/wishstore.js](js/wishstore.js)、[js/postodb.js](js/postodb.js)、[js/tools.js](js/tools.js) | 中 | 部分 |
| 地址标签 / 求戳信导出 | 愿望清单没有导出 | 批量选中导出 CSV / Excel（邮编 / 地址 / 收件人 / 求戳内容）；可选 HTML / Word 模板 | [js/wish-list.js](js/wish-list.js)、[js/export-utils.js](js/export-utils.js) | 中 | 未做 |
| 批量状态 + 提醒 | 只能逐行改状态；没有超期提醒 | 批量改待寄 / 已寄 / 已回 / 放弃；待寄 >30 天、已寄 >60 天未回提醒 | [js/wish-list.js](js/wish-list.js)、[js/wishstore.js](js/wishstore.js) | 小 | 未做 |

## 邮件管理

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 从愿望生成待发邮件 | 邮件与愿望不互通 | 愿望行「生成待发邮件」预填寄达地 / 内容；邮件行回链愿望 | [js/mail-list.js](js/mail-list.js)、[js/mailstore.js](js/mailstore.js)、[js/wishstore.js](js/wishstore.js) | 中 | 未做 |
| 17TRACK 在途自动刷新 | 只能手动批量查询 | 打开「在途」时自动刷新在途邮件；限流退避 | [js/mail-list.js](js/mail-list.js)、[index.html](index.html) | 小 | 未做 |

## 全局 / 大范围修改

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 求戳链接的数据模型与迁移 | 三张表没有关联字段，状态各走各的 | 定义 `wishId` / `mailId` / `recordId` 与状态机（待寄 → 已寄 → 已回 / 放弃），备份 / 恢复兼容 | [js/wishstore.js](js/wishstore.js)、[js/mailstore.js](js/mailstore.js)、[js/store.js](js/store.js) | 中 | 未做 |
| base 变更影响报告 | 爬虫只更新 base，不告诉用户哪些记录 / 愿望受影响 | 对比后按省市区 + 名称匹配，列出更名 / 撤销 / 暂停 / 疑似撤下；可跳转、可更新 / 标记 | [crawler-engine.js](crawler-engine.js)、[js/crawler.js](js/crawler.js)、[js/postodb.js](js/postodb.js)、[js/wishstore.js](js/wishstore.js) | 中 | 未做 |
| 空码记录的去重 | `planImport` 只按 id / 机构号判重 | 空码回退「省 + 市 + 县 + 网点名 + 盖销日期」 | [js/store.js](js/store.js#L770)、[js/app.js](js/app.js) | 中 | 未做 |
| 收藏业务字段 | 无来源 / 价格 / 复品 / 让品字段 | 先评估字段膨胀；复品清单导出 Excel，按需再加 | [js/store.js](js/store.js)、[js/form.js](js/form.js)、[js/app.js](js/app.js) | 中 | 未做 |
| 统计页分子口径 | 统计用营业中记录数，成就用不同网点数 | 统一或两页注明 | [js/statistics.js](js/statistics.js)、[js/achievements.js](js/achievements.js) | 中 | 暂缓 |
| 新模块测试 + CI | wishlist / global-search / achievements / profile / office-map 无对应测试；无 CI | 补 4 个离线测试；GitHub Actions 跑 `npm test` | `scripts/`、`.github/` | 中 | 未做 |

## 新增（新页面 / 新模块）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 机构号核验工作台 | 待核只能靠离线 CSV；导入逐条串行、不可取消；限流被当未匹配 | 新页面：缓存落盘、批量核验、进度 / 取消 / 退避、diff、变更日志；记录列表加「待核」筛选 | [js/app.js](js/app.js)、[orgcode.js](orgcode.js)、[scripts/fix-instcode.js](scripts/fix-instcode.js) | 中 | 未做 |
| 数据体检页 | 问题记录靠离线脚本 | 新页面：重复、空码、前缀≠邮编、名称不符、照片缺失 / 孤儿、日期非法、重复戳号、机戳不全、回收站超期；安全项一键修 | [scripts/export-problem-records.js](scripts/export-problem-records.js)、[scripts/apply-problem-fixes.js](scripts/apply-problem-fixes.js) | 中 | 未做 |
| 记录合并向导 | 同网点多条只能逐条手改 | 选主记录，合并戳号 / 照片 / 备注 / 机戳，保留变更日志 | [js/store.js](js/store.js)、[js/app.js](js/app.js)、[js/record-detail.js](js/record-detail.js) | 中 | 未做 |
| LAN / 手机现场录入 | 只监听 `127.0.0.1` | 可选局域网模式 + 一次性 token / 二维码；手机拍照进 `_unfiled`；默认关闭 | [server.js](server.js)、[launch.js](launch.js)、新移动页 | 大 | 待评估 |
| 邮集 / 展品编排 | 无 | 选记录、排序、写说明、导出目录（Excel / HTML） | 新模块 | 大 | 待评估 |
| OCR 识别日戳 / 信封 | 无 | 候选 + 人工确认；准确率不足就砍 | 新模块 | 大 | 待评估 |

> 建议先做：求戳闭环（链接 + 邮件 / 记录联动 + 标签导出）+ base 变更影响报告；工程侧补新模块测试 + CI。

## 不建议现在做

- 云同步 / 账号体系：与本地隐私定位冲突，成本高。
- 泛泛增加统计图表：具体项（求戳统计等）已单列，其余边际收益低。
- 自动更新：便携版分发场景收益有限。
- 成就等级 / 排行榜 / 签到 / 每日任务：已决定不做。

## 已完成（归档，不再列入待办）

- 2026-11-30：README 校正、图标与关于页、深色模式、存储缓存、损坏恢复、对比去 exe、临时文件清理、`npm test` 聚合。
- 2026-12-05：成就 v1（37 枚徽章、徽章墙 / 点亮地图 / 年度总结、[设计文档](docs/achievements-design.md)）。
- 2026-12-07：空码保存不再硬拦截（邮编兜底 + 待核）、导出跟随选中 / 当前筛选、批量编辑加状态与机构号；统计页戳种构成与年度总结入口、成就地图下钻与 50% 阶梯、年度总结 PNG、Ctrl+K 全局搜索。
- 同期：11185 坐标入库、Markdown 备注预览、网点分布页、画廊戳种筛选。
