# 改进待办（Backlog）

> 2026-12-14 复核：按「当前页面」重写：页面内修改 / 全局大范围 / 新增模块；状态列区分 未做 / 部分 / 暂缓 / 待评估。
> 已完成项只在文末归档；未启动应用、未运行测试，完成一项后请在真实应用中验证。
> 工作量：小 = 单文件改动；中 = 多文件或需设计；大 = 新模块 / 重构。

## 首页概览

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 统一待办中心 | 待核机构号、超期邮件、待寄 / 久未回愿望、备份超期、未定位记录、数据体检问题、base 影响、回收站到期分散在各页 | 首页加「需要处理」卡片，聚合计数 + 一键跳转；侧边栏用红点 | [js/app.js](js/app.js)、[js/store.js](js/store.js)、[js/mailstore.js](js/mailstore.js)、[js/wishstore.js](js/wishstore.js)、[js/maintenance.js](js/maintenance.js) | 中 | 未做 |
| 概览卡与省份排名可下钻 | 4 张概览卡只写 `textContent`，省份排名行只有文本；看到数字后要自己回「全部记录」再筛一遍 | 概览卡点击跳到对应筛选（如「覆盖省级」→ 按省分组视图）；排名行点击按该省筛「全部记录」 | [js/stats.js](js/stats.js#L22)、[js/app.js](js/app.js)、[index.html](index.html)、[css/style.css](css/style.css) | 小 | 已完成（2026-12-14） |

## 录入日戳（表单）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 新增记录命中愿望网点 | 录入时不知道这个网点是否在愿望清单里 | 保存后按网点键匹配愿望，提示「该网点在愿望清单中，标记已回 / 查看愿望」 | [js/form.js](js/form.js)、[js/wishstore.js](js/wishstore.js) | 小 | 已完成（2026-12-12） |
| EXIF 时间 / GPS 辅助录入 | 上传只读 EXIF 方向 | 读 `DateTimeOriginal` + GPS，建议盖销日期与所在地区 | [js/image.js](js/image.js#L124)、[js/image-upload.js](js/image-upload.js)、[js/form.js](js/form.js) | 中 | 待评估 |
| 粘贴上传（录入日戳） | 表单照片区已支持拖文件、Ctrl+V 粘贴截图（2026-12-14），缩略图可拖动排序 | 已完成 | [js/image-upload.js](js/image-upload.js)、[js/form.js](js/form.js#L2447) | 小 | 已完成（2026-12-14） |
| 粘贴上传（画廊） | 画廊没有粘贴 / 拖拽上传入口 | 先定「粘贴的图片挂到哪条记录」，再复用上传管线 | [js/gallery.js](js/gallery.js)、[js/image-upload.js](js/image-upload.js) | 小 | 未做 |

## 全部记录（列表）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 导入预览 + CSV 导入 | `planImport` 只给重复条数，不能逐行看差异；导入只支持 JSON / Excel | 导入前展示逐行新增 / 重复 / 错误；补 CSV 导入 | [js/app.js](js/app.js)、[js/store.js](js/store.js#L770)、[index.html](index.html) | 中 | 未做 |
| 列表状态列 | 表格只有机构号 / 省 / 市 / 县 / 名称 / 日期 / 戳号；营业 / 投递部 / 主题邮局 / 临时邮局只在高级筛选里可选，列表里看不出来（假邮局有标签、已撤销只有行变灰） | 加「状态」列，或用小标签标出非「营业」的状态 | [js/app.js](js/app.js#L850)、[index.html](index.html#L484) | 小 | 已完成（2026-12-14） |
| 每页条数 / 跳页 | 固定 20 条（[js/app.js](js/app.js#L523)），只能上一页 / 下一页；← / → 键已可翻页（2026-12-14） | 可选 20 / 50 / 100；补页码输入或直接跳末页 | [js/app.js](js/app.js#L523) | 小 | 部分（键盘翻页已完成） |

## 记录详情

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 编辑历史 / 撤销 | 回收站只覆盖删除，`update` 直接覆盖，改错无法回退 | 记录最近 5 个版本（IndexedDB）或「撤销上次编辑」toast；详情加「历史」 | [js/store.js](js/store.js)、[js/record-detail.js](js/record-detail.js) | 中 | 已完成（2026-12-12：localStorage 最近 5 版 + 详情历史面板 / 恢复） |
| 详情上下条翻阅 | 详情弹窗只能看一条，看完要关掉再点下一条 | 弹窗内加「上一条 / 下一条」（沿用当前列表的筛选与排序），← / → 键切换 | [js/record-detail.js](js/record-detail.js)、[js/app.js](js/app.js) | 小 | 已完成（2026-12-14） |

## 邮戳图片（画廊）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 缩略图 | 画廊 `loading="lazy"` 但加载原图 | 上传生成 480px 缩略图；列表 / 画廊 / 详情用缩略图，看大图才取原图 | [js/gallery.js](js/gallery.js#L526)、[js/image-upload.js](js/image-upload.js)、[img-export.js](img-export.js) | 中 | 未做 |
| 照片去重 / 批量整理 | 同图重复上传无提示；戳种只能逐张改 | 内容 hash 判重；画廊多选后批量改戳种 / 挂接 / 删除（孤儿页已有） | [js/image-upload.js](js/image-upload.js)、[img-export.js](img-export.js)、[js/gallery.js](js/gallery.js) | 中 | 未做 |
| 图片下载 | 画廊只能看大图，没有下载入口；要存原图得去「数据安全 → 图片管理」 | 大图弹窗加「下载原图」；多选后打包 zip | [js/gallery.js](js/gallery.js)、[img-export.js](img-export.js) | 小 | 未做 |

## 数据安全（维护）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 备份加固 | 固定在 `output/backup/`，无异地副本、无提醒、无校验和、无加密 | 目录可选或备份后复制到 OneDrive；超期提醒；manifest + sha256；可选密码；恢复前记录级 diff | [backup.js](backup.js)、[js/maintenance.js](js/maintenance.js) | 中 | 未做 |
| 备份覆盖愿望清单 + 成就 | 愿望清单和成就状态都在 localStorage，原四表备份 / 快照不含 | 备份包与快照加 wishes / achievements；恢复时合并 / 覆盖 | [backup.js](backup.js)、[js/maintenance.js](js/maintenance.js)、[js/wishstore.js](js/wishstore.js)、[js/achievements.js](js/achievements.js) | 中 | 已完成（2026-12-12） |
| 回收站旧码 | 1 条旧随机码（长寿路邮政支局 `35000447`） | 恢复时按名称重查一次 | [js/store.js](js/store.js)、[js/maintenance.js](js/maintenance.js) | 小 | 未做 |
| 回收站只覆盖日戳 | 邮资机戳 / 邮件 / 国际退信 / 愿望删除都是「不可恢复」（[js/meter-list.js](js/meter-list.js#L526)、[js/mail-list.js](js/mail-list.js#L312)、[js/return-list.js](js/return-list.js#L218)） | 四张表也走软删除，回收站按表分组展示；或至少删除前自动落一份六表快照 | [js/meterstore.js](js/meterstore.js)、[js/mailstore.js](js/mailstore.js)、[js/returnstore.js](js/returnstore.js)、[js/wishstore.js](js/wishstore.js)、[js/maintenance.js](js/maintenance.js) | 中 | 已完成（2026-12-14：四表软删除 + 回收站按表分组，备份 / 快照带上五表回收站） |
| localStorage 用量可见 | 维护页只有各表条数和图片字节；记录是整包 JSON 存在 localStorage，写满配额时只在保存那一步报错 | 估算各 key 的字节占比并展示，超过 80% 提示；给出归档 / 清理建议 | [js/maintenance.js](js/maintenance.js)、[js/store.js](js/store.js#L382) | 小 | 未做 |
| 坐标缓存纳入备份 | 未收集网点坐标缓存在 IndexedDB `oref_coords`，换机或清缓存后要整省重查 | 备份包可选带 `oref_coords` / 地图 `geojson_cache` | [backup.js](backup.js)、[js/office-refs.js](js/office-refs.js#L26)、[js/map.js](js/map.js#L257) | 小 | 未做 |

## 工具箱

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 随机网点「排除已收集」 | 只从有效网点抽，不排除已收集 | 加开关；与愿望清单联动 | [js/tools.js](js/tools.js#L2097) | 小 | 已完成（2026-12-12，含愿望网点） |
| 机戳查询一键入表 | 只支持复制字段 | 解析结果存入「邮资机戳」表 | [js/tools.js](js/tools.js)、[js/meterstore.js](js/meterstore.js) | 小 | 暂缓（先不做） |

## 网点分布

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 旧记录批量回填坐标 | 新记录已随 11185 查询写坐标；旧记录只能在「未定位记录」里逐条补 | 按名称批量查 11185 回填，带进度 / 取消 / diff | [js/office-map.js](js/office-map.js)、[js/coord-dialog.js](js/coord-dialog.js)、[orgcode.js](orgcode.js) | 中 | 部分（新记录已写入） |
| 点位聚合 / 求戳路线 | 点多了会重叠；愿望清单没有坐标和路线 | 低 zoom 聚合；愿望补坐标后按最近邻排序，导出求戳顺序 | [js/office-map.js](js/office-map.js)、[js/geo-points.js](js/geo-points.js)、[js/wish-list.js](js/wish-list.js) | 中 | 部分（2026-12-14：排顺序由「行程规划」页承担，点位聚合仍未做） |
| 已撤销网点不可见 | 已撤销记录被整条排除出地图（[js/office-map.js](js/office-map.js#L262)），而 `STATUS_LABEL` 里有「已撤销」、状态下拉（[index.html](index.html#L2144)）却没有这个选项，筛不出来也看不到 | 下拉补「已撤销」；加开关用灰色点位显示，或至少在页脚注明这个口径 | [js/office-map.js](js/office-map.js#L262)、[index.html](index.html#L2144) | 小 | 未做 |

## 行程规划

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 行程规划页（P1 估算版） | 新页面：起点 → 若干邮局 → 终点，每段选步行 / 骑行 / 公交 / 驾车，给出用时、到达时刻、每站停留与总时长 | 用时按「直线距离 × 绕行系数 ÷ 平均速度」估算，不请求高德路线，换区县 / 拖顺序 / 改方式都立刻出结果；候选池取参考库，坐标优先用已收集记录，其次 11185 缓存，缺的在站点行里逐条补 | [js/trip-plan.js](js/trip-plan.js)、[index.html](index.html)、[js/app.js](js/app.js)、[css/style.css](css/style.css) | 中 | 已完成（2026-12-14） |
| 高德真实路线（P2） | P1 是估算，没有真实路况、公交线路与末班校验 | 「开始规划」按钮手动触发，逐段串行（上一段到达时刻作为下一段出发时刻，公交方案随时刻变）；公交先按最少时间要一次，单次步行超过 1.2 km 再按少步行要一次取步行更短的；结果按「起终点 / 方式 / 出发时刻（15 分钟取整）」缓存，改顺序只重算变了的段；末班已过标红；失败的段退回估算并标「估算」 | [js/trip-plan.js](js/trip-plan.js)、[js/amap-map.js](js/amap-map.js) | 中 | 已完成（2026-12-14） |
| 营业时间提示（P3） | 没有「到这儿可能已经关门」的提示 | 逐站查 11185 营业时间，与预计到达时刻比对，超出就标黄；结果只在页面会话里缓存 | [js/trip-plan.js](js/trip-plan.js)、[js/orgcode.js](js/orgcode.js)、[orgcode.js](orgcode.js) | 中 | 待评估 |
| 行程保存 / 锁定到达时间 | 刷新页面行程就没了；只能固定出发时刻 | 多条行程存 localStorage；锁定某站到达时刻反推出发 | [js/trip-plan.js](js/trip-plan.js) | 中 | 待评估 |

## 统计

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 求戳统计 | 统计页与年度总结都没有愿望清单维度 | 漏斗（待寄 / 已寄 / 已回 / 放弃）、平均回件天数；年度总结加「求戳」一节 | [js/statistics.js](js/statistics.js)、[js/achievement-page.js](js/achievement-page.js#L1019)、[js/wishstore.js](js/wishstore.js) | 中 | 已完成（2026-12-12：统计页漏斗 + KPI；年度总结「邮件、退信与求戳」含本年寄出 / 回件与平均天数） |
| 同比 / 完成预测 | 只有当月 / 当年，无同比；无完成时间预测 | 年度同比；按近 12 个月速度预测省份完成时间 | [js/statistics.js](js/statistics.js) | 中 | 待评估 |
| 明细表导出 | 只有「导出 PNG」截图表；分省页 4 张明细表、戳号分布表都不能导出 | 表格加「导出 CSV / Excel」，表头沿用当前列 | [js/statistics.js](js/statistics.js#L1654)、[js/export-utils.js](js/export-utils.js) | 小 | 未做 |

## 成就

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 求戳徽章 | 徽章墙原本没有愿望清单维度 | 首封求戳回件、10 封回件、5 个国家回件等 | [js/achievements.js](js/achievements.js)、[js/wishstore.js](js/wishstore.js) | 小 | 已完成（2026-12-12：5 枚，含回件率 / 五省） |
| 徽章详情「查看相关记录」 | 详情只有条件 / 进度 / 时间 | 加按钮跳到筛选后的记录 / 愿望 / 邮件 | [js/achievement-page.js](js/achievement-page.js) | 小 | 未做 |

## 愿望清单

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 愿望侧入口与状态联动 | 愿望与邮件 / 日戳互不写入（[js/wishstore.js](js/wishstore.js#L1-L10)） | 愿望行显示关联邮件 / 记录；已回一键建日戳；状态自动推进 | [js/wishstore.js](js/wishstore.js)、[js/mailstore.js](js/mailstore.js)、[js/store.js](js/store.js) | 中 | 已完成（2026-12-12） |
| 从 base 选未收集网点 + 地图 / 随机联动 | 现在只能手动填；没有「选未收集网点」入口 | 从 base 筛选未收集网点加入愿望；地图高亮；随机网点与愿望联动 | [js/wish-list.js](js/wish-list.js)、[js/wishstore.js](js/wishstore.js)、[js/postodb.js](js/postodb.js)、[js/tools.js](js/tools.js) | 中 | 部分（随机网点已联动） |
| 地址标签 / 求戳信导出 | 愿望清单没有导出 | 批量选中导出 CSV / Excel（邮编 / 地址 / 收件人 / 求戳内容）；可选 HTML / Word 模板 | [js/wish-list.js](js/wish-list.js)、[js/export-utils.js](js/export-utils.js) | 中 | 已完成（2026-12-12：CSV / Excel 地址标签） |
| 批量状态 + 提醒 | 只能逐行改状态；没有超期提醒 | 批量改待寄 / 已寄 / 已回 / 放弃；待寄 >30 天、已寄 >60 天未回提醒 | [js/wish-list.js](js/wish-list.js)、[js/wishstore.js](js/wishstore.js) | 小 | 已完成（2026-12-12） |

## 邮件管理

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 从愿望生成待发邮件 | 邮件与愿望不互通 | 愿望行「生成待发邮件」预填寄达地 / 内容；邮件行回链愿望 | [js/mail-list.js](js/mail-list.js)、[js/mailstore.js](js/mailstore.js)、[js/wishstore.js](js/wishstore.js) | 中 | 已完成（2026-12-12） |
| 17TRACK 在途自动刷新 | 只能手动批量查询 | 打开「在途」时自动刷新在途邮件；限流退避 | [js/mail-list.js](js/mail-list.js)、[index.html](index.html) | 小 | 未做 |
| 邮件列表排序 / 批量删除 | 只有搜索 + 只看超期，没有排序；删除只能逐条 | 按发出日期 / 号码排序并记住；加勾选批量删除（与记录页一致） | [js/mail-list.js](js/mail-list.js)、[index.html](index.html#L2774) | 小 | 未做 |
| 机戳只有 JSON 导出 | 邮件 / 退信 / 愿望都有「导出 Excel」，邮资机戳只有 JSON（[js/meter-list.js](js/meter-list.js#L777)） | 补「导出 Excel」，表头与列表列一致 | [js/meter-list.js](js/meter-list.js#L777)、[js/export-utils.js](js/export-utils.js) | 小 | 未做 |

## 全局 / 大范围修改

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 求戳链接的数据模型与迁移 | 三张表没有关联字段，状态各走各的 | 定义 `wishId` / `mailId` / `recordId` 与状态机（待寄 → 已寄 → 已回 / 放弃），备份 / 恢复兼容 | [js/wishstore.js](js/wishstore.js)、[js/mailstore.js](js/mailstore.js)、[js/store.js](js/store.js) | 中 | 已完成（2026-12-12） |
| base 变更影响报告 | 爬虫只更新 base，不告诉用户哪些记录 / 愿望受影响 | 对比后按省市区 + 名称匹配，列出更名 / 撤销 / 暂停 / 疑似撤下；可跳转、可更新 / 标记 | [crawler-engine.js](crawler-engine.js)、[js/crawler.js](js/crawler.js)、[js/postodb.js](js/postodb.js)、[js/wishstore.js](js/wishstore.js) | 中 | 未做 |
| 空码记录的去重 | `planImport` 只按 id / 机构号判重 | 空码回退「省 + 市 + 县 + 网点名 + 盖销日期」 | [js/store.js](js/store.js#L770)、[js/app.js](js/app.js) | 中 | 未做 |
| 对比报告导出 | 爬虫对比 / 横向对比的报告弹窗只能看和点按钮，没有导出或复制 | 报告加「导出 CSV」和「复制为 Markdown」，便于贴到笔记里 | [js/crawler.js](js/crawler.js#L1203)、[js/export-utils.js](js/export-utils.js) | 小 | 未做 |
| 列表排序偏好不统一 | 记录 / 机戳 / 愿望 / 退信都记住排序，邮件列表没有排序，画廊的筛选与排序是分开的两套 | 统一「排序记 localStorage + 表头点击切换」的写法，减少各页差异 | [js/mail-list.js](js/mail-list.js)、[js/gallery.js](js/gallery.js)、[js/app.js](js/app.js) | 小 | 未做 |
| 收藏业务字段 | 无来源 / 价格 / 复品 / 让品字段 | 先评估字段膨胀；复品清单导出 Excel，按需再加 | [js/store.js](js/store.js)、[js/form.js](js/form.js)、[js/app.js](js/app.js) | 中 | 未做 |
| 统计页分子口径 | 统计用营业中记录数，成就用不同网点数 | 统一或两页注明 | [js/statistics.js](js/statistics.js)、[js/achievements.js](js/achievements.js) | 中 | 暂缓 |
| 新模块测试 + CI | wishlist / global-search / achievements / profile / office-map 无对应测试；无 CI | 补 4 个离线测试；GitHub Actions 跑 `npm test` | `scripts/`、`.github/` | 中 | 部分（2026-12-12：补 wishstore 数据层测试 + GitHub Actions 离线测试工作流；其余模块测试未补，CI 未在远端运行） |
| 快捷键一览 | Ctrl+S 保存、Ctrl+K 搜索、Esc 关闭、← → 翻图都实现了，但界面上没有一览表，用户不知道有这些 | 关于页加「快捷键」小节；或首次打开时提示 Ctrl+K | [js/about.js](js/about.js)、[index.html](index.html) | 小 | 未做 |

## 新增（新页面 / 新模块）

| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 机构号核验工作台 | 待核只能靠离线 CSV；导入逐条串行、不可取消；限流被当未匹配 | 新页面：缓存落盘、批量核验、进度 / 取消 / 退避、diff、变更日志；记录列表加「待核」筛选 | [js/app.js](js/app.js)、[orgcode.js](orgcode.js)、[scripts/fix-instcode.js](scripts/fix-instcode.js) | 中 | 未做 |
| 数据体检页 | 问题记录靠离线脚本 | 新页面：重复、空码、前缀≠邮编、名称不符、照片缺失 / 孤儿、日期非法、重复戳号、机戳不全、回收站超期；安全项一键修 | [scripts/export-problem-records.js](scripts/export-problem-records.js)、[scripts/apply-problem-fixes.js](scripts/apply-problem-fixes.js) | 中 | 已完成（2026-12-14：数据安全 → 体检，13 项只读检查 + 导出 CSV + 查看记录；一键修未做） |
| 记录合并向导 | 同网点多条只能逐条手改 | 选主记录，合并戳号 / 照片 / 备注 / 机戳，保留变更日志 | [js/store.js](js/store.js)、[js/app.js](js/app.js)、[js/record-detail.js](js/record-detail.js) | 中 | 未做 |
| LAN / 手机现场录入 | 只监听 `127.0.0.1` | 可选局域网模式 + 一次性 token / 二维码；手机拍照进 `_unfiled`；默认关闭 | [server.js](server.js)、[launch.js](launch.js)、新移动页 | 大 | 待评估 |
| 邮集 / 展品编排 | 无 | 选记录、排序、写说明、导出目录（Excel / HTML） | 新模块 | 大 | 待评估 |
| OCR 识别日戳 / 信封 | 无 | 候选 + 人工确认；准确率不足就砍 | 新模块 | 大 | 待评估 |

> 建议先做：每页条数 / 跳页（小改动、日常用得上）、base 变更影响报告、机构号核验工作台；工程侧继续补新模块测试 + CI。
> 求戳闭环（链接 + 邮件 / 记录联动 + 标签导出 + 统计 / 徽章 + 备份）已于 2026-12-12 完成主体。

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
