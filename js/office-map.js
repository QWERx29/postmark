/**
 * 网点分布页
 * ============
 * 侧边栏「网点分布」入口：把记录画在中国地图上看网点分布。
 *
 *   - 带 11185 坐标的记录 → 真实点位（按条数着色）
 *   - 没有坐标的记录 → 按城市中心估算（灰色），并在右侧「未定位记录」里列出来，
 *     点一条打开「定位」弹窗补原始号码或经纬度
 *
 * 点击省份可下钻到省级行政区，再点「返回全国」回到全国视图。
 * 工具栏的省 / 市 / 区县三级下拉按行政区划筛选；选中市或区县时，
 * 地图会聚焦到该行政区（有边界数据时），只在这个范围内看点位的分布。
 * 选到区县后还可以打开「含未收集网点」：把参考库里该区县尚未收集的网点
 * 也画到地图上；不设区县的白名单地区（见 REF_WHOLE_CITY_WHITELIST）选到市
 * 即可，按全市范围查询（坐标按 11185 名称查询补，查不到的弹窗手动匹配，见 js/office-refs.js）。
 * 点位构建统一走 js/geo-points.js。
 *
 * 三种底图共用同一套筛选 / 选中 / 未定位记录逻辑：
 *   - builtin：内置 ECharts geo + DataV GeoJSON（GCJ-02）
 *   - osm：OpenStreetMap 瓦片，点位与行政区边界都需 GCJ-02 → WGS84
 *     （用 GeoPoints 注册的 wgs-* 地图，逐顶点换算，形状不变）
 *   - amap：高德 JS API 2.0（GCJ-02，与记录坐标同基准，不做换算）
 *
 * 依赖: GeoPoints、RecordStore、PostmarkData、RecordDetail、CoordDialog、
 *       CoordDatum、OsmLayer、AmapMap、OfficeRefs、OfficeRefDialog、echarts
 */

