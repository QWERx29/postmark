[user]
<acp tokens="70" type="text">m00001</acp>
调整录入表单，保留当前所有选项不变，重新设计样式。注意要保证除点击“保存”按钮外，弹窗不要消失。并把必填星号改成 --danger；同时统一 .form-section 的浅灰底边框样式。

[user]
<acp tokens="75" type="text">m00005</acp>
<system-reminder>
Time sampled while preparing turn 1, step 1: 2026-12-18T13:53:10+08:00[Asia/Shanghai]
Browser time zone for this request: Asia/Shanghai. Interpret otherwise-unqualified dates and times in this zone.
Elapsed since the preceding model-visible message: unavailable.
</system-reminder>

[assistant • pwsh]
{"command":"git diff -- README.md css/components.css | Select-Object -First 120","description":"Check pending unrelated diffs"}

[assistant • grep]
{"path":"E:\\Git\\postmark\\scripts","pattern":"form-overlay|entry-form|form-section|f-cancel|f-submit|EntryForm"}

[tool • pwsh]
<acp tokens="4.2K" type="pwsh" time="2026-12-18 13:57:50">m00190</acp>
diff --git a/README.md b/README.md
index 144aaf1..88685f8 100644
--- a/README.md
+++ b/README.md
@@ -21,7 +21,7 @@
 | 记录检索 | 「全部记录」支持按盖销日期 / 录入时间 / 邮局名 / 机构号排序；关键字覆盖省市区、邮局名、机构号、邮编、备注、戳号材质、风景戳、邮资机；「高级筛选」可按状态、盖销日期范围、有照片 / 有邮资机 / 有风景戳组合过滤。列表在邮局名后用小标签标出非「营业」的状态（投递部 / 已撤销 / 主题邮局 / 临时邮局 / 假邮局，各用一色，悬停看说明），营业不贴标签；按每页 20 条分页（上一页 / 下一页，也可用 ← / → 键翻页），行内「详情」打开居中弹窗：照片（点击看大图）、日戳 / 邮资机字段，并可继续编辑；详情底部「上一条 / 下一条」或 ← / → 键按当前筛选与排序翻记录，首尾停住不循环；详情「历史」保留最近 5 个版本，可逐条恢复（恢复前自动把当前状态记一份，恢复后仍可撤回；只改愿望关联不记历史） |
 | 全局搜索 | 顶栏「搜索」按钮或 **Ctrl+K** 打开统一面板：日戳记录、网点参考库、邮件、国际退信、愿望清单、邮资机戳、国家（地区）与页面功能一处可查。**智能解析**：8 位机构号、13 位邮件号、6 位邮编、2 位国家代码、日期自动识别；「北京 主题邮局」「2024 有照片」「美国 退信」这类组合会拆成筛选条件并在输入框下方标出。**容错匹配**按「包含 → 前缀 → 子序列（漏字）→ 编辑距离（错字）→ 中文双字覆盖率」逐级放宽；结果按字段权重与意图加权分组排序。↑ / ↓ 选择、Enter 打开、Ctrl+Enter 到对应列表页按条件筛选、Esc 关闭；空态显示最近搜索 / 快捷入口 / 数据概况，无结果时给近似名称建议。搜索面板只读，不写任何业务数据 |
 | 愿望清单 | 侧边栏「邮件与求戳 · 愿望清单」：记录要去信求戳的邮局名称、地址、邮编、求戳内容、状态（待寄 / 已寄 / 已回 / 放弃）、寄出 / 收到日期与备注；**可先用省 / 市 / 县三级下拉限定候选范围，再输入网点名称或 6 位邮编从本地 `base` 网点库匹配，选中后自动填入地址与邮编**（与「录入日戳」同一套 `PODatabase` 查询；SPB 网点没有详细地址时退到所在地区并提示补充）；支持关键字搜索、按状态筛选、按要素升降序排序；行内「标记已寄 / 已回」会推进状态，并在日期为空时补当天；单击邮局名称查看完整求戳内容与备注。**求戳闭环**：每行可「寄信」按愿望生成待发邮件（寄达地 / 求戳内容预填，邮件行显示「求戳」回链）、可「建日戳」按愿望预填录入表单（保存后关联记录并标记已回）；邮件进入在途 / 妥收时关联愿望自动从待寄推进为已寄；录入日戳命中愿望网点时会询问是否关联并标记已回。**批量与提醒**：勾选后批量改待寄 / 已寄 / 已回 / 放弃或删除；待寄超过 30 天、已寄超过 60 天未回件计入「超期」，工具栏可只看超期，侧边栏显示红点；可按当前筛选或勾选项导出 CSV / Excel 地址标签（邮编 / 收件邮局 / 地址 / 求戳内容 / 关联邮件与日戳）。数据存本机 `localStorage`，已纳入「数据安全」的六表备份与自动快照 |
-| 地图可视化 | ECharts 中国地图着色，支持全国 → 省 → 市三级下钻（市级按区县着色；直辖市 / 港澳第二级即区县；东莞、中山、儋州、嘉峪关、济源、海南各县、新疆兵团市等没有下级边界的市停在市级），GeoJSON 全部本地加载（`geo/` 下含全国、34 个省级、329 个市级文件；台湾暂无可用边界；可用 `npm run geo:cities` 重新生成）；另有侧边栏「网点分布」页：把本机记录画在中国地图上，有 11185 坐标的记录是彩色真实点位（按条数着色），没有坐标的按城市中心估算（灰色），**已撤销的网点不在图上展示，假邮局（营业但不在参考库）照常显示**；**点击省份可下钻到省级行政区**，点「返回全国」回到全国；底图可选「内置地图」或 **OpenStreetMap 瓦片**（OSM 需要联网；瓦片由本地服务端 `/api/osm/*` 代取并带合规 User-Agent、7 天缓存头，避免页面 `no-referrer` 导致的 403；瓦片最深到 19 级；OSM 是 WGS84 基准，开这层时点位会做 GCJ-02 → WGS84 换算，内置地图仍用原始 GCJ-02；右下角显示 © OpenStreetMap contributors；选择会记在本机）；悬停浮层固定出现在点位正上方（挂在页面最上层，不被图表容器裁掉）；工具栏按省 / 市 / 区县三级下拉筛选，选到市或区县时地图聚焦到该行政区（用本地 GeoJSON 的边界算范围，画出轮廓并高亮；没有边界数据的市 / 区县只按条件筛选，顶部会注明），另有状态 / 关键字筛选；**选到区县后可以勾「含未收集网点」**，把参考库（base 的 POST 数据）里该区县尚未收集的网点也画成空心圈（坐标先查本机缓存，再按名称向 11185 查询，仍拿不到的在「未收集网点坐标匹配」弹窗里用 11185 同名候选 / 高德候选 / 手填经纬度补齐，坐标存本机 IndexedDB、不进备份；港澳台参考库没有区县层级，暂不支持）；点击点位查看该处记录（右侧「选中点位」顶部同时显示该网点的日戳图片：一次一张、按栏宽等比缩放到框内，左右按钮翻页看更多），右侧「未定位记录」点一条打开「定位」弹窗（高德查找支持自定义名称或地址，假邮局默认用「中国邮政储蓄银行 + 网点名」）。坐标属于内部数据，记录详情和地图上都不显示经纬度。统计页的「收集网点分布」与这一页共用同一份点位口径，同样不含已撤销网点 |
+| 地图可视化 | ECharts 中国地图着色，支持全国 → 省 → 市三级下钻（市级按区县着色；直辖市 / 港澳第二级即区县；东莞、中山、儋州、嘉峪关、济源、海南各县、新疆兵团市等没有下级边界的市停在市级），GeoJSON 全部本地加载（`geo/` 下含全国、34 个省级、329 个市级文件；台湾暂无可用边界；可用 `npm run geo:cities` 重新生成）；另有侧边栏「网点分布」页：把本机记录画在中国地图上，有 11185 坐标的记录是彩色真实点位（按条数着色），没有坐标的按城市中心估算（灰色），**已撤销的网点不在图上展示，假邮局（营业但不在参考库）照常显示**；**点击省份可下钻到省级行政区**，点「返回全国」回到全国；底图可选「内置地图」或 **OpenStreetMap 瓦片**（OSM 需要联网；瓦片由本地服务端 `/api/osm/*` 代取并带合规 User-Agent、7 天缓存头，避免页面 `no-referrer` 导致的 403；瓦片最深到 19 级；OSM 是 WGS84 基准，开这层时点位和行政区边界都会做 GCJ-02 → WGS84 换算（边界逐顶点换算成 `wgs-*` 地图），内置地图仍用原始 GCJ-02；右下角显示 © OpenStreetMap contributors；选择会记在本机）；悬停浮层固定出现在点位正上方（挂在页面最上层，不被图表容器裁掉；未收集网点的浮层只显示名称，邮编 / 地址 / 坐标来源在点击后的右侧「选中点位」里看）；工具栏按省 / 市 / 区县三级下拉筛选，选到市或区县时地图聚焦到该行政区（用本地 GeoJSON 的边界算范围，画出轮廓并高亮；没有边界数据的市 / 区县只按条件筛选，顶部会注明），另有状态 / 关键字筛选；**选到区县后可以勾「含未收集网点」**，把参考库（base 的 POST 数据）里该区县尚未收集的网点也画成空心圈（坐标先查本机缓存，再按名称向 11185 查询，仍拿不到的在「未收集网点坐标匹配」弹窗里用 11185 同名候选 / 高德候选 / 手填经纬度补齐，坐标存本机 IndexedDB、不进备份；港澳台参考库没有区县层级，暂不支持）；点击点位查看该处记录（右侧「选中点位」顶部同时显示该网点的日戳图片：一次一张、按栏宽等比缩放到框内，左右按钮翻页看更多），右侧「未定位记录」点一条打开「定位」弹窗（高德查找支持自定义名称或地址，假邮局默认用「中国邮政储蓄银行 + 网点名」）。坐标属于内部数据，记录详情和地图上都不显示经纬度。统计页的「收集网点分布」与这一页共用同一份点位口径，同样不含已撤销网点 |
 | 统计面板 | 收集总量与省 / 地 / 县覆盖数、省份排名表、采集日历热力图。排名表的「总计」不是写死的估算值：大陆省份取自 `base` 参考库里该省的邮政官网（POST）网点数，港澳台取自 `PostalStore`（香港 / 澳门 / 台湾邮局 + 代办所）；参考库导入、对比刷新或港澳台抓取完成后自动重算。右下角「数据更新」显示参考库最后一次刷新的日期 |
 | 统计页 | 侧边栏「统计」：把本机日戳、邮资机戳、邮件、国际退信与邮戳图片汇总成看板。顶部 9 张概览卡片常驻（含「求戳愿望」总数与已回 / 平均回件天数；其中「国际退信」卡片的副标题按 寄达 / 返回 / 收到 三段计件：某件填了该时间就计入该段，所以各段之和可能大于总数；下方环形图按「最远已填节点」分段，一件只落一段），下方按「总览 / 日戳与机戳 / 邮件与退信 / 分省」四个维度分页：总览含省份收集排行、采集趋势（月度目标线）、采集日历热力图；日戳与机戳含邮局类型/状态构成、材质分布（按日戳把数）、戳种构成（六类戳按图片标记）、戳号使用频次、日戳采集时段、全国网点覆盖率仪表盘、邮资机型号 Top 10；邮件与退信含邮件状态、国际退信进度环形图（发出 / 到达 / 返回 / 收到）与求戳进度（待寄 / 已寄 / 已回 / 放弃漏斗 + 平均回件天数 + 超期条数）；分省页下拉选择省份后，用 4 张省级图表（地区收集排行、月度采集趋势、邮局类型/状态构成、戳号 Top 10）和 4 张明细表（地区收集、戳号分布、月度采集、网点明细）细化展示；直辖市及港澳按区县展开，其余省份按地市展开。另有「收集目标」卡（年度 / 月度目标与进度条，只存本机）、顶部「年度总结」（带当前日历年份跳到成就页的年度总结）和「导出 PNG」（当前分页图表逐张导出）。进入页面、数据变化或点「刷新」时重新汇总；切换分页只切换视图，切换省份重绘分省内容 |
 | 成就 | 侧边栏「成就」：44 枚徽章（徽章墙 / 进行中 / 已完成 / 类别筛选 / 详情，含地理、规模、深度、时间、质量、邮件、机戳、求戳八类）、点亮地图（全国 → 省 → 市逐级下钻，按可收集网点完成度着色，右侧面板给记录 / 网点 / 完成度 / 下一个目标 / 下级完成度）、年度总结（按盖销日期分年，可导出 PNG 长图，分享版隐藏网点名；含求戳寄出 / 回件统计）。徽章一经解锁不因删除记录收回 |
@@ -89,6 +89,7 @@
    `output` 与 `base` 的同名文件，生成报告，并算出「更新方案」。对比一跑完就按方案刷新应用内参考库（当前库 + base_old 归档），
    弹窗里给出「确认更新 base」按钮，确认后把方案落到 `base/`；弹窗正文分「更新方案」与「对比报告」两个标签页
    （前者说明确认后 base 会怎么变：归档构成 + 逐文件明细；后者是本次差异明细与报告全文），标签内容按需构建。
+   对比报告里各省的「邮政 / 邮管」标签页跨省联动：切到别的省份时沿用当前选中的来源，不回到默认标签。
    base 是**覆盖式**更新，但涉及名称变化或撤销的记录不再被直接丢掉：
 
    | 情况 | 处理 |
diff --git a/css/components.css b/css/components.css
index 93e9fe9..071c8e5 100644
--- a/css/components.css
+++ b/css/components.css
@@ -143,12 +143,26 @@
   border-color: var(--border);
   color: var(--text);
 }
+/* 危险操作和主按钮分开：--danger 描边 + 浅红底。
+   尺寸仍由 .btn-small 等尺寸类决定，这里只定颜色。 */
+.btn-danger {
+  background: var(--danger-soft);
+  border-color: var(--danger);
+  color: var(--danger);
+}
 /* hover 规则放在所有尺寸规则之后：.btn-primary.btn-small 这类组合
    要保留主按钮的底色与文字色，不能被 .btn-small:hover 的绿色文字盖掉。 */
 .btn-primary:hover { background: var(--accent-strong); border-color: var(--accent-strong); color: var(--on-accent); }
 .btn-secondary:hover { background: var(--accent-soft); }
 .btn-cancel:hover { background: var(--surface-2); }
 .btn-small:hover { border-color: var(--accent); color: var(--accent); }
+/* 危险按钮的悬停必须排在 .btn-small:hover 之后，并同时写回底色、描边和文字色，
+   否则会被 .btn-small:hover 的 accent 描边 / 文字盖回主色。 */
+.btn-danger:hover:not(:disabled) {
+  background: var(--danger-soft-2);
+  border-color: var(--danger);
+  color: var(--danger);
+}
 /* 主按钮落在紧凑位置（表格、卡片头等）时同样收成 28px */
 .btn-primary.btn-small { height: 28px; padding: 0 10px; font-size: var(--fs-sm); }
 .btn-primary.btn-small:hover { color: var(--on-accent); border-color: var(--accent-strong); }
@@ -169,12 +183,6 @@
   color: var(--text-4);
   cursor: not-allowed;
 }
