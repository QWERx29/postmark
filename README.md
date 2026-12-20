# 新一代集邮管理系统

面向集邮者的日戳（邮戳）收藏管理桌面应用，同时内置一套全国邮政网点数据的抓取与比对工具链。

应用基于 **Tauri 2**，在主进程内运行 Rust HTTP 服务，固定监听 `127.0.0.1:19876`。
**R5 已验收，R6 和 R7 待验收**。在线采集、网点比对、机戳与机构号查询、地图瓦片代理、备份恢复、图片管理和文件转换均由 Rust 服务处理。日常管理藏品请先关闭新版，再使用原有旧版程序及其配套资源。
应用只监听回环地址。采集、网点及机戳查询、地图瓦片、17TRACK 查询组件等功能按需联网。

---

## 功能概览

### 收藏管理（前端）

| 功能 | 说明 |
| --- | --- |
| 日戳录入 | 省 / 市 / 县三级联动表单，**机构号按网点名称查询**（11185 网点数据；输入框绿色 = 已匹配、橙色 = 未匹配或手填值与匹配结果不同；机构号前 6 位与邮编不一致只在输入框下用小字提醒，不拦截保存；按名称查不到时不再拦住保存，改用邮编生成一个兜底码并标「待核」，右下角提示生成的号码，事后再按名称纠正），查询成功会静默记下网点经纬度（坐标不在表单和详情里显示，需要修正时用记录详情的「定位」）；支持戳号增删并按戳号逐把记录材质（材质为必选项，每把日戳保存前都要选；戳号留空记为「无戳号」，同一邮局可同时录入带号与无号日戳）、邮资机与风景日戳条件字段；「邮局类型/状态」可选营业 / 投递部 / 已撤销 / 主题邮局 / 临时邮局 / 假邮局（仍在营业、有日戳，但不在 11185 网点参考库；不查 11185、机构号按邮编生成占位号，不计入参考库完成度），选「投递部」即用于录入投递日戳；日期选择支持月历 / 年历切换 |
| 邮资机戳 | 独立于日戳记录的一张表（侧边栏「收藏记录 · 邮资机戳」），列示型号 / 编号 / 上环 / 下环 / 表头 / 打印日期 / 打印网点；打印网点按 省 → 市 → 县 选定后再填名称，候选建议与「录入日戳」同源（本机日戳记录 + `base` 参考库）；录入 / 编辑时可上传邮资机戳图片（与日戳图片同一套上传 / 存储方式）；列表可按要素升降序排序。行内「详情」打开详情弹窗：照片（点击看大图）、型号 / 编号 / 上下环 / 表头 / 打印日期 / 打印网点 / 备注（Markdown 渲染）；备注不占列表列。首次启动自动把日戳记录里已填的邮资机信息移植过来，之后两边互不影响，可手动「从日戳记录移植」补拉 |
| 记录检索 | 「全部记录」支持按盖销日期 / 录入时间 / 邮局名 / 机构号排序；关键字覆盖省市区、邮局名、机构号、邮编、备注、戳号材质、风景戳、邮资机；「高级筛选」可按状态、盖销日期范围、有照片 / 有邮资机 / 有风景戳组合过滤。列表在邮局名后用小标签标出非「营业」的状态（投递部 / 已撤销 / 主题邮局 / 临时邮局 / 假邮局，各用一色，悬停看说明），营业不贴标签；按每页 20 条分页（上一页 / 下一页，也可用 ← / → 键翻页），行内「详情」打开居中弹窗：照片（点击看大图）、日戳 / 邮资机字段，并可继续编辑；详情底部「上一条 / 下一条」或 ← / → 键按当前筛选与排序翻记录，首尾停住不循环；详情「历史」保留最近 5 个版本，可逐条恢复（恢复前自动把当前状态记一份，恢复后仍可撤回；只改愿望关联不记历史） |
| 全局搜索 | 顶栏「搜索」按钮或 **Ctrl+K** 打开统一面板：日戳记录、网点参考库、邮件、国际退信、愿望清单、邮资机戳、国家（地区）与页面功能一处可查。**智能解析**：8 位机构号、13 位邮件号、6 位邮编、2 位国家代码、日期自动识别；「北京 主题邮局」「2024 有照片」「美国 退信」这类组合会拆成筛选条件并在输入框下方标出。**容错匹配**按「包含 → 前缀 → 子序列（漏字）→ 编辑距离（错字）→ 中文双字覆盖率」逐级放宽；结果按字段权重与意图加权分组排序。↑ / ↓ 选择、Enter 打开、Ctrl+Enter 到对应列表页按条件筛选、Esc 关闭；空态显示最近搜索 / 快捷入口 / 数据概况，无结果时给近似名称建议。搜索面板只读，不写任何业务数据 |
| 愿望清单 | 侧边栏「邮件与求戳 · 愿望清单」：记录要去信求戳的邮局名称、地址、邮编、求戳内容、状态（待寄 / 已寄 / 已回 / 放弃）、寄出 / 收到日期与备注；**可先用省 / 市 / 县三级下拉限定候选范围，再输入网点名称或 6 位邮编从本地 `base` 网点库匹配，选中后自动填入地址与邮编**（与「录入日戳」同一套 `PODatabase` 查询；SPB 网点没有详细地址时退到所在地区并提示补充）；支持关键字搜索、按状态筛选、按要素升降序排序；行内「标记已寄 / 已回」会推进状态，并在日期为空时补当天；单击邮局名称查看完整求戳内容与备注。**求戳闭环**：每行可「寄信」按愿望生成待发邮件（寄达地 / 求戳内容预填，邮件行显示「求戳」回链）、可「建日戳」按愿望预填录入表单（保存后关联记录并标记已回）；邮件进入在途 / 妥收时关联愿望自动从待寄推进为已寄；录入日戳命中愿望网点时会询问是否关联并标记已回。**批量与提醒**：勾选后批量改待寄 / 已寄 / 已回 / 放弃或删除；待寄超过 30 天、已寄超过 60 天未回件计入「超期」，工具栏可只看超期，侧边栏显示红点；可按当前筛选或勾选项导出 CSV / Excel 地址标签（邮编 / 收件邮局 / 地址 / 求戳内容 / 关联邮件与日戳）。数据存本机 SQLite，已纳入「数据安全」的六表备份与自动快照 |
| 地图可视化 | ECharts 中国地图着色，支持全国 → 省 → 市三级下钻（市级按区县着色；直辖市 / 港澳第二级即区县；东莞、中山、儋州、嘉峪关、济源、海南各县、新疆兵团市等没有下级边界的市停在市级），GeoJSON 全部本地加载（`geo/` 下含全国、34 个省级、329 个市级文件；台湾暂无可用边界；可用 `npm run geo:cities` 重新生成）；另有侧边栏「网点分布」页：把本机记录画在中国地图上，有 11185 坐标的记录是彩色真实点位（按条数着色），没有坐标的按城市中心估算（灰色），**已撤销的网点不在图上展示，假邮局（营业但不在参考库）照常显示**；**点击省份可下钻到省级行政区**，点「返回全国」回到全国；底图可选「内置地图」或 **OpenStreetMap 瓦片**（OSM 需要联网；瓦片由本地服务端 `/api/osm/*` 代取并带合规 User-Agent、7 天缓存头，避免页面 `no-referrer` 导致的 403；瓦片最深到 19 级；OSM 是 WGS84 基准，开这层时点位和行政区边界都会做 GCJ-02 → WGS84 换算（边界逐顶点换算成 `wgs-*` 地图），内置地图仍用原始 GCJ-02；右下角显示 © OpenStreetMap contributors；选择会记在本机）；悬停浮层固定出现在点位正上方（挂在页面最上层，不被图表容器裁掉；未收集网点的浮层只显示名称，邮编 / 地址 / 坐标来源在点击后的右侧「选中点位」里看）；工具栏按省 / 市 / 区县三级下拉筛选，选到市或区县时地图聚焦到该行政区（用本地 GeoJSON 的边界算范围，画出轮廓并高亮；没有边界数据的市 / 区县只按条件筛选，顶部会注明），另有状态 / 关键字筛选；**选到区县后可以勾「含未收集网点」**，把参考库（base 的 POST 数据）里该区县尚未收集的网点也画成空心圈（坐标先查本机缓存，再按名称向 11185 查询，仍拿不到的在「未收集网点坐标匹配」弹窗里用 11185 同名候选 / 高德候选 / 手填经纬度补齐，坐标存本机 IndexedDB、不进备份；港澳台参考库没有区县层级，暂不支持）；点击点位查看该处记录（右侧「选中点位」顶部同时显示该网点的日戳图片：一次一张、按栏宽等比缩放到框内，左右按钮翻页看更多），右侧「未定位记录」点一条打开「定位」弹窗（高德查找支持自定义名称或地址，假邮局默认用「中国邮政储蓄银行 + 网点名」）。坐标属于内部数据，记录详情和地图上都不显示经纬度。统计页的「收集网点分布」与这一页共用同一份点位口径，同样不含已撤销网点 |
| 统计面板 | 收集总量与省 / 地 / 县覆盖数、省份排名表、采集日历热力图。排名表的「总计」不是写死的估算值：大陆省份取自 `base` 参考库里该省的邮政官网（POST）网点数，港澳台取自 `PostalStore`（香港 / 澳门 / 台湾邮局 + 代办所）；参考库导入、对比刷新或港澳台抓取完成后自动重算。右下角「数据更新」显示参考库最后一次刷新的日期 |
| 统计页 | 侧边栏「统计」：把本机日戳、邮资机戳、邮件、国际退信与邮戳图片汇总成看板。顶部 9 张概览卡片常驻（含「求戳愿望」总数与已回 / 平均回件天数；其中「国际退信」卡片的副标题按 寄达 / 返回 / 收到 三段计件：某件填了该时间就计入该段，所以各段之和可能大于总数；下方环形图按「最远已填节点」分段，一件只落一段），下方按「总览 / 日戳与机戳 / 邮件与退信 / 分省」四个维度分页：总览含省份收集排行、采集趋势（月度目标线）、采集日历热力图；日戳与机戳含邮局类型/状态构成、材质分布（按日戳把数）、戳种构成（六类戳按图片标记）、戳号使用频次、日戳采集时段、全国网点覆盖率仪表盘、邮资机型号 Top 10；邮件与退信含邮件状态、国际退信进度环形图（发出 / 到达 / 返回 / 收到）与求戳进度（待寄 / 已寄 / 已回 / 放弃漏斗 + 平均回件天数 + 超期条数）；分省页下拉选择省份后，用 4 张省级图表（地区收集排行、月度采集趋势、邮局类型/状态构成、戳号 Top 10）和 4 张明细表（地区收集、戳号分布、月度采集、网点明细）细化展示；直辖市及港澳按区县展开，其余省份按地市展开。另有「收集目标」卡（年度 / 月度目标与进度条，只存本机）、顶部「年度总结」（带当前日历年份跳到成就页的年度总结）和「导出 PNG」（当前分页图表逐张导出）。进入页面、数据变化或点「刷新」时重新汇总；切换分页只切换视图，切换省份重绘分省内容 |
| 成就 | 侧边栏「成就」：44 枚徽章（徽章墙 / 进行中 / 已完成 / 类别筛选 / 详情，含地理、规模、深度、时间、质量、邮件、机戳、求戳八类）、点亮地图（全国 → 省 → 市逐级下钻，按可收集网点完成度着色，右侧面板给记录 / 网点 / 完成度 / 下一个目标 / 下级完成度）、年度总结（按盖销日期分年，可导出 PNG 长图，分享版隐藏网点名；含求戳寄出 / 回件统计）。徽章一经解锁不因删除记录收回 |
| 工具箱 | 首页按工具列出入口，**每页一个工具**：机构号查询（按网点名称查机构号，所属地可选省 / 市 / 县或「XX分公司」；按机构号查网点，含负责人、联系人、分公司、营业时间与门头照片；按邮编遍历 00~99 列出机构，邮编支持 `*` 与 `[0-2]` 模糊位）、信函条码校验与生成、条码展示、随机网点（可勾选排除已收集 / 愿望清单网点）、机戳查询 |
| 机戳查询 | 通过二维码链接解析机戳信息。支持 `s.uprins.com` 与 `m.hzrxsm.com` 两种链接：前者由服务端取得跳转页面后自动拆分，解析结果统一显示为：邮资机编号 / 邮资机表头 / 当前总过戳数 / 验证码 / 宣传戳编号（原始扫描页中的旧名称保持不变）；原始内容支持斜杠分隔（`TFJ004/闽 AA39/...`）和「标签：值」两种格式，**宣传戳编号可为空**，当前总过戳数会去除前导零，中间链接带打印参数（`03_XJS...`）时还会解析打印日期 / 打印金额（不足100分写分，满100分写元）/ 当前图案过戳数（件）。`m.hzrxsm.com` 链接会复刻页面 JS 的 `code` 解析，直接请求其 8005 查询接口，不依赖页面里的 `FmAuth` 请求头，返回接口原始 JSON（页面以「概要 + 字段×数据列」表展示）、机戳字段和图片（接口原图，不叠加页面文字）。宣传图模式（`/?code=`）走 `GetBackImage`，新型 `Re` 码和旧 `M` 码都保留原有字段，并补充流水号 / 宣传图名称 / 面额；面额不足 100 分写「N分」，满 100 分写「N.NN元」。普通模式（`/c/?code=`）走 `GetAntiFake`，按 `Re` 底图编号取 `FT0001` 记录，无宣传图：宣传图名称固定「无」，流水号和面额暂为空，未知字段不解析。若链接返回图片，会以 750px 宽居中显示在原始扫描内容下方（data URL，不落盘、不缓存）。未识别为机戳格式时回退显示原始内容；只有图片时直接显示图片 |
| 网点检索 | 在 `base` 参考库中按行政区划 / 来源 / 关键字检索网点（含 `base_old` 历史归档，带「历史」徽标）。**单击「网点名称」弹出该网点的详细信息**：地址、开办业务、邮管局详情链接、历史归档原因与时间，以及与它匹配的收集记录（机构号 / 盖销日期 / 戳号）。详情弹窗底部「录入日戳」可直接用该网点的省 / 市 / 县 / 名称 / 邮编预填新建表单 |
| 港澳台网点 | 侧边栏「网点参考 · 港澳台网点」下的「网点查询」与「数据抓取」（父项默认折叠）。查询支持香港 / 澳门 / 台湾、邮局 / 代办所、关键字过滤，局名已收集标绿，详情弹窗复用网点检索；抓取在服务端运行 `postal/` 四站采集，日志回传页面，完成后自动刷新查询与首页总数，并询问是否把结果写入 `base/*+base.csv`。台湾总数 = 邮局 + 代办所 |
| 邮戳图片 | 侧边栏「收藏记录 · 邮戳图片」：把日戳记录与邮资机戳记录里的图片（`photos`）摊平成照片画廊，可缩略浏览、按省份筛选、按关键字搜索、按日期 / 网点名 / 录入时间排序；日戳与邮资机戳图片**高度相同**，宽度按比例展开（日戳 1:1、邮资机戳 5:2），图片背景为白色，文字说明放在图片下方的独立区域；图片左上角按需贴状态标签（已撤销 / 假邮局 / 已停用，可同时出现），详情里另列「邮戳状态」；单击任一展示区打开大图与记录详情，← / → 逐张翻阅，并可直接「编辑记录」 |
| 国际退信 | 独立于「待发 / 在途 / 妥收」的一张表（侧边栏「邮件与求戳 · 国际退信」），记录一件寄往境外的邮件被退回直至收回的全过程：寄达国家（地区）中文名 / 英文名 / 二字代码（同源 `js/countries.js`，选候选或填代码自动补齐三项）、寄出方式（航空 / SAL / 水陆路）、邮件号码（13 位）、寄出 / 寄达 / 返回 / 收回 四个时间、境外接收 / 出口互换局、邮路信息（可增删途经点，相邻两点之间可填运送信息）、备注。邮路与备注不占列，单击「寄达国家（地区）」单元格弹窗查看；详情里有**四段时间轴**与**邮路示意**（节点 + 运送信息，按填写顺序），列表可按要素升降序排序，支持 JSON / Excel 导出与 JSON 导入 |
| 备注 Markdown | 日戳、邮资机戳、国际退信等记录的备注支持 Markdown 语法（粗体 / 斜体 / 删除线 / 行内代码 / 链接 / 列表 / 引用 / 代码块 / 分隔线）；录入与编辑时备注框下方提供实时预览，日戳 / 邮资机戳 / 国际退信详情与画廊按渲染结果显示；邮资机戳列表不占备注列，完整备注在详情弹窗查看；备注原文仍按 Markdown 源码保存，CSV / Excel / JSON 导出不受影响 |
| 邮件查询 | 「邮件管理 · 查询」嵌入 17TRACK 官方 `externalcall.js` 组件，输入运单号即查（**需联网**，组件在首次进入该页时懒加载）。新增邮件默认种类为**平信**；待发 / 在途 / 妥收列表里只有**挂号信**显示行内「查询」；平信无法查询，号码仅用于统计。批量查询也只处理当前列表里的挂号信号码。查询页可手动把来源邮件回写为「妥收」。列表对待发超过 7 天、在途超过 30 天的邮件标「超期 N 天」，可一键只看超期 |
| 日戳图片 | 录入表单内直接上传图片：EXIF 方向自动纠正、命名规范化、上传后立即保存到统一目录（不再进入裁剪 / 增强编辑器）；支持 Ctrl+V 粘贴截图、拖动缩略图调整顺序 |
| 数据安全 | 侧边栏底部「数据安全」，三个页签：**备份与恢复**（六表 + 全部图片 + base 签名 + 版本号打成一个 zip；六表含日戳记录 / 邮资机戳 / 邮件 / 国际退信 / 愿望清单 / 成就状态；恢复前校验格式与版本，可选合并 / 覆盖；启动自动把六表快照到 `data/backups/`，保留最近 N 份，快照可单条删除或勾选批量删除）、**图片管理**（引用统计、孤儿图片清理、挂接到记录、旧目录启动时自动复制）、**回收站**（删除的日戳记录保留 30 天，可恢复） |
| 数据导入导出 | 「全部记录」工具栏的**导入 / 导出**一个按钮打开弹窗：导出 Excel / CSV / JSON，导入 JSON / Excel，下载 Excel 导入模板。导出范围跟随列表——勾选了记录只导出勾选的，否则导出当前筛选结果（没有筛选就是全部）；导入按 id 与机构号判重，可选跳过 / 覆盖 / 作为新记录 |
| 录入效率 | 保存并继续（只保留省 / 市 / 日期，区/县回到「请选择」，网点名称、邮编、机构号清空）、同网点识别与追加戳号、草稿自动保存、Ctrl+S 保存 / Ctrl+V 粘贴截图 / Esc 只收起浮层（不关闭录入表单，取消或保存才关闭）、复制上一条、最近网点、挂号信邮件号码扫码枪输入与 13 位信函条码即时校验（平信号码只做统计，不校验） |
| 外观与关于 | 顶栏右侧的图标按钮按「跟随系统 → 浅色 → 深色」循环；侧边栏「关于」页显示版本、运行方式（Tauri / 开发服务）、Node 与平台、数据目录，并可三选一固定外观。深色模式覆盖主要页面、表单、表格、弹窗与 ECharts 图表；切换后图表按新配色重绘 |
| 持久化 | 浏览器 `localStorage`（详见 [前端数据存储](#前端数据存储)）；读取带内存缓存，JSON 损坏时保留原始串并提示导出 / 恢复，处理前阻止覆盖 |

### 图片上传与处理

「录入日戳」和「邮资机戳」表单里的图片区支持一次选一张或多张本地图片（也接受拖拽），
选好后**直接保存**，不再进入裁剪 / 旋转 / 增强编辑器。「录入日戳」表单还可以按 Ctrl+V
粘贴剪贴板里的截图，并拖动缩略图调整顺序（顺序写进记录的 `photos`，画廊 / 详情里同一记录的图片编号跟着变）。

| 环节 | 实现要点 |
| --- | --- |
| 校验 | 按文件**内容**嗅探格式（扩展名不可信），单张上限 50 MB，尺寸过小只提醒不拦 |
| EXIF 方向 | 自行解析 JPEG 的 Orientation 并在导入时把方向烧进像素 —— 与资源管理器看到的一致 |
| 编码 | 解码一次、按 EXIF 摆正后编码一次；不裁剪、不调色（JPEG 不会被反复压缩） |
| 命名 | `机构号_盖销时间_邮局名_序号.扩展名`（邮资机戳为 `打印日期_打印网点_序号.扩展名`），非法字符与路径分隔符统一清洗（规则见 `js/img-naming.js`） |
| 重名 | 自动编号，绝不覆盖已有图片 |
| 保存 | 服务端先写 `.part` → 校验大小 → `rename` 原子替换，中途失败不会留下半截文件 |
| 记录关联 | 记录只存**相对路径**（`photos: string[]`），缩略图经 `/images/*` 回读 |

关键约束：渲染层没有 Node 权限，
所以文件系统操作全部落在服务端 `img-export.js`，由 `/api/images/*` 暴露；
渲染层只负责解码与编码。

图片写入 **`data/images/<记录ID>/`**，邮资机戳使用 `meter_<记录ID>/`，未关联的图片先放在 `_unfiled/`。记录中的相对路径保持不变。

### 数据抓取与比对（主进程引擎）

「数据抓取」页面提供三个作业面板，全部由 `crawler-engine.js` 在主进程中执行，
前端通过 HTTP 轮询日志与进度。三个面板**共用页面底部的一份「运行日志」**（始终默认收起，
作业开始时也不自动展开；标题上显示当前作业与最新一行，需要明细时点标题展开），
不再每个面板各放一块日志。

1. **爬取数据** —— 从中国邮政官网（POST）与国家邮政局备案系统（SPB）抓取 31 个省级行政区的网点信息，
   按 GBK 编码写入 `data/exports/post{缩写}-{日期}.csv` 与 `spb{缩写}-{日期}.csv`。
   可在「设置」弹窗里选择数据源、省份，并设置源间 / 省间请求间隔与**邮管局并发数**；
   省份默认全选，点「保存」后记在本机（SQLite），下次打开页面沿用。
   面板上只显示一行只读摘要，抓取运行期间「设置」按钮禁用。
   **抓取结束只产出 output，不动应用内参考库**（参考库统一在对比环节刷新）。

   邮管局省份任务走**有界异步并发**（`spbConcurrency`，默认 2，范围 1~4，1 = 串行）。
   调度分两阶段：邮政官网逐省串行（请求节奏与改造前一致），邮管局再用固定数量的 worker
   领取省份任务；每省独占会话、省内分页仍按页串行，`safeGet` 的重试 / 退避 / 取消机制不变。
   未知省份跳过、重复省份去重，进度按实际完成的省份数推进；结果与文件始终按输入顺序输出。
   取消作业时不再分配新省份，在途请求由同一个作业的 `AbortController` 中断。
2. **对比并更新 base** —— 用内置的 `csv-compare.js`（纯 JS，自动识别 GBK / UTF-8）逐省比对
   `output` 与 `base` 的同名文件，生成报告，并算出「更新方案」。对比一跑完就按方案刷新应用内参考库（当前库 + base_old 归档），
   弹窗里给出「确认更新 base」按钮，确认后把方案落到 `base/`；弹窗正文分「更新方案」与「对比报告」两个标签页
   （前者说明确认后 base 会怎么变：归档构成 + 逐文件明细；后者是本次差异明细与报告全文），标签内容按需构建。
   对比报告里各省的「邮政 / 邮管」标签页跨省联动：切到别的省份时沿用当前选中的来源，不回到默认标签。
   base 是**覆盖式**更新，但涉及名称变化或撤销的记录不再被直接丢掉：

   | 情况 | 处理 |
   | --- | --- |
   | 普通记录（含新增） | 按 output 覆盖 `base/{前缀}+base.csv` |
   | 营业状态变化（暂停 / 装修中 / 临时停业 / 假期营业…） | 直接覆盖原有内容，不归档 |
   | 名称变化 | 更名前的旧名称那一条转入 `base/base_old.csv`，新名称进当前库 |
   | 撤销（名称带 `（撤销）`） | 该记录不进当前库，转入 `base/base_old.csv` |
   | 疑似撤下（output 里已消失的旧记录） | 转入 `base/base_old.csv` |

   `base/base_old.csv` 是**一个**不分省的文件（POST / SPB 混排，靠「来源」列区分），
   只保存「当前库里已经没有、但历史上存在过」的记录：某网点重新出现时会自动移出归档。
   转入归档时，名称末尾的营业状态括注（`（撤销）`、`（暂停）` 等）会被去掉，
   状态由「归档原因」列承载，归档名称与当前库里的同名网点写法一致。
   归档记录仍可在「网点检索」里查到，带「历史」标记，可用「含历史归档」开关收起。
   **带「撤销」字样且已在 `base_old` 中的记录，在智能判别里不再计入「新增网点」**——
   它们本来就该留在历史库，不应每次对比都重复当成新增告警。

   **清理过期文件** —— 同一面板里的按钮。只清理 `data/exports/` 根目录下程序自己生成的旧产出：
   报告（`compare_report_*` / `intelligent_report_*` / `cross_compare_*`）、
   抓取数据（`postxx-YYYYMMDD.csv` / `spbxx-YYYYMMDD.csv` / 港澳台 `posthk` 等）、
   抓取日志（`postal-crawl-*.log`）。**文件名日期是当天、或每类每个来源最新的一份**会保留；
   其余旧日期文件先预览数量与体积，确认后删除。子目录（`backup`、`_refstage`、
   `instcode-fix` 等）与其他文件不动；有采集 / 对比作业运行时拒绝清理。
3. **横向对比（邮政 vs 邮管）** —— 对同一省份的 POST 与 SPB 数据做多阶名称匹配：
   精确 → 归一化 → 疑似（公共子串）→ 跨区县末次，输出可人工核对的报告。
   数据目录（`output` / `base`）与省份范围同样收在「设置」弹窗里，点「保存」后记在本机；
   省份留空表示自动扫描两个目录里都有数据的省份。

### 港澳台网点采集（应用内 + CLI）

省级数据之外，`postal/` 模块单独采集四类网点，输出带日期后缀的四份 CSV
（**UTF-8 with BOM、CRLF**，与省级文件的 GBK 不同，便于 Excel 直接打开）：

| 文件 | 字段 | 实际数据来源 |
| --- | --- | --- |
| `data/exports/posthk-YYYYMMDD.csv` | 地区,局名,代号,地址 | 香港邮政 `POST /api1/v1/post-office/all-post-office`（region → district → office 嵌套 JSON） |
| `data/exports/postmo-YYYYMMDD.csv` | 名称,地址 | 澳门邮电局 `GET /apis/web/post-office/list?culture=zh-CN&mode=None`（需 `X-Web-Code: FIL`） |
| `data/exports/posttw-YYYYMMDD.csv` | 邮递区号,局名,电脑局名,地址 | 台湾 `index_all.html` 的完整表格（当前 1277 笔，单页返回） |
| `data/exports/agencytw-YYYYMMDD.csv` | 邮递区号,局名,地址,管辖邮局 | 台湾 `index.jsp?ID=1906`，每页 10 笔，按 `topage` POST 翻页（当前 371 笔 / 38 页） |

2026-11-02 实际运行结果：香港 119 条、澳门 17 条、台湾普通邮局 1277 条、台湾代办所 371 条。
官方页面数量会变化，程序每次按运行时页面重新读取；参考值只用于差异告警，不决定输出条数。

应用内入口：**网点参考 → 港澳台网点 → 网点查询 / 数据抓取**。
「港澳台网点」默认折叠，点击后展开两个子项；父项与同级的「网点检索 / 数据抓取」
使用同一套 `nav-item` 外观。

- **网点查询**：按地区（香港 / 澳门 / 台湾）、类型（邮局 / 代办所）和关键字过滤；
  表格展示地区、类型、局名、代号或电脑局名、邮递区号、地址、管辖邮局。
  已录入日戳的网点按「省 + 局名」宽松匹配标绿（港澳没有真实邮编，台湾录入记录
  也可能缺区县/邮编），单击局名可打开与大陆网点检索一致的详情弹窗。
  查询数据优先读 `base/{prefix}+base.csv`；base 里还没有对应文件时，退回
  `output` 中最新日期的结果。
- **数据抓取**：勾选数据源、设置请求间隔 / 超时 / 重试后启动；服务端在
  `server.js` 内直接调用 `Postal.runAll()`，日志逐行回传页面。离开抓取页后状态轮询
  仍在后台继续（不中断服务端作业），抓取完成后自动 `PostalStore.reload()`，刷新查询页
  与首页排名表的总数。
- **更新 base**：每次抓取结束（含部分站点成功）后，页面会询问是否把本次成功写出的
  文件复制到 `base/posthk+base.csv`、`base/postmo+base.csv`、`base/posttw+base.csv`、
  `base/agencytw+base.csv`。选择「取消」只保留 output，不修改 base；失败站点不会覆盖
  旧 base。`base/` 中新增的港澳台文件不会进入大陆 `PODatabase` 的导入/对比流程。
  注意：查询优先读 base，所以取消更新后，已有 base 的站点仍显示旧数据；只有 base
  尚不存在的站点才会退回本次 output。
- 四份 CSV 由前端 `js/postal-store.js` 读取为独立的内存库，**不导入**
  `PODatabase`，避免 `base/` 整体 replace 时被清掉；`data.js` 只合并它们的省级计数。
  台湾省总数 = 邮局 1277 + 代办所 371 = **1648**。

```bash
npm run crawl:postal
# 或
node scripts/crawl-postal.js
node scripts/crawl-postal.js --only=hk,mo
node scripts/crawl-postal.js --dry-run
node scripts/crawl-postal.js --delay=0.5 --timeout=30 --attempts=3
node scripts/crawl-postal.js --date=20261102
```

| 参数 | 说明 |
| --- | --- |
| `--only=hk,mo,tw,agencytw` | 只跑指定站点 |
| `--output-dir=<dir>` | 输出目录，默认项目 `data/exports/` |
| `--delay=<秒>` | 请求间隔，默认 0.4 |
| `--timeout=<秒>` | 单次请求超时，默认 30 |
| `--attempts=<n>` | 最大尝试次数，默认 3 |
| `--dry-run` | 只采集校验，不写文件 |
| `--date=YYYYMMDD` | 指定批次日期，默认当天 |

CLI 只负责写 `data/exports/`，不会弹出 base 更新确认；需要更新 base 时请在应用内抓取，
或在确认结果后手工复制为 `base/{prefix}+base.csv`。应用内抓取每次结束都会询问。

实现约定：

- 四个采集器在 `postal/collectors/` 下独立维护，公共的 HTTP、HTML 表格、CSV、
  校验与日志在 `postal/` 下；入口是 `postal/index.js`，复制到 base 的逻辑在
  `postal/base-updater.js`。
- 项目没有安装 `axios` / `cheerio` / `playwright` / `csv-stringify`，本模块**不新增依赖**：
  HTTP 走 Node 内置 `http/https`，表格用范围很窄的正则解析，CSV 按 RFC 4180 自行转义。
- 香港站点当前走公开 JSON 接口，不需要浏览器；若接口返回 403 会停止重试并保留旧文件，
  不会把 403 当空数据。
- 澳门页面本身是繁体（`zh-TW`），但接口支持 `culture=zh-CN`，输出取简体版本；
  `alternateName`（如「郵政總」）是简称，不作为名称，电话 / 办公时间 / 地图链接不当地址。
- 台湾普通邮局按项目约定只保留**一个**电脑局相关列，列名 `电脑局名`，取源表的
  `電腦局名`（如 `臺北901支`）；源表的 `000100-6` 这类电脑局号不另设列。
- 代办所当前页面标注 371 笔，与文档里的 377 笔参考值不同：程序按运行时页面为准，
  差异写日志，不直接判定失败；只有明显不完整（低于页面标注的 95%，或低于参考值 90%）
  或某页重试后仍失败时才拒绝覆盖。
- 单站失败不影响其它三站；失败时**不写文件**，保留上一次的有效结果。CSV 先写临时文件再
  `rename` 原子替换。Windows 上如果目标 CSV 正被 Excel 占用，替换会失败并保留旧文件，
  关闭 Excel 后重跑即可。
- 这四份文件与省级 POST/SPB 文件的字段结构不同，`crawler-engine.js` 的 `getFilePrefix`
  已按前缀排除 `posthk-*` / `postmo-*` / `posttw-*` / `agencytw-*` 及
  `base/*+base.csv`，避免被当成大陆前缀参与对比或写入 `base/`。
  它们也不会自动导入 `PODatabase`；应用内由 `PostalStore` 独立读取。
- `js/data.js` 的港澳台静态估算已改为实际值（香港 119、澳门 17、台湾 1648）；
  运行时优先使用 `PostalStore.getProvinceCounts()` 的实时计数，台湾 = 邮局 + 代办所。

---

## 启动与构建

Windows 用户打开 `postmark.exe` 即可，需要 WebView2 Runtime。便携版请把同级的 `resources/` 一起保留。过渡期打包仍复制 Node，当前桌面入口不再启动它。每个 Windows 会话只运行一个窗口，重复启动会退出新进程。关闭主窗口后停止监听。

桌面端独占绑定 `127.0.0.1:19876`，保持 WebView 来源稳定。若绑定失败，窗口显示原因及日志路径，不切换端口、不接入已有服务，也不会终止占用进程。可在 PowerShell 运行 `Get-NetTCPConnection -State Listen -LocalPort 19876` 查看 OwningProcess，确认占用者后正常退出相应程序，再重启应用。启动和停服日志写入 `data/app/logs/server.log`，单文件上限 2 MiB，另保留 4 份历史日志。

### R6 和 R7 验收

在项目根目录重新执行 `node scripts/stage-tauri-resources.js`，使前端与 Rust 服务同步。使用 `POSTMARK_DATA_DIR` 指向独立测试副本。旧版程序请使用其配套资源，避免两个程序同时操作同一数据目录。

1. 用同一批 CSV 对照旧版的同源和横向比对，包括重名、撤销、改名与重新出现的网点。预览写入 `cache/tmp/_refstage/`，确认更新后检查 `exports/reference/` 和 `base_old.csv`。每个文件单独替换，写入中断时请核对整组文件。
2. 选择一个省测试两个数据源、取消和重试，再验收港澳台四站、网点查询、两类机戳链接及地图瓦片。检查 `app/logs/`、`app/sessions/` 和 `exports/`。
3. 核对启动自动快照和手动快照，预览旧版 ZIP 后分别取消和恢复，检查表数据、回收站、历史、成就及重名图片的跳过和覆盖。恢复默认限制上传和图片解压总量各 2 GiB，单图上限 512 MiB。
4. 核对图片列表、孤儿清理和未归档图片。导入旧版 XLS、XLSX、JSON，导出 Excel 模板、中文 CSV 和 JSON，检查前导零、引号和多行地址。文件转换请求及 XLSX 解压各限 256 MiB，首张工作表限 200 万格。

### R5 首页与文件服务验收

构建前应已暂存 `resources/app/index.html`、前端脚本、样式、第三方库、地图和参考库。桌面入口打开 `/`，服务状态页保留在 `/status.html`。正式首页会执行原前端的启动逻辑，包括首次导入、清理过期妥收邮件和机戳初始化。

1. 检查主题与侧栏首屏、全国地图和省市下钻、参考库及港澳台数据。参考库优先读取 `data/exports/reference`，没有工作副本时读取随包 `base`。
2. 在测试库新增和编辑日戳、机戳、邮件、退信和愿望，重启后检查记录、回收站、历史、成就与设置。确认关于页的数据库和文件目录指向测试目录。
3. 上传中文文件名图片，检查未归档目录、重名另存与覆盖、重新加载图片。两次导出同名文件时，应保留原文件并生成带序号的副本。
4. 确认 `/data/postmark.db` 不可直接读取，缺失图片返回 404。缓存清理仅在迁移完成且用户确认后安排，下次启动时执行，会清掉 WebView 回退数据。

### R4 数据库验收

Rust 服务独占端口后打开当前数据根下的 `postmark.db`。新库按 [v1.sql](src-tauri/src/db/v1.sql) 建表，已有 v1 库直接读取，高于 v1 的库拒绝打开。打开失败时数据库接口返回 503，状态页显示原因。数据库结构版本与首次导入标记相互独立。

接口沿用 [R1 第 07–11 项](docs/p0-d-r1.md)。正式首页的 `js/dbclient.js` 在未完成迁移时提交 `/api/db/migrate`，按 localStorage 内容全量替换未标记完成的库。已有完成标记的库直接加载。状态页只读取迁移状态。

可在项目 Rust 构建环境下进入 `src-tauri`，执行 `cargo test --locked --bin postmark db::tests::`。这组用例使用内存库。真实文件兼容性另用旧版备份副本对照业务表顺序、五类回收站、历史、成就、设置与迁移报告，并检查错误来源请求返回 403。

### 开发与打包

使用 Node.js 22.13+、PowerShell 7 和 Windows Rust 1.90+ MSVC 工具链。构建脚本从项目内 `.rust/cargo/bin/cargo.exe` 调用 Cargo，打安装包还需在同一工具链安装 tauri-cli。服务端迁移依赖及构建基线见 [P0-D R2 选型](docs/p0-d-r2.md)。

```powershell
npm ci
npm run build:tauri             # 便携版，输出到 .rust/target/release/
npm run build:tauri -- -Bundle  # NSIS 安装包
npm run start:server            # 仅开发排错，Ctrl+C 停止
```

开发服务启动前会运行完整性检查，也可以手动执行：

```bash
npm run doctor
```

它会检查 `index.html` / `js/` / `css/` / `geo/` / `base/` / 启动链文件、`iconv-lite` 与
`safer-buffer`、前端库的 `dist` 文件，以及 `git status` 里被删除的已跟踪文件。

清理临时文件（默认只预览，确认后加 `--apply`）：

```bash
npm run clean:temp
npm run clean:temp -- --apply
```

只清理 `.smoke-*.html`、根目录 `debug.log` / `_tmp_*.js`、`output/tmp/`、`output/**/*.part`、
`data/browser-chrome` 下的浏览器缓存、`_recovery/tmp-*`；`scripts/_tmp_*` 需额外加
`--include-tmp-scripts`。`js/css/geo/base/node_modules/.git`
等一律保护，遇到符号链接/目录联接会直接拒绝删除。运行前请先关闭应用。

## 目录结构

```
postmark/
├── src-tauri/            # Tauri 外壳、启动错误页、Windows 安装包配置
├── server.js             # 过渡期 Node HTTP 服务
├── icon.png              # 应用图标（窗口 / 关于页 / 浏览器标签）
├── src-tauri/icons/      # Windows 应用图标
├── package.json          # 版本、依赖与打包配置
├── index.html            # 单页应用入口
├── css/style.css         # 主题变量（浅色 / 深色）与全部界面样式
├── js/                   # 渲染进程模块
│   ├── about.js          #   关于页：版本 / 运行环境 / 数据目录 / 外观
│   ├── app.js            #   主应用，协调各视图与页面切换
│   ├── calendar.js       #   全局统一日历弹窗（月历 / 年历切换，四处日期选择共用）
│   ├── coord-datum.js    #   坐标系基准与偏移换算
│   ├── coord-dialog.js   #   地图定位维护（原始号码按号查坐标 / 高德搜索词 / 手填经纬度，坐标不在其它界面显示）
│   ├── crawler.js        #   数据抓取页面（HTTP 客户端 + 报告弹窗渲染）
│   ├── countries.js      #   国家（地区）参考库：中文名 / 英文名 / 二字代码 + 检索
│   ├── data.js           #   行政区划参考数据（省→市→区县）
│   ├── export-utils.js   #   CSV / Excel / JSON 导出工具（统一转义、列宽、文件名时间戳）
│   ├── form.js           #   录入表单（图片区、逐把戳号材质、保存并继续 / 草稿 / 最近网点）
│   ├── gallery.js        #   邮戳图片画廊（筛选、分组、详情）
│   ├── geo-points.js     #   记录 → 地图点位（真实 11185 坐标 + 城市中心估算，供网点分布页使用）；市 / 区县边界查找
│   ├── global-search.js  #   全局搜索（Ctrl+K）：统一检索 + 自然语言筛选 + 容错匹配
│   ├── idb.js            #   IndexedDB 键值封装（参考库与地图缓存）
│   ├── maintenance.js    #   数据安全：备份恢复 / 图片管理 / 回收站
│   ├── record-detail.js  #   记录详情弹窗（照片 / 机戳字段 / 编辑记录）
│   ├── image.js          #   图片处理核心：校验 / EXIF / 编辑会话 / 渲染 / 导出
│   ├── image-upload.js   #   图片直传：校验 / 自动摆正 / 编码 / 落盘（不进入编辑器）
│   ├── image-editor.js   #   图片编辑器界面（预览 + 裁剪框 + 旋转/增强面板；上传流程已不再调用）
│   ├── img-naming.js     #   文件名规范化（与服务端共用同一份规则）
│   ├── mail-list.js      #   邮件列表与录入表单（待发 / 在途 / 妥收）
│   ├── mailstore.js      #   邮件独立数据表（SQLite CRUD）
│   ├── map.js            #   ECharts 地图与全国 → 省 → 市三级下钻
│   ├── markdown.js       #   备注 Markdown 渲染与预览
│   ├── meterstore.js     #   邮资机戳独立数据表（SQLite CRUD + 从日戳记录移植）
│   ├── meter-list.js     #   邮资机戳列表与录入界面（含图片上传）
│   ├── office-map.js     #   网点分布页（独立地图、省 / 市 / 区县筛选与聚焦、下钻、含未收集网点开关、选中点位的日戳图片、未定位记录补录入口）
│   ├── office-refs.js    #   网点分布页的未收集网点：参考库清单、11185 按名称补坐标、本机坐标缓存
│   ├── office-ref-dialog.js # 未收集网点坐标匹配弹窗（11185 同名候选 / 高德候选 / 手填经纬度）
│   ├── orgcode.js        #   机构号查询的前端封装（调 /api/orgcode/*）
│   ├── osm-layer.js      #   可选 OpenStreetMap 瓦片底图（铺在 ECharts 画布下，需联网）
│   ├── photo-kind.js     #   六类戳定义与配色
│   ├── postodb.js        #   网点参考库（导入 CSV、市名校正、自动填充）
│   ├── postal-store.js   #   港澳台四份 CSV 的独立内存库（查询 / 计数 / 标绿）
│   ├── postal-page.js    #   港澳台「网点查询」与「数据抓取」页面
│   ├── returnstore.js    #   国际退信独立数据表（SQLite CRUD + 邮路结构）
│   ├── return-list.js    #   国际退信列表、录入表单与寄达地详情弹窗
│   ├── wishstore.js      #   愿望清单独立数据表（SQLite CRUD）
│   ├── wish-list.js      #   愿望清单列表、录入表单与详情弹窗
│   ├── stats.js          #   统计面板
│   ├── statistics.js     #   统计页（维度分页看板 + 分省图表/明细）
│   ├── store.js          #   收藏记录的 SQLite CRUD（内存缓存 + 损坏数据保留）
│   ├── theme.js          #   浅色 / 深色 / 跟随系统，图表取色
│   └── tools.js          #   工具箱（首页入口 + 每页一个工具）
├── crawler-engine.js     # 爬虫引擎（主进程）：爬取 / 对比 / 横向对比
├── crawler-match.js      # 横向对比匹配引擎（纯函数）
├── crawler-intelligent.js# 智能判别对比（文本对比之后的语义级分析）
├── crawler-cities.js     # 区县名 → 市名 省级反查表（自动生成，勿手改）
├── csv-compare.js        # CSV 文本对比（纯 JS，替代旧的 txt_compare.exe）
├── postal/               # 港澳台四类网点采集器（应用内作业 + CLI，见「港澳台网点采集」）
│   ├── index.js          #   入口：runAll / 站点与字段配置
│   ├── http-client.js    #   内置 http/https 请求 + 重试 / 重定向 / 解码
│   ├── html-parser.js    #   表格行 / 单元格 / HTML 实体
│   ├── csv-exporter.js   #   UTF-8 BOM CSV 与原子写入
│   ├── base-updater.js   #   用户确认后把 output 结果复制到 base/*+base.csv
│   ├── validators.js     #   必填 / 邮递区号 / 去重 / 数量核验
│   ├── logger.js         #   控制台 + data/app/logs/postal-crawl-*.log
│   └── collectors/       #   hk.js / mo.js / tw.js / agencytw.js
├── img-export.js         # 图片落盘：目录解析 / 命名兜底 / 原子写入 / 删除 / 旧目录迁移
├── backup.js             # 整包备份与恢复：六表 + 图片打包、自动快照、暂存恢复
├── zip-lite.js           # 无第三方依赖的 ZIP 读写（STORE / DEFLATE）
├── uprins.js             # 机戳查询（UPRINS / m.hzrxsm.com 链接解析 + 机戳字段 / 打印参数拆分 + 图片 data URL 提取，服务端）
├── orgcode.js            # 机构号查询服务端模块（11185 网点接口；前端同名文件在 js/orgcode.js）
├── base/                 # 基准数据：31 省 × (POST + SPB) = 62 个 CSV；另有港澳台 +base 文件
├── data-layout.conf      # Node 和 Tauri 共用的目录布局
├── data-paths.js         # 数据根、旧目录迁移和缓存清理
├── data/                 # 本机数据，不随包分发
│   ├── backups/          #   备份包（postmark-backup-*.zip）与自动快照（autosnapshot-*.json）
│   ├── images/           #   原图和未关联图片
│   ├── exports/          #   导出、报告、用户确认的参考库更新
│   ├── app/              #   日志、会话和运行状态
│   └── cache/            #   可重建缓存
├── geo/                  # 本地 GeoJSON，按行政区划代码命名（全国 + 省级 + 市级）
├── scripts/              # 测试、回归与代码生成脚本（见下）
├── crawler.py            # Python 原版爬虫（历史脚本，详见「Python 工具」）
├── uprins.py             # UPRINS 扫码链接解析 Python 原版（历史脚本，含机戳字段 / 打印参数拆分）
└── webui.py              # Flask + SQLite 的检索界面（历史脚本）
```

市级边界可用 `npm run geo:cities` 从 DataV 重新生成（329 个市、约 21.6 MiB）：脚本只处理省级 GeoJSON 里 `level=city` 且 `childrenNum>0` 的市，默认跳过已存在且合法的文件，`--force` 强制重下。

---

## 数据说明

### 运行数据与迁移

Tauri 便携版默认使用程序旁的 `data/`。NSIS 安装版、调试版及程序目录不可写时使用 `%LOCALAPPDATA%\com.postmark.system\data`。源码直接运行 Node 时默认用项目下的 `data/`。设置环境变量 **`POSTMARK_DATA_DIR`** 可指定独立的数据根，例如 `D:\PostmarkData`，重启后生效。显式指定的目录不可写时启动会报错。切换数据根不会自动搬移已有的 SQLite 库，换盘时请完全退出程序后复制整个数据目录。

| 类别 | 相对数据根的路径 | 内容与处理方式 |
| --- | --- | --- |
| 用户数据 | `postmark.db`、`images/` | 业务表、关联、编辑历史、回收站、成就及原图。数据库还含本机设置和密钥，勿直接分享 |
| 用户数据 | `backups/`、`exports/` | 备份包、快照、导出、CSV 和报告。导出时可另存到其他位置，同名文件自动追加序号 |
| 应用数据 | `app/logs/`、`app/sessions/`、`app/state/` | 采集日志每类最多 10 份，每份上限 5 MiB。持久 cookie 按来源和省份保存，会话 cookie 仅驻内存。运行状态可重建 |
| 缓存 | `cache/maps/`、`cache/coords/` | 全国及省级 GeoJSON、11185 坐标与详情缓存 |
| 缓存 | `cache/webview/`、`cache/tmp/` | WebView2 profile（含 IndexedDB 参考库分片和签名）、上传与恢复暂存、对比快照 |

**共享备份包**只导出业务表、回收站、编辑历史、成就与图片，另带版本及参考库签名。设置、密钥、日志、会话和缓存都不进入包。导出文件和既有备份请单独保管。随程序分发的 `resources/app/base/` 与 `resources/app/geo/` 保持只读。第一次确认更新参考库时在 `exports/reference/` 生成可写副本，后续优先使用这份副本，升级不会覆盖它。

从旧 Tauri 自动切换到便携目录且目标库尚不存在时，使用 SQLite 一致快照复制旧库并检查完整性。首次启动将旧 `images/`、`output/images/`、`output/backup/` 和报告等复制到对应目录，逐文件校验 SHA-256，跳过旧临时文件。旧环境变量 `POSTMARK_IMAGES_DIR` 和 `POSTMARK_OUTPUT_DIR` 仅用作迁移来源。原文件保留，遇到同名不同内容会停止，处理冲突后重启可重试。成功后数据根的 `.layout-v1` 防止重复导入。旧浏览器 profile 不再自动复制或清理。需要迁移旧 Local Storage 时先关闭应用，用 `npm run migrate:webview2 -- --source=data/browser-chrome` 预览。默认目标为安装版，便携版请加 `--target=<便携目录>/data/cache/webview`。核对路径和记录数后在原命令末尾加 `--apply`。该工具只处理 Local Storage，不合并 SQLite。

在「数据安全 → 备份与恢复 → 清空缓存」确认后，下次完全重启时清理 `cache/` 并重建目录。此前请核对迁移报告并备份，缓存中的旧 localStorage 回退副本也会被清除。地图和坐标按需重新获取，参考库从当前 CSV 重建。

### 参考库与抓取产出

- `base/` 是**基准数据集**，手工维护的参考库，命名固定为 `post{缩写}+base.csv` / `spb{缩写}+base.csv`。
  同目录下的 `base_old.csv` 是**归档**：一个不分省的文件，只保存当前库里已经没有、但历史上
  存在过的记录（名称变化前的旧名称、撤销的记录、output 里已消失的旧记录），
  名称不带 `（撤销）` / `（暂停）` 这类状态括注（状态记在「归档原因」列），
  列见下方「CSV 格式」。它由「对比并更新 base」自动维护，不需要手工编辑。
- `data/exports/` 是**动态产出**，抓取结果为 `post{缩写}-{日期}.csv` / `spb{缩写}-{日期}.csv`，
  另含 `compare_report_*.txt`、`cross_compare_*.txt`、`intelligent_report_*.txt` 三类报告。
  港澳台四类网点同样输出带日期的 `posthk-YYYYMMDD.csv` / `postmo-YYYYMMDD.csv` /
  `posttw-YYYYMMDD.csv` / `agencytw-YYYYMMDD.csv`（UTF-8 with BOM），以及
  `postal-crawl-*.log` 运行日志；用户确认更新后，对应结果复制为
  `base/posthk+base.csv` 等四个文件。
  对比时还会生成 `data/cache/tmp/_refstage/` —— 应用后的 base 快照（当前库 + `base_old.csv`），
  供渲染进程刷新应用内参考库；它是可重建的中间产物，下一次对比会整目录重写。
  该目录已被 `.gitignore` 忽略。
- `data/backups/` 是**备份目录**：手动整包备份为 `postmark-backup-YYYYMMDD-HHMMSS.zip`
  （六表 + 图片 + base 签名 + 版本号），启动自动快照为 `autosnapshot-*.json`（含业务表、回收站和历史，不含图片）。
  自动快照保留份数由 `POSTMARK_BACKUP_KEEP` 控制（默认 20），手动备份包不会被自动清理。

### CSV 格式

省级抓取与 base 的 CSV 均为 **GBK 编码**（与数据源、Windows 环境下的 Excel 保持一致）；
港澳台四份独立 CSV 为 **UTF-8 with BOM**、CRLF 换行（见「港澳台网点采集」）。

| 来源 | 列 |
| --- | --- |
| POST（邮政官网） | `省, 市, 区/市/县, 网点名称, 邮编, 地址` |
| SPB（邮管局备案） | `所属省, 所属市, 所属县, 场所名称, 开办业务, 详情链接` |
| `base/base_old.csv` | `来源, 省, 市, 区/市/县, 网点名称, 邮编, 地址, 开办业务, 详情链接, 归档原因, 归档时间` |
| `data/exports/posthk-YYYYMMDD.csv` | `地区, 局名, 代号, 地址` |
| `data/exports/postmo-YYYYMMDD.csv` | `名称, 地址` |
| `data/exports/posttw-YYYYMMDD.csv` | `邮递区号, 局名, 电脑局名, 地址` |
| `data/exports/agencytw-YYYYMMDD.csv` | `邮递区号, 局名, 地址, 管辖邮局` |
| `base/posthk+base.csv` 等 | 与对应 output 相同；由用户在抓取完成后确认复制 |

`base_old.csv` 把两个来源并成一张表：`来源` 列取 `post` / `spb`，不适用的列留空
（POST 行没有开办业务/详情链接，SPB 行没有邮编/地址）；`归档原因` 取
`名称变化` / `撤销` / `疑似撤下`。读写两端都按**列名**定位，列顺序变化也不会读错。

省份缩写与行政区划代码的对应表定义在 `crawler-engine.js` 的 `PROVINCES`（31 项，不含港澳台）。

---

## 内置 HTTP 接口

由 `server.js` 提供，除标注外均为 `GET`：

| 接口 | 说明 |
| --- | --- |
| `/api/crawl/provinces` | 省份表（供界面多选） |
| `POST /api/crawl/start` | 启动作业，body 为 `{ kind: 'crawl' \| 'compare' \| 'apply-base' \| 'cross', ... }` |
| `/api/crawl/status?job=<id>&cursor=<n>` | 轮询作业状态与增量日志 |
| `POST /api/crawl/cancel` | 取消作业，body 为 `{ job: '<id>' }` |
| `/api/base-files` | 列出 `base/` 下的 CSV |
| `POST /api/export` | 保存导出文件，文件名由 name 参数提供 |
| `GET /api/cache/file`、`POST /api/cache/file` | 读取和更新地图或坐标缓存 |
| `POST /api/cache/clear` | 安排下次启动清空缓存 |
| `/api/output-files` | 列出 `data/exports/` 下的 CSV |
| `/api/images/config` | 图片目录（含旧目录）、大小上限等配置（界面用来显示"保存位置"） |
| `/api/images/exists?name=&subdir=` | 目标文件是否已存在（重名检测，含旧目录回退） |
| `/api/images/list?subdir=&limit=` | 列出已保存的图片（当前目录 + 旧目录） |
| `/api/images/all` | 递归列出全部图片（图片管理 / 孤儿治理用） |
| `POST /api/images/save` | 保存图片，body 为 `{ dataUrl, fileName, subdir, conflict }` |
| `POST /api/images/delete` | 删除图片，body 为 `{ fileName, subdir }` 或 `{ relPath, legacy }` |
| `POST /api/images/migrate-legacy` | 把 `output/images` 里的旧图片迁移到当前图片目录 |
| `/api/backup/files` | 列出备份包（`.zip`）与自动快照（`.json`） |
| `POST /api/backup/snapshot` | 写一份六表快照，body 为 `{ tables, reason }` |
| `POST /api/backup/create` | 打整包备份，body 为 `{ tables, base }`，返回文件名 / 大小 / 图片统计 |
| `POST /api/backup/inspect` | 上传备份包（`application/zip` 原始体），解到暂存目录并返回清单 |
| `POST /api/backup/apply` | 确认恢复，body 为 `{ token, images: 'skip' \| 'overwrite' }` |
| `POST /api/backup/discard` | 放弃恢复，body 为 `{ token }` |
| `POST /api/backup/delete` | 删除备份文件，body 为 `{ name }`；批量删除传 `{ names: [...] }`，返回 `{ deleted, total, files }`（单个失败不影响其余） |
| `POST /api/tools/uprins` | 机戳查询：解析 UPRINS 或 `m.hzrxsm.com` 扫码链接，body 为 `{ url }`，返回 `{ ok, text, fields, image }`；UPRINS 的 `fields` 最多 8 项（邮资机编号 / 邮资机表头 / 当前总过戳数 / 验证码 / 宣传戳编号 + 可选的打印日期 / 打印金额 / 当前图案过戳数，`宣传戳编号` 可能为空字符串），未识别时为 `null`；`m.hzrxsm.com` 宣传图模式（`/?code=`）在 5 项基础字段（邮资机编号 / 邮资机型号 / 邮资机表头 / 验证码 / 宣传戳编号）外补充流水号 / 宣传图名称 / 面额，普通模式（`/c/?code=`）为 邮资机编号 / 邮资机表头 / 验证码 / 宣传戳编号 / 流水号 / 宣传图名称（固定「无」）/ 面额，后两者为空字符串，`text` 为查询接口原始 JSON；`image` 为 `data:image/...;base64,...` 或 `null`（普通模式恒为 `null`），每次请求重新生成，不缓存 |
| `/images/*` | 读取已保存的图片（当前目录没有时回退旧目录） |
| `/base/*`、`/output/*` | 读取对应目录中的文件 |
| 其余路径 | 项目目录内的静态文件 |

同类型作业不并发（避免两个抓取同时抢占用源站请求频率），重复启动返回 `409`。
`kind: 'crawl'` 的请求体还支持 `spbConcurrency`（1~4，默认 2），只影响邮管局省份任务的
并发数；`doPost` / `doSpb` 与 `delay` / `interDelay` 的含义不变。
请求体上限默认 1 MB（`/api/images/save` 放宽到能装下 50 MB 图片的 base64，
`/api/backup/inspect` 以流式落盘接收备份包，上限 2 GB，可用 `POSTMARK_BACKUP_MAX_BYTES` 调整），
图片只允许写入图片目录内，路径穿越与"扩展名与实际内容不符"都会被拒。

`m.hzrxsm.com` 链接不传页面 localStorage 里的 `FmAuth`，直接把接口 JSON 原样放进 `text`：
宣传图模式（`/?code=`）请求 `GetBackImage`，普通模式（`/c/?code=`）请求 `GetAntiFake`。
`fields` 和 `image` 是在此基础上附加的解析结果。`image` 是接口原图，页面用 canvas
叠加的打印金额 / 图案号 / 日期不在服务端重绘。页面会把 JSON 拆成「概要」表
（顶层标量，字段/值）和数据表（字段 | 数据1 | 数据2，`data` 数组按字段对齐），
「复制原始内容」仍是完整 JSON。

新型 `Re` 码不按固定字符数切分：用 `I + 21 位宣传图 + 5 位面额（分）+ 14 位日期时间`
定位；`I` 前 3 位是验证码，再往前 7 位是流水号。新老码都保留原有字段，并补充
流水号 / 宣传图名称 / 面额。宣传图名称优先取 JSON 中 `File_Number` 与二维码
`I + 21 位数字` 完全一致的条目，再取 `Alias` / `Name` / `OldFileName` / `FileCode`。

普通模式（`/c/?code=`）的 code 结构为：8 位文件组编号 + 10 位验证码 + 12 位数字字段
+ 21 位 `Re` 底图文件编号（含 `Re` 共 23 位），同样以结尾的 `Re + 21 位数字` 为锚点
往前推，不按总长度切。按该编号取 `FT0001` 记录填表头；无宣传图，宣传图名称固定「无」，
流水号和面额返回空值，12 位数字字段等未知项不解析。

---

## 前端数据存储

业务数据和设置使用 SQLite。下表列出首次迁移的旧 localStorage 键和当前参考库、地图缓存位置。

| 位置 | Key | 内容 |
| --- | --- | --- |
| localStorage | `postmark_records` | 全部收集记录（含旧版 `isClosed` → `status` 的兼容迁移） |
| localStorage | `postmark_trash_records` | 回收站：软删除的收集记录（`deletedAt`，保留 30 天） |
| localStorage | `postmark_record_history` | 记录编辑历史：每条记录最近 5 个版本（按记录 id 分组，总版本上限 400；随业务表备份） |
| localStorage | `postmark_entry_draft` | 录入表单草稿（关闭表单 / 刷新页面后恢复；保存成功即清除） |
| localStorage | `postmark_records_sort` | 「全部记录」的排序要素与方向（界面偏好） |
| localStorage | `postmark_global_search_recent` | 全局搜索的最近 8 条关键词（只存本机，不参与备份） |
| localStorage | `postmark_records_corrupt` | 记录 JSON 解析失败时的原始串（只写一次，供导出 / 人工修复） |
| localStorage | `postmark_records_corrupt_at` | 上述损坏数据的发现时间 |
| localStorage | `postmark_theme` | 外观模式：`auto` / `light` / `dark`（默认跟随系统） |
| localStorage | `postmark_stats_goals` | 统计页的年度 / 月度收集目标（只存本机，不参与备份） |
| localStorage | `postmark_crawler_settings` | 「数据抓取」页的抓取设置（数据来源、省份、抓取节奏）与横向对比设置（数据目录、省份范围） |
| localStorage | `postmark_autosnapshot_meta` | 启动自动快照的内容指纹与时间（6 小时内数据没变就不重复写） |
| localStorage | `postmark_meter_records` | 邮资机戳（独立数据表，含 `photos` 图片路径，与日戳记录互不影响） |
| localStorage | `postmark_mail_items` | 邮件（待发 / 在途 / 妥收共用一张表；`wishId` 指向来源愿望） |
| localStorage | `postmark_mail_archive` | 已自动清理的妥收邮件累计条数（妥收且寄出超过 60 天的邮件在启动 / 打开邮件列表时直接删除，不进回收站，只留计数） |
| localStorage | `postmark_achievements` | 成就状态（解锁时间、已读、备份标记；随六表备份 / 快照） |
| localStorage | `postmark_meter_seeded` | 「从日戳记录移植」是否已自动执行过一次 |
| localStorage | `postmark_meter_sort` | 邮资机戳列表的排序要素与方向（界面偏好） |
| localStorage | `postmark_return_items` | 国际退信（独立数据表，与「待发 / 在途 / 妥收」互不影响） |
| localStorage | `postmark_return_sort` | 国际退信列表的排序要素与方向（界面偏好） |
| localStorage | `postmark_wish_items` | 愿望清单（独立数据表：要去信求戳的邮局、状态与日期；`mailId` / `recordId` 关联寄出的邮件与回件日戳） |
| localStorage | `postmark_wish_sort` | 愿望清单列表的排序要素与方向（界面偏好） |
| localStorage | `poref_base_signature` | `base/` 目录签名（文件名:大小:修改时间），用于跳过无变化的重复导入 |
| IndexedDB `postmark` / `kv` | `poref_meta` | PO 参考库元数据（当前总数、省份、来源、最后导入时间、归档条数、是否来自对比快照） |
| IndexedDB `postmark` / `kv` | `poref_data_{adcode}` | 按省行政区划代码分表的 PO 记录 |
| IndexedDB `postmark` / `kv` | `poref_base_old` | 历史归档记录（`base/base_old.csv` 的内容，带 `historical` / `archiveReason` / `archiveDate`） |
| `cache/maps/` | `geojson_cache_{adcode}` | 已加载的省级 / 全国 GeoJSON 缓存（市级文件只读本地，不写缓存） |

收集记录里的日戳从旧版 `stampNumbers: string[] + material: string` 自动迁移为
`stamps: [{ number, material }]`（一把日戳一条，`number` 为空串表示「无戳号」）；
旧字段仍会按新结构派生写回，方便旧导出 / 外部脚本继续读取。

**读取缓存与损坏恢复**：启动时从 SQLite 加载内存副本，变更排队写回。以下损坏恢复说明适用于旧版存储。
如果解析失败（手工改坏、写入中断等），不会静默返回空数组：原始串另存到
`postmark_records_corrupt`，页面顶部出现提示条，可导出原始数据或去「数据安全」恢复备份；
在用户明确选择「忽略并继续」之前，`_save` 会拒绝覆盖原数据。

**为什么参考库不在 localStorage**：Chromium 对 localStorage 是每 origin 5 MiB 的硬配额，
而全量 `base/`（62 个 CSV、约 10.9 万条记录）序列化后约 2200 万字符，是配额的 4 倍以上。
旧实现写到第 3~4 个省就抛 `QuotaExceededError`，启动时必然弹
「网点数据导入失败：存储空间不足，请清理部分数据后重试」——而且因为覆盖导入会先清空，
每次失败还会把已有数据删掉一部分。现在参考库落在 IndexedDB（配额按磁盘可用空间计算），
收集记录写入 SQLite，原 localStorage 副本仅供迁移和回退。

封装见 `js/idb.js`（`IdbKV`）。`PODatabase` 在启动时由 `ready()` 把 IndexedDB 全量
水合进内存，此后所有查询 API 保持**同步**；写入则先在一个事务里落盘、成功后再提交内存镜像。
从旧版升级时 `ready()` 会把 localStorage 里的旧副本搬进 IndexedDB 并清掉，
`PODatabase.legacyUpgrade()` 会要求本次强制重新导入 `base/`（旧签名可能只覆盖搬过来的那几个省）。

历史归档（`poref_base_old`）与当前库**分开存放**：它参与「网点检索」（`search()` 的
`includeHistory`，默认开），但**不计入** `count()`，也不进 `_buildAllRecords()` ——
录入候选、随机网点、统计都不会再推荐已撤销或更名前的旧名称。

参考库有两个来源：启动时从 `base/` 覆盖导入，以及对比完成时按快照刷新
（`PODatabase.refreshFromCompare()`，等价于「应用后的 base」）。后者会把
`poref_meta.fromCompare` 置位；`app.js` 的 `base/` 签名跳过逻辑看到它会强制下次启动
重新从 `base/` 导入——对比快照只是提交前的临时状态，`base/` 才是准的。

参考库同时是省份排名表「总计」的数据源：`PostmarkData.getRanking()` 用
`poref_meta` 里该省的 `postCount`（中国邮政官网的网点条数）覆盖
`PROVINCE_DATA[].total` 的手写估算值，SPB（邮管局备案）条数不参与。
因此 `base/post*.csv` 更新后（启动导入或对比刷新）排名表会自动跟着变，
没有官网数据的省份才退回估算值。页面右下角的「数据更新」日期同样取自
`poref_meta.lastImportTime`，即参考库最后一次刷新的日期。

排名表的「已收集」按状态为「营业」的记录条数统计，但会剔除参考库归档
（`base_old.csv`）里归档原因为「撤销」的网点：这些网点已从当前库移走，
分母不再包含它们，分子再算就会超过 100%（例如上海 538/537 = 100.2%）。
归档原因「名称变化」「疑似撤下」不剔除——前者网点还在，只是改名；后者不确定。

---

## 脚本与测试

`scripts/` 下的脚本用于验证 Node 移植版与 Python 原版的行为一致性，以及打包产物的完整性。
GUI 窗口无法在无桌面环境中自动化，因此涉及界面的验证改为「纯函数 + DOM 垫片」的方式（见 `test-report-modal.js`）。
`.github/workflows/offline-tests.yml` 在 push / PR 时用 Windows + Node 22 跑 `npm ci && npm test`（只含离线用例）。

```bash
# 聚合入口（推荐）：按顺序跑下列离线用例，任一项失败即退出非 0
npm test                               # 等价于 npm run test:offline
node scripts/test-offline.js           # 只跑指定用例：node scripts/test-offline.js test-server
node scripts/test-offline.js --list    # 查看清单

# 单条离线测试（不联网、不依赖 Electron）
node scripts/smoke-crawler.js          # 爬虫引擎冒烟：解析、GBK 读写回环、对比与回写作业、
                                       # base_old 归档规则、对比产出的参考库快照
node scripts/test-crawler-concurrency.js  # 邮管局省份并发：参数校验、最大并发、省内分页串行、
                                          # 结果顺序、POST 串行、取消、去重与 CSV 兼容（桩件模拟网络）
node scripts/test-compare-base-old.js  # 对比逻辑：base_old 中已有的「撤销」记录不计入新增网点
node scripts/test-intelligent-compare.js  # 智能判别子系统单测（内联 fixture）
node scripts/test-server-routes.js     # HTTP 路由（独立端口启动 server.js）
node scripts/test-report-modal.js      # 报告弹窗渲染与日志折叠（DOM 垫片）
node scripts/gen-crawler-cities.js     # 由 js/data.js 重新生成 crawler-cities.js
node scripts/recover-localstorage.js   # 从 profile 的 leveldb 导出收藏记录（只读）
node scripts/test-poref-idb.js         # PO 参考库 IndexedDB 化：全新安装 / 重启水合 /
                                       # 旧版升级搬运 / merge 去重 / 清理路径，并复现旧写法的配额失败
node scripts/test-stats-panel.js       # 首页统计面板：排名「总计」跟随参考库里的邮政官网 POST 条数
                                       # （无官网数据退回估算、SPB 不参与），「数据更新」跟随参考库刷新日期
node scripts/test-wishstore.js         # 愿望清单数据层：关联字段清洗 / 网点匹配 / 邮件状态推进 /
                                       # 记录关联 / 批量更新 / 回件天数与超期 / 悬空关联清理
node scripts/test-record-history.js    # 记录编辑历史：更新留版本 / wishId 不记 / 恢复 / 清理时机
node scripts/verify-idb-storage.js     # 真 Chrome + 临时 profile：验证参考库完整落进 IndexedDB（场景 A）
                                       # 以及旧版 localStorage 数据被搬运/清理（场景 B）
node scripts/test-image-export.js      # 图片落盘接口（/api/images/*）：保存 / 重名三策略 / 原子写入 /
                                       # 魔数校验 / 路径穿越防护 / 预览 / 删除
node scripts/test-image-core.js        # 图片处理核心：EXIF 八向归一化、任意角度旋转、裁剪、增强、导出
                                       # （含逐像素比对：预览与两条渲染路径必须一致）
node scripts/test-image-e2e.js         # 图片编辑器端到端：选图→编辑→保存→存进记录→读回
                                       # （编辑器模块本身仍保留；表单上传已改为直传，不再调用它）
node scripts/test-postal-crawl.js      # 港澳台采集器纯函数：CSV 转义 / 四站字段映射 / 去重 / 数量核验
node scripts/crawl-postal.js           # 港澳台四类网点实际采集（联网），详见「港澳台网点采集」
node scripts/smoke-app-page.js         # 入口页自检：真实 index.html 能否加载全部模块、图片区是否就位
node scripts/check-fixture.js <测试脚本> FIXTURE_BODY   # 检查测试页面模板的语法（改完测试先跑这个）
```

> 带浏览器的几个需要 **Chrome 或 Edge**（无头模式），因此不在纯离线集合里；
> 找不到浏览器时会打印提示并跳过，可用 `--browser="<chrome.exe 路径>"` 指定。
> 它们把页面结果写到文件再读回，**不走管道**（受限环境里子进程管道会 EPERM，
> 而且 Chrome 的 `--dump-dom` 输出可能写满缓冲区后卡死）——详见 `scripts/_lib/browser-test.js`。
> 结果标记是每次运行随机生成的：`--dump-dom` 边写边出，用固定字符串会把
> "脚本源码里出现过这个词"误判成"页面已跑完"。
>
> 图片相关的验证之所以必须有浏览器：`js/image.js` 的核心是 canvas 坐标变换，
> 而 EXIF 归一化 / 旋转 / 裁剪的顺序一旦算错，表现就是「导出的图和预览不一样」，
> 这类问题只有逐像素比对才发现得了。

> `recover-localstorage.js` 与 `migrate-to-chrome.js` 直接解析 profile 里的
> Local Storage leveldb，因此只覆盖 **localStorage**（收集记录、`base` 签名）。
> PO 参考库自 2026-09-28 起改存 IndexedDB（`<profile>/Default/IndexedDB/`），
> 不再由这两个脚本导出；它可由 `base/` 目录随时重建。

加 `--net` 可追加联网的真实抓取用例：`smoke-crawler.js`、`test-server-routes.js`。

### 双份回归脚本（Python 基准 + JS 比对）

每一对中，`.py` 用仓库外的真实 Python 版生成基准，`.js` 跑 Node 移植版并逐字段比对：

| 验证对象 | 基准侧 | 比对侧 |
| --- | --- | --- |
| SPB 页面解析（正则 vs BeautifulSoup） | `compare-spb-parse.py` | `compare-spb-parse.js` |
| 横向对比匹配引擎 | `regression-cross-match.py` | `regression-cross-match.js` |
| 智能判别（手写 fixture 分支） | `regression-intelligent-compare.py` | `regression-intelligent-compare.js` |
| 智能判别（真实数据规模） | `regression-intelligent-realdiff.py` | `regression-intelligent-realdiff.js` |

> **注意**：生成基准的 Python 侧需要指向仓库外的真实爬虫，通过环境变量指定：
> `REAL_CRAWLER=E:\Git\Code\Python\barcode_scan\post_spb_crawler`。
> 本仓库内的 `crawler.py` 是 **2026-06-21 的旧拷贝**，不含智能判别代码，
> 直接用它跑基准会得到过期结果。

### 打包验证

```bash
node scripts/verify-packaged-artifacts.js [releaseDir]  # 校验打包文件、对比模块与 iconv-lite 完整性
node scripts/smoke-packaged.js [exeDir]                 # 需先构建并运行 Tauri 便携版
```

---

## Python 工具（历史脚本）

根目录的 `crawler.py` 与 `webui.py` 是这套系统的 Python 原版，Node 版引擎即由 `crawler.py` 移植而来。
`uprins.py` 是 UPRINS 扫码链接解析的 Python 原版（同样支持斜杠分隔与「标签：值」两种机戳格式，以及中间链接打印参数），应用内的「工具箱 · 机戳查询」
由 `uprins.js` 在服务端实现，解析结果统一显示为邮资机编号 / 邮资机表头 / 当前总过戳数 / 验证码 / 宣传戳编号
（原始扫描页中的旧名称保持不变；宣传戳编号可为空，当前总过戳数去除前导零），
并在中间链接带有打印参数时追加打印日期 / 打印金额 / 当前图案过戳数，
不再需要本机安装 Python / requests / bs4。图片展示和 `m.hzrxsm.com` 适配仅在应用内实现，Python 原版不输出图片、不支持 hzrxsm 链接。
它们仍可在 Python 环境下独立运行：

```bash
python crawler.py --source post --province 上海 北京 --delay 2.0   # 原始爬虫
python webui.py --port 8092                                        # Flask + SQLite 检索界面
python uprins.py "https://s.uprins.com/..."                        # 机戳查询（Python 原版）
```

与 Node 版相比，`crawler-engine.js` 有几处**有意为之**的差异：

- POST 解析的「市」字段弃用地址回溯，改为「抓取的区县名 + 地名表反查」（`crawler-cities.js`），更稳定；
- 对比后「是否更新 base」的交互式 `input()` 改为界面二次确认后单独调用 `applyBase()`；
- base 覆盖式更新时，名称变化 / 撤销 / 疑似撤下的记录转进 `base_old.csv` 归档而不是直接丢掉；
  参考库刷新也从「抓取结束」挪到了「对比」，见 `computeBaseUpdate()`；
- SPB 页面改用正则解析，不再依赖 `requests` / `bs4`。

`webui.py` 另有补充说明：它启动时会把 `base/` 下的 CSV 导入本地 SQLite，全程不联网，
提供省 / 市 / 县三级级联筛选与名称模糊搜索。

---

## 许可

MIT