const OfficeMapPage = (function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const STATUS_LABEL = {
    open: '营业',
    delivery: '投递部',
    closed: '已撤销',
    themed: '主题邮局',
    temporary: '临时邮局',
    fake: '假邮局',
  };

  /** 状态标签的悬停说明，与「全部记录」列表（app.js 的 recordStatusTag）一致 */
  const STATUS_TAG_TITLE = {
    delivery: '投递部：只办理投递，不办理营业',
    closed: '已撤销：该网点已经撤并',
    themed: '主题邮局：设在景区、以主题文化为特色',
    temporary: '临时邮局：临时设立、有使用期限的网点',
    fake: '仍在营业，但不在网点参考库',
  };

  /** 记录状态小标签 HTML；营业（含未填状态）或未知状态返回空串，样式同「全部记录」（style.css 的 .rec-status-tag.is-*） */
  function statusTag(status) {
    const key = status || 'open';
    const title = STATUS_TAG_TITLE[key];
    if (!title) return '';
    return `<span class="rec-status-tag is-${key}" title="${esc(title)}">${STATUS_LABEL[key]}</span>`;
  }

  /** 点位按网点类型着色：沿用「全部记录」状态标签的颜色（style.css 的 --info / --themed / --warn / --danger / --fake），营业用主题绿 --accent */
  const STATUS_COLOR_KEY = {
    open: 'accent',
    delivery: 'info',
    closed: 'danger',
    themed: 'themed',
    temporary: 'warn',
    fake: 'fake',
  };

  /** 点位绘制层级优先级：值越大越靠上（营业 > 投递部 > 假邮局 > 已撤销 > 主题邮局 > 临时邮局），ECharts 与高德版共用同一顺序 */
  const STATUS_LAYER_PRIORITY = {
    temporary: 0,
    themed: 1,
    closed: 2,
    fake: 3,
    delivery: 4,
    open: 5,
  };

  /**
   * 点位由多条记录聚合而成，状态不一致时这样定类型：
   * 取多数派；平票取盖销日期最新的一条；状态留空按「营业」算。
   */
  function pointStatus(records) {
    const counts = Object.create(null);
    let latestDate = '';
    let latestStatus = '';
    (records || []).forEach((r) => {
      const s = clean(r && r.status) || 'open';
      counts[s] = (counts[s] || 0) + 1;
      const d = RecordStore.getStampDates(r).at(-1) || '';
      if (!latestStatus || d.localeCompare(latestDate) >= 0) {
        latestDate = d;
        latestStatus = s;
      }
    });
    let best = latestStatus;
    Object.keys(counts).forEach((s) => {
      if (counts[s] > (best ? counts[best] : 0)) best = s;
    });
    return best || 'open';
  }

  /** 未定位记录最多列这么多条，避免一次渲染上千行 */
  const MISSING_LIMIT = 100;
  const DEFAULT_CENTER = [104, 35.5];
  const DEFAULT_ZOOM = 1.2;
  const BASEMAP_KEY = 'postmark_office_map_basemap';
  const BASEMAPS = ['builtin', 'osm', 'amap'];
  /** 聚焦到市 / 区县时，范围外留一圈边距（比例），免得点位贴着画布边缘 */
  const FOCUS_PADDING = 0.15;

  let chart = null;
  /** 当前图表用的是哪张地图（china / province-<adcode> / city-<adcode>）；换图时重建实例 */
  let chartMapName = '';
  /** OSM 瓦片图层（只在 basemap = 'osm' 时启用） */
  let osm = null;
  /** 底图：builtin = 内置 GeoJSON 着色图；osm = OpenStreetMap 瓦片；amap = 高德 JS API 2.0 */
  let basemap = 'builtin';
  let visible = false;
  let renderToken = 0;
  /** 当前筛选后的点位 */
  let points = [];
  /** 当前选中的点位（null = 没选） */
  let selectedPoint = null;
  /** 「选中点位」里日戳图片的页码（0 基）；换点位时归零 */
  let photoIndex = 0;
  /** 下钻到的省：{ name, adcode }；null = 全国 */
  let currentRegion = null;
  /**
   * 工具栏选中的市 / 区县焦点：
   * { label, mapName, featureName, adcode, bounds }；mapName 为空表示没有边界数据，只按条件筛选。
   */
  let currentFocus = null;
  /** 上一次绘制的焦点（同一焦点重绘时沿用缩放 / 平移） */
  let lastFocusKey = '';
  /** 未定位记录（点「定位」时按 id 找） */
  let missingRecords = [];
  let bound = false;

  /** 「含未收集网点」开关是否打开（本机偏好，不进 localStorage） */
  let refOn = false;
  /** 未收集网点点位（已按当前底图换算过坐标） */
  let refPoints = [];
  /** 查不到坐标的未收集网点：[{po, candidates, reason}] */
  let refUnmatched = [];
  /** 匹配进度 / 结果提示，显示在右侧统计里 */
  let refStatus = '';
  /** 已加载的未收集点位对应的范围键与底图（变了就重新匹配） */
  let refLoadedKey = '';
  let refLoadedBasemap = '';
  /** 已经自动弹过「手动匹配」的范围键集合，避免来回切换时反复弹 */
  const refAutoKeys = new Set();

  const filters = { province: '', city: '', district: '', status: '', keyword: '' };
  // 查缺定位只显示一个网点，退出时还原常规分布图的下钻范围和开关。
  let targetOffice = null;
  let previousView = null;

  // 上次选的底图（本机偏好）；高德要先有本机保存的 Key，否则静默回到内置地图
  try {
    const savedBasemap = window.PostmarkDB.getPref(BASEMAP_KEY);
    if (savedBasemap === 'osm') {
      basemap = 'osm';
    } else if (savedBasemap === 'amap'
      && typeof AmapMap !== 'undefined' && AmapMap.hasConfig()) {
      basemap = 'amap';
    }
  } catch (e) { /* 隐私模式忽略 */ }

  // ============================================================
  // 基础工具
  // ============================================================
  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function clean(value) {
    return String(value == null ? '' : value).trim();
  }

  function hasCoords(r) {
    if (typeof RecordStore !== 'undefined' && typeof RecordStore.getCoords === 'function') {
      return Boolean(RecordStore.getCoords(r));
    }
    return r && r.latitude != null && r.longitude != null
      && Number.isFinite(Number(r.latitude)) && Number.isFinite(Number(r.longitude));
  }

  function pointKey(p) {
    const value = (p && p.value) || [];
    return `${Number(value[0]).toFixed(4)}|${Number(value[1]).toFixed(4)}`;
  }

  function locationText(rec) {
    return [rec.province, rec.city, rec.district].filter(Boolean).join(' / ');
  }

  /** 图片地址：/images/<相对路径>，逐段编码（与记录详情 / 画廊一致） */
  function photoUrl(relPath) {
    return '/images/' + String(relPath == null ? '' : relPath)
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/');
  }

  /**
   * 选中点位上的日戳图片：把该点位每条记录的 photos 摊平。
   * 记录按盖销日期倒序（与下方记录列表同序），同一张图只出现一次。
   */
  function photoItems(point) {
    if (!point || !Array.isArray(point.records)) return [];
    const seen = new Set();
    const out = [];
    point.records
      .slice()
      .sort((a, b) => String((b && b.cancelDate) || '')
        .localeCompare(String((a && a.cancelDate) || '')))
      .forEach((rec) => {
        const photos = Array.isArray(rec && rec.photos) ? rec.photos : [];
        photos.forEach((relPath) => {
          const rel = clean(relPath);
          if (!rel || seen.has(rel)) return;
          seen.add(rel);
          out.push({ relPath: rel, record: rec });
        });
      });
    return out;
  }

  /** 省名归一（北京市 / 北京、内蒙古自治区 / 内蒙古 视为同一项） */
  function provinceKey(name) {
    return clean(name)
      .replace(/壮族自治区$/, '')
      .replace(/回族自治区$/, '')
      .replace(/维吾尔自治区$/, '')
      .replace(/自治区$/, '')
      .replace(/特别行政区$/, '')
      .replace(/[省市]$/, '');
  }

  /** 直辖市与港澳：市名与省同名，省图已经覆盖整个范围，不再单独聚焦 */
  const FOCUS_SKIP_CITY = new Set(['北京', '天津', '上海', '重庆', '香港', '澳门']);

  /**
   * 「含未收集网点」按全市范围可用的白名单（省 → 地级选项名）。
   * 这些地区不设区县、在项目里列为地级选项（新疆兵团市、海南直辖县级单位、
   * 湖北 / 河南省直辖县级单位等），选到市即可；区县下拉对它们不生效，
   * 一律按全市范围。普通地级市仍须选到区县。
   */
  const REF_WHOLE_CITY_WHITELIST = {
    '新疆维吾尔自治区': [
      '石河子市', '阿拉尔市', '图木舒克市', '五家渠市', '北屯市',
      '铁门关市', '双河市', '可克达拉市', '昆玉市', '胡杨河市',
    ],
    '海南省': [
      '儋州市', '三沙市', '五指山市', '琼海市', '文昌市', '万宁市', '东方市',
      '定安县', '屯昌县', '澄迈县', '临高县', '白沙黎族自治县', '昌江黎族自治县',
      '乐东黎族自治县', '陵水黎族自治县', '保亭黎族苗族自治县', '琼中黎族苗族自治县',
    ],
    '湖北省': ['仙桃市', '潜江市', '天门市', '神农架林区'],
    '河南省': ['济源市'],
    '广东省': ['东莞市', '中山市'],
    '甘肃省': ['嘉峪关市'],
  };

  /** 该省 + 市是否属于白名单地区（不设区县，一律按全市范围） */
  function isWholeCity(provinceName, cityName) {
    const city = clean(cityName);
    if (!city) return false;
    const key = provinceKey(provinceName);
    return Object.keys(REF_WHOLE_CITY_WHITELIST)
      .some((name) => provinceKey(name) === key && REF_WHOLE_CITY_WHITELIST[name].includes(city));
  }

  /** 记录 / 参考库里的「市」对应的 adcode；直辖市与港澳返回空（边界在省级文件里） */
  function cityAdcodeOf(provinceName, cityName) {
    if (typeof PostmarkData === 'undefined' || !provinceName || !cityName) return '';
    if (FOCUS_SKIP_CITY.has(provinceKey(provinceName))) return '';

    let prov = null;
    try { prov = PostmarkData.getProvinceByName(provinceName); } catch (e) { prov = null; }
    if (!prov || !Array.isArray(prov.cities)) return '';

    const city = prov.cities.find((c) => clean(c && c.name) === clean(cityName));
    return city && city.adcode ? String(city.adcode) : '';
  }

  /**
   * 由筛选条件推导出的行政区焦点（同步计算，边界在 render 里异步取）。
   * 区县优先；只选了市时按市聚焦（港澳、东莞这类「市」本身就是县级单位）；
   * 只选了省（或直辖市的「市」与省同名）时返回 provinceLevel 焦点，render 里在全国图上
   * 找省自身要素，以省界作为视野与闭合边界。
   * level 标明焦点层级，供 GeoPoints.ensureRegionMap 决定要不要搜市级文件：
   * 市级焦点只搜省级文件，避免市名被市级文件里同名词干的区县错配。
   * @returns {{provinceAdcode:string, cityAdcode:string, name:string, label:string, provinceLevel?:boolean, level:string}|null}
   */
  function focusRequest() {
    if (typeof PostmarkData === 'undefined') return null;
    const scope = targetOffice || filters;
    const province = clean(scope.province);
    if (!province) return null;

    const city = clean(scope.city);
    // 白名单地区一律按全市范围，区县条件不生效
    const district = isWholeCity(province, city) ? '' : clean(scope.district);

    let prov = null;
    try { prov = PostmarkData.getProvinceByName(province); } catch (e) { prov = null; }
    if (!prov || !prov.adcode) return null;

    // 只选了省，或直辖市的「市」与省同名：范围仍是全省，整张省图联动视野
    if (!district && (!city || provinceKey(city) === provinceKey(province))) {
      return {
        provinceAdcode: String(prov.adcode),
        cityAdcode: '',
        name: province,
        label: province,
        provinceLevel: true,
        level: 'province',
      };
    }

    return {
      provinceAdcode: String(prov.adcode),
      cityAdcode: cityAdcodeOf(province, city),
      name: district || city,
      label: [province, city, district].filter(Boolean).join(' / '),
      level: district ? 'district' : 'city',
    };
  }

  /**
   * 点位大小随筛选层级逐级放大：全国 = 1（P1-04 减半后的大小），省 1.3、市 1.6，
   * 县 / 区 2（正好还原减半前的原始大小）。归一化口径与 focusRequest 一致：
   * 白名单全市的区县条件不生效；直辖市的「市」与省同名时仍算省级。
   */
  function pointSizeScale() {
    if (targetOffice) return 2;
    const province = clean(filters.province);
    if (!province) return 1;
    const city = clean(filters.city);
    const district = isWholeCity(filters.province, city) ? '' : clean(filters.district);
    if (district) return 2;
    if (city && provinceKey(city) !== provinceKey(province)) return 1.6;
    return 1.3;
  }

  /** 合并两个经纬度范围 [[西, 南], [东, 北]] */
  function unionBounds(a, b) {
    if (!a) return b;
    if (!b) return a;
    return [
      [Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1])],
      [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1])],
    ];
  }

  /** 按比例外扩经纬度范围 */
  function padBounds(bounds, ratio) {
    if (!bounds) return null;
    const [[west, south], [east, north]] = bounds;
    const dx = (east - west) * ratio;
    const dy = (north - south) * ratio;
    return [[west - dx, south - dy], [east + dx, north + dy]];
  }

  function persistBasemap() {
    try { window.PostmarkDB.setPref(BASEMAP_KEY, basemap); } catch (e) { /* 隐私模式忽略 */ }
  }

  /**
   * 高德与 ECharts 是两套容器，二选一显示。
   * 先切好 display，再让对应的库去量尺寸，避免拿到 0×0。
   */
  function syncBasemapContainers() {
    const useAmap = basemap === 'amap';
    const chartEl = $('omap-chart');
    const amapEl = $('omap-amap');
    if (chartEl) chartEl.hidden = useAmap;
    if (amapEl) amapEl.hidden = !useAmap;
  }

  // ============================================================
  // 筛选
  // ============================================================
  /** 已撤销的网点默认不上图；状态下拉选「全部类型」时才展示（记录本身始终保留在「日戳记录」里） */
  function isClosed(record) {
    return clean(record && record.status) === 'closed';
  }

  function filteredRecords() {
    const all = (typeof RecordStore !== 'undefined') ? RecordStore.getAll() : [];
    const keyword = filters.keyword.toLowerCase();
    const province = filters.province ? provinceKey(filters.province) : '';
    const city = clean(filters.city);
    // 白名单地区一律按全市范围，区县条件不生效
    const district = isWholeCity(filters.province, city) ? '' : clean(filters.district);

    return all.filter((r) => {
      if (!r || typeof r !== 'object') return false;
      if (filters.status === 'all') {
        // 「全部类型」：已撤销网点也包含在内，不做状态过滤
      } else if (filters.status) {
        // 具体类型：按状态精确匹配
        if (clean(r.status) !== filters.status) return false;
      } else if (isClosed(r)) {
        // 默认「全部类型（营业中）」：排除已撤销
        return false;
      }
      if (province && provinceKey(r.province) !== province) return false;
      if (city && clean(r.city) !== city) return false;
      if (district && clean(r.district) !== district) return false;
      if (keyword) {
        const hay = `${clean(r.postOffice)} ${clean(r.institutionCode)} ${clean(r.postalCode)}`.toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });
  }

  // ============================================================
  // 参考库网点（未收集）
  // ============================================================
  const REF_SOURCE_LABEL = { lookup: '11185', amap: '高德匹配', manual: '手填' };

  /**
   * 开关的适用范围：普通地级市要选到区县才有「该区县内所有网点」；
   * 白名单地区（不设区县）选到市即可，区县不生效，一律按全市范围。
   * 全国 / 全省（只选了省）返回 null，开关禁用。
   */
  function refScope() {
    if (targetOffice) return targetOffice;
    const province = clean(filters.province);
    const city = clean(filters.city);
    if (!province) return null;
    if (city && isWholeCity(province, city)) return { province, city, district: '' };
    const district = clean(filters.district);
    if (!district) return null;
    return { province, city, district };
  }

  function refScopeKey(scope) {
    return scope ? [scope.province, scope.city, scope.district].join('|') : '';
  }

  /** 开关可用性：没选区县（白名单地区没选市）时禁用并关掉，避免留着一个看不见的筛选 */
  function syncRefToggle() {
    const input = $('omap-ref-toggle');
    const wrap = $('omap-ref-wrap');
    if (!input) return;

    const scope = refScope();
    const usable = Boolean(scope);
    input.disabled = !usable;
    if (wrap) {
      wrap.classList.toggle('is-disabled', !usable);
      wrap.title = usable
        ? `把参考库里该${scope.district ? '区县' : '市'}还没收集的网点也画到地图上；查不到坐标的会弹出「手动匹配」`
        : '选到区县后可用（不设区县的地区选到市即可）';
    }

    if (!usable && refOn) {
      refOn = false;
      input.checked = false;
      clearRefPoints();
    }
  }

  /** 丢掉未收集点位与匹配结果（范围 / 底图变了时用） */
  function clearRefPoints() {
    refPoints = [];
    refUnmatched = [];
    refStatus = '';
    refLoadedKey = '';
    refLoadedBasemap = '';
  }

  /** 记录点位 + 未收集网点点位 */
  function allPoints() {
    return refPoints.length ? points.concat(refPoints) : points;
  }

  function focusTarget() {
    if (!targetOffice) return;
    const point = allPoints().find(p => !p.approx);
    selectedPoint = point || points[0] || null;
    if (!point) return;
    const [x, y] = point.value;
    currentFocus = { ...currentFocus, label: targetOffice.name, bounds: [[x - .03, y - .02], [x + .03, y + .02]] };
  }

  function markWishes() {
    if (!refPoints.length) {
      if (selectedPoint?.ref) selectedPoint = null;
      return;
    }
    const index = WishStore.officeIndex();
    refPoints.forEach(p => {
      p.refWish = [...new Set(index.find(p.refPo).map(w => WishStore.STATUS_LABEL[w.status]))].join('、');
    });
    if (selectedPoint?.ref) {
      const key = OfficeRefs.matchKey(selectedPoint.refPo);
      selectedPoint = refPoints.find(p => OfficeRefs.matchKey(p.refPo) === key) || null;
    }
  }

  /** 参考库网点 → 地图散点 */
  function toRefPoint(entry) {
    const po = (entry && entry.po) || {};
    return {
      name: clean(po.name) || '未命名网点',
      province: clean(po.province),
      value: [Number(entry.longitude), Number(entry.latitude), 1],
      records: [],
      approx: false,
      ref: true,
      // 暂停营业的未收集网点：点位描边发灰区分（名称仍保留括注）
      refPaused: Boolean(typeof OfficeRefs !== 'undefined' && OfficeRefs.isPaused && OfficeRefs.isPaused(po)),
      refPo: po,
      refPostalCode: clean(po.postalCode),
      refAddress: clean(po.address),
      refSource: clean(entry.source),
    };
  }

  /** OSM 底图是 WGS84，未收集点位也要换算（与记录点位一致） */
  function convertRefPointsForOsm() {
    if (typeof CoordDatum === 'undefined') return;
    refPoints = refPoints.map((p) => {
      const value = p.value || [];
      const [lng, lat] = CoordDatum.gcj02ToWgs84(Number(value[0]), Number(value[1]));
      return { ...p, value: [lng, lat, value[2]] };
    });
  }

  /** 高德底图的当前范围：焦点有边界（省级联动与市 / 县焦点都给出真实 bounds）就用它的
   * 经纬度范围；焦点只有 adcode 没有边界（极端几何异常）时给名称让高德按省名查省界；
   * 否则沿用省级下钻 */
  function amapRegion() {
    const focus = currentFocus;
    if (focus && focus.bounds) return { name: focus.label, adcode: focus.adcode, bounds: focus.bounds };
    // 焦点有 adcode 但没边界数组（极端情况）：交给高德按省名查省界
    if (focus && focus.adcode) return { name: focus.label, adcode: focus.adcode };
    return currentRegion;
  }

  /**
   * 异步补「未收集网点」点位：先画记录点位，查完再重画一次。
   * @param {number} token renderToken
   */
  async function loadRefPoints(token) {
    const scope = refScope();
    if (!scope || !refOn) return;

    if (typeof OfficeRefs === 'undefined') {
      refStatus = '参考网点模块未加载';
      renderSummary();
      return;
    }

    const scopeKey = refScopeKey(scope);

    // 坐标都在本机缓存里时 resolve 很快，先不闪「正在匹配」，等 250ms 还没完再提示
    let progressTimer = setTimeout(() => {
      if (token !== renderToken || !visible) return;
      refStatus = '正在匹配未收集网点…';
      renderSummary();
    }, 250);

    let result = null;
    try {
      result = await OfficeRefs.resolve(scope, {
        office: targetOffice,
        shouldAbort: () => token !== renderToken || !visible || !refOn
          || refScopeKey(refScope()) !== scopeKey,
        onProgress: (done, total) => {
          if (token !== renderToken || !visible) return;
          refStatus = `正在匹配未收集网点 ${done} / ${total}…`;
          renderSummary();
        },
      });
    } catch (e) {
      if (token !== renderToken || !visible) return;
      console.warn('[OfficeMap] 未收集网点匹配失败:', e);
      refStatus = '匹配失败，可稍后重试';
      renderSummary();
      return;
    } finally {
      clearTimeout(progressTimer);
    }
    if (token !== renderToken || !visible || !refOn) return;

    refLoadedKey = scopeKey;
    refLoadedBasemap = basemap;
    refPoints = (result.located || []).map(toRefPoint);
    refUnmatched = result.unmatched || [];
    if (result.error === 'request-failed') {
      refStatus = '11185 查询失败，已跳过自动匹配';
    } else if (result.total === 0) {
      refStatus = scope.district
        ? '参考库里没有这个区县的网点（可能还没导入 base）'
        : '参考库里没有这个市的网点（base 里可能缺市字段，或还没导入）';
    } else {
      refStatus = '';
    }
    if (basemap === 'osm') convertRefPointsForOsm();
    markWishes();
    focusTarget();

    if (basemap === 'amap') {
      if (typeof AmapMap !== 'undefined' && typeof AmapMap.isMounted === 'function' && AmapMap.isMounted()) {
        AmapMap.update(allPoints(), amapRegion(), pointSizeScale());
      }
    } else {
      drawChart();
    }
    renderSummary();
    renderPointList();

    // 接口整体不可用时不要弹一堆待匹配，避免把断网当成「都没匹配到」
    if (!targetOffice && !result.error && refUnmatched.length > 0 && !refAutoKeys.has(scopeKey)
      && !CoordBatch.isOpen() && !document.querySelector('#wp-overlay.active')) {
      refAutoKeys.add(scopeKey);
      openRefDialog();
    }
  }

  /** 打开「未收集网点坐标匹配」弹窗（自动弹出与右侧统计里的入口共用） */
  function openRefDialog() {
    if (typeof OfficeRefDialog === 'undefined') return;
    const scope = refScope();
    if (!scope) return;
    OfficeRefDialog.open({
      scope,
      items: refUnmatched,
      onSaved: () => {
        // 保存的坐标已进本机缓存：重新匹配一次，新点位就会出现在图上
        refAutoKeys.add(refScopeKey(refScope()));
        render();
      },
    });
  }

  /** 调整某个未收集点位的坐标（右侧「选中点位」里的入口） */
  function openRefDialogForPoint(point) {
    if (!point || !point.refPo || typeof OfficeRefDialog === 'undefined') return;
    const po = point.refPo;
    OfficeRefDialog.open({
      scope: refScope() || { province: po.province, city: po.city, district: po.district },
      title: '调整未收集网点坐标',
      items: [{ po }],
      onSaved: () => {
        // 手动调整完不要让自动弹出又盖上来，只重画一次
        refAutoKeys.add(refScopeKey(refScope()));
        clearRefPoints();
        render();
      },
    });
  }

  // ============================================================
  // 地图
  // ============================================================
  function ensureChart() {
    const el = $('omap-chart');
    if (!el) return null;
    if (typeof echarts === 'undefined') {
      el.textContent = '图表库未加载';
      return null;
    }
    if (!chart || chart.isDisposed()) {
      chart = echarts.init(el, null, {
        width: el.clientWidth || 800,
        height: el.clientHeight || 520,
      });
      chart.on('click', onChartClick);
      osm = (typeof OsmLayer !== 'undefined') ? OsmLayer.attach(chart) : null;
    }
    return chart;
  }

  function resize() {
    if (!visible) return;
    if (basemap === 'amap') {
      if (typeof AmapMap !== 'undefined') AmapMap.resize();
      return;
    }
    const el = $('omap-chart');
    if (chart && !chart.isDisposed() && el && el.clientWidth && el.clientHeight) {
      chart.resize({ width: el.clientWidth, height: el.clientHeight });
    }
  }

  /** 丢掉图表实例（换地图 / 重置视图时用，保证缩放与中心回到默认） */
  function resetChart() {
    if (osm) {
      try { osm.destroy(); } catch (e) { /* 已销毁 */ }
      osm = null;
    }
    if (chart) {
      try { chart.dispose(); } catch (e) { /* 已销毁 */ }
      chart = null;
    }
    chartMapName = '';
  }

  /** OSM 版权署名（使用条款要求可见；用内置底图时隐藏） */
  function ensureAttrib() {
    const el = $('omap-chart');
    if (!el) return null;
    let a = el.querySelector('.omap-attrib');
    if (!a) {
      a = document.createElement('a');
      a.className = 'omap-attrib';
      a.href = 'https://www.openstreetmap.org/copyright';
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = '© OpenStreetMap contributors';
      el.appendChild(a);
    }
    return a;
  }

  function onChartClick(params) {
    if (!params) return;

    if (params.componentType === 'geo') {
      // 全国视图点省份 = 下钻；已经下钻 / 正聚焦某个区县时点空白只取消选中
      if (!currentRegion && !focusMapName() && params.name) {
        drillTo(params.name);
        return;
      }
      selectPoint(null);
      return;
    }
    if (params.data && Array.isArray(params.data.records)) {
      selectPoint(params.data);
    }
  }

  /** 当前焦点要用的地图名（没有焦点 / 没有边界数据时返回空） */
  function focusMapName() {
    return currentFocus && currentFocus.mapName ? currentFocus.mapName : '';
  }

  /** 当前底图对应的坐标基准（OSM 是 WGS84，其余是 GCJ-02） */
  function datumOfBasemap() {
    // 坐标换算模块没加载时保持原样，至少地图还能画出来
    return basemap === 'osm' && typeof CoordDatum !== 'undefined' ? 'wgs84' : 'gcj02';
  }

  /** 按当前底图的基准取地图名：OSM 用 wgs-* 版，其余用原地图 */
  function datumMapName(name) {
    if (datumOfBasemap() !== 'wgs84') return name;
    if (typeof GeoPoints !== 'undefined' && typeof GeoPoints.mapNameForDatum === 'function') {
      return GeoPoints.mapNameForDatum(name, 'wgs84');
    }
    return name;
  }

  /** 当前焦点对应的地图范围（没有焦点 / 没有边界数据时返回 null） */
  function focusBounds() {
    const bounds = currentFocus && currentFocus.bounds;
    return Array.isArray(bounds) && bounds.length === 2 ? bounds : null;
  }

  function drawChart() {
    const mapName = focusMapName()
      || datumMapName(currentRegion ? `province-${currentRegion.adcode}` : 'china');
    if (chart && !chart.isDisposed() && chartMapName && chartMapName !== mapName) {
      resetChart();
    }

    const c = ensureChart();
    if (!c) return;

    // 底图没注册成功（离线 / 文件缺失）：给一句提示，别让 ECharts 抛错
    if (typeof echarts.getMap === 'function' && !echarts.getMap(mapName)) {
      c.clear();
      c.setOption({
        title: {
          text: '地图数据加载失败',
          left: 'center',
          top: 'middle',
          textStyle: { fontSize: 13, color: ChartTheme.color('text5'), fontWeight: 'normal' },
        },
      });
      return;
    }

    const realPoints = points.filter((p) => !p.approx);
    const approxPoints = points.filter((p) => p.approx);

    // 聚焦到市 / 区县：范围取边界，并纳入「城市中心估算」与未收集点位，
    // 免得估算点 / 参考库网点落在范围外、一放大就看不见了
    let viewBounds = focusBounds();
    if (viewBounds) {
      (targetOffice && realPoints.length ? refPoints : approxPoints.concat(refPoints)).forEach((p) => {
        const lng = Number(p.value && p.value[0]);
        const lat = Number(p.value && p.value[1]);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
        viewBounds = unionBounds(viewBounds, [[lng, lat], [lng, lat]]);
      });
      viewBounds = padBounds(viewBounds, FOCUS_PADDING);
    }

    const focusKey = targetOffice ? JSON.stringify(viewBounds) : currentFocus
      ? `${currentFocus.mapName || ''}|${currentFocus.featureName || ''}`
      : '';
    const sameFocus = focusKey === lastFocusKey;
    lastFocusKey = focusKey;

    // 重绘时沿用用户当前的缩放 / 平移，不要每次都跳回全国；
    // 换了焦点就重新贴合新范围（聚焦图没有范围数据时按整张图铺满）
    const fitMap = Boolean(viewBounds) || Boolean(focusMapName()) || Boolean(currentRegion);
    let zoom = viewBounds ? 1 : (fitMap ? 1.05 : DEFAULT_ZOOM);
    let center = fitMap ? null : DEFAULT_CENTER;
    try {
      const prev = c.getOption();
      const geo = prev && prev.geo && prev.geo[0];
      if (geo && sameFocus) {
        if (Number.isFinite(Number(geo.zoom))) zoom = Number(geo.zoom);
        if (Array.isArray(geo.center) && geo.center.length === 2) center = geo.center;
      }
    } catch (e) { /* 首次绘制还没有 geo，用默认值 */ }
    chartMapName = mapName;

    // 点位大小系数：随筛选层级（全国 / 省 / 市 / 县）逐级放大，见 pointSizeScale
    const sizeScale = pointSizeScale();
    const series = [];
    if (realPoints.length > 0) {
      series.push({
        name: '11185 网点',
        type: 'scatter',
        coordinateSystem: 'geo',
        // 每个点按网点类型上色（status 在 render() 里由聚合记录定出）
        // 数据顺序即绘制层级：按 STATUS_LAYER_PRIORITY 升序，临时在下、营业在上（同 series 内后绘制的点盖在上面）
        data: [...realPoints]
          .sort((a, b) => (STATUS_LAYER_PRIORITY[a.status] || 0) - (STATUS_LAYER_PRIORITY[b.status] || 0))
          .map((p) => ({
            ...p,
            itemStyle: { color: ChartTheme.color(STATUS_COLOR_KEY[p.status] || 'accent') },
          })),
        symbolSize(value) {
          // 大小随筛选层级放大（全国 1、省 1.3、市 1.6、县 2），县级正好还原减半前的原始大小
          return sizeScale * Math.max(4, Math.min(17, 3.5 + Math.sqrt(Number(value[2]) || 1) * 2));
        },
        itemStyle: { opacity: 0.88, borderColor: ChartTheme.color('border'), borderWidth: 1 },
        emphasis: { scale: 1.5 },
        label: { show: false },
        zlevel: 2,
      });
    }
    if (approxPoints.length > 0) {
      series.push({
        name: '城市中心（估算）',
        type: 'scatter',
        coordinateSystem: 'geo',
        data: approxPoints,
        symbolSize(value) {
          // 大小随筛选层级放大，县级还原减半前的原始大小
          return sizeScale * Math.max(3, Math.min(12, 2.5 + Math.sqrt(Number(value[2]) || 1) * 1.5));
        },
        itemStyle: {
          color: ChartTheme.isDark() ? '#7c887e' : '#b0bec5',
          opacity: 0.72,
          borderColor: ChartTheme.color('border'),
          borderWidth: 1,
        },
        emphasis: { scale: 1.4 },
        label: { show: false },
        zlevel: 1,
      });
    }
    if (refPoints.length > 0) {
      // 未收集网点：空心圈，和已收集的实心点区分开；暂停营业的网点描边发灰
      const refFill = ChartTheme.isDark() ? '#1c211e' : '#ffffff';
      const refBorder = ChartTheme.isDark() ? '#35c759' : '#00991A';
      const refPausedBorder = ChartTheme.isDark() ? '#8a938c' : '#9aa0a6';
      series.push({
        name: '未收集网点',
        type: 'scatter',
        coordinateSystem: 'geo',
        data: refPoints.map(p => ({
          ...p, itemStyle: {
            color: p.refWish ? ChartTheme.color('warn') : refFill,
            borderColor: p.refPaused ? refPausedBorder : refBorder,
          },
        })),
        // 大小随筛选层级放大，县级还原减半前的原始大小
        symbolSize: 5 * sizeScale,
        itemStyle: {
          color: refFill,
          borderColor: refBorder,
          borderWidth: 1.4,
          opacity: 0.9,
        },
        emphasis: {
          scale: 1.6,
          itemStyle: { color: ChartTheme.isDark() ? '#24402c' : '#e8f5e9' },
        },
        label: { show: false },
        zlevel: 2,
      });
    }

    const usingTiles = basemap === 'osm';

    const option = {
      tooltip: {
        trigger: 'item',
        // 浮层挂在 body 上、位置固定在点位上方：不被图表容器裁掉，也不被其它元素盖住
        appendTo: 'body',
        confine: false,
        enterable: false,
        backgroundColor: ChartTheme.color('surface'),
        borderColor: ChartTheme.color('border'),
        borderWidth: 1,
        padding: [7, 11],
        textStyle: { color: ChartTheme.color('text'), fontSize: 12, lineHeight: 18 },
        extraCssText: 'z-index: 990; border-radius: 6px; box-shadow: 0 6px 18px rgba(0,0,0,.16);',
        position(point, params, dom, rect, size) {
          const content = (size && size.contentSize) || [0, 0];
          const view = (size && size.viewSize) || [0, 0];
          let left = point[0] - content[0] / 2;
          if (view[0]) left = Math.max(4, Math.min(left, view[0] - content[0] - 4));
          return [left, point[1] - content[1] - 14];
        },
        formatter(p) {
          if (!p.data) return '';
          // 未收集网点悬停显示名称和已有愿望，地址等放在侧边详情。
          if (p.data.ref) return esc(p.data.name) + (p.data.refWish ? ' · 愿望' + esc(p.data.refWish) : '');
          const where = p.data.province ? `${p.data.province} · ` : '';
          const tail = p.data.approx ? '（城市中心估算）' : '';
          const typeText = !p.data.approx && p.data.statusLabel ? `${p.data.statusLabel} · ` : '';
          const fake = (Array.isArray(p.data.records) ? p.data.records : [])
            .filter((r) => r && r.status === 'fake').length;
          const fakeText = fake ? `，其中假邮局 ${fake} 条` : '';
          return `${where}${p.data.name}\n${typeText}收集 ${p.data.value[2]} 条${fakeText}${tail}（点击查看）`;
        },
      },
      geo: {
        map: mapName,
        roam: true,
        zoom,
        ...(viewBounds ? { boundingCoords: viewBounds } : (center ? { center } : {})),
        top: 12,
        bottom: 12,
        // OSM 底图时把内置地图的填充和边框都让出来，OSM 瓦片自带边界；
        // 这里用的地图已按 WGS84 换算过（wgs-*），聚焦高亮时才不会错位
        itemStyle: usingTiles
          ? { areaColor: 'rgba(0,0,0,0)', borderColor: 'rgba(0,0,0,0)' }
          : { areaColor: ChartTheme.isDark() ? '#1f2622' : '#f6f8f6', borderColor: ChartTheme.color('border') },
        emphasis: {
          itemStyle: {
            areaColor: usingTiles
              ? (ChartTheme.isDark() ? 'rgba(53,199,89,0.18)' : 'rgba(232,245,233,0.45)')
              : (ChartTheme.isDark() ? '#24402c' : '#e8f5e9'),
          },
          label: { show: false },
        },
        select: { disabled: true },
        // 聚焦的市 / 区县（或省级联动时的省）单独描边填色，其余区域照常作背景
        ...(currentFocus && currentFocus.featureName ? {
          regions: [{
            name: currentFocus.featureName,
            itemStyle: {
              areaColor: usingTiles
                ? (ChartTheme.isDark() ? 'rgba(53,199,89,0.10)' : 'rgba(0,153,26,0.06)')
                : (ChartTheme.isDark() ? '#24402c' : '#e8f5e9'),
              borderColor: ChartTheme.isDark() ? '#35c759' : '#00991A',
              borderWidth: 1.4,
            },
            emphasis: {
              itemStyle: {
                areaColor: usingTiles
                  ? (ChartTheme.isDark() ? 'rgba(53,199,89,0.18)' : 'rgba(0,153,26,0.10)')
                  : (ChartTheme.isDark() ? '#2a4a33' : '#dcf0dd'),
              },
            },
          }],
        } : {}),
      },
      series,
    };

    c.setOption(option, true);
    c.resize();

    const attrib = ensureAttrib();
    if (attrib) attrib.hidden = !usingTiles;

    if (osm) {
      osm.setEnabled(usingTiles);
      if (usingTiles) osm.update();
    }
  }

  function resetView() {
    if (basemap === 'amap') {
      if (typeof AmapMap !== 'undefined') AmapMap.resetView();
      return;
    }
    resetChart();
    drawChart();
  }

  // ============================================================
  // 下钻（全国 ↔ 省级）与行政区焦点（市 / 区县）
  // ============================================================
  function updateRegionUi() {
    const backBtn = $('omap-back-nation');
    const regionEl = $('omap-current-region');
    const provinceSel = $('omap-province');

    const label = regionLabel();
    if (backBtn) backBtn.hidden = !(currentRegion || currentFocus);
    if (regionEl) {
      regionEl.textContent = label;
      regionEl.hidden = !label;
    }
    if (provinceSel) provinceSel.disabled = Boolean(currentRegion);
    syncRefToggle();
  }

  /** 顶部当前范围文案：聚焦的市 / 区县优先，其次是下钻到的省 */
  function regionLabel() {
    if (targetOffice) return [locationText(targetOffice), targetOffice.name].filter(Boolean).join(' · ');
    if (currentFocus) {
      // 有选区但本地没有边界数据：说明只按条件筛选，免得以为地图坏了
      return currentFocus.mapName
        ? currentFocus.label
        : `${currentFocus.label}（无边界数据，仅按条件筛选）`;
    }
    return currentRegion ? currentRegion.name : '';
  }

  /** 下钻到某个省（点地图上的省份触发；高德模式下还会带上 adcode） */
  async function drillTo(regionName, adcode) {
    if (targetOffice) return;
    if (typeof GeoPoints === 'undefined' || typeof GeoPoints.provinceByRegionName !== 'function') return;
    let province = GeoPoints.provinceByRegionName(regionName);
    // 高德的省名偶尔和 DataV 对不上：有 adcode 就自己拼一个
    if (!province && adcode) province = { name: clean(regionName), adcode: String(adcode) };
    if (!province || !province.adcode) return;

    const regionEl = $('omap-current-region');
    if (regionEl) {
      regionEl.textContent = `${province.name}（加载中…）`;
      regionEl.hidden = false;
    }

    // 高德底图不需要 ECharts 的省地图数据，边界由 DistrictSearch 负责
    const ok = basemap === 'amap'
      ? true
      : await GeoPoints.ensureProvinceMap(province.adcode, datumOfBasemap());
    if (!ok) {
      if (regionEl) regionEl.hidden = true;
      if (typeof Dialog !== 'undefined') Dialog.alert(`「${province.name}」的地图加载失败，请稍后重试。`);
      return;
    }

    currentRegion = province;
    // 下钻到省 = 换了一个省的范围，原来的市 / 区县选择作废
    filters.province = province.name;
    filters.city = '';
    filters.district = '';
    currentFocus = null;
    syncFilterSelects();
    selectedPoint = null;
    updateRegionUi();
    render();
  }

  /** 返回全国：清掉下钻层级和市 / 区县选择 */
  function drillUp() {
    if (!currentRegion && !filters.province && !filters.city && !filters.district) return;
    currentRegion = null;
    currentFocus = null;
    filters.province = '';
    filters.city = '';
    filters.district = '';
    syncFilterSelects();
    selectedPoint = null;
    updateRegionUi();
    render();
  }

  // ============================================================
  // 右侧面板
  // ============================================================
  /**
   * 右侧面板顶部：只在勾选「含未收集网点」时显示参考库统计。
   * 记录数 / 假邮局 / 真实点位 / 城市中心 / 已上图 那一行已去掉，
   * 没有参考库内容时整块隐藏，把高度让给下面的点位列表。
   */
  function renderSummary() {
    const el = $('omap-summary');
    if (!el) return;

    let html = '';

    if (refOn && refScope()) {
      const refBits = [];
      if (refStatus) {
        refBits.push(esc(refStatus));
      } else {
        refBits.push(`未收集 <b>${refPoints.length}</b>`);
        if (refUnmatched.length > 0) refBits.push(`待匹配 <b>${refUnmatched.length}</b>`);
      }
      const wished = refPoints.filter(p => p.refWish).length;
      if (wished) refBits.push(`已有愿望（橙色圆心） <b>${wished}</b>`);
      const link = refUnmatched.length > 0
        ? ' · <button type="button" class="omap-link" data-ref-open="1">手动匹配</button>'
        : '';
      html = `<div class="omap-summary-ref">${refBits.join(' · ')}${link}</div>`;
    }

    el.innerHTML = html;
    el.hidden = html === '';
  }

  /**
   * 「选中点位」块顶部的日戳图片：一次只显示一张，左右按钮翻页。
   * 没有图片（或没选点位）时整块隐藏，不白占高度。
   */
  function renderPointPhoto() {
    const box = $('omap-photo');
    if (!box) return;

    const items = photoItems(selectedPoint);
    if (items.length === 0) {
      box.hidden = true;
      box.classList.remove('is-missing');
      photoIndex = 0;
      return;
    }

    box.hidden = false;
    if (photoIndex < 0 || photoIndex >= items.length) photoIndex = 0;
    const item = items[photoIndex];

    const img = $('omap-photo-img');
    if (img) {
      box.classList.remove('is-missing');
      img.src = photoUrl(item.relPath);
      img.alt = [item.record && item.record.postOffice, item.record && item.record.cancelDate]
        .filter(Boolean).join(' · ') || '日戳图片';
      // 命中缓存的加载失败不会再触发 error，这里补一次判断
      if (img.complete && img.naturalWidth === 0) box.classList.add('is-missing');
    }

    const kindEl = $('omap-photo-kind');
    const kind = (typeof PhotoKind !== 'undefined' && item.record)
      ? PhotoKind.of(item.record.photoKinds, item.relPath)
      : null;
    if (kindEl) {
      kindEl.hidden = !kind;
      kindEl.textContent = kind ? kind.label : '';
      kindEl.setAttribute('style', kind ? PhotoKind.styleVars(kind) : '');
    }

    const posEl = $('omap-photo-pos');
    if (posEl) {
      posEl.hidden = items.length <= 1;
      posEl.textContent = `${photoIndex + 1} / ${items.length}`;
    }

    // 只有一张时没必要显示左右箭头
    const showNav = items.length > 1;
    const prev = $('omap-photo-prev');
    const next = $('omap-photo-next');
    if (prev) prev.hidden = !showNav;
    if (next) next.hidden = !showNav;
  }

  /** 图片翻页（首尾循环，与画廊大图一致） */
  function stepPhoto(delta) {
    const items = photoItems(selectedPoint);
    if (items.length <= 1) return;
    photoIndex = (photoIndex + delta + items.length) % items.length;
    renderPointPhoto();
  }

  function renderPointList() {
    const head = $('omap-point-title');
    const list = $('omap-point-list');
    const clearBtn = $('omap-point-clear');
    if (!list) return;

    if (!selectedPoint) {
      if (head) head.textContent = '选中点位';
      if (clearBtn) clearBtn.hidden = true;
      list.innerHTML = '<p class="omap-empty">点击地图上的点位查看该处的记录</p>';
      return;
    }

    const point = selectedPoint;
    if (head) {
      head.textContent = point.ref
        ? point.name
        : (point.approx
          ? `${[point.province, point.name].filter(Boolean).join(' ')}（城市中心估算）`
          : point.name);
    }
    if (clearBtn) clearBtn.hidden = false;

    // 未收集网点：没有日戳记录，显示参考库里的地址 / 邮编与坐标来源
    if (point.ref) {
      const rows = [
        ['邮编', point.refPostalCode],
        ['地址', point.refAddress],
        ['已有愿望', point.refWish],
        ['坐标来源', REF_SOURCE_LABEL[point.refSource] || ''],
      ].filter((row) => clean(row[1]));

      list.innerHTML = '<p class="omap-empty">未收集（参考库）</p>'
        + rows.map((row) => `<div class="omap-ref-row">`
          + `<span class="omap-ref-label">${esc(row[0])}</span>`
          + `<span class="omap-ref-value">${esc(row[1])}</span></div>`).join('')
        + '<div class="toolbar-row omap-ref-adjust">'
        + (point.refWish ? '' : '<button type="button" class="btn-primary" data-ref-wish>加入愿望</button>')
        + '<button type="button" class="btn-small" data-ref-adjust="1">调整坐标</button></div>';

      list.querySelector('[data-ref-wish]')?.addEventListener('click', () => WishPicker.previewOffices([point.refPo]));
      const adjust = list.querySelector('[data-ref-adjust]');
      if (adjust) adjust.addEventListener('click', () => openRefDialogForPoint(point));
      return;
    }

    const records = point.records.slice().sort((a, b) => {
      return String(b.cancelDate || '').localeCompare(String(a.cancelDate || ''));
    });

    // 图片区整块隐藏时给一句说明，免得以为界面坏了
    const noPhotoHint = photoItems(point).length === 0
      ? '<p class="omap-empty">该网点还没有日戳图片</p>'
      : '';

    list.innerHTML = noPhotoHint + records.map((r) => `
      <button type="button" class="omap-item" data-record-id="${esc(r.id)}">
        <span class="omap-item-name">${esc(r.postOffice || '(无名称)')}${statusTag(r.status)}</span>
        <span class="omap-item-meta">${esc(RecordStore.dateSummary(r))} · ${esc(r.institutionCode || '无机构号')}</span>
      </button>
    `).join('');

    list.querySelectorAll('[data-record-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof RecordDetail !== 'undefined') RecordDetail.open(btn.dataset.recordId);
      });
    });
  }

  function renderMissing(records) {
    const list = $('omap-missing-list');
    const countEl = $('omap-missing-count');
    if (!list) return;

    missingRecords = records.filter((r) => !hasCoords(r));
    // 按行政区划 + 网点名排一下，补录时好找
    missingRecords.sort((a, b) => {
      return `${a.province || ''}${a.city || ''}${a.district || ''}${a.postOffice || ''}`
        .localeCompare(`${b.province || ''}${b.city || ''}${b.district || ''}${b.postOffice || ''}`, 'zh-Hans-CN');
    });
    if (countEl) countEl.textContent = String(missingRecords.length);
    $('omap-fill-coords').disabled = !missingRecords.length;

    if (missingRecords.length === 0) {
      list.innerHTML = '<p class="omap-empty">全部记录都有坐标</p>';
      return;
    }

    const shown = missingRecords.slice(0, MISSING_LIMIT);
    const rows = shown.map((r) => {
      const meta = [
        locationText(r) || '—',
        r.institutionCode || '无机构号',
        STATUS_LABEL[r.status] || '',
      ].filter(Boolean).join(' · ');
      return `
      <button type="button" class="omap-item" data-missing-id="${esc(r.id)}">
        <span class="omap-item-name">${esc(r.postOffice || '(无名称)')}</span>
        <span class="omap-item-meta">${esc(meta)}</span>
        <span class="omap-item-action">定位</span>
      </button>`;
    }).join('');

    const more = missingRecords.length > shown.length
      ? `<p class="omap-empty">还有 ${missingRecords.length - shown.length} 条未列出，点「批量补坐标」可查看全部</p>`
      : '';

    list.innerHTML = rows + more;

    list.querySelectorAll('[data-missing-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rec = missingRecords.find((r) => r.id === btn.dataset.missingId);
        if (!rec) return;
        // 坐标不在录入表单里改，统一走「定位」弹窗
        if (typeof CoordDialog !== 'undefined' && typeof CoordDialog.open === 'function') {
          CoordDialog.open(rec, { onSaved: () => render() });
        }
      });
    });
  }

  function selectPoint(point) {
    const next = point && Array.isArray(point.records) ? point : null;
    // 换点位时图片从第一张看起；同一点位因重绘再次选中时保持当前页
    const samePoint = Boolean(next && selectedPoint && pointKey(next) === pointKey(selectedPoint));
    if (!samePoint) photoIndex = 0;
    selectedPoint = next;
    renderPointList();
    renderPointPhoto();
  }

  // ============================================================
  // 高德底图
  // ============================================================
  function amapCallbacks() {
    return {
      onSelect: (point) => selectPoint(point),
      onBlank: () => selectPoint(null),
      onDrill: (name, adcode) => { drillTo(name, adcode); },
      onFatal: (message) => { fallbackFromAmap(message); },
    };
  }

  /**
   * 高德底图不可用（脚本失败 / Key 无效 / 渲染超时）：
   * 切回内置地图并明确提示，不能白屏，也不能留下半死的地图实例。
   */
  function fallbackFromAmap(message) {
    if (basemap !== 'amap') return;
    basemap = 'builtin';
    persistBasemap();
    const sel = $('omap-basemap');
    if (sel) sel.value = 'builtin';
    if (typeof AmapMap !== 'undefined') AmapMap.destroy();
    syncBasemapContainers();

    // 已经离开网点分布页：静默切回内置地图，等下次进入再重画，不弹提示打扰
    if (!visible) return;

    const detail = message ? `高德地图加载失败：${message}` : '高德地图加载失败。';
    const text = `${detail} 已切回内置地图，可在「关于」页重新设置高德 Key。`;
    if (typeof Dialog !== 'undefined') {
      // 先把内置地图画出来，再弹提示，避免用户对着空白等待
      setTimeout(() => { Dialog.alert(text); }, 0);
    } else if (typeof showToast === 'function') {
      showToast(text, 'error');
    } else {
      console.warn('[OfficeMap]', text);
    }
    // 重新按内置底图渲染；此时 basemap 已不是 amap，不会再次进入这里
    render();
  }

  // ============================================================
  // 渲染入口
  // ============================================================
  async function render() {
    const token = ++renderToken;
    const records = targetOffice ? OfficeRefs.collectedIndex().find(targetOffice) : filteredRecords();
    if (targetOffice) refOn = !records.length;
    // 记录与计数直接来自当前筛选，不等底图或网络请求返回。
    renderMissing(records);

    let list = [];
    let focus = null;
    if (typeof GeoPoints !== 'undefined') {
      try {
        // 地图底图先就位：没有任何记录时也要能画出空白地图
        await GeoPoints.ensureChinaMap(datumOfBasemap());
        // 工具栏选了省 / 市 / 区县：先把边界找出来（有边界才聚焦，没有就只按条件筛选）
        const request = focusRequest();
        // 省级焦点让位于下钻：点省份下钻后 currentRegion 已接管视图（画省图），
        // 焦点会跟它抢同一视野；未下钻时省级焦点照常走 ensureRegionMap，
        // 在全国图里找省自身，拿到省界闭合边界（featureName）与真实范围（bounds）
        const skipFocus = Boolean(request && request.provinceLevel && currentRegion);
        if (request && !skipFocus && typeof GeoPoints.ensureRegionMap === 'function') {
          const region = await GeoPoints.ensureRegionMap(request, datumOfBasemap());
          focus = region
            ? { ...region, label: request.label }
            : { mapName: '', featureName: '', adcode: '', bounds: null, label: request.label };
        }
        // 高德底图的省界由 DistrictSearch 负责，不需要 ECharts 的省地图；
        // 已经聚焦到市 / 区县时画的是那张图，省图也不用准备
        if (basemap !== 'amap' && currentRegion && !(focus && focus.mapName)
          && typeof GeoPoints.ensureProvinceMap === 'function') {
          await GeoPoints.ensureProvinceMap(currentRegion.adcode, datumOfBasemap());
        }
        list = await GeoPoints.build(records);
        // 真实点位按聚合记录定类型（含已撤销），供两种底图着色与浮层用；估算点保持灰色，不参与
        list.forEach((p) => {
          if (p.approx) return;
          p.status = pointStatus(p.records);
          p.statusLabel = STATUS_LABEL[p.status] || '';
        });
      } catch (e) {
        console.warn('[OfficeMap] 点位构建失败:', e);
        list = [];
      }
    }
    if (!visible || token !== renderToken) return;

    currentFocus = focus;

    // OSM 瓦片是 WGS84，库里的坐标是 GCJ-02（与内置地图一致），
    // 开 OSM 底图时把点位换算过去，否则会有 400~600 米偏移。
    // 高德与 11185 同为 GCJ-02，不做任何换算。
    if (basemap === 'osm' && typeof CoordDatum !== 'undefined') {
      list = list.map((p) => {
        const value = p.value || [];
        const [lng, lat] = CoordDatum.gcj02ToWgs84(Number(value[0]), Number(value[1]));
        return { ...p, value: [lng, lat, value[2]] };
      });
    }

    points = list;
    // 选中的点位在重新筛选后可能已经不在了（未收集点位也算在可选范围里）
    if (selectedPoint && !selectedPoint.ref) {
      const key = pointKey(selectedPoint);
      selectedPoint = points.find((p) => pointKey(p) === key) || null;
    }

    // 未收集网点：范围或底图变了就清掉，等下面异步补回来
    const scope = refScope();
    if (!refOn || !scope || refScopeKey(scope) !== refLoadedKey || refLoadedBasemap !== basemap) {
      clearRefPoints();
    }
    markWishes();
    focusTarget();

    syncBasemapContainers();
    updateRegionUi();

    if (basemap === 'amap') {
      if (typeof AmapMap === 'undefined') {
        fallbackFromAmap('高德地图模块未加载。');
        return;
      }
      const result = await AmapMap.mount(amapCallbacks());
      if (!visible || token !== renderToken) return;
      if (!result || !result.ok) {
        if (result && result.cancelled) return;
        fallbackFromAmap(result && result.message);
        return;
      }
      AmapMap.update(allPoints(), amapRegion(), pointSizeScale());
    } else {
      drawChart();
    }

    renderSummary();
    renderPointList();
    renderPointPhoto();

    // 未收集网点要联网按名称查坐标，放到首屏画完之后再补，不挡地图显示
    if (refOn && scope) {
      loadRefPoints(token).catch((e) => {
        console.warn('[OfficeMap] 未收集网点加载失败:', e);
      });
    }
  }

  // ============================================================
  // 筛选控件
  // ============================================================
  function fillProvinceSelect() {
    const sel = $('omap-province');
    if (!sel || sel.dataset.filled === '1') return;
    if (typeof PostmarkData === 'undefined') return;

    const options = ['<option value="">全部省份</option>'];
    PostmarkData.getAllProvinces().forEach((p) => {
      options.push(`<option value="${esc(p.name)}">${esc(p.name)}</option>`);
    });
    sel.innerHTML = options.join('');
    sel.dataset.filled = '1';
  }

  /** 省下的市名（直辖市 / 港澳返回省名或区名，与录入表单口径一致） */
  function cityNames(provinceName) {
    if (!provinceName || typeof PostmarkData === 'undefined') return [];
    try {
      return PostmarkData.getProvinceCityNames(provinceName) || [];
    } catch (e) {
      return [];
    }
  }

  /** 市下的区县名：参考库为主，记录里出现但参考库没有的补在后面 */
  function districtNames(cityName) {
    const name = clean(cityName);
    if (!name) return [];

    let out = [];
    if (typeof PostmarkData !== 'undefined' && typeof PostmarkData.getDistricts === 'function') {
      try { out = (PostmarkData.getDistricts(name) || []).slice(); } catch (e) { out = []; }
    }

    try {
      const all = (typeof RecordStore !== 'undefined') ? RecordStore.getAll() : [];
      all.forEach((r) => {
        if (!r || clean(r.city) !== name) return;
        const district = clean(r.district);
        if (district && !out.includes(district)) out.push(district);
      });
    } catch (e) { /* 记录读不到时只用参考库 */ }

    return out;
  }

  /** 市下拉：随省份变化重建；省没选或该省没有下级市时禁用 */
  function fillCitySelect() {
    const sel = $('omap-city');
    if (!sel) return;

    const names = cityNames(clean(filters.province));
    if (filters.city && !names.includes(filters.city)) filters.city = '';

    sel.innerHTML = '<option value="">全部城市</option>'
      + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    sel.value = filters.city || '';
    sel.disabled = names.length === 0;
  }

  /** 区县下拉：随市变化重建；市没选、该市没有下级区县、或是白名单全市范围时禁用 */
  function fillDistrictSelect() {
    const sel = $('omap-district');
    if (!sel) return;

    const wholeCity = isWholeCity(filters.province, filters.city);
    if (wholeCity) filters.district = '';
    const names = wholeCity ? [] : districtNames(clean(filters.city));
    if (filters.district && !names.includes(filters.district)) filters.district = '';

    sel.innerHTML = `<option value="">${wholeCity ? '全市（不分区县）' : '全部区县'}</option>`
      + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    sel.value = filters.district || '';
    sel.disabled = names.length === 0;
  }

  /** 三个下拉的显示与筛选值对齐（下钻、返回全国、筛选项变化后都走这里） */
  function syncFilterSelects() {
    const provinceSel = $('omap-province');
    if (provinceSel) {
      // 记录 / 地图里的省名偶尔不在参考库里，缺了补一项，免得下拉显示空白
      if (filters.province
        && !Array.from(provinceSel.options).some((o) => o.value === filters.province)) {
        const option = document.createElement('option');
        option.value = filters.province;
        option.textContent = filters.province;
        provinceSel.appendChild(option);
      }
      provinceSel.value = filters.province || '';
      provinceSel.disabled = Boolean(currentRegion);
    }
    fillCitySelect();
    fillDistrictSelect();
  }

  /**
   * 底图下拉变更。
   * 选高德且本机没有 Key 时先弹设置框；取消就回到原来的底图。
   */
  function handleBasemapChange(next) {
    const sel = $('omap-basemap');
    const prev = basemap;
    const value = BASEMAPS.includes(next) ? next : 'builtin';

    if (value === 'amap') {
      if (typeof AmapMap === 'undefined') {
        if (sel) sel.value = prev;
        if (typeof Dialog !== 'undefined') Dialog.alert('高德地图模块未加载，暂时只能用内置地图。');
        return;
      }
      if (!AmapMap.hasConfig()) {
        AmapMap.openSettings().then((saved) => {
          if (!saved) {
            // 取消：回到切换前的底图（默认是内置地图）
            basemap = prev === 'amap' ? 'builtin' : prev;
            if (sel) sel.value = basemap;
            syncBasemapContainers();
            render();
            return;
          }
          applyBasemap('amap');
        });
        return;
      }
    }

    applyBasemap(value);
  }

  /** 真正切换底图：持久化偏好，拆掉另一套渲染引擎，再重画 */
  function applyBasemap(value) {
    const prev = basemap;
    if (value === prev) return;

    basemap = value;
    persistBasemap();

    // 高德与 ECharts 是两套渲染引擎：进出高德时把另一套实例彻底拆掉，
    // 避免隐藏的实例继续占内存或响应 resize。
    if (value === 'amap' || prev === 'amap') {
      if (typeof AmapMap !== 'undefined') AmapMap.destroy();
      resetChart();
    }
    syncBasemapContainers();
    render();
  }

  /**
   * 高德 Key 设置变化后的收尾。
   * 设置入口在「关于」页（AmapMap 负责弹窗），关闭后由它回调到这里。
   * @param {boolean} saved 是否保存了一份可用的 Key
   */
  function handleAmapConfigChanged(saved) {
    if (typeof AmapMap === 'undefined') return;

    if (basemap === 'amap') {
      if (!AmapMap.hasConfig()) {
        // Key 被清除了，高德没法继续用：回到内置地图
        basemap = 'builtin';
        persistBasemap();
        const sel = $('omap-basemap');
        if (sel) sel.value = 'builtin';
        AmapMap.destroy();
        syncBasemapContainers();
        if (typeof showToast === 'function') {
          showToast('高德 Key 已清除，底图已切回内置地图。', 'info');
        }
        if (visible) render();
        return;
      }
      // 换了 Key：重新加载底图；页面没显示时等下次进入再挂载
      AmapMap.destroy();
      if (visible) render();
      return;
    }

    // 当前是内置 / OSM：只保存 Key，等下次选高德时再生效
    if (saved && typeof showToast === 'function') {
      showToast('高德地图 Key 已保存，下次选择「高德地图」底图时生效。', 'success');
    }
  }

  function bindEvents() {
    if (bound) return;
    bound = true;

    const province = $('omap-province');
    if (province) {
      province.addEventListener('change', () => {
        filters.province = province.value;
        // 换省以后原来的市 / 区县不再适用
        filters.city = '';
        filters.district = '';
        syncFilterSelects();
        selectedPoint = null;
        render();
      });
    }

    const city = $('omap-city');
    if (city) {
      city.addEventListener('change', () => {
        filters.city = city.value;
        filters.district = '';
        fillDistrictSelect();
        selectedPoint = null;
        render();
      });
    }

    const district = $('omap-district');
    if (district) {
      district.addEventListener('change', () => {
        filters.district = district.value;
        selectedPoint = null;
        render();
      });
    }

    const refToggle = $('omap-ref-toggle');
    if (refToggle) {
      refToggle.addEventListener('change', () => {
        refOn = refToggle.checked;
        refAutoKeys.clear();
        clearRefPoints();
        selectedPoint = null;
        render();
      });
    }

    // 右侧统计里的「手动匹配」入口（内容随渲染变化，用事件委托）
    const summary = $('omap-summary');
    if (summary) {
      summary.addEventListener('click', (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        if (target.closest('[data-ref-open]')) openRefDialog();
      });
    }

    const backBtn = $('omap-back-nation');
    if (backBtn) backBtn.addEventListener('click', drillUp);

    const status = $('omap-status');
    if (status) {
      status.addEventListener('change', () => {
        filters.status = status.value;
        render();
      });
    }

    const basemapSel = $('omap-basemap');
    if (basemapSel) {
      // 某个底图模块没加载时只去掉对应选项，不连累另外两种底图
      if (typeof OsmLayer === 'undefined') {
        const osmOption = basemapSel.querySelector('option[value="osm"]');
        if (osmOption) osmOption.remove();
        if (basemap === 'osm') basemap = 'builtin';
      }
      if (typeof AmapMap === 'undefined') {
        const amapOption = basemapSel.querySelector('option[value="amap"]');
        if (amapOption) amapOption.remove();
        if (basemap === 'amap') basemap = 'builtin';
      }
      basemapSel.value = basemap;
      basemapSel.addEventListener('change', () => handleBasemapChange(basemapSel.value));
    }

    const keyword = $('omap-keyword');
    if (keyword) {
      let timer = null;
      keyword.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          filters.keyword = keyword.value.trim();
          render();
        }, 250);
      });
    }

    const clearBtn = $('omap-point-clear');
    if (clearBtn) clearBtn.addEventListener('click', () => selectPoint(null));

    $('omap-fill-coords').addEventListener('click', () => {
      // 点得比关键词防抖更快时也按输入框当前内容取范围，包含侧栏截断的记录。
      if (keyword && filters.keyword !== keyword.value.trim()) {
        filters.keyword = keyword.value.trim();
        render();
      }
      if (missingRecords.length) CoordBatch.open(missingRecords);
    });

    const photoPrev = $('omap-photo-prev');
    if (photoPrev) photoPrev.addEventListener('click', () => stepPhoto(-1));
    const photoNext = $('omap-photo-next');
    if (photoNext) photoNext.addEventListener('click', () => stepPhoto(1));
    const photoImg = $('omap-photo-img');
    if (photoImg) {
      photoImg.addEventListener('error', () => {
        const box = $('omap-photo');
        if (box) box.classList.add('is-missing');
      });
    }

    const resetBtn = $('omap-reset-view');
    if (resetBtn) resetBtn.addEventListener('click', resetView);

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', () => { if (visible) resize(); });
    }

    // 记录一变（比如从「未定位记录」里补了坐标）就重画
    if (typeof RecordStore !== 'undefined' && typeof RecordStore.onChange === 'function') {
      RecordStore.onChange(() => { if (visible) render(); });
    }
    WishStore.onChange(() => {
      if (!visible || !refPoints.length) return;
      markWishes();
      if (basemap === 'amap') AmapMap.update(allPoints(), amapRegion(), pointSizeScale());
      else drawChart();
      renderSummary();
      renderPointList();
    });
  }

  function setTarget(po) {
    if (previousView) {
      currentRegion = previousView.region;
      refOn = previousView.refs;
      previousView = null;
    }
    targetOffice = po || null;
    if (po) {
      previousView = { region: currentRegion, refs: refOn };
      currentRegion = null;
    }
    selectedPoint = currentFocus = null;
    photoIndex = 0;
    clearRefPoints();
    resetChart();
    $('office-map-page').classList.toggle('omap-target', !!po);
    $('btn-office-map-back').textContent = po ? '← 返回查缺清单' : '← 返回';
  }

  // ============================================================
  // 公开 API
  // ============================================================
  const api = {
    show(po) {
      visible = true;
      if (po || targetOffice) setTarget(po);
      bindEvents();
      fillProvinceSelect();
      syncFilterSelects();
      updateRegionUi();
      render();
      // 页面刚显示时容器尺寸还没算好，下一帧再校正一次
      setTimeout(() => resize(), 60);
    },

    hide() {
      visible = false;
      renderToken++;
      if (targetOffice) setTarget(null);
      CoordBatch.close();
      // 离开页面就销毁高德实例：再进来时按当前数据重建，避免隐藏实例泄漏
      if (typeof AmapMap !== 'undefined') AmapMap.destroy();
      // 「未收集网点坐标匹配」弹窗挂在页面上层，离开页面要一起收起
      if (typeof OfficeRefDialog !== 'undefined') OfficeRefDialog.close();
    },

    refresh() {
      if (!visible) return;
      render();
    },

    resize,

    isVisible() {
      return visible;
    },

    /** 关于页改完高德 Key 后由 AmapMap 回调（页面可能正开着，也可能没开） */
    handleAmapConfigChanged,
  };

  window.OfficeMapPage = api;
  return api;
})();