-.btn-danger { color: var(--accent-strong); }
-.btn-danger:hover:not(:disabled) {
-  background: var(--accent-soft);
-  border-color: var(--accent-strong);
-  color: var(--accent-strong);
-}
 
 /* ---- 表格 / 列表行尾的行内小按钮 ----
    外观在这里定义一次；各页只保留 hover 时的语义色（编辑蓝 / 删除绿等）。


[tool • grep]
<acp tokens="645" type="grep" time="2026-12-18 13:57:50">m00191</acp>
Found 32 matches

scripts\smoke-app-page.js
Line 90: need('#form-overlay', '录入表单模态框');
Line 100: need('#mail-form-overlay', '邮件记录表单模态框');
Line 105: need('#meter-form-overlay', '邮资机戳表单模态框');
Line 118: need('#return-form-overlay', '国际退信表单模态框');
Line 143: if (typeof EntryForm === 'undefined') issues.push('EntryForm 未加载');
Line 144: else mods.push('EntryForm');
Line 293:   if (!document.getElementById('meter-form-overlay').classList.contains('active')) issues.push('邮资机戳表单打不开');
Line 364:   if (document.getElementById('meter-form-overlay').classList.contains('active')) issues.push('保存后表单应关闭');
Line 523:   if (!$id('return-form-overlay').classList.contains('active')) issues.push('国际退信表单打不开');
Line 649:   if ($id('return-form-overlay').classList.contains('active')) issues.push('保存后国际退信表单应关闭');
Line 914:   if (typeof EntryForm !== 'undefined' && document.getElementById('f-province').options.length === 0) {
Line 915:     EntryForm.init();
Line 920:   if (!document.getElementById('form-overlay').classList.contains('active')) {
Line 926:   document.getElementById('f-cancel').click();
Line 948:   EntryForm.init();
Line 949:   EntryForm.open();
Line 950:   if (!document.getElementById('form-overlay').classList.contains('active')) {
Line 956:   issues.push('EntryForm 初始化抛出: ' + ((e && e.message) || e));

scripts\test-image-e2e.js
Line 57:      录入表单的 DOM（与 index.html 的 #form-overlay 结构保持一致）
Line 58:      必须排在脚本之前：EntryForm.init() 是同步 cacheDoms()
Line 67: <div id="form-overlay" class="modal-overlay">
Line 70:     <form id="entry-form">
Line 92:         <select id="f-canceldate-hour" class="hour-select"></select>
Line 109:       <div class="form-section">
Line 120:       <button type="button" id="f-cancel" class="btn-cancel">取消</button>
Line 121:       <button type="submit" id="f-submit" class="btn-primary">保存</button>
Line 420:   const form = document.getElementById('entry-form');
Line 428:   EntryForm.init();
Line 429:   EntryForm.open();
Line 829:   await waitFor(() => !document.getElementById('form-overlay').classList.contains('active'), 6000,
Line 843:   EntryForm.open(RecordStore.getAll()[0]);
Line 862:   await waitFor(() => !document.getElementById('form-overlay').classList.contains('active'), 6000, '表单未关闭');

[assistant • read]
{"file_path":"E:\\Git\\postmark\\index.html","limit":185,"offset":278}

[assistant • read]
{"file_path":"E:\\Git\\postmark\\css\\style.css","limit":180,"offset":1125}

[tool • read]
<acp tokens="2.6K" type="read" time="2026-12-18 13:58:15">m00194</acp>
<path>E:\Git\postmark\index.html</path>
<type>file</type>
<content>
278: 
279: <!-- ===== 数据录入按钮 (浮动) ===== -->
280: <button id="btn-add-record-fab" class="fab" title="录入日戳">+</button>
281: 
282: <!-- ===== 录入表单模态框 ===== -->
283: <div id="form-overlay" class="modal-overlay">
284:   <div class="modal-container">
285:     <div class="modal-header">
286:       <h2 id="form-title">录入日戳记录</h2>
287:       <button type="button" class="modal-close" id="f-cancel-top">&times;</button>
288:     </div>
289:     <form id="entry-form" class="modal-body">
290:       <input type="hidden" id="f-save-id">
291: 
292:       <!-- 快捷操作：复制上一条 / 最近网点 -->
293:       <div class="form-quick-actions">
294:         <button type="button" id="f-copy-last" class="btn-small" title="把上一条记录的内容填入本表单">复制上一条</button>
295:         <button type="button" id="f-recent-office" class="btn-small" title="从最近录入的网点中选择">最近网点</button>
296:         <div id="f-recent-list" class="recent-office-list" hidden></div>
297:       </div>
298: 
299:       <!-- 位置信息 -->
300:       <div class="form-row triple">
301:         <div class="form-group">
302:           <label>省/自治区/直辖市 <span class="required">*</span></label>
303:           <select id="f-province" class="form-select" required></select>
304:         </div>
305:         <div class="form-group">
306:           <label>市 <span class="required">*</span></label>
307:           <select id="f-city" class="form-select" required disabled></select>
308:         </div>
309:         <div class="form-group">
310:           <label>县/区/县级市</label>
311:           <div id="f-district-container">
312:             <select id="f-district" class="form-select" disabled>
313:               <option value="">请先选择市</option>
314:             </select>
315:           </div>
316:         </div>
317:       </div>
318: 
319:       <!-- 邮局信息 -->
320:       <div class="form-row triple">
321:         <div class="form-group postoffice-group">
322:           <label>邮局名称 <span class="required">*</span></label>
323:           <input type="text" id="f-postoffice" class="form-input" placeholder="如: 中南海邮政支局" required autocomplete="off">
324:         </div>
325:         <div class="form-group postalcode-group">
326:           <label>邮政编码 <span class="required">*</span></label>
327:           <input type="text" id="f-postalcode" class="form-input" placeholder="6位数字" maxlength="6" required>
328:           <div id="f-postalcode-hint" class="postal-hint" style="display:none;"></div>
329:         </div>
330:         <div class="form-group instcode-group">
331:           <label>机构号 <span class="required">*</span></label>
332:           <input type="text" id="f-instcode" class="form-input" placeholder="8位数字，按网点名称自动查询" maxlength="8">
333:           <div id="f-instcode-hint" class="instcode-hint" style="display:none;"></div>
334:         </div>
335:       </div>
336: 
337:       <!-- 邮局类型 / 状态 -->
338:       <div class="form-row status-row">
339:         <div class="form-group status-group">
340:           <label>邮局类型/状态</label>
341:           <select id="f-status" class="form-select" title="选择「投递部」用于录入投递日戳；「假邮局」= 仍在营业但不在参考库">
342:             <option value="open">营业</option>
343:             <option value="delivery">投递部</option>
344:             <option value="closed">已撤销</option>
345:             <option value="themed">主题邮局</option>
346:             <option value="temporary">临时邮局</option>
347:             <option value="fake">假邮局</option>
348:           </select>
349:         </div>
350:         <p class="status-hint" id="f-status-hint" hidden>假邮局：仍在营业、有日戳，但不在 11185 网点参考库；不计入收集完成度，机构号会按邮编生成占位号。</p>
351:       </div>
352: 
353:       <!-- 日戳信息 -->
354:       <div class="form-row date-row">
355:         <div class="form-group date-group">
356:           <label>盖销日期 <span class="required">*</span></label>
357:           <div class="date-wrap">
358:             <div class="date-input" id="date-input">
359:               <span class="date-text" id="date-text">请选择日期</span>
360:               <svg class="date-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#888" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 10h18M8 2v4M16 2v4"/></svg>
361:             </div>
362:             <div class="cal-popup" id="cal-popup">
363:               <div class="cal-head">
364:                 <button type="button" class="cal-btn" id="cal-prev">‹</button>
365:                 <span class="cal-title" id="cal-title"></span>
366:                 <button type="button" class="cal-btn" id="cal-next">›</button>
367:               </div>
368:               <div class="cal-dow">
369:                 <span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span>
370:               </div>
371:               <div class="cal-grid" id="cal-grid"></div>
372:             </div>
373:             <select id="f-canceldate-hour" class="hour-select"></select>
374:           </div>
375:         </div>
376:       </div>
377: 
378:       <div class="form-row stamp-row-wrap">
379:         <div class="form-group stamp-group">
380:           <div class="stamp-group-head">
381:             <label title="每把日戳都必须选择材质；戳号留空记为「无戳号」">戳号 / 材质 <span class="required">*</span></label>
382:             <!-- form.js 会把该按钮移到最后一行的末尾，与戳号 / 材质同行 -->
383:             <button type="button" id="f-add-stamp" class="btn-small stamp-add-btn">新增戳号</button>
384:           </div>
385:           <div id="f-stamp-list"></div>
386:         </div>
387:       </div>
388: 
389:       <!-- 邮资机 -->
390:       <div class="form-section">
391:         <label class="checkbox-label">
392:           <input type="checkbox" id="f-has-meter"> 有邮资机
393:         </label>
394:         <div id="f-meter-fields" class="form-row triple" style="display:none;">
395:           <div class="form-group">
396:             <label>邮资机型号</label>
397:             <input type="text" id="f-meter-model" class="form-input" placeholder="型号">
398:           </div>
399:           <div class="form-group">
400:             <label>邮资机编号</label>
401:             <input type="text" id="f-meter-no" class="form-input" placeholder="编号">
402:           </div>
403:           <div class="form-group">
404:             <label>表头</label>
405:             <input type="text" id="f-meter-header" class="form-input" placeholder="表头文字">
406:           </div>
407:           <div class="form-group">
408:             <label>下环</label>
409:             <input type="text" id="f-meter-lower" class="form-input" placeholder="下环文字">
410:           </div>
411:         </div>
412:       </div>
413: 
414:       <!-- 风景/文化日戳 -->
415:       <div class="form-section">
416:         <label class="checkbox-label">
417:           <input type="checkbox" id="f-has-scenic"> 有风景（文化）日戳
418:         </label>
419:         <div id="f-scenic-fields" style="display:none;margin-top:8px;">
420:           <div id="f-scenic-list"></div>
421:           <button type="button" id="f-add-scenic" class="btn-small">+ 添加名称</button>
422:         </div>
423:       </div>
424: 
425:       <!-- 日戳图片 (上传/编辑/保存) -->
426:       <div class="form-section">
427:         <label class="checkbox-label" style="cursor:default;">
428:           <span>日戳图片</span>
429:           <span class="photo-count" id="f-photo-count"></span>
430:         </label>
431:         <div id="f-photo-area" class="photo-area">
432:           <div id="f-photo-list" class="photo-list"></div>
433:           <div class="photo-actions">
434:             <button type="button" id="f-photo-add" class="btn-small">+ 上传图片</button>
435:             <span class="photo-hint">支持 JPG / PNG / WebP / BMP，单张不超过 50 MB；可多选或拖入文件，Ctrl+V 粘贴截图，拖动缩略图调整顺序，上传后自动保存。</span>
436:           </div>
437:           <input type="file" id="f-photo-input" accept="image/jpeg,image/png,image/webp,image/bmp,.jpg,.jpeg,.jfif,.jpe,.png,.webp,.bmp" multiple style="display:none">
438:         </div>
439:       </div>
440: 
441:       <!-- 备注 -->
442:       <div class="form-group">
443:         <label>备注</label>
444:         <textarea id="f-notes" class="form-textarea" rows="3" placeholder="备注信息（选填，支持 Markdown）"></textarea>
445:       </div>
446: 
447:       <!-- 按钮 -->
448:       <div class="form-actions">
449:         <button type="button" id="f-cancel" class="btn-cancel">取消</button>
450:         <button type="button" id="f-submit-continue" class="btn-secondary" title="保存后保留省 / 市 / 日期，区/县回到「请选择」，清空网点名称、邮编、机构号，继续录入下一张">保存并继续</button>
451:         <button type="submit" id="f-submit" class="btn-primary">保存</button>
452:       </div>
453:     </form>
454:   </div>
455: </div>
456: 
457: <!-- ===== 记录列表页面 (独立页面) ===== -->
458: <div id="records-page" style="display:none;">
459:   <div id="records-header" class="page-head">
460:     <h2>日戳记录列表</h2>
461:     <div class="page-head-actions">
462:       <button id="btn-records-back" class="btn-secondary">← 返回</button>

(Showing lines 278-462 of 3785. Use offset=463 to continue.)
</content>

[tool • read]
<acp tokens="1.9K" type="read" time="2026-12-18 13:58:15">m00195</acp>
<path>E:\Git\postmark\css\style.css</path>
<type>file</type>
<content>
1125:   display: inline-flex;
1126:   align-items: center;
1127:   justify-content: center;
1128: }
1129: /* 网点候选下拉（.po-suggestions）以本组为定位父级 */
1130: #mf-office-group { position: relative; }
1131: #meter-form-overlay .modal-container { width: 94%; max-width: 900px; }
1132: 
1133: /* ===== Stats Table ===== */
1134: .modal-header {
1135:   display: flex; align-items: center; justify-content: space-between;
1136:   padding: 16px 24px; border-bottom: 1px solid var(--border-3);
1137: }
1138: .modal-header h2 { font-size: var(--fs-2xl); font-weight: 600; }
1139: .modal-close {
1140:   width: 28px; height: 28px; border: none; background: none;
1141:   font-size: var(--fs-4xl); cursor: pointer; color: var(--text-5); line-height: 1;
1142:   border-radius: var(--r-1); transition: all .2s;
1143: }
1144: .modal-close:hover { background: var(--surface-4); color: var(--text); }
1145: .modal-body {
1146:   padding: 20px 24px; overflow-y: auto; flex: 1;
1147: }
1148: 
1149: /* ===== 表单 ===== */
1150: .form-row { display: flex; gap: 12px; margin-bottom: 14px; }
1151: .form-row.triple > .form-group { flex: 1; min-width: 0; }
1152: /* 批量编辑：状态 / 机构号两列一行 */
1153: #batch-form .form-row.pair > .form-group { flex: 1 1 0; min-width: 0; }
1154: /* 邮局类型/状态单独占一行，下拉框不拉满整行 */
1155: .form-row.status-row > .form-group { flex: 0 0 150px; }
1156: /* 假邮局说明：选「假邮局」时才出现，贴在状态下拉框右侧 */
1157: .form-row.status-row > .status-hint {
1158:   flex: 1 1 auto;
1159:   min-width: 0;
1160:   align-self: flex-end;
1161:   margin: 0 0 7px;
1162:   font-size: var(--fs-sm);
1163:   line-height: 1.5;
1164:   color: var(--text-4);
1165: }
1166: /* 录入日戳表单：行内各组不再叠加底部外边距，行距统一由 .form-row 控制 */
1167: #entry-form .form-row > .form-group { margin-bottom: 0; }
1168: .form-group { margin-bottom: 14px; }
1169: .form-group label {
1170:   display: block; font-size: var(--fs-md); font-weight: 500; color: var(--text-2);
1171:   margin-bottom: 4px;
1172: }
1173: .form-group .required { color: var(--accent); }
1174: /* 表单控件（输入框 / 下拉框 / 文本域）的外观与状态统一在
1175:    css/components.css 里定义，页面段只改宽度。 */
1176: 
1177: /* 动态列表 */
1178: .dynamic-row {
1179:   display: flex; gap: 6px; align-items: center; margin-bottom: 4px;
1180: }
1181: .dynamic-row .form-input { flex: 1; }
1182: .btn-remove {
1183:   width: 24px; height: 24px; border: none; background: var(--accent-soft);
1184:   color: var(--accent); border-radius: var(--r-circle); cursor: pointer;
1185:   font-size: var(--fs-lg); line-height: 1; display: flex;
1186:   align-items: center; justify-content: center;
1187:   flex-shrink: 0; transition: all .2s;
1188: }
1189: .btn-remove:hover { background: var(--accent-border); }
1190: 
1191: /* 录入日戳：日期一行、戳号 / 材质一行 */
1192: .date-row > .date-group { flex: 0 0 auto; }
1193: .date-row .date-input {
1194:   flex: 0 0 360px;
1195:   width: 360px;
1196: }
1197: .stamp-row-wrap > .stamp-group { flex: 1; min-width: 0; }
1198: .stamp-group-head { margin-bottom: 4px; }
1199: .stamp-group-head label { margin-bottom: 0; }
1200: .stamp-row { align-items: center; }
1201: .stamp-row:last-child { margin-bottom: 0; }
1202: .stamp-row .stamp-input {
1203:   flex: 0 0 240px;
1204:   width: 240px;
1205:   min-height: 36px;
1206:   box-sizing: border-box;
1207: }
1208: .stamp-row .stamp-material {
1209:   flex: 0 0 240px;
1210:   width: 240px;
1211:   height: 36px;
1212:   padding: 4px 6px;
1213:   box-sizing: border-box;
1214: }
1215: .stamp-row .stamp-add-btn {
1216:   flex: 0 0 240px;
1217:   width: 240px;
1218:   height: 36px;
1219:   padding: 0 12px;
1220:   box-sizing: border-box;
1221:   font-size: var(--fs-md);
1222:   border-radius: var(--r-1);
1223:   border: 1px solid var(--accent-border);
1224:   background: var(--accent-soft-3);
1225:   color: var(--accent);
1226:   cursor: pointer;
1227:   display: inline-flex;
1228:   align-items: center;
1229:   justify-content: center;
1230: }
1231: .stamp-row .stamp-add-btn:hover { background: var(--accent-soft); }
1232: .stamp-row .btn-remove {
1233:   margin-left: 2px;
1234:   flex-shrink: 0;
1235: }
1236: .stamp-row .btn-remove:disabled {
1237:   opacity: .35;
1238:   cursor: not-allowed;
1239:   background: var(--surface-4);
1240:   color: var(--text-6);
1241: }
1242: @media (max-width: 900px) {
1243:   /* 窄屏时固定宽度改为可收缩，避免日期 / 戳号行横向溢出 */
1244:   .date-row > .date-group { flex: 1; }
1245:   .date-row .date-input { flex: 1 1 auto; width: auto; min-width: 0; }
1246:   .stamp-row { flex-wrap: wrap; }
1247:   .stamp-row .stamp-input,
1248:   .stamp-row .stamp-material,
1249:   .stamp-row .stamp-add-btn { flex: 1 1 200px; width: auto; }
1250: }
1251: 
1252: /* 邮资机信息：加大各填写行之间的行距 */
1253: #f-meter-fields {
1254:   margin-top: 16px;
1255: }
1256: #entry-form #f-meter-fields > .form-group {
1257:   margin-bottom: 18px;
1258: }
1259: #entry-form #f-meter-fields > .form-group:last-child {
1260:   margin-bottom: 0;
1261: }
1262: #f-meter-fields .form-group label { margin-bottom: 6px; }
1263: 
1264: /* 条件区域 */
1265: .form-section {
1266:   padding: 12px; background: var(--surface-2); border-radius: var(--r-1);
1267:   margin-bottom: 14px; border: 1px solid var(--border-3);
1268: }
1269: .checkbox-label {
1270:   display: flex; align-items: center; gap: 6px;
1271:   font-size: var(--fs-md); font-weight: 500; color: var(--text-2); cursor: pointer;
1272: }
1273: .checkbox-label input[type="checkbox"] { width: 16px; height: 16px; cursor: pointer; }
1274: 
1275: /* 按钮区 */
1276: .form-actions {
1277:   display: flex; justify-content: flex-end; gap: 8px;
1278:   padding-top: 12px; border-top: 1px solid var(--border-3);
1279: }
1280: 
1281: /* ===== 批量编辑相关 ===== */
1282: #batch-bar { display: inline-flex; align-items: center; gap: 4px; }
1283: #batch-bar strong { font-size: var(--fs-lg); }
1284: #batch-overlay .modal-container { max-width: 600px; }
1285: #batch-overlay .form-group label { font-size: var(--fs-md); color: var(--text-2); display: flex; align-items: center; gap: 6px; }
1286: #batch-overlay .form-group label input[type="checkbox"] { margin: 0; }
1287: 
1288: /* ===== 自定义对话框专用 ===== */
1289: /*
1290:  * 对话框必须盖在所有模态框之上。
1291:  * 图片编辑器（#image-editor-overlay）是运行时 append 到 body 的，
1292:  * 与 .modal-overlay 同为 z-index:1000 时会压住 #dialog-overlay ——
1293:  * 保存图片后的「成功 / 失败」提示看不见，await Dialog.alert() 也就永远不返回，
1294:  * 编辑器不会关闭、图片也不会写进表单（表现为「录入图片失败」）。
1295:  */
1296: #dialog-overlay { z-index: var(--z-modal-dialog); }
1297: 
1298: /* 图片编辑器叠在录入表单之上；它自己的重名确认弹窗（.ie-conflict-overlay）再高一层 */
1299: #image-editor-overlay { z-index: var(--z-modal-editor); }
1300: 
1301: #dialog-overlay .modal-container {
1302:   max-width: 400px;
1303:   padding-bottom: 24px;
1304: }

(Showing lines 1125-1304 of 6922. Use offset=1305 to continue.)
</content>

[assistant • grep]
{"path":"E:\\Git\\postmark\\css\\style.css","pattern":"modal-overlay|modal-container|#form-overlay|--danger|--border-3:|--surface-2:"}

[tool • grep]
<acp tokens="977" type="grep" time="2026-12-18 13:58:17">m00197</acp>
Found 60 matches

css\style.css
Line 8:   --surface-2: #fafafa;
Line 22:   --border-3: #f0f0f0;
Line 34:   --danger: #d33;
Line 35:   --danger-soft: #fdeeee;
Line 36:   --danger-soft-2: #fff2f0;
Line 130:   --surface-2: #202622;
Line 144:   --border-3: #2a312c;
Line 156:   --danger: #ff7b72;
Line 157:   --danger-soft: #3a2221;
Line 158:   --danger-soft-2: #34201f;
Line 216: body:has(.modal-overlay.active) #app-content { overflow: hidden; }
Line 893: .modal-overlay {
Line 899: .modal-overlay.active { opacity: 1; visibility: visible; }
Line 900: .modal-container {
Line 907: .modal-overlay.active .modal-container { transform: translateY(0); }
Line 910: #form-overlay .modal-container { width: 94%; max-width: 1120px; }
Line 1015: .rec-status-tag.is-closed { background: var(--danger-soft); color: var(--danger); }
Line 1131: #meter-form-overlay .modal-container { width: 94%; max-width: 900px; }
Line 1284: #batch-overlay .modal-container { max-width: 600px; }
Line 1292:  * 与 .modal-overlay 同为 z-index:1000 时会压住 #dialog-overlay ——
Line 1301: #dialog-overlay .modal-container {
Line 2253: #return-detail-overlay .modal-container { width: 92%; max-width: 800px; }
Line 2288: #return-form-overlay .modal-container { width: 94%; max-width: 980px; }
Line 2420: .crawler-summary-value.is-warn { color: var(--danger); }
Line 2423: #crawl-settings-overlay .modal-container,
Line 2424: #cross-settings-overlay .modal-container {
Line 2465:   color: var(--danger);
Line 2563: .report-modal .modal-container {
Line 2908: .rm-diff-a { background: var(--danger-soft); color: var(--danger); border-radius: var(--r-1); padding: 0 1px; }
Line 3108:   .report-modal .modal-container { width: 96%; }
Line 3471: .ie-name-row .form-input.ie-input-error { border-color: var(--danger); background: var(--danger-soft-2); }
Line 3520: #po-detail-overlay .modal-container { width: 92%; max-width: 560px; }
Line 3776: #gallery-detail-overlay .modal-container {
Line 3894:   #gallery-detail-overlay .modal-container { height: 92vh; max-height: 92vh; }
Line 4295: .maint-row-actions button.maint-danger:hover { border-color: var(--danger); color: var(--danger); }
Line 4387: .maint-image-actions button.maint-danger:hover { border-color: var(--danger); color: var(--danger); }
Line 4499: #gallery-filter-overlay .modal-container { max-width: 720px; }
Line 5271: .oref-status.is-error { color: var(--danger); }
Line 5398: .amap-settings-hint.is-error { color: var(--danger); }
Line 5459:   background: var(--danger-soft);
Line 5460:   border-bottom-color: var(--danger);
Line 5463: .app-banner-text strong { font-size: var(--fs-md); color: var(--danger); }
Line 5643: #wish-form-overlay .modal-container { width: 94%; max-width: 780px; }
Line 5652: #wish-detail-overlay .modal-container { width: 92%; max-width: 760px; }
Line 5730: .wish-batch-bar .wish-danger { color: var(--danger); border-color: var(--danger-soft); }
Line 5731: .wish-batch-bar .wish-danger:hover { background: var(--danger-soft); }
Line 5751:   background: var(--danger-soft);
Line 5752:   color: var(--danger);
Line 5788: html[data-theme="dark"] .modal-overlay { background: rgba(0,0,0,.62); }
Line 5807:     --surface-2: #ffffff;
Line 5819:     --border-3: #bbbbbb;
Line 6112: .toast-error { border-color: var(--danger); }
Line 6113: .toast-error .toast-ico { background: var(--danger-soft); color: var(--danger); }
Line 6122:   background: var(--danger);
Line 6178: /* 面板：顶部对齐，不用居中的 .modal-container */
Line 6351: .gs-badge-return { border-color: var(--danger); background: var(--danger-soft); color: var(--danger); }
Line 6596: .health-check-count.is-bad { color: var(--danger); }
Line 6806: .trip-stop-del:hover { background: var(--danger-soft); color: var(--danger); }
Line 6849: .trip-tl-warn .trip-tl-leg-text { color: var(--danger); }
Line 6916: .trip-plan-status.error { color: var(--danger); }

[assistant • read]
{"file_path":"E:\\Git\\postmark\\css\\style.css","limit":40,"offset":885}

[assistant • grep]
{"path":"E:\\Git\\postmark\\css\\style.css","pattern":"form-quick-actions|recent-office-list|photo-area|photo-actions|photo-list|photo-thumb|photo-pending|@media \\(max-width: 900px\\)|form-row\\.date-row"}

[tool • read]
<acp tokens="564" type="read" time="2026-12-18 13:58:19">m00200</acp>
<path>E:\Git\postmark\css\style.css</path>
<type>file</type>
<content>
885:   font-size: var(--fs-6xl); cursor: pointer; box-shadow: 0 4px 12px var(--accent-shadow);
886:   transition: all .2s; line-height: 1;
887: }
888: .fab:hover { transform: scale(1.1); box-shadow: 0 6px 20px var(--accent-shadow); }
889: 
890: /* ============================================================
891:    ===== 模态框 =====
892:    ============================================================ */
893: .modal-overlay {
894:   position: fixed; inset: 0; z-index: var(--z-modal);
895:   background: rgba(0,0,0,.45);
896:   display: flex; align-items: center; justify-content: center;
897:   opacity: 0; visibility: hidden; transition: all .25s;
898: }
899: .modal-overlay.active { opacity: 1; visibility: visible; }
900: .modal-container {
901:   background: var(--surface); border-radius: var(--r-2);
902:   width: 90%; max-width: 680px; max-height: 90vh;
903:   display: flex; flex-direction: column;
904:   box-shadow: var(--shadow-3);
905:   transform: translateY(20px); transition: transform .25s;
906: }
907: .modal-overlay.active .modal-container { transform: translateY(0); }
908: 
909: /* 录入日戳表单：三联行 + 日戳图片区，比通用弹窗宽一档 */
910: #form-overlay .modal-container { width: 94%; max-width: 1120px; }
911: 
912: /* ===== 列表页面（日戳记录 / 邮资机戳 共用同一套版式） ===== */
913: /* 两个列表页的工具栏布局都由 css/components.css 的 .toolbar-row /
914:    .toolbar-row-single 负责，这里只补单页特有的尺寸与对齐。
915:    搜索框与下拉的基础尺寸也在组件层，这里不再重写。 */
916: /* 邮资机戳页比记录页多一组省 / 市 / 县筛选，横向更挤：
917:    搜索框先让位（下限收到 88px、上限 220px），排序下拉与升降序按钮
918:    各收一档，省出的宽度留给筛选区。 */
919: #meter-toolbar #f-meter-search {
920:   flex: 1 1 140px;
921:   min-width: 88px;
922:   max-width: 220px;
923: }
924: #meter-actions {

(Showing lines 885-924 of 6922. Use offset=925 to continue.)
</content>

[tool • grep]
<acp tokens="486" type="grep" time="2026-12-18 13:58:19">m00201</acp>
Found 38 matches

css\style.css
Line 843: @media (max-width: 900px) {
Line 1242: @media (max-width: 900px) {
Line 3107: @media (max-width: 900px) {
Line 3133: .photo-area {
Line 3138: .photo-area.photo-dragover { border-color: var(--accent); background: var(--accent-soft-3); }
Line 3140: .photo-list {
Line 3143: .photo-list:empty { display: none; }
Line 3146: .photo-list.meter-photo-list .photo-thumb { width: 150px; }
Line 3147: .photo-list.meter-photo-list .photo-thumb img { height: 60px; }
Line 3149: .photo-thumb {
Line 3155: .photo-thumb-kindable {
Line 3160: .photo-thumb-kindable:hover {
Line 3165: .photo-thumb-kindable:active { cursor: grabbing; }
Line 3166: .photo-thumb-kindable:focus-visible {
Line 3171: .photo-thumb.photo-thumb-dragging {
Line 3177: .photo-thumb img {
Line 3181: .photo-thumb-bar {
Line 3185: .photo-thumb-name {
Line 3189: .photo-thumb-del {
Line 3196: .photo-thumb-del:hover { background: rgba(200,0,0,.8); }
Line 3198: .photo-thumb-bar .photo-stopped-tag {
Line 3209: .photo-thumb.photo-pending { border-color: var(--warn-strong); }
Line 3210: .photo-thumb.photo-pending::after {
Line 3217: .photo-thumb-kindable.has-photo-kind {
Line 3221: .photo-thumb-kindable.has-photo-kind:hover {
Line 3224: .photo-thumb-kindable.has-photo-kind .photo-thumb-bar {
Line 3317: .photo-actions {
Line 3321: .photo-list:not(:empty) + .photo-actions { margin-top: 10px; }
Line 4036: @media (max-width: 900px) {
Line 4136: @media (max-width: 900px) {
Line 4432: .form-quick-actions {
Line 4439: .recent-office-list {
Line 4453: .recent-office-list[hidden] { display: none; }
Line 4454: .recent-office-list::-webkit-scrollbar { width: 4px; }
Line 4455: .recent-office-list::-webkit-scrollbar-thumb { background: var(--surface-4); border-radius: var(--r-1); }
Line 5411: @media (max-width: 900px) {
Line 5778: @media (max-width: 900px) {
Line 5799: html[data-theme="dark"] .photo-thumb.photo-pending::after { color: #1a1a1a; }

[assistant • read]
{"file_path":"E:\\Git\\postmark\\css\\style.css","limit":130,"offset":3128}

[assistant • read]
{"file_path":"E:\\Git\\postmark\\css\\style.css","limit":60,"offset":4425}

[assistant • read]
{"file_path":"E:\\Git\\postmark\\css\\style.css","limit":20,"offset":3310}

[tool • read]
<acp tokens="1.3K" type="read" time="2026-12-18 13:58:21">m00205</acp>
<path>E:\Git\postmark\css\style.css</path>
<type>file</type>
<content>
3128: .form-section .photo-count {
3129:   margin-left: 8px; font-size: var(--fs-sm); color: var(--text-4); font-weight: 400;
3130: }
3131: .form-section .photo-count.has-pending { color: var(--warn); }
3132: 
3133: .photo-area {
3134:   margin-top: 10px; padding: 8px;
3135:   border: 1px dashed var(--border); border-radius: var(--r-1);
3136:   background: var(--surface); transition: border-color .2s, background .2s;
3137: }
3138: .photo-area.photo-dragover { border-color: var(--accent); background: var(--accent-soft-3); }
3139: 
3140: .photo-list {
3141:   display: flex; flex-wrap: wrap; gap: 10px;
3142: }
3143: .photo-list:empty { display: none; }
3144: 
3145: /* 邮资机戳图片缩略图：长:宽 = 5:2，与画廊里的展示比例一致 */
3146: .photo-list.meter-photo-list .photo-thumb { width: 150px; }
3147: .photo-list.meter-photo-list .photo-thumb img { height: 60px; }
3148: 
3149: .photo-thumb {
3150:   position: relative; width: 104px;
3151:   border: 1px solid var(--border-2); border-radius: var(--r-1);
3152:   overflow: hidden; background: var(--surface);
3153: }
3154: /* 日戳缩略图可单击选择戳种类；邮资机戳图片不参与这套交互 */
3155: .photo-thumb-kindable {
3156:   cursor: grab;
3157:   user-select: none;
3158:   transition: border-color .16s, box-shadow .16s, transform .16s;
3159: }
3160: .photo-thumb-kindable:hover {
3161:   border-color: var(--accent-border-2);
3162:   box-shadow: var(--shadow-2);
3163:   transform: translateY(-1px);
3164: }
3165: .photo-thumb-kindable:active { cursor: grabbing; }
3166: .photo-thumb-kindable:focus-visible {
3167:   outline: 2px solid var(--pk-color, var(--accent));
3168:   outline-offset: 2px;
3169: }
3170: /* 拖动排序：正在拖的那张半透明，落点由 DOM 实时移动体现 */
3171: .photo-thumb.photo-thumb-dragging {
3172:   opacity: .45;
3173:   cursor: grabbing;
3174:   transform: none;
3175:   box-shadow: none;
3176: }
3177: .photo-thumb img {
3178:   display: block; width: 100%; height: 76px;
3179:   object-fit: cover; background: var(--surface);
3180: }
3181: .photo-thumb-bar {
3182:   display: flex; align-items: center;
3183:   padding: 3px 4px; background: var(--surface-2); border-top: 1px solid var(--border-2);
3184: }
3185: .photo-thumb-name {
3186:   flex: 1; min-width: 0; font-size: var(--fs-xs); color: var(--text-3);
3187:   white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
3188: }
3189: .photo-thumb-del {
3190:   position: absolute; top: 3px; right: 3px;
3191:   width: 20px; height: 20px; line-height: 1;
3192:   border: none; border-radius: var(--r-circle);
3193:   background: rgba(0,0,0,.5); color: #fff;
3194:   font-size: var(--fs-lg); cursor: pointer; padding: 0;
3195: }
3196: .photo-thumb-del:hover { background: rgba(200,0,0,.8); }
3197: /* 「已停用」备注标签：排在文件名后面，不占戳种类角标的位置 */
3198: .photo-thumb-bar .photo-stopped-tag {
3199:   flex: 0 0 auto;
3200:   margin-left: 4px;
3201:   padding: 0 4px;
3202:   border-radius: var(--r-1);
3203:   background: var(--surface-4);
3204:   color: var(--text-3);
3205:   font-size: var(--fs-2xs);
3206:   line-height: 15px;
3207:   white-space: nowrap;
3208: }
3209: .photo-thumb.photo-pending { border-color: var(--warn-strong); }
3210: .photo-thumb.photo-pending::after {
3211:   content: '待保存'; position: absolute; left: 0; bottom: 22px;
3212:   padding: 1px 5px; font-size: var(--fs-2xs);
3213:   background: rgba(240,195,109,.95); color: var(--warn); border-radius: 0 var(--r-1) 0 0;
3214: }
3215: 
3216: /* ---- 戳种类：六类戳用不同颜色区分（色值来自 js/photo-kind.js） ---- */
3217: .photo-thumb-kindable.has-photo-kind {
3218:   border-color: var(--pk-color);
3219:   box-shadow: 0 0 0 1px var(--pk-color), 0 4px 14px var(--pk-soft);
3220: }
3221: .photo-thumb-kindable.has-photo-kind:hover {
3222:   box-shadow: 0 0 0 2px var(--pk-color), 0 8px 24px var(--pk-soft);
3223: }
3224: .photo-thumb-kindable.has-photo-kind .photo-thumb-bar {
3225:   background: var(--pk-soft);
3226:   border-top-color: var(--pk-color);
3227: }
3228: .photo-kind-badge {
3229:   position: absolute; top: 0; left: 0; z-index: var(--z-sticky);
3230:   max-width: 100%;
3231:   padding: 1px 6px;
3232:   border-radius: 0 0 var(--r-1) 0;
3233:   background: var(--pk-color);
3234:   color: var(--pk-ink, #fff);
3235:   font-size: var(--fs-2xs);
3236:   font-weight: 600;
3237:   line-height: 16px;
3238:   white-space: nowrap;
3239:   overflow: hidden;
3240:   text-overflow: ellipsis;
3241:   pointer-events: none;
3242: }
3243: 
3244: /* 戳种类选择浮层（挂在 body 上，避免被表单 overflow 裁切） */
3245: .photo-kind-popover {
3246:   position: fixed;
3247:   z-index: var(--z-popover-top);
3248:   min-width: 168px;
3249:   max-height: calc(100vh - 16px);
3250:   overflow-y: auto;
3251:   padding: 6px;
3252:   border: 1px solid var(--border-2);
3253:   border-radius: var(--r-2);
3254:   background: var(--surface);
3255:   box-shadow: var(--shadow-2);
3256:   animation: photo-kind-pop .12s ease-out;
3257: }

(Showing lines 3128-3257 of 6922. Use offset=3258 to continue.)
</content>

[tool • read]
<acp tokens="638" type="read" time="2026-12-18 13:58:21">m00206</acp>
<path>E:\Git\postmark\css\style.css</path>
<type>file</type>
<content>
4425: #dialog-message { white-space: pre-line; }
4426: #dialog-actions { flex-wrap: wrap; }
4427: .maint-badge[hidden] { display: none; }
4428: 
4429: /* ============================================================
4430:    ===== P1 录入效率 / 打印相关 =====
4431:    ============================================================ */
4432: .form-quick-actions {
4433:   position: relative;
4434:   display: flex;
4435:   justify-content: flex-end;
4436:   gap: 6px;
4437:   margin-bottom: 10px;
4438: }
4439: .recent-office-list {
4440:   position: absolute;
4441:   right: 0;
4442:   top: calc(100% + 4px);
4443:   z-index: var(--z-popover);
4444:   width: min(420px, 90vw);
4445:   max-height: 260px;
4446:   overflow-y: auto;
4447:   padding: 4px;
4448:   background: var(--surface);
4449:   border: 1px solid var(--border);
4450:   border-radius: var(--r-2);
4451:   box-shadow: var(--shadow-2);
4452: }
4453: .recent-office-list[hidden] { display: none; }
4454: .recent-office-list::-webkit-scrollbar { width: 4px; }
4455: .recent-office-list::-webkit-scrollbar-thumb { background: var(--surface-4); border-radius: var(--r-1); }
4456: .recent-office-item {
4457:   display: block;
4458:   width: 100%;
4459:   padding: 8px 10px;
4460:   border: none;
4461:   border-radius: var(--r-1);
4462:   background: var(--surface);
4463:   text-align: left;
4464:   cursor: pointer;
4465: }
4466: .recent-office-item:hover { background: var(--accent-soft-3); }
4467: .recent-office-name { display: block; font-size: var(--fs-md); color: var(--text); }
4468: .recent-office-meta { display: block; margin-top: 2px; font-size: var(--fs-xs); color: var(--text-5); }
4469: 
4470: .mail-no-hint { margin-top: 4px; font-size: var(--fs-xs); line-height: 1.5; word-break: break-all; }
4471: .mail-no-hint.is-ok { color: var(--accent); }
4472: .mail-no-hint.is-warn { color: var(--warn); }
4473: 
4474: /* ============================================================
4475:    ===== P2：记录详情弹窗 / 高级筛选 / 地图 / 邮路 / 邮件超期 =====
4476:    ============================================================ */
4477: 
4478: /* ---- 全部记录 · 排序 / 高级筛选 ---- */
4479: .records-filter-badge {
4480:   display: inline-block;
4481:   min-width: 18px;
4482:   padding: 0 5px;
4483:   border-radius: var(--r-2);
4484:   background: var(--accent);

(Showing lines 4425-4484 of 6922. Use offset=4485 to continue.)
</content>

[tool • read]
<acp tokens="236" type="read" time="2026-12-18 13:58:21">m00207</acp>
<path>E:\Git\postmark\css\style.css</path>
<type>file</type>
<content>
3310: }
3311: .photo-kind-stop.is-active { background: var(--surface-3); font-weight: 600; }
3312: .photo-kind-stop.is-active .photo-kind-box {
3313:   border-color: var(--text-3);
3314:   background: var(--text-3);
3315: }
3316: 
3317: .photo-actions {
3318:   display: flex; align-items: center; gap: 10px;
3319:   flex-wrap: wrap; margin-top: 8px;
3320: }
3321: .photo-list:not(:empty) + .photo-actions { margin-top: 10px; }
3322: .photo-hint { font-size: var(--fs-sm); color: var(--text-5); }
3323: 
3324: /* ============================================================
3325:    ===== 图片编辑器 =====
3326:    ============================================================ */
3327: .modal-image-editor {
3328:   width: 94%; max-width: 1120px;
3329:   height: 88vh; max-height: 88vh;

(Showing lines 3310-3329 of 6922. Use offset=3330 to continue.)
</content>

[assistant • read]
{"file_path":"E:\\Git\\postmark\\js\\form.js","limit":110,"offset":2260}

[assistant • grep]
{"path":"E:\\Git\\postmark\\js\\form.js","pattern":"closeForm\\(|f-cancel-top|addStampRow|syncStampRowControls|addScenicRow"}

[tool • read]
<acp tokens="1.3K" type="read" time="2026-12-18 13:58:24">m00210</acp>
<path>E:\Git\postmark\js\form.js</path>
<type>file</type>
<content>
2260:       if (draft && hasDraftContent(draft)) {
2261:         setTimeout(async () => {
2262:           if (!dom.overlay.classList.contains('active')) return;
2263:           const ok = await Dialog.confirm(
2264:             `发现上次未保存的草稿（保存于 ${draftTimeText(draft.savedAt)}），是否恢复？\n\n`
2265:             + '选择「取消」会丢弃这份草稿。'
2266:           );
2267:           if (ok) applyFormState(draft);
2268:           else clearDraft();
2269:         }, 60);
2270:       }
2271:     }
2272: 
2273:     // 新建时 form.reset() 清空了备注框，但不会触发 input 事件：手动刷新预览
2274:     refreshNotesPreview();
2275:   }
2276: 
2277:   /** 某个独立模态层（图片编辑器 / Dialog）当前是否打开 */
2278:   function isModalLayerOpen(id) {
2279:     const el = document.getElementById(id);
2280:     return Boolean(el && el.classList.contains('active'));
2281:   }
2282: 
2283:   function closeForm(options) {
2284:     const skipDraft = Boolean(options && options.skipDraft);
2285:     pendingWishId = '';
2286:     // 新建模式下关闭表单 = 用户可能只是暂时离开：留一份草稿，下次打开可恢复
2287:     if (!isEditMode && !skipDraft && dom.overlay.classList.contains('active')) {
2288:       saveDraft();
2289:     }
2290:     closeCalendar();
2291:     // 清空本表单的图片路径，避免串到下一次录入
2292:     resetPhotos();
2293:     if (dom.recentList) dom.recentList.hidden = true;
2294:     dom.overlay.classList.remove('active');
2295:     document.body.style.overflow = '';
2296:   }
2297: 
2298:   // ============================================================
2299:   // 初始化
2300:   // ============================================================
2301:   function init() {
2302:     cacheDoms();
2303: 
2304:     if (typeof Markdown !== 'undefined' && dom.notes) Markdown.preview(dom.notes);
2305: 
2306:     // 填充省份下拉
2307:     const provs = PostmarkData.getAllProvinces();
2308:     populateSelect(dom.province, provs.map(p => p.name), '请选择省份');
2309: 
2310:     // 日历默认今天 + 小时下拉
2311:     const now = new Date();
2312:     _selYear = now.getFullYear(); _selMonth = now.getMonth() + 1; _selDay = now.getDate();
2313:     dom.dateText.textContent = `${_selYear}年${String(_selMonth).padStart(2,'0')}月${String(_selDay).padStart(2,'0')}日`;
2314:     dom.dateText.style.color = 'var(--text)';
2315:     populateHourSelect(dom.cancelDateHour, String(now.getHours()).padStart(2, '0'));
2316: 
2317:     // 日历组件（独立测试页可能没有加载 calendar.js，此时只保留日期默认值）
2318:     if (typeof CalendarPopup !== 'undefined' && CalendarPopup && CalendarPopup.create) {
2319:       cal = CalendarPopup.create({
2320:         popup: dom.calPopup,
2321:         title: dom.calTitle,
2322:         grid: dom.calGrid,
2323:         prev: dom.calPrev,
2324:         next: dom.calNext,
2325:         onPick: selectDate,
2326:       });
2327:     }
2328: 
2329:     // 默认添加一行戳号（留空即「无戳号」）
2330:     addStampRow('', '', true);
2331: 
2332:     // ---- 事件绑定 ----
2333: 
2334:     // 省 → 市 联动
2335:     dom.province.addEventListener('change', updateCities);
2336: 
2337:     // 市 → 县 联动
2338:     dom.city.addEventListener('change', updateDistricts);
2339: 
2340:     // 省 / 市 变化后，名称已填则重新按名称查机构号
2341:     dom.province.addEventListener('change', () => { if (dom.postOffice.value.trim().length >= 2) scheduleInstLookup(); });
2342:     dom.city.addEventListener('change', () => { if (dom.postOffice.value.trim().length >= 2) scheduleInstLookup(); });
2343: 
2344:     // 邮局类型/状态：切到「假邮局」时清掉自动匹配到的真机构号并停查 11185；
2345:     // 切回其它状态时，名称已填则重新查一次。
2346:     dom.status.addEventListener('change', () => {
2347:       if (dom.status.value === 'fake') {
2348:         if (!instCodeManual && instLookupState && instLookupState.matched) {
2349:           dom.instCode.value = '';
2350:         }
2351:         instLookupState = null;
2352:         updateInstCodeHint();
2353:         return;
2354:       }
2355:       updateInstCodeHint();
2356:       if (dom.postOffice.value.trim().length >= 2) scheduleInstLookup(0);
2357:     });
2358: 
2359:     // 邮政编码 → PO 自动填充（机构号只由网点名称查询，不再按邮编生成）
2360:     dom.postalCode.addEventListener('input', function () {
2361:       updateInstCodeHint();
2362:       const code = this.value.trim();
2363:       if (code.length === 6 && /^\d{6}$/.test(code)) {
2364:         poAutoFillByCode(code);
2365:       } else {
2366:         hidePOSuggestions();
2367:       }
2368:     });
2369: 

(Showing lines 2260-2369 of 2546. Use offset=2370 to continue.)
</content>

[tool • grep]
<acp tokens="316" type="grep" time="2026-12-18 13:58:24">m00211</acp>
Found 21 matches

js\form.js
Line 692:   function addStampRow(value, material, isDefault) {
Line 714:     syncStampRowControls();
Line 723:     syncStampRowControls();
Line 730:   function syncStampRowControls() {
Line 786:   function addScenicRow(value) {
Line 1532:       addStampRow(s.number || '', s.material || '', i === 0 && !s.number && !s.material);
Line 1544:     (Array.isArray(state.scenicNames) ? state.scenicNames : []).forEach(n => addScenicRow(n));
Line 1583:     addStampRow('', '', true);
Line 1812:       stamps.forEach(s => addStampRow(s.number, s.material));
Line 1814:       addStampRow('', '', true);
Line 1829:       record.scenicNames.forEach(s => addScenicRow(s));
Line 2041:           else closeForm({ skipDraft: true });
Line 2101:       closeForm({ skipDraft: true });
Line 2135:       merged.forEach(s => addStampRow(s.number, s.material, false));
Line 2238:       addStampRow('', '', true);
Line 2283:   function closeForm(options) {
Line 2330:     addStampRow('', '', true);
Line 2401:     dom.addStampBtn.addEventListener('click', () => addStampRow('', ''));
Line 2410:     dom.addScenicBtn.addEventListener('click', () => addScenicRow(''));
Line 2510:       if (e.target === dom.overlay) closeForm();
Line 2537:       closeForm();

[assistant • read]
{"file_path":"E:\\Git\\postmark\\js\\form.js","limit":75,"offset":2475}

[tool • read]
<acp tokens="764" type="read" time="2026-12-18 13:58:26">m00213</acp>
<path>E:\Git\postmark\js\form.js</path>
<type>file</type>
<content>
2475:       // 确认框 / 图片编辑器打开时，粘贴留给它
2476:       if (isModalLayerOpen('dialog-overlay') || isModalLayerOpen('image-editor-overlay')) return;
2477: 
2478:       const files = clipboardImageFiles(e.clipboardData);
2479:       if (files.length === 0) return;
2480:       e.preventDefault();
2481:       closeKindPopover();
2482:       await handleFilesPicked(files);
2483:     });
2484: 
2485:     // 提交 / 保存并继续
2486:     dom.form.addEventListener('submit', handleSubmit);
2487:     if (dom.submitContinueBtn) {
2488:       dom.submitContinueBtn.addEventListener('click', () => saveEntry(true));
2489:     }
2490: 
2491:     // 取消
2492:     dom.cancelBtn.addEventListener('click', closeForm);
2493: 
2494:     // 快捷：复制上一条 / 最近网点
2495:     if (dom.copyLastBtn) dom.copyLastBtn.addEventListener('click', copyLastRecord);
2496:     if (dom.recentBtn) {
2497:       dom.recentBtn.addEventListener('click', (e) => {
2498:         e.stopPropagation();
2499:         toggleRecentList();
2500:       });
2501:     }
2502:     document.addEventListener('click', (e) => {
2503:       if (!dom.recentList || dom.recentList.hidden) return;
2504:       if (dom.recentList.contains(e.target) || (dom.recentBtn && dom.recentBtn.contains(e.target))) return;
2505:       dom.recentList.hidden = true;
2506:     });
2507: 
2508:     // 点击遮罩关闭
2509:     dom.overlay.addEventListener('click', (e) => {
2510:       if (e.target === dom.overlay) closeForm();
2511:     });
2512: 
2513:     // 页面刷新 / 关闭窗口前留一份草稿
2514:     window.addEventListener('beforeunload', () => {
2515:       if (!isEditMode && dom.overlay && dom.overlay.classList.contains('active')) saveDraft();
2516:     });
2517: 
2518:     // 快捷键：Ctrl/Cmd+S 保存；Esc 关闭（对话框优先）
2519:     document.addEventListener('keydown', (e) => {
2520:       if (!dom.overlay.classList.contains('active')) return;
2521:       if (isModalLayerOpen('image-editor-overlay') || isModalLayerOpen('dialog-overlay')) return;
2522: 
2523:       if ((e.ctrlKey || e.metaKey) && !e.shiftKey && String(e.key).toLowerCase() === 's') {
2524:         e.preventDefault();
2525:         saveEntry(false);
2526:         return;
2527:       }
2528: 
2529:       if (e.key !== 'Escape') return;
2530: 
2531:       // 最近网点列表展开时，Esc 先收起它
2532:       if (dom.recentList && !dom.recentList.hidden) {
2533:         dom.recentList.hidden = true;
2534:         return;
2535:       }
2536: 
2537:       closeForm();
2538:     });
2539:   }
2540: 
2541:   // ============================================================
2542:   // 公开 API
2543:   // ============================================================
2544:   return { init, open: openForm, openPrefill, close: closeForm };
2545: 
2546: })();

(End of file - total 2546 lines)
</content>

[assistant • read]
{"file_path":"E:\\Git\\postmark\\css\\style.css","limit":175}

[assistant • pwsh]
{"command":"Select-String -Path scripts\\smoke-app-page.js -Pattern 'f-cancel|form-overlay' -Context 3,3 | Select-Object -First 60 | Out-String -Width 200; Select-String -Path js\\*.js -Pattern 'modal-close' | Select-Object -First 20 | Out-String -Width 220","description":"Inspect smoke test around cancel and modal-close listeners"}

[tool • read]
<acp tokens="1.7K" type="read" time="2026-12-18 13:58:41">m00216</acp>
<path>E:\Git\postmark\css\style.css</path>
<type>file</type>
<content>
1: /* ===== 主题变量 =====
2:    浅色值是原来的硬编码色；深色只改这些变量，组件样式不动。
3:    新增颜色请先在这里登记变量，不要直接写死色值。 */
4: :root {
5:   color-scheme: light;
6:   --bg: #f7f8fa;
7:   --surface: #ffffff;
8:   --surface-2: #fafafa;
9:   --surface-3: #f5f5f5;
10:   --surface-4: #f0f0f0;
11: 
12:   --text: #333333;
13:   --text-2: #555555;
14:   --text-3: #666666;
15:   --text-4: #888888;
16:   --text-5: #999999;
17:   --text-6: #aaaaaa;
18:   --text-7: #bbbbbb;
19: 
20:   --border: #dddddd;
21:   --border-2: #eeeeee;
22:   --border-3: #f0f0f0;
23:   --border-4: #f5f5f5;
24: 
25:   --accent: #00991A;
26:   --accent-strong: #007A15;
27:   --accent-soft: #e8f5e9;
28:   --accent-soft-2: #f6ffed;
29:   --accent-soft-3: #f1f9f2;
30:   --accent-border: #c8e6c9;
31:   --accent-border-2: #b7eb8f;
32:   --info: #1976d2;
33:   --info-soft: #e8f0fe;
34:   --danger: #d33;
35:   --danger-soft: #fdeeee;
36:   --danger-soft-2: #fff2f0;
37:   --warn: #b26a00;
38:   --warn-strong: #faad14;
39:   --warn-soft: #fff3e0;
40:   --warn-soft-2: #fff8eb;
41:   /* 主题邮局：列表状态标签用青色，与投递部（蓝）/ 临时（橙）/ 已撤销（红）区分 */
42:   --themed: #00796b;
43:   --themed-soft: #e0f2f1;
44:   /* 假邮局：营业但不在参考库，用紫色与已撤销（灰）/ 主题（青）/ 临时（橙）区分 */
45:   --fake: #7b1fa2;
46:   --fake-soft: #f3e5f5;
47:   /* 反白文字：压在 accent / danger / info 等实色底上的文字，浅深色都用白 */
48:   --on-accent: #ffffff;
49: 
50:   /* ---- 字体栈 ---- */
51:   --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
52:     "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif;
53:   --font-mono: "Consolas", "Courier New", monospace;
54: 
55:   /* ---- 字号：12 档，正文 13px。新增字号先在这里登记，不要再写裸 px ---- */
56:   --fs-2xs: 10px;
57:   --fs-xs: 11px;
58:   --fs-sm: 12px;
59:   --fs-md: 13px;
60:   --fs-lg: 14px;
61:   --fs-xl: 15px;
62:   --fs-2xl: 16px;
63:   --fs-3xl: 18px;
64:   --fs-4xl: 20px;
65:   --fs-5xl: 22px;
66:   --fs-6xl: 26px;
67:   --fs-num: 32px;
68: 
69:   /* ---- 间距：4px 栅格。历史遗留的 2/6/7/10px 等值不再新增 ---- */
70:   --sp-1: 4px;
71:   --sp-2: 8px;
72:   --sp-3: 12px;
73:   --sp-4: 16px;
74:   --sp-5: 20px;
75:   --sp-6: 24px;
76:   --sp-7: 32px;
77: 
78:   /* ---- 圆角：4 / 8 / 12 三档 + 胶囊 + 正圆 ---- */
79:   --r-1: 4px;
80:   --r-2: 8px;
81:   --r-3: 12px;
82:   --r-pill: 999px;
83:   --r-circle: 50%;
84: 
85:   /* ---- 阴影：三档高度 ---- */
86:   --shadow-1: 0 1px 4px rgba(0, 0, 0, .08);
87:   --shadow-2: 0 8px 24px rgba(0, 0, 0, .14);
88:   --shadow-3: 0 20px 60px rgba(0, 0, 0, .2);
89:   /* 键盘焦点环：只用于 :focus-visible，不要拿来做悬停高亮 */
90:   --focus-ring: 0 0 0 2px var(--accent-soft);
91:   /* 下拉箭头：内联 SVG，描边色与 --text-4 对齐；深色在下方单独给一份 */
92:   --select-chevron: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 4.25 6 7.75l3.5-3.5' fill='none' stroke='%23888888' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
93:   /* 顶栏品牌渐变、进度条渐变起点：深色在下方单独给一份 */
94:   --header-bg: linear-gradient(135deg, #005c0e 0%, #00991A 50%, #007613 100%);
95:   --accent-grad-start: #66bb6a;
96:   --accent-shadow: rgba(0, 153, 26, .28);
97:   --accent-shadow-soft: rgba(0, 153, 26, .12);
98: 
99:   /* ---- 层级：按"带"分配，新代码只认这些名字，不要写裸数字 ----
100:      全屏浮层从 900 起，越靠上数字越大；页面内部的局部叠放
101:      （图片角标、表格吸顶行）用 --z-raised / --z-sticky 就够，
102:      它们活在自己的 stacking context 里，跟全局浮层不冲突。 */
103:   --z-base: 0;
104:   --z-raised: 1;
105:   --z-sticky: 2;
106:   --z-sticky-2: 6;
107:   --z-nav: 60;
108:   /* 侧边栏 rail：要压住内容区里的全屏页面（关于 / 成就，同为 --z-nav），
109:      否则弹出的 flyout 会被它们盖住；仍在弹窗（900 起）之下 */
110:   --z-rail: 70;
111:   --z-fab: 100;
112:   --z-popover: 200;
113:   --z-overlay-1: 900;
114:   --z-overlay-2: 950;
115:   --z-modal: 1000;
116:   --z-modal-filter: 1050;
117:   --z-modal-editor: 1100;
118:   --z-modal-conflict: 1150;
119:   --z-modal-dialog: 1200;
120:   --z-toast: 1300;
121:   /* 日历、戳种类浮层要能压住模态框；加载遮罩与它们同值，靠 DOM 顺序决定 */
122:   --z-popover-top: 9999;
123:   --z-loading: 9999;
124: }
125: 
126: html[data-theme="dark"] {
127:   color-scheme: dark;
128:   --bg: #141816;
129:   --surface: #1c211e;
130:   --surface-2: #202622;
131:   --surface-3: #262d28;
132:   --surface-4: #2b332d;
133: 
134:   --text: #dfe6e0;
135:   --text-2: #c3ccc5;
136:   --text-3: #aab5ac;
137:   --text-4: #8d998f;
138:   --text-5: #7c887e;
139:   --text-6: #6b766d;
140:   --text-7: #5d675f;
141: 
142:   --border: #3a443d;
143:   --border-2: #303832;
144:   --border-3: #2a312c;
145:   --border-4: #252b27;
146: 
147:   --accent: #35c759;
148:   --accent-strong: #63d980;
149:   --accent-soft: #1d3524;
150:   --accent-soft-2: #1b3321;
151:   --accent-soft-3: #1a2b1f;
152:   --accent-border: #3d6b47;
153:   --accent-border-2: #3f7a4d;
154:   --info: #6cb6ff;
155:   --info-soft: #1b2c40;
156:   --danger: #ff7b72;
157:   --danger-soft: #3a2221;
158:   --danger-soft-2: #34201f;
159:   --warn: #e6b45c;
160:   --warn-strong: #f5c451;
161:   --warn-soft: #3a2f1b;
162:   --warn-soft-2: #332a19;
163:   --themed: #4db6ac;
164:   --themed-soft: #1c332f;
165:   --fake: #ce93d8;
166:   --fake-soft: #2e1f33;
167:   --on-accent: #ffffff;
168: 
169:   /* 深色下阴影要更重才看得出层次；浅色用同一组变量名 */
170:   --shadow-1: 0 1px 4px rgba(0, 0, 0, .35);
171:   --shadow-2: 0 8px 24px rgba(0, 0, 0, .5);
172:   --shadow-3: 0 20px 60px rgba(0, 0, 0, .65);
173:   --select-chevron: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 4.25 6 7.75l3.5-3.5' fill='none' stroke='%238d998f' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
174:   --header-bg: linear-gradient(135deg, #063a12 0%, #0a5c1b 50%, #074815 100%);
175:   --accent-grad-start: #2b7a45;

(Showing lines 1-175 of 6922. Use offset=176 to continue.)
</content>

[tool • pwsh]
<acp tokens="1.7K" type="pwsh" time="2026-12-18 13:58:41">m00217</acp>

  scripts\smoke-app-page.js:87:  return el;
  scripts\smoke-app-page.js:88:}
  scripts\smoke-app-page.js:89:// 入口页该有的东西
> scripts\smoke-app-page.js:90:need('#form-overlay', '录入表单模态框');
  scripts\smoke-app-page.js:91:need('#f-photo-input', '图片文件输入');
  scripts\smoke-app-page.js:92:need('#f-photo-add', '上传图片按钮');
  scripts\smoke-app-page.js:93:need('#f-photo-list', '图片缩略图容器');
  scripts\smoke-app-page.js:97:need('#YQNum', '17TRACK 单号输入框');
  scripts\smoke-app-page.js:98:need('#mail-list-card', '待发/在途/妥收 列表卡片');
  scripts\smoke-app-page.js:99:need('#mail-tbody', '邮件表 tbody');
> scripts\smoke-app-page.js:100:need('#mail-form-overlay', '邮件记录表单模态框');
  scripts\smoke-app-page.js:101:need('#m-no', '邮件号码输入框');
  scripts\smoke-app-page.js:102:need('#meter-page', '邮资机戳页面');
  scripts\smoke-app-page.js:103:need('#btn-show-meter', '侧边栏「邮资机戳」入口');
  scripts\smoke-app-page.js:104:need('#meter-tbody', '邮资机戳表 tbody');
> scripts\smoke-app-page.js:105:need('#meter-form-overlay', '邮资机戳表单模态框');
  scripts\smoke-app-page.js:106:need('#mf-province', '打印网点省份下拉');
  scripts\smoke-app-page.js:107:need('#mf-city', '打印网点市下拉');
  scripts\smoke-app-page.js:108:need('#mf-district-container', '打印网点区县容器');
  scripts\smoke-app-page.js:115:need('#return-tbody', '国际退信表 tbody');
  scripts\smoke-app-page.js:116:need('#f-return-search', '国际退信搜索框');
  scripts\smoke-app-page.js:117:need('#f-return-sort', '国际退信排序要素下拉');
> scripts\smoke-app-page.js:118:need('#return-form-overlay', '国际退信表单模态框');
  scripts\smoke-app-page.js:119:need('#mr-country-zh', '寄达国家中文名输入框');
  scripts\smoke-app-page.js:120:need('#mr-country-en', '寄达国家英文名输入框');
  scripts\smoke-app-page.js:121:need('#mr-country-code', '寄达国家二字代码输入框');
  scripts\smoke-app-page.js:290:  // 表单：省 / 市 / 县联动 + 网点候选建议 + 备注
  scripts\smoke-app-page.js:291:  MeterStore.clear();
  scripts\smoke-app-page.js:292:  MeterList.openForm(null);
> scripts\smoke-app-page.js:293:  if (!document.getElementById('meter-form-overlay').classList.contains('active')) issues.push('邮资机戳表单打不开');
  scripts\smoke-app-page.js:294:
  scripts\smoke-app-page.js:295:  const provSel = document.getElementById('mf-province');
  scripts\smoke-app-page.js:296:  if (!Array.from(provSel.options).some(o => o.value === '北京市')) issues.push('省份下拉应含北京市');
  scripts\smoke-app-page.js:361:    if (saved.printOffice !== '中南海邮政支局') issues.push('表单保存的打印网点不对：' + saved.printOffice);
  scripts\smoke-app-page.js:362:    if (saved.meterModel !== '新型号') issues.push('表单保存的型号不对：' + saved.meterModel);
  scripts\smoke-app-page.js:363:  }
> scripts\smoke-app-page.js:364:  if (document.getElementById('meter-form-overlay').classList.contains('active')) issues.push('保存后表单应关闭');
  scripts\smoke-app-page.js:365:  MeterList.closeForm();
  scripts\smoke-app-page.js:366:
  scripts\smoke-app-page.js:367:  // 列表不再有备注列：行内「详情」应存在，备注在详情弹窗里按 Markdown 渲染且不执行注入
  scripts\smoke-app-page.js:520:
  scripts\smoke-app-page.js:521:  // 表单：国家三项联动
  scripts\smoke-app-page.js:522:  ReturnList.openForm(null);
> scripts\smoke-app-page.js:523:  if (!$id('return-form-overlay').classList.contains('active')) issues.push('国际退信表单打不开');
  scripts\smoke-app-page.js:524:
  scripts\smoke-app-page.js:525:  const zhInput = $id('mr-country-zh');
  scripts\smoke-app-page.js:526:  zhInput.focus();
  scripts\smoke-app-page.js:646:    }
  scripts\smoke-app-page.js:647:    if (saved.notes !== NOTE_XSS) issues.push('保存的备注不对');
  scripts\smoke-app-page.js:648:  }
> scripts\smoke-app-page.js:649:  if ($id('return-form-overlay').classList.contains('active')) issues.push('保存后国际退信表单应关闭');
  scripts\smoke-app-page.js:650:  if (ReturnList.closeForm() !== false) issues.push('表单已关闭时 closeForm 应返回 false');
  scripts\smoke-app-page.js:651:
  scripts\smoke-app-page.js:652:  // 编辑回填：途经点 / 运送信息要原样回到输入框（曾经因为把字符串当对象展开而显示 [object Object]）
  scripts\smoke-app-page.js:917:  galleryTiles[0].click();
  scripts\smoke-app-page.js:918:  document.getElementById('gallery-detail-edit').click();
  scripts\smoke-app-page.js:919:  if (galleryOverlay.classList.contains('active')) issues.push('点「编辑记录」后图片详情应收起');
> scripts\smoke-app-page.js:920:  if (!document.getElementById('form-overlay').classList.contains('active')) {
  scripts\smoke-app-page.js:921:    issues.push('点「编辑记录」没有打开录入表单');
  scripts\smoke-app-page.js:922:  }
  scripts\smoke-app-page.js:923:  if (document.getElementById('f-postoffice').value !== '中南海邮政支局') {
  scripts\smoke-app-page.js:924:    issues.push('编辑记录回填的邮局名称不对：' + document.getElementById('f-postoffice').value);
  scripts\smoke-app-page.js:925:  }
> scripts\smoke-app-page.js:926:  document.getElementById('f-cancel').click();
  scripts\smoke-app-page.js:927:
  scripts\smoke-app-page.js:928:  // 离开页面时图片详情一并收起，不能留下 fixed 遮罩锁住滚动
  scripts\smoke-app-page.js:929:  galleryTiles[0].click();
  scripts\smoke-app-page.js:947:try {
  scripts\smoke-app-page.js:948:  EntryForm.init();
  scripts\smoke-app-page.js:949:  EntryForm.open();
> scripts\smoke-app-page.js:950:  if (!document.getElementById('form-overlay').classList.contains('active')) {
  scripts\smoke-app-page.js:951:    issues.push('录入表单打不开');
  scripts\smoke-app-page.js:952:  }
  scripts\smoke-app-page.js:953:  // 编辑器容器是懒创建的：这里只要它"能被创建"即可



js\image-editor.js:91:    const closeBtn = el('button', 'modal-close', '×');




[assistant • read]
{"file_path":"E:\\Git\\postmark\\scripts\\smoke-app-page.js","limit":55,"offset":908}

[assistant • grep]
{"path":"E:\\Git\\postmark\\js\\form.js","pattern":"cancelBtn|cancelTop|cancel-top"}

[assistant • pwsh]
{"command":"Select-String -Path README.md -Pattern 'Esc|取消' | Select-String -Pattern '录入' | Select-Object -First 10 | Out-String -Width 500","description":"Locate README line mentioning Esc closes entry form"}

[tool • read]
<acp tokens="874" type="read" time="2026-12-18 13:58:48">m00221</acp>
<path>E:\Git\postmark\scripts\smoke-app-page.js</path>
<type>file</type>
<content>
908: 
909:   if (GalleryPage.closeDetail() !== true) issues.push('图片详情打开时 closeDetail 应返回 true');
910:   if (galleryOverlay.classList.contains('active')) issues.push('关闭后图片详情不应还亮着');
911:   if (GalleryPage.closeDetail() !== false) issues.push('图片详情已关闭时 closeDetail 应返回 false');
912: 
913:   // 「编辑记录」把这条日戳记录交回录入表单
914:   if (typeof EntryForm !== 'undefined' && document.getElementById('f-province').options.length === 0) {
915:     EntryForm.init();
916:   }
917:   galleryTiles[0].click();
918:   document.getElementById('gallery-detail-edit').click();
919:   if (galleryOverlay.classList.contains('active')) issues.push('点「编辑记录」后图片详情应收起');
920:   if (!document.getElementById('form-overlay').classList.contains('active')) {
921:     issues.push('点「编辑记录」没有打开录入表单');
922:   }
923:   if (document.getElementById('f-postoffice').value !== '中南海邮政支局') {
924:     issues.push('编辑记录回填的邮局名称不对：' + document.getElementById('f-postoffice').value);
925:   }
926:   document.getElementById('f-cancel').click();
927: 
928:   // 离开页面时图片详情一并收起，不能留下 fixed 遮罩锁住滚动
929:   galleryTiles[0].click();
930:   document.getElementById('btn-show-overview').click();
931:   if (document.getElementById('gallery-page').style.display !== 'none') issues.push('离开后「邮戳图片」页应隐藏');
932:   if (galleryOverlay.classList.contains('active')) issues.push('离开「邮戳图片」页时图片详情应收起');
933:   if (document.body.style.overflow) issues.push('离开「邮戳图片」页后不应锁住滚动');
934: } catch (e) {
935:   issues.push('邮戳图片界面抛出: ' + ((e && e.message) || e));
936: }
937: 
938: // 画廊的版式规则（正方形展示区，规则丢了 aspect-ratio 断言会先失败，这里再兜一层）
939: const galleryCssOk = Array.from(document.styleSheets).some((sheet) => {
940:   try {
941:     return Array.from(sheet.cssRules || []).some((r) => (r.selectorText || '').includes('.gallery-tile'));
942:   } catch (e) { return false; }
943: });
944: if (!galleryCssOk) issues.push('style.css 缺少 .gallery-tile 规则');
945: 
946: // 打开录入表单，确认图片区真的在工作
947: try {
948:   EntryForm.init();
949:   EntryForm.open();
950:   if (!document.getElementById('form-overlay').classList.contains('active')) {
951:     issues.push('录入表单打不开');
952:   }
953:   // 编辑器容器是懒创建的：这里只要它"能被创建"即可
954:   if (typeof ImageEditor.open !== 'function') issues.push('ImageEditor.open 不是函数');
955: } catch (e) {
956:   issues.push('EntryForm 初始化抛出: ' + ((e && e.message) || e));
957: }
958: 
959: const mk = new URLSearchParams(location.search).get('r') || 'x';
960: const pre = document.createElement('pre');
961: pre.id = 'result';
962: pre.textContent = '@@R:' + mk + JSON.stringify({ ok: issues.length === 0, issues, mods }) + '@@R:' + mk + ':END';

(Showing lines 908-962 of 1044. Use offset=963 to continue.)
</content>

[tool • grep]
<acp tokens="41" type="grep" time="2026-12-18 13:58:48">m00222</acp>
Found 2 matches

js\form.js
Line 101:       cancelBtn:    document.getElementById('f-cancel'),
Line 2492:     dom.cancelBtn.addEventListener('click', closeForm);

[tool • pwsh]
<acp tokens="120" type="pwsh" time="2026-12-18 13:58:48">m00223</acp>

README.md:39:| 录入效率 | 保存并继续（只保留省 / 市 / 日期，区/县回到「请选择」，网点名称、邮编、机构号清空）、同网点识别与追加戳号、草稿自动保存、Ctrl+S 保存 / Ctrl+V 粘贴截图 / Esc 关闭、复制上一条、最近网点、挂号信邮件号码扫码枪输入与 13 位信函条码即时校验（平信号码只做统计，不校验） |




[assistant • grep]
{"path":"E:\\Git\\postmark\\js","pattern":"EntryForm\\.close|\\.closeForm\\("}

[assistant • grep]
{"path":"E:\\Git\\postmark\\js","pattern":"EntryForm\\.open|EntryForm\\.openPrefill|EntryForm\\.init"}

[tool • grep]
<acp tokens="114" type="grep" time="2026-12-18 13:58:58">m00226</acp>
Found 6 matches

js\app.js
Line 1740:     if (typeof MeterList !== 'undefined') MeterList.closeForm();
Line 2309:       WishList.closeForm();
Line 2519:       if (window.MailList && window.MailList.closeForm()) return;
Line 2522:       if (window.ReturnList && window.ReturnList.closeForm()) return;
Line 2525:       if (window.WishList && window.WishList.closeForm()) return;
Line 2527:       if (window.MeterList && window.MeterList.closeForm()) return;

[tool • grep]
<acp tokens="232" type="grep" time="2026-12-18 13:58:58">m00227</acp>
Found 12 matches

js\app.js
Line 459:   $('btn-add-record').addEventListener('click', () => EntryForm.open());
Line 460:   $('btn-add-record-fab').addEventListener('click', () => EntryForm.open());
Line 1162:         if (rec) EntryForm.open(rec);
Line 3266:     EntryForm.init();

js\gallery.js
Line 1120:         if (typeof EntryForm !== 'undefined' && typeof EntryForm.open === 'function') {
Line 1121:           EntryForm.open(rec);

js\record-detail.js
Line 576:         if (typeof EntryForm !== 'undefined' && typeof EntryForm.open === 'function') {
Line 577:           EntryForm.open(rec);

js\tools.js
Line 2021:           if (typeof EntryForm === 'undefined' || typeof EntryForm.openPrefill !== 'function') {
Line 2033:           EntryForm.openPrefill(prefill);

js\wish-list.js
Line 669:     if (typeof EntryForm === 'undefined' || typeof EntryForm.openPrefill !== 'function') {
Line 674:     EntryForm.openPrefill({

[assistant • read]
{"file_path":"E:\\Git\\postmark\\js\\app.js","limit":50,"offset":2500}

[tool • read]
<acp tokens="983" type="read" time="2026-12-18 13:58:59">m00229</acp>
<path>E:\Git\postmark\js\app.js</path>
<type>file</type>
<content>
2500:   $('f-batch-close').addEventListener('click', closeBatchModal);
2501:   $('f-batch-cancel').addEventListener('click', closeBatchModal);
2502:   batchOverlay.addEventListener('click', (e) => {
2503:     if (e.target === batchOverlay) closeBatchModal();
2504:   });
2505: 
2506:   // 键盘
2507:   document.addEventListener('keydown', (e) => {
2508:     if (e.key === 'Escape') {
2509:       // 全局搜索面板自己处理 Esc：这里先让出，避免把背后的页面也切走
2510:       if (window.GlobalSearch && typeof window.GlobalSearch.isOpen === 'function' && window.GlobalSearch.isOpen()) return;
2511:       // 录入表单 / 图片编辑器 / 自定义对话框都是独立模态层：
2512:       // Esc 应由它们自己处理，不能顺手把背后的页面也切走。
2513:       if (document.querySelector('#form-overlay.active, #image-editor-overlay.active, #dialog-overlay.active')) return;
2514:       // 地图定位弹窗叠在记录详情 / 网点分布页之上
2515:       if (window.CoordDialog && window.CoordDialog.close()) return;
2516:       // 报告弹窗叠在页面之上，Esc 应先收起它，而不是把整个「数据抓取」页也关掉
2517:       if (window.CrawlerPage && window.CrawlerPage.closeReport()) return;
2518:       // 邮件「新增 / 编辑」表单同理
2519:       if (window.MailList && window.MailList.closeForm()) return;
2520:       // 国际退信：详情弹窗叠在列表之上，先收它，再收「新增 / 编辑」表单
2521:       if (window.ReturnList && window.ReturnList.closeDetail()) return;
2522:       if (window.ReturnList && window.ReturnList.closeForm()) return;
2523:       // 愿望清单：详情弹窗叠在列表之上，先收它，再收「新增 / 编辑」表单
2524:       if (window.WishList && window.WishList.closeDetail()) return;
2525:       if (window.WishList && window.WishList.closeForm()) return;
2526:       // 邮资机戳同理
2527:       if (window.MeterList && window.MeterList.closeForm()) return;
2528:       // 网点详情叠在「网点检索」页之上
2529:       if (window.Tools && window.Tools.closePODetail()) return;
2530:       // 邮戳图片：高级筛选叠在画廊页之上，先收它；详情再叠在页面上
2531:       if (window.GalleryPage && window.GalleryPage.closeFilter && window.GalleryPage.closeFilter()) return;
2532:       if (window.GalleryPage && window.GalleryPage.closeDetail()) return;
2533:       // 数据安全页里的挂接 / 预览弹窗叠在页面上
2534:       if (window.MaintenancePage && window.MaintenancePage.closeModal()) return;
2535:       // 记录详情弹窗 / 高级筛选弹窗（历史弹窗叠在详情之上，先收它）
2536:       if (window.RecordDetail && window.RecordDetail.closeHistory && window.RecordDetail.closeHistory()) return;
2537:       if (window.RecordDetail && window.RecordDetail.close()) return;
2538:       if (closeDataIO()) return;
2539:       if (closeAdvancedFilter()) return;
2540:       if (batchModalOpen) closeBatchModal();
2541:       else if (toolsPageOpen) hideToolsPage();
2542:       else if (poSearchPageOpen) hidePOSearchPage();
2543:       else if (crawlerPageOpen) hideCrawlerPage();
2544:       else if (postalSearchPageOpen) hidePostalSearchPage();
2545:       else if (postalCrawlerPageOpen) hidePostalCrawlerPage();
2546:       else if (mailPageOpen) hideMailPage();
2547:       else if (meterPageOpen) hideMeterPage();
2548:       else if (galleryPageOpen) hideGalleryPage();
2549:       else if (statisticsPageOpen) hideStatisticsPage();

(Showing lines 2500-2549 of 3348. Use offset=2550 to continue.)
</content>

[assistant • grep]
{"path":"E:\\Git\\postmark","pattern":"form-section"}

[assistant • pwsh]
{"command":"Get-ChildItem docs -Recurse -File | Select-Object -First 40 FullName, Length | Format-Table -AutoSize | Out-String -Width 200","description":"List docs directory"}

[tool • grep]
<acp tokens="107" type="grep" time="2026-12-18 13:59:17">m00232</acp>
Found 8 matches

css\style.css
Line 1265: .form-section {
Line 3128: .form-section .photo-count {
Line 3131: .form-section .photo-count.has-pending { color: var(--warn); }

index.html
Line 390:       <div class="form-section">
Line 415:       <div class="form-section">
Line 426:       <div class="form-section">
Line 1128:       <div class="form-section">

scripts\test-image-e2e.js
Line 109:       <div class="form-section">

[tool • pwsh]
<acp tokens="112" type="pwsh" time="2026-12-18 13:59:17">m00233</acp>

FullName                                       Length
--------                                       ------
E:\Git\postmark\docs\achievements-design.md     28575
E:\Git\postmark\docs\ui-redesign\BRIEF.md       12998
E:\Git\postmark\docs\ui-redesign\README.md      24809
E:\Git\postmark\docs\ui-redesign\scheme-a.html  94749
E:\Git\postmark\docs\ui-redesign\scheme-b.html 122295
E:\Git\postmark\docs\ui-redesign\scheme-c.html 120715




[assistant • grep]
{"path":"E:\\Git\\postmark\\docs\\ui-redesign","pattern":"录入|必填|星号|form-section|弹窗"}

[tool • grep]
<acp tokens="2.0K" type="grep" time="2026-12-18 13:59:19">m00235</acp>
Found 69 matches

docs\ui-redesign\BRIEF.md
Line 19: 5. **不做交互逻辑**：只需要能看。允许不超过 40 行内联 JS 用于「页面切换」或「弹窗开关」，其余一律静态。所有按钮都可以不可点（但要看起来可点）。
Line 28: - 顶部：应用标识「新一代集邮管理系统」+ 全局搜索（提示 `Ctrl K`）+ 主题切换 + 主操作「+ 录入日戳」
Line 64: ### 屏 4 · 录入日戳（弹窗覆盖在屏 2 之上）
Line 65: - 弹窗宽 1120px（方案 C 可用抽屉替代，见各方案说明），带遮罩
Line 66: - 标题「录入日戳记录」+ 右上关闭
Line 70:   - 网点：邮局名称（中南海邮政支局，必填）/ 邮政编码（100017）/ 机构号（100001234，带「已按名称匹配」绿色提示）
Line 75: - 底部：取消 / 保存并继续录入 / 保存
Line 142: - 顶部命令条 44px：左面包屑「全国 / 日戳记录」，中间 `Ctrl K` 搜索框（宽 420px，`--surface-2` 底、1px `--line`），右侧主题、密度切换（分段控件「紧凑 / 舒适」）、「+ 录入」
Line 174: - **页面不跳转，而是叠层**：屏 2「全部记录」做成覆盖在右下的大面板（sheet，宽 960px、`--r-3`、`--shadow-2`），工具栏在面板内；屏 3「统计」做成右侧可堆叠面板；屏 4「录入」做成从右滑入的 560px 抽屉而不是居中弹窗（但也要能看出是表单）

docs\ui-redesign\README.md
Line 46: **表单是一整块长表。** 录入日戳的弹窗 1120px 宽，从省市区一路排到照片、备注，中间没有分组标题，靠 `form-row` 自己折行。字段一多就变成"扫描式填写"，很容易漏填。
Line 90: - 圆角只有三档：4px（按钮、标签）、8px（卡片）、12px（弹窗）
Line 99: - 录入：弹窗居中 1120px，表单分五个带小标题的区（位置 / 网点 / 类型与日期 / 日戳要素 / 照片与备注），每个区之间一条细线
Line 128: - 录入：弹窗居中，但字段排布更紧，一行三列，标签在左、输入在右（横向表单），比现在的"标签在上"省一半高度
Line 146: - **页面不跳转，做叠层**：点"全部记录"，从右下浮出一块 960px 宽的 sheet 面板盖在地图上；点"统计"，右侧堆叠面板一层层加；点"录入"，从右滑入 560px 抽屉。地图始终在底下，不丢上下文
Line 154: - 录入：560px 抽屉，字段竖排，底部固定操作条
Line 215: ### 4.4 录入日戳（弹窗）
Line 217: **现在的问题**：1120px 宽的弹窗里，字段从省市区一路排到照片、备注，中间没有分组。`form-row` 三列排布，字段长度不一致时右边留空。必填星号是绿色（`--accent`），在绿色主色调下不显眼。
Line 222: - 必填星号改用 `--danger` 红，不用主色
Line 225: - 底部操作条固定：取消 / 保存并继续录入 / 保存。"保存并继续"是高频操作，现在要重新打开弹窗
Line 226: - 弹窗宽度按内容定：A、B 用 1120px 居中，C 用 560px 右侧抽屉
Line 281: --r-3: 12px; /* 弹窗、抽屉 */
Line 362: 4. 弹窗和抽屉换皮
Line 380: 4. **录入表单要不要改成"横向标签"？** B 方案用了标签在左的排布，能省一半高度，但和现在所有表单的排布都不一致。如果只改录入页，全站表单风格会不统一。
Line 394: 三份样张都覆盖同样的 5 屏：总览 / 全部记录 / 数据统计 / 录入日戳 / 网点分布，示例数据完全一致（1,284 条记录、2,684 个参考网点、42.6% 覆盖率、31 省 / 296 市 / 1,143 县），差别只在设计语言和页面组织方式。

docs\ui-redesign\scheme-a.html
Line 424: /* ---------- 弹窗舞台（屏 4） ---------- */
Line 544: /* ---------- 弹窗放大态（点击顶栏 / 页头按钮时） ---------- */
Line 583:         录入日戳
Line 894:               录入日戳
Line 1179:       <!-- ==================== 屏 4 · 录入日戳 ==================== -->
Line 1181:         <div class="a-screen-tag">屏 4 · 录入日戳（覆盖于屏 2 之上）</div>
Line 1184:             <h2 class="a-page-title">录入日戳</h2>
Line 1185:             <p class="a-page-sub">弹窗宽 1120px，带遮罩；表单分 6 区，底部三个动作</p>
Line 1204:                 <h3>录入日戳记录</h3>
Line 1221:               <span class="a-quickbar-meta">上次录入 2026-12-14 16:42 · 京A1</span>
Line 1313:               <button class="a-btn a-btn--secondary">保存并继续录入</button>
Line 1477:                   <button class="a-btn a-btn--primary a-btn--sm a-btn--grow">录入该网点</button>
Line 1523:   // 仅用于「录入日戳」弹窗的显示 / 隐藏，其余全部静态

docs\ui-redesign\scheme-c.html
Line 507:     <div class="c-note-row"><dt>适合</dt><dd>把网点分布当主界面；记录、统计、录入全部以 sheet / 堆叠面板 / 抽屉叠上来，不跳页、不丢地图上下文</dd></div>
Line 589:           录入日戳
Line 836:           录入日戳
Line 901:               录入日戳
Line 1148:           录入日戳
Line 1312: <!-- ============ 屏 4 · 录入日戳（右侧抽屉） ============ -->
Line 1316:     <h2 class="c-screen-title">录入日戳 · 560px 滑入抽屉</h2>
Line 1383:         <span class="c-context"><i></i>录入日戳</span>
Line 1389:           录入日戳
Line 1433:       <div class="c-ghost-head"><b>日戳记录</b><span>共 1,284 条 · 被录入抽屉压住</span></div>
Line 1452:             <h3>录入日戳记录</h3>
Line 1581:           <button class="c-btn c-btn-secondary">保存并继续录入</button>
Line 1681:           录入日戳

docs\ui-redesign\scheme-b.html
Line 487: /* ---------- 弹窗 ---------- */
Line 645:   <p><span>适合</span>日常录入与批量校对为主、屏幕常开、愿意为密度牺牲一点舒展感的用户</p>
Line 726:             录入
Line 1036:             录入
Line 1058:               录入日戳
Line 1296:             录入
Line 1448: <!-- ==================== 屏 4 · 录入日戳（弹窗覆盖屏 2） ==================== -->
Line 1450:   <div class="b-screen-tag">屏 4 · 录入日戳 · 弹窗覆盖在屏 2 之上</div>
Line 1505:           <span class="b-crumb b-on">录入</span>
Line 1523:             录入
Line 1545:             <div class="b-modal" role="dialog" aria-modal="true" aria-label="录入日戳记录">
Line 1548:                   <h3>录入日戳记录</h3>
Line 1566:                 <span class="b-quickbar-meta">上次录入 2026-12-14 · 京A1 · 中南海邮政支局</span>
Line 1668:                     <textarea class="b-textarea" style="height:96px">首日封实寄，销票清晰；同批还有 2 枚待录入。</textarea>
Line 1676:                 <button class="b-btn b-btn--secondary">保存并继续录入</button>
Line 1685:           <button class="b-btn b-btn--secondary b-btn--sm" id="reopen-entry" hidden>重新打开录入弹窗</button>
Line 1765:             录入
Line 1911:                 <button class="b-btn b-btn--secondary b-btn--sm b-btn--grow">录入日戳</button>
Line 1981:     if (note) note.textContent = '录入弹窗已关闭 · 下方是屏 2 的列表（此处以灰条示意）';

[assistant • read]
{"file_path":"E:\\Git\\postmark\\docs\\ui-redesign\\README.md","limit":30,"offset":210}

[assistant • read]
{"file_path":"E:\\Git\\postmark\\docs\\ui-redesign\\scheme-a.html","limit":140,"offset":1190}

[tool • read]
<acp tokens="711" type="read" time="2026-12-18 13:59:20">m00238</acp>
<path>E:\Git\postmark\docs\ui-redesign\README.md</path>
<type>file</type>
<content>
210: - KPI **从 9 个合并到 6 个**：日戳记录、覆盖范围（省/市/县三合一）、网点覆盖率、邮资机戳、邮戳图片、邮件往来。"风景/文化日戳"和"求戳愿望"降级为覆盖范围卡下面的小字，或移到对应标签页
211: - 取消 9 色，KPI 只用主色 + 一档灰，靠数字大小和位置区分主次
212: - 页面分三段：**KPI 区**（一排 6 个）→ **目标区**（年度/月度进度，横向一条）→ **维度标签页**（总览 / 日戳与机戳 / 邮件与退信 / 分省）
213: - 图表网格统一成 2 列，每张图固定高度 260px，图卡标题在左、单位在右
214: 
215: ### 4.4 录入日戳（弹窗）
216: 
217: **现在的问题**：1120px 宽的弹窗里，字段从省市区一路排到照片、备注，中间没有分组。`form-row` 三列排布，字段长度不一致时右边留空。必填星号是绿色（`--accent`），在绿色主色调下不显眼。
218: 
219: **改法**：
220: 
221: - **表单分五个区**，每区一个 12px 小标题 + 一条细线：位置 / 网点 / 类型与日期 / 日戳要素 / 照片与备注
222: - 必填星号改用 `--danger` 红，不用主色
223: - 机构号匹配成功时给绿色提示（"已按名称匹配：中南海邮政支局"），现在只有失败提示
224: - 照片区做成虚线拖拽框，支持拖入
225: - 底部操作条固定：取消 / 保存并继续录入 / 保存。"保存并继续"是高频操作，现在要重新打开弹窗
226: - 弹窗宽度按内容定：A、B 用 1120px 居中，C 用 560px 右侧抽屉
227: 
228: ### 4.5 网点分布
229: 
230: **现在的问题**：这是全应用信息最密的一页——工具栏 8 个控件、地图、右侧两个信息块（选中点位 + 未定位记录）。`omap-toolbar` 一行塞 8 个控件，窄窗口下必然换行。
231: 
232: **改法**：
233: 
234: - 工具栏分两组：**视图控制**（省/市/县 + 状态 + 底图 + 重置）和**查询**（关键词 + 含未收集网点开关）
235: - 右侧栏 380px 固定，上下两个可折叠块
236: - 地图右下角加**图例**：已收集实心 / 未收集空心 / 选中带光圈
237: - 未定位记录块显示条数，点击展开列表，每条可"定位"或"忽略"
238: 
239: ### 4.6 其余页面

(Showing lines 210-239 of 396. Use offset=240 to continue.)
</content>

[tool • read]
<acp tokens="2.2K" type="read" time="2026-12-18 13:59:20">m00239</acp>
<path>E:\Git\postmark\docs\ui-redesign\scheme-a.html</path>
<type>file</type>
<content>
1190:           <div class="a-ghost" aria-hidden="true">
1191:             <span class="a-ghost-line" style="width:132px;height:16px"></span>
1192:             <span class="a-ghost-line" style="width:250px"></span>
1193:             <div class="a-ghost-toolbar"><span></span><span></span><span></span><span style="width:220px"></span><span style="width:96px"></span></div>
1194:             <div class="a-ghost-rows">
1195:               <div class="a-ghost-row"></div><div class="a-ghost-row"></div><div class="a-ghost-row"></div>
1196:               <div class="a-ghost-row"></div><div class="a-ghost-row"></div><div class="a-ghost-row"></div>
1197:               <div class="a-ghost-row"></div><div class="a-ghost-row"></div>
1198:             </div>
1199:           </div>
1200: 
1201:           <div class="a-modal" id="a-modal-card">
1202:             <div class="a-modal-head">
1203:               <div>
1204:                 <h3>录入日戳记录</h3>
1205:                 <p>所属档案：日戳记录 · 全国库 · 2026 年第 50 周</p>
1206:               </div>
1207:               <button class="a-modal-close" data-close aria-label="关闭">
1208:                 <svg class="a-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 6l12 12M18 6L6 18"/></svg>
1209:               </button>
1210:             </div>
1211: 
1212:             <div class="a-quickbar">
1213:               <button class="a-btn a-btn--secondary a-btn--sm">
1214:                 <svg class="a-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>
1215:                 复制上一条
1216:               </button>
1217:               <button class="a-btn a-btn--secondary a-btn--sm">
1218:                 <svg class="a-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 21s7-5.4 7-11a7 7 0 1 0-14 0c0 5.6 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>
1219:                 最近网点
1220:               </button>
1221:               <span class="a-quickbar-meta">上次录入 2026-12-14 16:42 · 京A1</span>
1222:             </div>
1223: 
1224:             <div class="a-modal-body">
1225:               <div>
1226:                 <div class="a-form-sec-title">位置</div>
1227:                 <div class="a-form-grid a-grid-3">
1228:                   <div class="a-field"><label>省 / 直辖市</label><div class="a-select-wrap"><select class="a-select"><option>北京市</option><option>江苏省</option><option>浙江省</option></select></div></div>
1229:                   <div class="a-field"><label>市</label><div class="a-select-wrap"><select class="a-select"><option>北京市</option><option>南京市</option></select></div></div>
1230:                   <div class="a-field"><label>区 / 县</label><div class="a-select-wrap"><select class="a-select"><option>东城区</option><option>西城区</option><option>朝阳区</option></select></div></div>
1231:                 </div>
1232:               </div>
1233: 
1234:               <div>
1235:                 <div class="a-form-sec-title">网点</div>
1236:                 <div class="a-form-grid a-grid-w1">
1237:                   <div class="a-field">
1238:                     <label>邮局名称<b>*</b></label>
1239:                     <input class="a-input" type="text" value="中南海邮政支局">
1240:                   </div>
1241:                   <div class="a-field">
1242:                     <label>邮政编码</label>
1243:                     <input class="a-input" type="text" value="100017">
1244:                   </div>
1245:                   <div class="a-field">
1246:                     <label>机构号</label>
1247:                     <input class="a-input" type="text" value="100001234">
1248:                     <span class="a-hint">
1249:                       <svg class="a-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 12l5 5L20 6"/></svg>
1250:                       已按名称匹配
1251:                     </span>
1252:                   </div>
1253:                 </div>
1254:               </div>
1255: 
1256:               <div>
1257:                 <div class="a-form-sec-title">类型与日期</div>
1258:                 <div class="a-form-grid a-grid-2">
1259:                   <div class="a-field">
1260:                     <label>邮局类型</label>
1261:                     <div class="a-select-wrap"><select class="a-select"><option>营业</option><option>投递部</option><option>已撤销</option><option>主题邮局</option><option>临时邮局</option><option>假邮局</option></select></div>
1262:                   </div>
1263:                   <div class="a-field">
1264:                     <label>盖销日期</label>
1265:                     <div class="a-input-wrap">
1266:                       <input class="a-input" type="text" value="2026-12-14">
1267:                       <svg class="a-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/></svg>
1268:                     </div>
1269:                   </div>
1270:                 </div>
1271:               </div>
1272: 
1273:               <div>
1274:                 <div class="a-form-sec-title">日戳要素</div>
1275:                 <div class="a-form-grid a-grid-w2">
1276:                   <div class="a-field">
1277:                     <label>戳号</label>
1278:                     <input class="a-input" type="text" value="京A1">
1279:                   </div>
1280:                   <div class="a-field">
1281:                     <label>材质</label>
1282:                     <div class="a-select-wrap"><select class="a-select"><option>钢戳</option><option>胶戳</option><option>光敏戳</option><option>回墨戳</option></select></div>
1283:                   </div>
1284:                   <div class="a-field">
1285:                     <label>是否风景文化日戳</label>
1286:                     <label class="a-switch"><input type="checkbox" checked><i></i>是</label>
1287:                   </div>
1288:                 </div>
1289:               </div>
1290: 
1291:               <div>
1292:                 <div class="a-form-sec-title">照片</div>
1293:                 <div class="a-drop">
1294:                   <div class="a-drop-ico">
1295:                     <svg class="a-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 9v6M9 12h6"/></svg>
1296:                   </div>
1297:                   <div>
1298:                     <b>拖入图片，或点击选择</b>
1299:                     <span>支持 JPG / PNG，单张不超过 10 MB，可一次拖入多张</span>
1300:                   </div>
1301:                 </div>
1302:               </div>
1303: 
1304:               <div>
1305:                 <div class="a-form-sec-title">备注</div>
1306:                 <textarea class="a-textarea" placeholder="例：窗口 3 号戳，盖销清晰，附实寄封一枚。">窗口 3 号戳，盖销清晰，附实寄封一枚。</textarea>
1307:               </div>
1308:             </div>
1309: 
1310:             <div class="a-modal-foot">
1311:               <span class="a-foot-hint">保存后自动归档到「日戳记录」，可在全部记录中编辑</span>
1312:               <button class="a-btn a-btn--ghost" data-close>取消</button>
1313:               <button class="a-btn a-btn--secondary">保存并继续录入</button>
1314:               <button class="a-btn a-btn--primary">保存</button>
1315:             </div>
1316:           </div>
1317:         </div>
1318:       </section>
1319: 
1320:       <!-- ==================== 屏 5 · 网点分布 ==================== -->
1321:       <section class="a-screen" id="screen-5">
1322:         <div class="a-screen-tag">屏 5 · 网点分布</div>
1323:         <div class="a-page-head">
1324:           <div>
1325:             <h2 class="a-page-title">网点分布</h2>
1326:             <p class="a-page-sub">2,684 个参考网点 · 已收集 1,143 个 · 未定位 23 条</p>
1327:           </div>
1328:           <div class="a-head-actions">
1329:             <button class="a-btn a-btn--ghost">

(Showing lines 1190-1329 of 1538. Use offset=1330 to continue.)
</content>

[assistant • pwsh]
{"command":"git status --short; git log -5 --oneline","description":"Show git status and recent commits"}

[assistant • pwsh]
{"command":"Select-String -Path css\\style.css -Pattern 'a-modal-foot|a-form-sec-title|a-quickbar|a-drop' | Select-Object -First 30 | Out-String -Width 250","description":"Find scheme A modal CSS references"}

[tool • pwsh]
<acp tokens="392" type="pwsh" time="2026-12-18 13:59:29">m00242</acp>
 M README.md
 M base/base_old.csv
 M base/postgd+base.csv
 M base/spbah+base.csv
 M base/spbbj+base.csv
 M base/spbcq+base.csv
 M base/spbfj+base.csv
 M base/spbgd+base.csv
 M base/spbgs+base.csv
 M base/spbgx+base.csv
 M base/spbha+base.csv
 M base/spbhb+base.csv
 M base/spbhe+base.csv
 M base/spbhi+base.csv
 M base/spbhl+base.csv
 M base/spbhn+base.csv
 M base/spbjl+base.csv
 M base/spbjx+base.csv
 M base/spbnm+base.csv
 M base/spbnx+base.csv
 M base/spbsc+base.csv
 M base/spbsd+base.csv
 M base/spbsh+base.csv
 M base/spbsn+base.csv
 M base/spbsx+base.csv
 M base/spbtj+base.csv
 M base/spbxz+base.csv
 M base/spbyn+base.csv
 M base/spbzj+base.csv
 M css/components.css
 M js/amap-map.js
 M js/crawler.js
 M js/geo-points.js
 M js/office-map.js
?? scripts/_tracked.txt
?? scripts/_ui_audit.js
?? scripts/_ui_audit2.js
?? scripts/_ui_audit3.js
?? scripts/_ui_audit4.js
?? scripts/_ui_audit5.js
?? scripts/_ui_audit6.js
?? scripts/_ui_audit7.js
?? scripts/_ui_audit8.js
?? scripts/_ui_audit9.js
?? scripts/_ui_check.js
?? scripts/_ui_dead.js
?? scripts/_ui_dead2.js
?? scripts/_ui_dead3.js
?? scripts/_ui_dead4.js
?? scripts/_ui_dup.js
?? scripts/_ui_dup2.js
?? scripts/_ui_dyn.js
?? scripts/_ui_facts.js
?? scripts/_ui_fs.js
?? scripts/_ui_htmlcls.js
?? scripts/_ui_pages.js
?? scripts/_ui_radius.js
?? scripts/_ui_shadow.js
?? scripts/_ui_stat.js
?? scripts/_ui_tool.js
?? scripts/_ui_z.js
?? scripts/_ui_z2.js
?? scripts/_ui_zctx.js
?? scripts/_ui_zctx2.js
282403f upd20261218
09d6778 upd20261215
b0ffe31 upd20261214
b859fd9 upd20261212
5a70efd upd20261210


[tool • pwsh]
<acp tokens="4" type="pwsh" time="2026-12-18 13:59:29">m00243</acp>
(no tool output)

[assistant • pwsh]
{"command":"Select-String -Path js\\*.js -Pattern 'f-cancel-top|form-overlay|EntryForm\\.close|\\.modal-close' | Out-String -Width 300","description":"Search all JS for entry modal close hooks"}

[assistant • pwsh]
{"command":"Select-String -Path js\\form.js -Pattern 'closeForm' -Context 2,2 | Out-String -Width 300","description":"List all closeForm usages with context"}

[tool • pwsh]
<acp tokens="136" type="pwsh" time="2026-12-18 13:59:39">m00246</acp>

js\app.js:2513:      if (document.querySelector('#form-overlay.active, #image-editor-overlay.active, #dialog-overlay.active')) return;
js\form.js:59:      overlay:      document.getElementById('form-overlay'),
js\mail-list.js:49:      overlay: $('mail-form-overlay'),
js\meter-list.js:81:      overlay: $('meter-form-overlay'),
js\meter-list.js:986:    $('mf-cancel-top').addEventListener('click', closeForm);
js\return-list.js:63:      overlay: $('return-form-overlay'),
js\wish-list.js:77:      overlay: $('wish-form-overlay'),




[tool • pwsh]
<acp tokens="375" type="pwsh" time="2026-12-18 13:59:39">m00247</acp>

  js\form.js:2039:          clearDraft();
  js\form.js:2040:          if (continueNext) resetForNextRecord();
> js\form.js:2041:          else closeForm({ skipDraft: true });
  js\form.js:2042:          return;
  js\form.js:2043:        }
  js\form.js:2099:      resetForNextRecord();
  js\form.js:2100:    } else {
> js\form.js:2101:      closeForm({ skipDraft: true });
  js\form.js:2102:    }
  js\form.js:2103:  }
  js\form.js:2281:  }
  js\form.js:2282:
> js\form.js:2283:  function closeForm(options) {
  js\form.js:2284:    const skipDraft = Boolean(options && options.skipDraft);
  js\form.js:2285:    pendingWishId = '';
  js\form.js:2490:
  js\form.js:2491:    // 取消
> js\form.js:2492:    dom.cancelBtn.addEventListener('click', closeForm);
  js\form.js:2493:
  js\form.js:2494:    // 快捷：复制上一条 / 最近网点
  js\form.js:2508:    // 点击遮罩关闭
  js\form.js:2509:    dom.overlay.addEventListener('click', (e) => {
> js\form.js:2510:      if (e.target === dom.overlay) closeForm();
  js\form.js:2511:    });
  js\form.js:2512:
  js\form.js:2535:      }
  js\form.js:2536:
> js\form.js:2537:      closeForm();
  js\form.js:2538:    });
  js\form.js:2539:  }
  js\form.js:2542:  // 公开 API
  js\form.js:2543:  // ============================================================
> js\form.js:2544:  return { init, open: openForm, openPrefill, close: closeForm };
  js\form.js:2545:
  js\form.js:2546:})();




[assistant • pwsh]
{"command":"Select-String -Path js\\form.js -Pattern 'closest\\(|parentNode|parentElement|querySelector\\(|querySelectorAll\\(' | Out-String -Width 300","description":"Find DOM structure dependencies in form.js"}

[assistant • pwsh]
{"command":"Select-String -Path js\\form.js -Pattern 'classList\\.(add|remove|toggle)\\(' | Select-Object -First 40 | Out-String -Width 300","description":"Check class manipulations in form.js"}

[tool • pwsh]
<acp tokens="576" type="pwsh" time="2026-12-18 14:00:00">m00250</acp>

js\form.js:65:      district:     districtContainer ? districtContainer.querySelector('#f-district') || districtContainer.querySelector('input, select') : null,
js\form.js:108:    dom._originalDistrictSelect = document.querySelector('#f-district-container select');
js\form.js:120:    const el = dom.districtContainer.querySelector('#f-district, input');
js\form.js:125:    const el = dom.districtContainer.querySelector('#f-district, input');
js\form.js:143:      dom.district = dom.districtContainer.querySelector('select');
js\form.js:574:      dom.postOffice.parentNode.style.position = 'relative';
js\form.js:575:      dom.postOffice.parentNode.appendChild(_poSuggestionsEl);
js\form.js:712:    row.querySelector('.btn-remove').addEventListener('click', () => removeStampRow(row));
js\form.js:720:    if (!row || !row.parentNode) return;
js\form.js:721:    if (dom.stampList.querySelectorAll('.stamp-row').length <= 1) return;
js\form.js:731:    const rows = Array.from(dom.stampList.querySelectorAll('.stamp-row'));
js\form.js:735:      const removeBtn = row.querySelector('.btn-remove');
js\form.js:753:    const rows = Array.from(dom.stampList.querySelectorAll('.stamp-row')).map((row) => {
js\form.js:754:      const rawNumber = row.querySelector('.stamp-input').value.trim();
js\form.js:758:        material: row.querySelector('.stamp-material').value,
js\form.js:793:    row.querySelector('.btn-remove').addEventListener('click', () => row.remove());
js\form.js:799:    return Array.from(dom.scenicList.querySelectorAll('.scenic-input'))
js\form.js:865:    if (kindPopover && kindPopover.parentNode) kindPopover.parentNode.removeChild(kindPopover);
js\form.js:967:    const bar = thumb.querySelector('.photo-thumb-bar');
js\form.js:970:    let tag = bar.querySelector('.photo-stopped-tag');
js\form.js:1166:      if (e.target && e.target.closest && e.target.closest('.photo-thumb-del')) return;
js\form.js:1233:    const thumbs = Array.from(dom.photoList.querySelectorAll('.photo-thumb'));
js\form.js:1267:    const order = Array.from(dom.photoList.querySelectorAll('.photo-thumb'))
js\form.js:1677:    dom.recentList.querySelectorAll('[data-idx]').forEach(btn => {
js\form.js:1946:      const first = missingMaterial[0].row.querySelector('.stamp-material');




[tool • pwsh]
<acp tokens="265" type="pwsh" time="2026-12-18 14:00:00">m00251</acp>

js\form.js:383:      input.classList.toggle('instcode-matched', isMatched);
js\form.js:384:      input.classList.toggle('instcode-unmatched', isUnmatched);
js\form.js:855:    dom.photoCount.classList.remove('has-pending');
js\form.js:954:      btn.classList.toggle('is-active', next);
js\form.js:1153:      if (dom.photoArea) dom.photoArea.classList.remove('photo-dragover');
js\form.js:1154:      thumb.classList.add('photo-thumb-dragging');
js\form.js:1184:      photoDragEl.classList.remove('photo-thumb-dragging');
js\form.js:1261:      photoDragEl.classList.remove('photo-thumb-dragging');
js\form.js:1272:    photoDragEl.classList.remove('photo-thumb-dragging');
js\form.js:2222:    dom.overlay.classList.add('active');
js\form.js:2294:    dom.overlay.classList.remove('active');
js\form.js:2433:        dom.photoArea.classList.add('photo-dragover');
js\form.js:2436:        if (e.target === dom.photoArea) dom.photoArea.classList.remove('photo-dragover');
js\form.js:2442:        dom.photoArea.classList.remove('photo-dragover');




[assistant • read]
{"file_path":"E:\\Git\\postmark\\css\\components.css","limit":130}

[tool • read]
<acp tokens="1.4K" type="read" time="2026-12-18 14:00:02">m00253</acp>
<path>E:\Git\postmark\css\components.css</path>
<type>file</type>
<content>
1: /* ============================================================
2:    组件层：表单控件 / 按钮 / 页面骨架 / 工具栏 / 数据表
3:    ------------------------------------------------------------
4:    只放「多个页面共用、且只该有一种实现」的样式。单个页面特有的
5:    东西仍写在 style.css 的页面段里，不要往这里堆。
6: 
7:    本文件必须在 style.css 之后引入（依赖 :root 里的令牌）。
8: 
9:    迁移进度：全部主页面的页头、工具栏、数据表都已迁到这里的
10:    .page-head / .toolbar-row / .data-table；style.css 里不再保留
11:    `#{page}-header` 一类的旧写法。新增页面直接复用这几组类，
12:    需要更窄的宽度只在页面段改 width，不要再覆盖颜色 / 边框 / 高度。
13:    ============================================================ */
14: 
15: /* ---- 表单控件：输入框 / 下拉框 / 文本域共用一套外观 ----
16:    边框、圆角、内边距、焦点环与 hover / disabled / readonly 状态
17:    只在这里定义一次。高度固定 34px，文本域由 min-height 控制。
18:    页面段只允许改宽度，紧凑密度由 .toolbar-row 统一收窄。 */
19: .form-input,
20: .form-select,
21: .form-textarea {
22:   width: 100%;
23:   height: 34px;
24:   padding: 0 10px;
25:   font-family: inherit;
26:   font-size: var(--fs-md);
27:   line-height: 1.4;
28:   color: var(--text);
29:   border: 1px solid var(--border);
30:   border-radius: var(--r-1);
31:   background: var(--surface);
32:   transition: border-color .2s, box-shadow .2s;
33:   outline: none;
34: }
35: .form-textarea {
36:   height: auto;
37:   min-height: 60px;
38:   padding: 7px 10px;
39:   resize: vertical;
40: }
41: /* hover / focus：只对可编辑的控件生效；禁用与只读不跟着变绿 */
42: .form-input:hover:not(:disabled):not(:read-only),
43: .form-select:hover:not(:disabled),
44: .form-textarea:hover:not(:disabled):not(:read-only) { border-color: var(--accent); }
45: .form-input:focus,
46: .form-select:focus,
47: .form-textarea:focus {
48:   border-color: var(--accent);
49:   box-shadow: var(--focus-ring);
50: }
51: /* 只读态：--text-4；禁用态：--text-5。两条规则都写在 hover 之后，
52:    悬停时也不会被 hover 的边框色盖掉。 */
53: .form-input:read-only:not(:disabled),
54: .form-textarea:read-only:not(:disabled) {
55:   background-color: var(--surface-3);
56:   color: var(--text-4);
57:   cursor: default;
58: }
59: .form-input:disabled,
60: .form-select:disabled,
61: .form-textarea:disabled {
62:   background-color: var(--surface-2);
63:   color: var(--text-5);
64:   cursor: not-allowed;
65: }
66: /* 下拉框：去掉系统箭头，换成内联 SVG 折线箭头（颜色随主题变量走）。
67:    右侧 26px 是箭头 + 间隙的固定占位，页面级规则改 padding 时要保留右侧空间。 */
68: .form-select {
69:   -webkit-appearance: none;
70:   appearance: none;
71:   cursor: pointer;
72:   padding: 0 26px 0 10px;
73:   background-image: var(--select-chevron);
74:   background-repeat: no-repeat;
75:   background-position: right 9px center;
76:   background-size: 12px 12px;
77:   white-space: nowrap;
78:   overflow: hidden;
79:   text-overflow: ellipsis;
80: }
81: 
82: /* ---- 日期框 / 小时下拉 ----
83:    它们不是原生表单控件，但边框、圆角、底色、hover 与焦点环
84:    和上面的 .form-input 共用同一组令牌；页面段只保留宽度、字号与内部排布。 */
85: .date-input,
86: .hour-select {
87:   height: 34px;
88:   border: 1px solid var(--border);
89:   border-radius: var(--r-1);
90:   background-color: var(--surface);
91:   transition: border-color .2s, box-shadow .2s;
92: }
93: .date-input:hover,
94: .hour-select:hover:not(:disabled) { border-color: var(--accent); }
95: .date-input:focus-within,
96: .date-input.active,
97: .hour-select:focus {
98:   border-color: var(--accent);
99:   box-shadow: var(--focus-ring);
100: }
101: .hour-select:disabled {
102:   background-color: var(--surface-2);
103:   color: var(--text-5);
104:   cursor: not-allowed;
105: }
106: 
107: /* ---- 按钮：两档固定高度 ----
108:    普通 34px（.btn-primary / .btn-secondary / .btn-cancel），
109:    紧凑 28px（.btn-small，工具栏里再收到 30px，见 .toolbar-row）。
110:    高度不再由 padding 撑，和同行的 34px 下拉框 / 30px 工具栏控件对齐。 */
111: .btn-primary,
112: .btn-secondary,
113: .btn-cancel,
114: .btn-small {
115:   display: inline-flex;
116:   align-items: center;
117:   justify-content: center;
118:   gap: 4px;
119:   height: 34px;
120:   padding: 0 16px;
121:   border: 1px solid transparent;
122:   border-radius: var(--r-1);
123:   font-family: inherit;
124:   font-size: var(--fs-md);
125:   line-height: 1;
126:   white-space: nowrap;
127:   cursor: pointer;
128:   transition: background-color .15s, border-color .15s, color .15s;
129: }
130: .btn-primary {

(Showing lines 1-130 of 366. Use offset=131 to continue.)
</content>

[assistant • read]
{"file_path":"E:\\Git\\postmark\\index.html","limit":60,"offset":1100}

[assistant • pwsh]
{"command":"Select-String -Path css\\style.css -Pattern '#entry-form|#form-overlay' | Out-String -Width 250","description":"List all entry form CSS selectors"}

[tool • read]
<acp tokens="870" type="read" time="2026-12-18 14:00:30">m00256</acp>
<path>E:\Git\postmark\index.html</path>
<type>file</type>
<content>
1100:         <div class="form-group">
1101:           <label>下环</label>
1102:           <input type="text" id="mf-lower" class="form-input" placeholder="下环文字" autocomplete="off">
1103:         </div>
1104:         <div class="form-group">
1105:           <label>打印日期</label>
1106:           <div class="date-wrap">
1107:             <div class="date-input" id="mf-date-input">
1108:               <span class="date-text" id="mf-date-text">请选择日期</span>
1109:               <svg class="date-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#888" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 10h18M8 2v4M16 2v4"/></svg>
1110:             </div>
1111:             <div class="cal-popup" id="mf-cal-popup">
1112:               <div class="cal-head">
1113:                 <button type="button" class="cal-btn" id="mf-cal-prev">‹</button>
1114:                 <span class="cal-title" id="mf-cal-title"></span>
1115:                 <button type="button" class="cal-btn" id="mf-cal-next">›</button>
1116:               </div>
1117:               <div class="cal-dow">
1118:                 <span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span>
1119:               </div>
1120:               <div class="cal-grid" id="mf-cal-grid"></div>
1121:             </div>
1122:             <select id="mf-date-hour" class="hour-select"></select>
1123:           </div>
1124:         </div>
1125:       </div>
1126: 
1127:       <!-- 邮资机戳图片（与「日戳图片」同一套上传 / 存储方式） -->
1128:       <div class="form-section">
1129:         <label class="checkbox-label" style="cursor:default;">
1130:           <span>邮资机戳图片</span>
1131:           <span class="photo-count" id="mf-photo-count"></span>
1132:         </label>
1133:         <div id="mf-photo-area" class="photo-area">
1134:           <div id="mf-photo-list" class="photo-list meter-photo-list"></div>
1135:           <div class="photo-actions">
1136:             <button type="button" id="mf-photo-add" class="btn-small">+ 上传图片</button>
1137:             <span class="photo-hint">支持 JPG / PNG / WebP / BMP，单张不超过 50 MB；可多选，上传后自动保存</span>
1138:           </div>
1139:           <input type="file" id="mf-photo-input" accept="image/jpeg,image/png,image/webp,image/bmp,.jpg,.jpeg,.jfif,.jpe,.png,.webp,.bmp" multiple style="display:none">
1140:         </div>
1141:       </div>
1142: 
1143:       <div class="form-group">
1144:         <label>备注</label>
1145:         <textarea id="mf-notes" class="form-textarea" rows="2" placeholder="备注信息（选填，支持 Markdown）"></textarea>
1146:       </div>
1147: 
1148:       <div class="form-actions">
1149:         <button type="button" id="mf-cancel" class="btn-cancel">取消</button>
1150:         <button type="submit" id="mf-submit" class="btn-primary">保存</button>
1151:       </div>
1152:     </form>
1153:   </div>
1154: </div>
1155: 
1156: <!-- ===== 批量编辑模态框 (保留) ===== -->
1157: <div id="batch-overlay" class="modal-overlay">
1158:   <div class="modal-container">
1159:     <div class="modal-header">

(Showing lines 1100-1159 of 3785. Use offset=1160 to continue.)
</content>

[tool • pwsh]
<acp tokens="77" type="pwsh" time="2026-12-18 14:00:30">m00257</acp>

css\style.css:910:#form-overlay .modal-container { width: 94%; max-width: 1120px; }
css\style.css:1167:#entry-form .form-row > .form-group { margin-bottom: 0; }
css\style.css:1256:#entry-form #f-meter-fields > .form-group {
css\style.css:1259:#entry-form #f-meter-fields > .form-group:last-child {




[assistant • pwsh]
{"command":"Select-String -Path scripts\\_ui_*.js -Pattern 'form-section|required|entry-form|录入表单' | Select-Object -First 30 | Out-String -Width 300","description":"Check prior UI audit notes for form-section"}

[assistant • pwsh]
{"command":"git log -3 --format='%h %s' -- css/style.css; git diff HEAD --stat -- css/style.css index.html js/form.js","description":"Check CSS history and local diffs"}

[tool • pwsh]
<acp tokens="4" type="pwsh" time="2026-12-18 14:00:38">m00260</acp>
(no tool output)

[tool • pwsh]
<acp tokens="15" type="pwsh" time="2026-12-18 14:00:38">m00261</acp>
282403f upd20261218
b859fd9 upd20261212
5a70efd upd20261210


[assistant • pwsh]
{"command":"Select-String -Path js\\form.js -Pattern 'f-meter-fields|f-scenic-fields|toggleMeterFields|toggleScenicFields|f-has-meter|f-has-scenic' -Context 1,3 | Out-String -Width 300","description":"Inspect toggle code for meter and scenic sections"}

[assistant • pwsh]
{"command":"Select-String -Path js\\*.js,index.html -Pattern 'EntryForm\\.close|EntryForm\\.init|form-overlay' | Out-String -Width 300","description":"Find all EntryForm and overlay references"}

[tool • pwsh]
<acp tokens="840" type="pwsh" time="2026-12-18 14:00:59">m00264</acp>

  js\form.js:82:      addStampBtn:  document.getElementById('f-add-stamp'),
> js\form.js:83:      hasMeter:     document.getElementById('f-has-meter'),
> js\form.js:84:      meterFields:  document.getElementById('f-meter-fields'),
  js\form.js:85:      meterModel:   document.getElementById('f-meter-model'),
  js\form.js:86:      meterNo:      document.getElementById('f-meter-no'),
  js\form.js:87:      meterHeader:  document.getElementById('f-meter-header'),
  js\form.js:88:      meterLower:   document.getElementById('f-meter-lower'),
> js\form.js:89:      hasScenic:    document.getElementById('f-has-scenic'),
> js\form.js:90:      scenicFields: document.getElementById('f-scenic-fields'),
  js\form.js:91:      scenicList:   document.getElementById('f-scenic-list'),
  js\form.js:92:      addScenicBtn: document.getElementById('f-add-scenic'),
  js\form.js:93:      notes:        document.getElementById('f-notes'),
  js\form.js:806:  // ============================================================
> js\form.js:807:  function toggleMeterFields() {
  js\form.js:808:    dom.meterFields.style.display = dom.hasMeter.checked ? 'block' : 'none';
  js\form.js:809:  }
  js\form.js:810:
> js\form.js:811:  function toggleScenicFields() {
  js\form.js:812:    dom.scenicFields.style.display = dom.hasScenic.checked ? 'block' : 'none';
  js\form.js:813:  }
  js\form.js:814:
  js\form.js:1539:    dom.meterLower.value = state.meterLowerRing || '';
> js\form.js:1540:    toggleMeterFields();
  js\form.js:1541:
  js\form.js:1542:    dom.hasScenic.checked = Boolean(state.hasScenic);
  js\form.js:1543:    dom.scenicList.innerHTML = '';
  js\form.js:1544:    (Array.isArray(state.scenicNames) ? state.scenicNames : []).forEach(n => addScenicRow(n));
> js\form.js:1545:    toggleScenicFields();
  js\form.js:1546:
  js\form.js:1547:    dom.notes.value = state.notes || '';
  js\form.js:1548:    refreshNotesPreview();
  js\form.js:1589:    dom.meterLower.value = '';
> js\form.js:1590:    toggleMeterFields();
  js\form.js:1591:
  js\form.js:1592:    dom.hasScenic.checked = false;
  js\form.js:1593:    dom.scenicList.innerHTML = '';
> js\form.js:1594:    toggleScenicFields();
  js\form.js:1595:
  js\form.js:1596:    dom.notes.value = '';
  js\form.js:1597:    refreshNotesPreview();
  js\form.js:1822:    dom.meterLower.value = record.meterLowerRing || '';
> js\form.js:1823:    toggleMeterFields();
  js\form.js:1824:
  js\form.js:1825:    // 风景戳
  js\form.js:1826:    dom.hasScenic.checked = record.hasScenicPostmark || false;
  js\form.js:1830:    }
> js\form.js:1831:    toggleScenicFields();
  js\form.js:1832:
  js\form.js:1833:    // 图片：记录里只存相对路径，界面按路径从 /images/ 取缩略图
  js\form.js:1834:    setPhotos(record.photos, record.photoKinds, record.photoStopped);
  js\form.js:2403:    // 邮资机条件切换
> js\form.js:2404:    dom.hasMeter.addEventListener('change', toggleMeterFields);
  js\form.js:2405:
  js\form.js:2406:    // 风景戳条件切换
> js\form.js:2407:    dom.hasScenic.addEventListener('change', toggleScenicFields);
  js\form.js:2408:
  js\form.js:2409:    // 添加风景戳名称
  js\form.js:2410:    dom.addScenicBtn.addEventListener('click', () => addScenicRow(''));




[tool • pwsh]
<acp tokens="209" type="pwsh" time="2026-12-18 14:00:59">m00265</acp>

js\app.js:2513:      if (document.querySelector('#form-overlay.active, #image-editor-overlay.active, #dialog-overlay.active')) return;
js\app.js:3266:    EntryForm.init();
js\form.js:59:      overlay:      document.getElementById('form-overlay'),
js\mail-list.js:49:      overlay: $('mail-form-overlay'),
js\meter-list.js:81:      overlay: $('meter-form-overlay'),
js\return-list.js:63:      overlay: $('return-form-overlay'),
js\wish-list.js:77:      overlay: $('wish-form-overlay'),
index.html:283:<div id="form-overlay" class="modal-overlay">
index.html:1044:<div id="meter-form-overlay" class="modal-overlay">
index.html:3012:<div id="mail-form-overlay" class="modal-overlay">
index.html:3083:<div id="return-form-overlay" class="modal-overlay">
index.html:3318:<div id="wish-form-overlay" class="modal-overlay">




[assistant • pwsh]
{"command":"git show --stat HEAD | Select-Object -First 60; git log --oneline -15","description":"Inspect recent commit contents"}

[assistant • pwsh]
{"command":"Select-String -Path index.html -Pattern 'form-title|modal-header|quick-actions' | Select-Object -First 40 | Out-String -Width 250","description":"See modal header structures across forms"}

[tool • pwsh]
<acp tokens="797" type="pwsh" time="2026-12-18 14:01:31">m00268</acp>
commit 282403fea46afecc8e70e1ea38e3e1f6b1d98a65
Author: QWERx29 <fengjiuheng@163.com>
Date:   Fri Dec 18 10:13:26 2026 +0800

    upd20261218

 .github/workflows/offline-tests.yml  |   30 +
 .gitignore                           |    1 +
 README.md                            |   69 +-
 TODO.md                              |   71 +-
 backup.js                            |   53 +-
 base/base_old.csv                    |   11 +
 base/postah+base.csv                 |    6 +-
 base/postfj+base.csv                 |    2 +-
 base/postgd+base.csv                 |   42 +-
 base/postgx+base.csv                 |    6 +-
 base/postgz+base.csv                 |    4 +-
 base/postha+base.csv                 |    9 +-
 base/posthb+base.csv                 |    6 +-
 base/posthe+base.csv                 |    7 +-
 base/posthi+base.csv                 |    4 +-
 base/posthn+base.csv                 |    5 +-
 base/postjl+base.csv                 |   10 +-
 base/postjs+base.csv                 |    4 +-
 base/postjx+base.csv                 |    3 +-
 base/postnm+base.csv                 |   10 +-
 base/postsc+base.csv                 |    8 +-
 base/postsd+base.csv                 |    3 +-
 base/postsh+base.csv                 |    5 +-
 base/postsn+base.csv                 |    2 +-
 base/postsx+base.csv                 |    8 +-
 base/posttj+base.csv                 |    1 +
 base/postxj+base.csv                 |    6 +-
 base/postyn+base.csv                 |    6 +-
 base/postzj+base.csv                 |    4 +-
 crawler-engine.js                    |  599 ++++-
 crawler-match.js                     |  700 +++++-
 css/components.css                   |  358 +++
 css/style.css                        | 4092 +++++++++++++++++++---------------
 docs/achievements-design.md          |   19 +
 docs/ui-redesign/BRIEF.md            |  191 ++
 docs/ui-redesign/README.md           |  396 ++++
 docs/ui-redesign/scheme-a.html       | 1538 +++++++++++++
 docs/ui-redesign/scheme-b.html       | 2003 +++++++++++++++++
 docs/ui-redesign/scheme-c.html       | 1860 ++++++++++++++++
 doctor.js                            |    1 +
 index.html                           |  945 +++++---
 js/about.js                          |    5 +
 js/achievement-page.js               |   22 +-
 js/achievements.js                   |  182 +-
 js/amap-map.js                       |  185 ++
 js/app.js                            |  748 ++++++-
 js/crawler.js                        |  118 +-
 js/data-health.js                    |  701 ++++++
 js/form.js                           |  223 +-
 js/geo-points.js                     |    2 +-
 js/global-search.js                  |   18 +-
 js/mail-list.js                      |  194 +-
 js/mailstore.js                      |   96 +-
 js/maintenance.js                    |  356 ++-
282403f upd20261218
09d6778 upd20261215
b0ffe31 upd20261214
b859fd9 upd20261212
5a70efd upd20261210
489e1cd upd20261130
24b2d48 upd20261126
c8a5535 upd20261109
b08c9ad upd20261117
e213378 upd20261108
c5ba627 upd20261108
8c8cb10 upd20261102
c96736d upd20261028
890b446 upd20261018
44c32f8 upd20260922


[tool • pwsh]
<acp tokens="359" type="pwsh" time="2026-12-18 14:01:31">m00269</acp>

index.html:285:    <div class="modal-header">
index.html:286:      <h2 id="form-title">录入日戳记录</h2>
index.html:293:      <div class="form-quick-actions">
index.html:539:    <div class="modal-header">
index.html:599:    <div class="modal-header">
index.html:776:    <div class="modal-header">
index.html:857:    <div class="modal-header">
index.html:1013:    <div class="modal-header">
index.html:1032:    <div class="modal-header">
index.html:1046:    <div class="modal-header">
index.html:1047:      <h2 id="meter-form-title">新增邮资机戳</h2>
index.html:1159:    <div class="modal-header">
index.html:1258:    <div class="modal-header">
index.html:1276:    <div class="modal-header">
index.html:1332:    <div class="modal-header">
index.html:1388:    <div class="modal-header">
index.html:2419:    <div class="modal-header">
index.html:2702:    <div class="modal-header">
index.html:2765:    <div class="modal-header">
index.html:3014:    <div class="modal-header">
index.html:3015:      <h2 id="mail-form-title">新增邮件记录</h2>
index.html:3085:    <div class="modal-header">
index.html:3086:      <h2 id="return-form-title">新增记录</h2>
index.html:3210:    <div class="modal-header">
index.html:3320:    <div class="modal-header">
index.html:3321:      <h2 id="wish-form-title">新增愿望</h2>
index.html:3430:    <div class="modal-header">




[assistant • pwsh]
{"command":"Select-String -Path js\\*.js -Pattern \"modal-overlay|\\.modal-close|\\[data-close\\]\" | Out-String -Width 300","description":"Find global modal close handlers"}

[assistant • pwsh]
{"command":"git show HEAD -- js/form.js | Select-Object -First 260","description":"Review recent form.js changes in last commit"}

[tool • pwsh]
<acp tokens="260" type="pwsh" time="2026-12-18 14:01:42">m00272</acp>

js\amap-map.js:24: * 不写进代码或任何提交文件；设置弹窗复用 index.html 里的 .modal-overlay 样式。
js\app.js:2578:    if (document.querySelector('.modal-overlay.active, .record-detail-overlay.active, .record-photo-overlay.active')) return;
js\coord-dialog.js:20: * 依赖: RecordStore、OrgCode、AmapMap（可选）、Dialog（弹窗样式复用 index.html 的 .modal-overlay）
js\crawler.js:1318:    overlay.className = 'modal-overlay report-modal';
js\global-search.js:2247:      const other = document.querySelector('.modal-overlay.active:not(#global-search-overlay), #loading-overlay.active');
js\image-editor.js:83:    const overlay = el('div', 'modal-overlay');
js\image-editor.js:1025:      const overlay = el('div', 'modal-overlay active ie-conflict-overlay');
js\office-ref-dialog.js:15: * 依赖: OfficeRefs、AmapMap（可选；弹窗样式复用 index.html 的 .modal-overlay）
js\record-detail.js:538:      if (document.querySelector('.modal-overlay.active')) return;




[tool • pwsh]
<acp tokens="2.9K" type="pwsh" time="2026-12-18 14:01:42">m00273</acp>
commit 282403fea46afecc8e70e1ea38e3e1f6b1d98a65
Author: QWERx29 <fengjiuheng@163.com>
Date:   Fri Dec 18 10:13:26 2026 +0800

    upd20261218

diff --git a/js/form.js b/js/form.js
index 8c02bfd..0bcbc76 100644
--- a/js/form.js
+++ b/js/form.js
@@ -10,8 +10,9 @@
  *   3. 戳号动态增删（每把日戳单独选材质且材质必选，戳号留空 = 无戳号）
  *   4. 邮资机条件字段
  *   5. 风景/文化日戳条件字段 + 动态名称增删
- *   6. 日戳图片上传 / 保存（ImageUpload 直接落盘，不进入编辑器）
+ *   6. 日戳图片上传 / 保存（ImageUpload 直接落盘，不进入编辑器；支持 Ctrl+V 粘贴截图）
  *   7. 图片戳种类标记（单击缩略图选择，六类戳按颜色区分；另可勾「已停用」备注）
+ *   8. 缩略图拖动排序（顺序即记录 photos 字段的顺序）
  */
 
 const EntryForm = (function () {
@@ -40,6 +41,11 @@ const EntryForm = (function () {
    * 查询成功时静默记下，保存时随记录写入；code 用来确认坐标还对得上这条记录。
    */
   let formCoords = null;
+  /**
+   * 从愿望清单「建日戳」进来时带上的愿望 id。
+   * 保存成功后由 linkWishAfterSave() 关联记录并标记已回；只在本次新建生效。
+   */
+  let pendingWishId = '';
 
   // ============================================================
   // DOM 引用 (初始化时设置)
@@ -821,6 +827,10 @@ const EntryForm = (function () {
   let imagesDir = '';                  // 服务端图片根目录（用于提示里显示完整路径）
   let kindPopover = null;              // 戳种类选择浮层
   let kindPopoverCleanup = null;       // 浮层的全局事件解绑函数
+  const PHOTO_DRAG_TYPE = 'application/x-postmark-photo';
+  let photoDragEl = null;              // 正在拖动排序的缩略图
+  let photoDragMoved = false;          // 本次拖动是否真的换了位置
+  let photoClickSuppressUntil = 0;     // 拖动结束后短暂屏蔽 click，避免顺手打开戳种类浮层
 
   function imagesBase() {
     return '/images/';
@@ -1077,18 +1087,23 @@ const EntryForm = (function () {
     const thumb = document.createElement('div');
     thumb.className = 'photo-thumb photo-thumb-kindable' + (kind ? ' has-photo-kind' : '');
     if (kind && typeof PhotoKind !== 'undefined') thumb.setAttribute('style', PhotoKind.styleVars(kind));
+    thumb.draggable = true;
+    thumb.dataset.relPath = entry.relPath;
     thumb.tabIndex = 0;
+    thumb.title = '单击选择戳种类，拖动可调整顺序';
     thumb.setAttribute('role', 'button');
     thumb.setAttribute('aria-haspopup', 'menu');
     thumb.setAttribute('aria-label',
       `${entry.name}，${kind ? kind.label : '未选择戳种类'}`
-      + `${stopped ? '，已停用' : ''}，单击选择戳种类`);
+      + `${stopped ? '，已停用' : ''}，单击选择戳种类，拖动可调整顺序`);
 
     const img = document.createElement('img');
     img.alt = entry.name;
     img.loading = 'lazy';
+    // 让整张缩略图（而不是里面的 <img>）成为拖拽源，拖动排序时拖影和落点一致
+    img.draggable = false;
     img.src = imagesBase() + String(entry.relPath).split('/').map(encodeURIComponent).join('/');
-    img.title = `${entry.name}\n单击选择戳种类`;
+    img.title = `${entry.name}\n单击选择戳种类，拖动可调整顺序`;
 
     const bar = document.createElement('div');
     bar.className = 'photo-thumb-bar';
@@ -1110,7 +1125,16 @@ const EntryForm = (function () {
     btn.className = 'photo-thumb-del';
     btn.textContent = '×';
     btn.title = '从记录中移除';
-    btn.addEventListener('click', () => removeSavedPhoto(entry.relPath));
+    // 删除按钮自己吃掉拖拽：否则从 × 上起拖会被当成拖动排序
+    btn.draggable = true;
+    btn.addEventListener('dragstart', (e) => {
+      e.preventDefault();
+      e.stopPropagation();
+    });
+    btn.addEventListener('click', () => {
+      if (Date.now() < photoClickSuppressUntil) return;
+      removeSavedPhoto(entry.relPath);
+    });
 
     thumb.append(img, bar, btn);
 
@@ -1121,7 +1145,24 @@ const EntryForm = (function () {
       thumb.appendChild(badge);
     }
 
+    // 拖动排序：整张缩略图都可以拖，松手时按 DOM 顺序写回 photoSaved
+    thumb.addEventListener('dragstart', (e) => {
+      photoDragEl = thumb;
+      photoDragMoved = false;
+      closeKindPopover();
+      if (dom.photoArea) dom.photoArea.classList.remove('photo-dragover');
+      thumb.classList.add('photo-thumb-dragging');
+      if (e.dataTransfer) {
+        e.dataTransfer.effectAllowed = 'move';
+        // 自定义类型用来和「从桌面拖文件进来」区分开
+        e.dataTransfer.setData(PHOTO_DRAG_TYPE, entry.relPath);
+        e.dataTransfer.setData('text/plain', entry.name);
+      }
+    });
+    thumb.addEventListener('dragend', () => finishPhotoDrag());
+
     thumb.addEventListener('click', (e) => {
+      if (Date.now() < photoClickSuppressUntil) return;
       if (e.target && e.target.closest && e.target.closest('.photo-thumb-del')) return;
       openKindPopover(entry.relPath, thumb);
     });
@@ -1138,6 +1179,13 @@ const EntryForm = (function () {
   function renderPhotos() {
     closeKindPopover();
     if (!dom.photoList) return;
+    // 重绘会让正在拖动的元素脱离文档：先把拖动状态收掉，避免留下幽灵引用
+    if (photoDragEl) {
+      photoDragEl.classList.remove('photo-thumb-dragging');
+      photoDragEl = null;
+      photoDragMoved = false;
+      photoClickSuppressUntil = Date.now() + 300;
+    }
     dom.photoList.innerHTML = '';
 
     photoSaved.forEach((relPath, i) => {
@@ -1151,6 +1199,87 @@ const EntryForm = (function () {
     updatePhotoCount();
   }
 
+  // ---- 粘贴上传：从剪贴板里取图片文件 ----
+  /**
+   * 剪贴板里的图片文件（截图工具 / 网页右键复制图片 / 资源管理器复制图片）。
+   * 只认 image/*；纯文本粘贴原样留给输入框。
+   */
+  function clipboardImageFiles(clipboardData) {
+    if (!clipboardData) return [];
+    const files = [];
+    const items = clipboardData.items ? Array.from(clipboardData.items) : [];
+    items.forEach((item) => {
+      if (!item || item.kind !== 'file') return;
+      if (!/^image\//i.test(item.type || '')) return;
+      const file = item.getAsFile ? item.getAsFile() : null;
+      if (file) files.push(file);
+    });
+    if (files.length > 0) return files;
+
+    // 少数环境只给 files、不给 items（例如从资源管理器复制图片文件）
+    return Array.from(clipboardData.files || []).filter(
+      (file) => file && /^image\//i.test(file.type || '')
+    );
+  }
+
+  // ---- 拖动排序 ----
+  /**
+   * 拖动时应该插到哪张缩略图前面；返回 null 表示放到末尾。
+   * 按缩略图的实际排版逐行判断：指针在行上方就插到该行首，
+   * 在同一行则看落在左半边还是右半边。
+   */
+  function photoDropReference(x, y) {
+    if (!dom.photoList) return null;
+    const thumbs = Array.from(dom.photoList.querySelectorAll('.photo-thumb'));
+    for (const thumb of thumbs) {
+      if (thumb === photoDragEl) continue;
+      const box = thumb.getBoundingClientRect();
+      if (y < box.top) return thumb;
+      if (y <= box.bottom && x < box.left + box.width / 2) return thumb;
+    }
+    return null;
+  }
+
+  /** 把正在拖动的缩略图实时移到指针位置（松手时再提交顺序） */
+  function movePhotoDragTo(x, y) {
+    if (!photoDragEl || !dom.photoList) return;
+    const ref = photoDropReference(x, y);
+    const currentNext = photoDragEl.nextElementSibling;
+    // 已经在该位置就不要反复搬 DOM，避免拖动时闪动
+    if (ref ? currentNext === ref : !currentNext) return;
+    dom.photoList.insertBefore(photoDragEl, ref);
+    photoDragMoved = true;
+  }
+
+  /**
+   * 结束拖动：把 DOM 顺序写回 photoSaved 并重绘。
+   * drop 和 dragend 都会调用，靠 photoDragEl 判重。
+   */
+  function finishPhotoDrag() {
+    if (!photoDragEl) return;
+    if (!dom.photoList) {
+      photoDragEl.classList.remove('photo-thumb-dragging');
+      photoDragEl = null;
+      photoDragMoved = false;
+      return;
+    }
+
+    const order = Array.from(dom.photoList.querySelectorAll('.photo-thumb'))
+      .map((el) => el.dataset.relPath)
+      .filter((relPath) => typeof relPath === 'string' && photoSaved.includes(relPath));
+    const moved = photoDragMoved;
+
+    photoDragEl.classList.remove('photo-thumb-dragging');
+    photoDragEl = null;
+    photoDragMoved = false;
+
+    if (!moved) return;
+    // 拖动结束时浏览器偶尔还会补一次 click，别让它顺手打开戳种类浮层
+    photoClickSuppressUntil = Date.now() + 300;
+    if (order.length === photoSaved.length) photoSaved = order;
+    renderPhotos();
+  }
+
   function removeSavedPhoto(relPath) {
     const i = photoSaved.indexOf(relPath);
     if (i >= 0) {
@@ -1726,6 +1855,45 @@ const EntryForm = (function () {
     await saveEntry(false);
   }
 
+  /**
+   * 新建记录保存成功后，处理与愿望清单的关联：
+   *   1) 从愿望点「建日戳」进来（pendingWishId）→ 直接关联并标记已回；
+   *   2) 普通新建但命中愿望网点 → 问一句再关联（不打断已保存的记录）。
+   * 只关联没有 recordId 的愿望，避免覆盖已有的回件记录。
+   */
+  async function linkWishAfterSave(record) {
+    if (!record || !record.id || typeof WishStore === 'undefined') return;
+    const explicitId = pendingWishId;
+    pendingWishId = '';
+    if (record.wishId) return;
+
+    let wish = explicitId ? WishStore.getById(explicitId) : null;
+    const explicit = Boolean(wish);
+    if (!wish) {
+      wish = WishStore.findMatch(record);
+      if (!wish || wish.recordId) return;
+    }
+
+    if (!explicit) {
+      const statusLabel = WishStore.STATUS_LABEL[wish.status] || wish.status;
+      const ok = await Dialog.confirm(
+        `该网点在愿望清单中（${statusLabel}）。\n\n`
+        + `要把这条记录关联到愿望「${wish.name || '未命名邮局'}」并标记为「已回」吗？`
+      );
+      if (!ok) return;
+    }
+
+    try {
+      RecordStore.update(record.id, { wishId: wish.id });
+      WishStore.linkRecord(wish.id, record.id, { markReplied: true });
+      if (typeof showToast === 'function') {
+        showToast(`已关联愿望「${wish.name || '未命名邮局'}」并标记为已回`, 'success');
+      }
+    } catch (e) {
+      console.warn('[EntryForm] 关联愿望失败:', e);
+    }
+  }
+
   /**
    * 保存一条记录。


[assistant • pwsh]
{"command":"Select-String -Path docs\\ui-redesign\\scheme-a.html -Pattern '\\.a-modal\\b|\\.a-modal-head|\\.a-quickbar|\\.a-form-sec-title|\\.a-modal-body|\\.a-modal-foot|\\.a-foot-hint|\\.a-grid-|\\.a-field|\\.a-input|\\.a-select|\\.a-drop|\\.a-switch' | Select-Object -First 70 | Out-String -Width 400","description":"Locate scheme A modal styling definitions"}

[tool • pwsh]
<acp tokens="955" type="pwsh" time="2026-12-18 14:02:35">m00275</acp>

docs\ui-redesign\scheme-a.html:244:.a-field{display:flex;flex-direction:column;gap:6px;min-width:0}
docs\ui-redesign\scheme-a.html:245:.a-field > label{font-size:12px;color:var(--muted);letter-spacing:.02em}
docs\ui-redesign\scheme-a.html:246:.a-field > label b{color:var(--danger);font-weight:400;margin-left:2px}
docs\ui-redesign\scheme-a.html:247:.a-input,.a-select{
docs\ui-redesign\scheme-a.html:252:.a-input:focus,.a-select:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(47,93,58,.10)}
docs\ui-redesign\scheme-a.html:253:.a-input::placeholder{color:var(--muted)}
docs\ui-redesign\scheme-a.html:260:.a-select-wrap{position:relative;display:block;min-width:0}
docs\ui-redesign\scheme-a.html:261:.a-select-wrap--w1{width:104px}
docs\ui-redesign\scheme-a.html:262:.a-select-wrap--w2{width:118px}
docs\ui-redesign\scheme-a.html:263:.a-select-wrap--w3{width:126px}
docs\ui-redesign\scheme-a.html:264:.a-select-wrap--w4{width:100px}
docs\ui-redesign\scheme-a.html:265:.a-select-wrap::after{
docs\ui-redesign\scheme-a.html:270:.a-select{padding-right:26px;cursor:pointer}
docs\ui-redesign\scheme-a.html:271:.a-input-wrap{position:relative;display:block}
docs\ui-redesign\scheme-a.html:272:.a-input-wrap .a-input{padding-right:32px}
docs\ui-redesign\scheme-a.html:273:.a-input-wrap .a-ico{position:absolute;right:10px;top:9px;color:var(--muted);pointer-events:none}
docs\ui-redesign\scheme-a.html:278:.a-switch{position:relative;display:inline-flex;align-items:center;gap:8px;cursor:pointer;height:34px;font-size:12px;color:var(--text-2)}
docs\ui-redesign\scheme-a.html:279:.a-switch input{position:absolute;opacity:0;width:0;height:0}
docs\ui-redesign\scheme-a.html:280:.a-switch i{
docs\ui-redesign\scheme-a.html:284:.a-switch i::after{
docs\ui-redesign\scheme-a.html:288:.a-switch input:checked + i{background:var(--accent)}
docs\ui-redesign\scheme-a.html:289:.a-switch input:checked + i::after{transform:translateX(16px)}
docs\ui-redesign\scheme-a.html:437:.a-modal{
docs\ui-redesign\scheme-a.html:442:.a-modal-head{
docs\ui-redesign\scheme-a.html:445:.a-modal-head h3{font-family:var(--serif);font-size:19px;font-weight:600;color:var(--ink);letter-spacing:.02em}
docs\ui-redesign\scheme-a.html:446:.a-modal-head p{font-size:12px;color:var(--muted);margin-top:3px}
docs\ui-redesign\scheme-a.html:447:.a-modal-close{
docs\ui-redesign\scheme-a.html:451:.a-modal-close:hover{background:var(--surface-3);color:var(--ink)}
docs\ui-redesign\scheme-a.html:452:.a-quickbar{
docs\ui-redesign\scheme-a.html:456:.a-quickbar .a-btn--secondary{background:var(--surface)}
docs\ui-redesign\scheme-a.html:457:.a-quickbar-meta{margin-left:auto;font-size:11.5px}
docs\ui-redesign\scheme-a.html:458:.a-modal-body{padding:20px 22px 6px;display:flex;flex-direction:column;gap:20px}
docs\ui-redesign\scheme-a.html:459:.a-form-sec-title{
docs\ui-redesign\scheme-a.html:463:.a-form-sec-title::before{content:"";width:3px;height:12px;background:var(--accent);border-radius:1px}
docs\ui-redesign\scheme-a.html:465:.a-grid-3{grid-template-columns:repeat(3,minmax(0,1fr))}
docs\ui-redesign\scheme-a.html:466:.a-grid-2{grid-template-columns:repeat(2,minmax(0,1fr))}
docs\ui-redesign\scheme-a.html:467:.a-grid-w1{grid-template-columns:2fr 1fr 1fr}
docs\ui-redesign\scheme-a.html:468:.a-grid-w2{grid-template-columns:1fr 1fr 1.2fr}
docs\ui-redesign\scheme-a.html:469:.a-drop{
docs\ui-redesign\scheme-a.html:473:.a-drop-ico{
docs\ui-redesign\scheme-a.html:477:.a-drop b{display:block;font-size:13px;color:var(--text);font-weight:500}
docs\ui-redesign\scheme-a.html:478:.a-drop span{font-size:11.5px;color:var(--muted)}
docs\ui-redesign\scheme-a.html:479:.a-modal-foot{
docs\ui-redesign\scheme-a.html:483:.a-modal-foot .a-foot-hint{margin-right:auto;font-size:11.5px;color:var(--muted)}




[assistant • pwsh]
{"command":"Select-String -Path css\\style.css -Pattern '\\.cal-popup|\\.date-wrap|\\.date-row' -Context 0,12 | Select-Object -First 80 | Out-String -Width 300","description":"Inspect calendar popup positioning CSS"}

[tool • pwsh]
<acp tokens="951" type="pwsh" time="2026-12-18 14:02:53">m00277</acp>

> css\style.css:1192:.date-row > .date-group { flex: 0 0 auto; }
> css\style.css:1193:.date-row .date-input {
  css\style.css:1194:  flex: 0 0 360px;
  css\style.css:1195:  width: 360px;
  css\style.css:1196:}
  css\style.css:1197:.stamp-row-wrap > .stamp-group { flex: 1; min-width: 0; }
  css\style.css:1198:.stamp-group-head { margin-bottom: 4px; }
  css\style.css:1199:.stamp-group-head label { margin-bottom: 0; }
  css\style.css:1200:.stamp-row { align-items: center; }
  css\style.css:1201:.stamp-row:last-child { margin-bottom: 0; }
  css\style.css:1202:.stamp-row .stamp-input {
  css\style.css:1203:  flex: 0 0 240px;
  css\style.css:1204:  width: 240px;
  css\style.css:1205:  min-height: 36px;
> css\style.css:1244:  .date-row > .date-group { flex: 1; }
> css\style.css:1245:  .date-row .date-input { flex: 1 1 auto; width: auto; min-width: 0; }
  css\style.css:1246:  .stamp-row { flex-wrap: wrap; }
  css\style.css:1247:  .stamp-row .stamp-input,
  css\style.css:1248:  .stamp-row .stamp-material,
  css\style.css:1249:  .stamp-row .stamp-add-btn { flex: 1 1 200px; width: auto; }
  css\style.css:1250:}
  css\style.css:1251:
  css\style.css:1252:/* 邮资机信息：加大各填写行之间的行距 */
  css\style.css:1253:#f-meter-fields {
  css\style.css:1254:  margin-top: 16px;
  css\style.css:1255:}
  css\style.css:1256:#entry-form #f-meter-fields > .form-group {
  css\style.css:1257:  margin-bottom: 18px;
> css\style.css:1354:.date-wrap {
  css\style.css:1355:  display: flex;
  css\style.css:1356:  gap: 8px;
  css\style.css:1357:  align-items: flex-start;
  css\style.css:1358:}
  css\style.css:1359:/* 边框、圆角、底色、hover 与焦点环在 css/components.css，与 .form-input 共用 */
  css\style.css:1360:.date-input {
  css\style.css:1361:  flex: 1;
  css\style.css:1362:  display: flex;
  css\style.css:1363:  align-items: center;
  css\style.css:1364:  justify-content: space-between;
  css\style.css:1365:  padding: 6px 10px;
  css\style.css:1366:  cursor: pointer;
> css\style.css:1392:.cal-popup {
  css\style.css:1393:  display: none;
  css\style.css:1394:  position: fixed;
  css\style.css:1395:  background: var(--surface);
  css\style.css:1396:  border: 1px solid var(--border-2);
  css\style.css:1397:  border-radius: var(--r-2);
  css\style.css:1398:  box-shadow: var(--shadow-2);
  css\style.css:1399:  padding: 12px;
  css\style.css:1400:  z-index: var(--z-popover-top);
  css\style.css:1401:  width: 272px;
  css\style.css:1402:}
> css\style.css:1403:.cal-popup.active { display: block; }
  css\style.css:1404:.cal-head {
  css\style.css:1405:  display: flex;
  css\style.css:1406:  align-items: center;
  css\style.css:1407:  justify-content: space-between;
  css\style.css:1408:  gap: 4px;
  css\style.css:1409:  margin-bottom: 12px;
  css\style.css:1410:}
  css\style.css:1411:.cal-btn {
  css\style.css:1412:  width: 28px; height: 28px;
  css\style.css:1413:  border: none; border-radius: var(--r-1);
  css\style.css:1414:  background: transparent;
  css\style.css:1415:  font-size: var(--fs-3xl);
> css\style.css:1514:.cal-popup [hidden] { display: none !important; }
  css\style.css:1515:
  css\style.css:1516:/* ============================================================
  css\style.css:1517:   ===== 工具箱页面 =====
  css\style.css:1518:   ============================================================ */
  css\style.css:1519:#tools-container {
  css\style.css:1520:  display: block;
  css\style.css:1521:}
  css\style.css:1522:.tools-grid {
  css\style.css:1523:  display: grid;
  css\style.css:1524:  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  css\style.css:1525:  gap: 14px;
  css\style.css:1526:}




[assistant • pwsh]
{"command":"Select-String -Path TODO.md -Pattern '录入|表单|星号|form-section' -Context 1,2 | Out-String -Width 300; Select-String -Path css\\style.css -Pattern 'serif|letter-spacing' | Select-Object -First 15 | Out-String -Width 200","description":"Check TODO notes and typography tokens"}

[assistant • pwsh]
{"command":"Select-String -Path js\\form.js -Pattern \"createElement\\('button'\\)\" -Context 0,12 | Out-String -Width 300","description":"Inspect dynamically created buttons in form.js"}

[tool • pwsh]
<acp tokens="1.5K" type="pwsh" time="2026-12-18 14:03:27">m00280</acp>

  TODO.md:13:
> TODO.md:14:## 录入日戳（表单）
  TODO.md:15:
  TODO.md:16:| 事项 | 现状 / 问题 | 建议做法 | 涉及文件 | 工作量 | 状态 |
  TODO.md:17:| --- | --- | --- | --- | --- | --- |
> TODO.md:18:| 新增记录命中愿望网点 | 录入时不知道这个网点是否在愿望清单里 | 保存后按网点键匹配愿望，提示「该网点在愿望清单中，标记已回 / 查看愿望」 | [js/form.js](js/form.js)、[js/wishstore.js](js/wishstore.js) | 小 | 已完成（2026-12-12） |
> TODO.md:19:| EXIF 时间 / GPS 辅助录入 | 上传只读 EXIF 方向 | 读 `DateTimeOriginal` + GPS，建议盖销日期与所在地区 | [js/image.js](js/image.js#L124)、[js/image-upload.js](js/image-upload.js)、[js/form.js](js/form.js) | 中 | 待评估 |
> TODO.md:20:| 粘贴上传（录入日戳） | 表单照片区已支持拖文件、Ctrl+V 粘贴截图（2026-12-14），缩略图可拖动排序 | 已完成 | [js/image-upload.js](js/image-upload.js)、[js/form.js](js/form.js#L2447) | 小 | 已完成（2026-12-14） |
  TODO.md:21:| 粘贴上传（画廊） | 画廊没有粘贴 / 拖拽上传入口 | 先定「粘贴的图片挂到哪条记录」，再复用上传管线 | [js/gallery.js](js/gallery.js)、[js/image-upload.js](js/image-upload.js) | 小 | 未做 |
  TODO.md:22:
  TODO.md:134:| 记录合并向导 | 同网点多条只能逐条手改 | 选主记录，合并戳号 / 照片 / 备注 / 机戳，保留变更日志 | [js/store.js](js/store.js)、[js/app.js](js/app.js)、[js/record-detail.js](js/record-detail.js) | 中 | 未做 |
> TODO.md:135:| LAN / 手机现场录入 | 只监听 `127.0.0.1` | 可选局域网模式 + 一次性 token / 二维码；手机拍照进 `_unfiled`；默认关闭 | [server.js](server.js)、[launch.js](launch.js)、新移动页 | 大 | 待评估 |
  TODO.md:136:| 邮集 / 展品编排 | 无 | 选记录、排序、写说明、导出目录（Excel / HTML） | 新模块 | 大 | 待评估 |
  TODO.md:137:| OCR 识别日戳 / 信封 | 无 | 候选 + 人工确认；准确率不足就砍 | 新模块 | 大 | 待评估 |
  TODO.md:156:- 2026-12-14：列表状态列——「全部记录」不新增列，营业（含未填状态）不贴标签，其余状态在邮局名后贴一个与「假邮局」同形的小标签：投递部（蓝）/ 已撤销（红）/ 主题邮局（青）/ 临时邮局（橙）/ 假邮局（紫），悬停显示说明，深色主题单独取色；已撤销不再整行浅红底纹，改由标签区分。
> TODO.md:157:- 2026-12-14：录入日戳表单粘贴上传 + 图片拖动排序——表单打开时 Ctrl/Cmd+V 直接读取剪贴板里的 `image/*` 文件，复用 `ImageUpload` 落盘管线（文本粘贴不受影响；确认框 / 图片编辑器打开时让给它们）；缩略图可拖动，拖动中实时换位，松手把 DOM 顺序写回 `photos`，戳种类 / 已停用标记按相对路径跟随
；删除按钮不参与拖动。
  TODO.md:158:- 2026-12-14：概览卡与省份排名下钻——「收集日戳」进「全部记录」清空筛选，「覆盖省级 / 地级 / 县级」进列表的汇总视图（按省 / 市 / 县分组，行内占比条 + 条数 + 网点数），点汇总行收起分组并按该组省 / 市 / 县筛明细；省份排名行点击按该省筛「全部记录」。汇总方式放在「高级筛选」里（`advancedFil
ter.group`），只改变列表怎么渲染，不改筛选条件、不影响导出与统计口径；「清除筛选」会退出分组；未填写省 / 市 / 县的记录归「未填写」组且不可下钻；分组超过 300 组时截断并提示先缩小范围。
  TODO.md:159:- 2026-12-12：记录编辑历史——每条记录最近 5 个版本（localStorage，总上限 400），详情「历史」可逐条恢复，恢复前自动记当前状态；删除进回收站保留历史，彻底删除 / 清空 / 恢复备份清历史；补 `scripts/test-record-history.js`。
> TODO.md:160:- 2026-12-12：求戳闭环主体——愿望 `mailId` / `recordId`、邮件 `wishId`、记录 `wishId` 关联与状态联动；愿望清单批量状态 / 超期筛选与侧边栏红点 / CSV·Excel 地址标签导出 / 关联邮件·日戳入口；从愿望生成待发邮件、一键建日戳；录入命中愿望提示；统计页求戳 KPI + 漏斗；5 枚求戳徽章；备份与快照纳
入愿望清单 + 成就状态；随机网点排除已收集 / 愿望网点；补 `scripts/test-wishstore.js`。
  TODO.md:161:- 2026-11-30：README 校正、图标与关于页、深色模式、存储缓存、损坏恢复、对比去 exe、临时文件清理、`npm test` 聚合。
  TODO.md:162:- 2026-12-05：成就 v1（37 枚徽章、徽章墙 / 点亮地图 / 年度总结、[设计文档](docs/achievements-design.md)）。



css\style.css:52:    "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif;
css\style.css:229:#header h1 { font-size: var(--fs-4xl); font-weight: 600; letter-spacing: 1px; }
css\style.css:353:  letter-spacing: .04em;
css\style.css:489:    letter-spacing: .02em;
css\style.css:1805:  letter-spacing: 2px;
css\style.css:1942:  letter-spacing: 2px;
css\style.css:2295:  letter-spacing: 1px;
css\style.css:2596:  letter-spacing: .2px;
css\style.css:2663:  letter-spacing: .2px;
css\style.css:5931:  letter-spacing: 1px;
css\style.css:6309:  letter-spacing: .4px;
css\style.css:6749:  letter-spacing: -2px;




[tool • pwsh]
<acp tokens="585" type="pwsh" time="2026-12-18 14:03:27">m00281</acp>

> js\form.js:899:    const btn = document.createElement('button');
  js\form.js:900:    btn.type = 'button';
  js\form.js:901:    btn.className = 'photo-kind-option'
  js\form.js:902:      + (active ? ' is-active' : '')
  js\form.js:903:      + (kind ? '' : ' photo-kind-clear');
  js\form.js:904:    if (kind && typeof PhotoKind !== 'undefined') btn.setAttribute('style', PhotoKind.styleVars(kind));
  js\form.js:905:    btn.setAttribute('role', 'menuitemradio');
  js\form.js:906:    btn.setAttribute('aria-checked', active ? 'true' : 'false');
  js\form.js:907:
  js\form.js:908:    const dot = document.createElement('span');
  js\form.js:909:    dot.className = 'photo-kind-dot';
  js\form.js:910:
  js\form.js:911:    const label = document.createElement('span');
> js\form.js:935:    const btn = document.createElement('button');
  js\form.js:936:    btn.type = 'button';
  js\form.js:937:    btn.className = 'photo-kind-option photo-kind-stop' + (on ? ' is-active' : '');
  js\form.js:938:    btn.setAttribute('role', 'menuitemcheckbox');
  js\form.js:939:    btn.setAttribute('aria-checked', on ? 'true' : 'false');
  js\form.js:940:
  js\form.js:941:    const box = document.createElement('span');
  js\form.js:942:    box.className = 'photo-kind-box';
  js\form.js:943:    box.textContent = on ? '✓' : '';
  js\form.js:944:
  js\form.js:945:    const label = document.createElement('span');
  js\form.js:946:    label.className = 'photo-kind-option-label';
  js\form.js:947:    label.textContent = '已停用（备注）';
> js\form.js:1123:    const btn = document.createElement('button');
  js\form.js:1124:    btn.type = 'button';
  js\form.js:1125:    btn.className = 'photo-thumb-del';
  js\form.js:1126:    btn.textContent = '×';
  js\form.js:1127:    btn.title = '从记录中移除';
  js\form.js:1128:    // 删除按钮自己吃掉拖拽：否则从 × 上起拖会被当成拖动排序
  js\form.js:1129:    btn.draggable = true;
  js\form.js:1130:    btn.addEventListener('dragstart', (e) => {
  js\form.js:1131:      e.preventDefault();
  js\form.js:1132:      e.stopPropagation();
  js\form.js:1133:    });
  js\form.js:1134:    btn.addEventListener('click', () => {
  js\form.js:1135:      if (Date.now() < photoClickSuppressUntil) return;


