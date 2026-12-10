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
 * 点位构建统一走 js/geo-points.js（与统计页同一份口径）。
 *
 * 三种底图共用同一套筛选 / 选中 / 未定位记录逻辑：
 *   - builtin：内置 ECharts geo + DataV GeoJSON（GCJ-02）
 *   - osm：OpenStreetMap 瓦片，点位需 GCJ-02 → WGS84
 *   - amap：高德 JS API 2.0（GCJ-02，与记录坐标同基准，不做换算）
 *
 * 依赖: GeoPoints、RecordStore、PostmarkData、RecordDetail、CoordDialog、
 *       CoordDatum、OsmLayer、AmapMap、echarts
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

  /** 未定位记录最多列这么多条，避免一次渲染上千行 */
  const MISSING_LIMIT = 100;
  const DEFAULT_CENTER = [104, 35.5];
  const DEFAULT_ZOOM = 1.2;
  const BASEMAP_KEY = 'postmark_office_map_basemap';
  const BASEMAPS = ['builtin', 'osm', 'amap'];

  let chart = null;
  /** 当前图表用的是哪张地图（china / province-<adcode>）；换图时重建实例 */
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
  /** 未定位记录（点「定位」时按 id 找） */
  let missingRecords = [];
  let bound = false;

  const filters = { province: '', status: '', keyword: '' };

  // 上次选的底图（本机偏好）；高德要先有本机保存的 Key，否则静默回到内置地图
  try {
    const savedBasemap = localStorage.getItem(BASEMAP_KEY);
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

  function persistBasemap() {
    try { localStorage.setItem(BASEMAP_KEY, basemap); } catch (e) { /* 隐私模式忽略 */ }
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
  /** 已撤销的网点不在图上展示（记录本身仍保留在「全部记录」里） */
  function isClosed(record) {
    return clean(record && record.status) === 'closed';
  }

  function filteredRecords() {
    const all = (typeof RecordStore !== 'undefined') ? RecordStore.getAll() : [];
    const keyword = filters.keyword.toLowerCase();
    const province = filters.province ? provinceKey(filters.province) : '';

    return all.filter((r) => {
      if (!r || typeof r !== 'object') return false;
      if (isClosed(r)) return false;
      if (province && provinceKey(r.province) !== province) return false;
      if (filters.status && clean(r.status) !== filters.status) return false;
      if (keyword) {
        const hay = `${clean(r.postOffice)} ${clean(r.institutionCode)} ${clean(r.postalCode)}`.toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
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
      // 全国视图点省份 = 下钻；已经下钻时点空白只取消选中
      if (!currentRegion && params.name) {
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

  function drawChart() {
    const mapName = currentRegion ? `province-${currentRegion.adcode}` : 'china';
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

    // 重绘时沿用用户当前的缩放 / 平移，不要每次都跳回全国
    let zoom = currentRegion ? 1.05 : DEFAULT_ZOOM;
    let center = currentRegion ? null : DEFAULT_CENTER;
    try {
      const prev = c.getOption();
      const geo = prev && prev.geo && prev.geo[0];
      if (geo) {
        if (Number.isFinite(Number(geo.zoom))) zoom = Number(geo.zoom);
        if (!currentRegion && Array.isArray(geo.center) && geo.center.length === 2) center = geo.center;
      }
    } catch (e) { /* 首次绘制还没有 geo，用默认值 */ }
    chartMapName = mapName;

    const realPoints = points.filter((p) => !p.approx);
    const approxPoints = points.filter((p) => p.approx);

    const series = [];
    if (realPoints.length > 0) {
      series.push({
        name: '11185 网点',
        type: 'scatter',
        coordinateSystem: 'geo',
        data: realPoints,
        symbolSize(value) {
          return Math.max(8, Math.min(34, 7 + Math.sqrt(Number(value[2]) || 1) * 4));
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
          return Math.max(6, Math.min(24, 5 + Math.sqrt(Number(value[2]) || 1) * 3));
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
          const where = p.data.province ? `${p.data.province} · ` : '';
          const tail = p.data.approx ? '（城市中心估算）' : '';
          const fake = (Array.isArray(p.data.records) ? p.data.records : [])
            .filter((r) => r && r.status === 'fake').length;
          const fakeText = fake ? `，其中假邮局 ${fake} 条` : '';
          return `${where}${p.data.name}\n收集 ${p.data.value[2]} 条${fakeText}${tail}（点击查看）`;
        },
      },
      geo: {
        map: mapName,
        roam: true,
        zoom,
        ...(center ? { center } : {}),
        top: 12,
        bottom: 12,
        // OSM 底图时把内置地图的填充和边框都让出来（OSM 自带边界，
        // 内置边界是 GCJ-02 形状，放大后会和 OSM 的 WGS84 边界错开）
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
      },
      series,
    };

    // 只有真实点位按条数着色；估算点保持灰色
    if (realPoints.length > 0) {
      option.visualMap = {
        min: 1,
        max: Math.max(1, ...realPoints.map((p) => p.value[2])),
        calculable: false,
        orient: 'vertical',
        right: 8,
        bottom: 12,
        itemWidth: 8,
        itemHeight: 60,
        text: ['多', '少'],
        textStyle: { fontSize: 10, color: ChartTheme.color('text4') },
        inRange: {
          color: ChartTheme.isDark() ? ['#2f6b3c', '#35c759'] : ['#a5d6a7', '#00991A'],
        },
        seriesIndex: 0,
      };
    }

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
  // 下钻（全国 ↔ 省级）
  // ============================================================
  function updateRegionUi() {
    const backBtn = $('omap-back-nation');
    const regionEl = $('omap-current-region');
    const provinceSel = $('omap-province');

    if (backBtn) backBtn.hidden = !currentRegion;
    if (regionEl) {
      regionEl.textContent = currentRegion ? currentRegion.name : '';
      regionEl.hidden = !currentRegion;
    }
    if (provinceSel) provinceSel.disabled = Boolean(currentRegion);
  }

  /** 下钻到某个省（点地图上的省份触发；高德模式下还会带上 adcode） */
  async function drillTo(regionName, adcode) {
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
      : await GeoPoints.ensureProvinceMap(province.adcode);
    if (!ok) {
      if (regionEl) regionEl.hidden = true;
      if (typeof Dialog !== 'undefined') Dialog.alert(`「${province.name}」的地图加载失败，请稍后重试。`);
      return;
    }

    currentRegion = province;
    filters.province = province.name;
    const sel = $('omap-province');
    if (sel) sel.value = province.name;
    selectedPoint = null;
    updateRegionUi();
    render();
  }

  /** 返回全国 */
  function drillUp() {
    if (!currentRegion) return;
    currentRegion = null;
    filters.province = '';
    const sel = $('omap-province');
    if (sel) sel.value = '';
    selectedPoint = null;
    updateRegionUi();
    render();
  }

  // ============================================================
  // 右侧面板
  // ============================================================
  function renderSummary(records) {
    const el = $('omap-summary');
    if (!el) return;
    const real = points.filter((p) => !p.approx).length;
    const approx = points.filter((p) => p.approx).length;
    const mapped = points.reduce((sum, p) => sum + (Number(p.value[2]) || 0), 0);
    const bits = [`<b>${records.length}</b> 条记录`];
    const fake = records.filter((r) => r && r.status === 'fake').length;
    if (fake > 0) bits.push(`假邮局 <b>${fake}</b>`);
    bits.push(`真实点位 <b>${real}</b>`);
    if (approx > 0) bits.push(`城市中心 <b>${approx}</b>`);
    bits.push(`已上图 <b>${mapped}</b> 条`);
    el.innerHTML = bits.join(' · ');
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
      head.textContent = point.approx
        ? `${[point.province, point.name].filter(Boolean).join(' ')}（城市中心估算）`
        : point.name;
    }
    if (clearBtn) clearBtn.hidden = false;

    const records = point.records.slice().sort((a, b) => {
      return String(b.cancelDate || '').localeCompare(String(a.cancelDate || ''));
    });

    // 图片区整块隐藏时给一句说明，免得以为界面坏了
    const noPhotoHint = photoItems(point).length === 0
      ? '<p class="omap-empty">该网点还没有日戳图片</p>'
      : '';

    list.innerHTML = noPhotoHint + records.map((r) => `
      <button type="button" class="omap-item" data-record-id="${esc(r.id)}">
        <span class="omap-item-name">${esc(r.postOffice || '(无名称)')}${r.status === 'fake'
          ? '<span class="rec-status-tag is-fake">假邮局</span>'
          : ''}</span>
        <span class="omap-item-meta">${esc(r.cancelDate || '未记录日期')} · ${esc(r.institutionCode || '无机构号')}</span>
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
      ? `<p class="omap-empty">还有 ${missingRecords.length - shown.length} 条未列出，可在「全部记录」里筛选补录</p>`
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
    const records = filteredRecords();

    let list = [];
    if (typeof GeoPoints !== 'undefined') {
      try {
        // 地图底图先就位：没有任何记录时也要能画出空白地图
        await GeoPoints.ensureChinaMap();
        // 高德底图的省界由 DistrictSearch 负责，不需要 ECharts 的省地图
        if (basemap !== 'amap' && currentRegion && typeof GeoPoints.ensureProvinceMap === 'function') {
          await GeoPoints.ensureProvinceMap(currentRegion.adcode);
        }
        list = await GeoPoints.build(records);
      } catch (e) {
        console.warn('[OfficeMap] 点位构建失败:', e);
        list = [];
      }
    }
    if (!visible || token !== renderToken) return;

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
    // 选中的点位在重新筛选后可能已经不在了
    if (selectedPoint) {
      const key = pointKey(selectedPoint);
      selectedPoint = points.find((p) => pointKey(p) === key) || null;
    }

    syncBasemapContainers();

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
      AmapMap.update(points, currentRegion);
    } else {
      drawChart();
    }

    renderSummary(records);
    renderPointList();
    renderPointPhoto();
    renderMissing(records);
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
        render();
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
  }

  // ============================================================
  // 公开 API
  // ============================================================
  const api = {
    show() {
      visible = true;
      bindEvents();
      fillProvinceSelect();
      updateRegionUi();
      render();
      // 页面刚显示时容器尺寸还没算好，下一帧再校正一次
      setTimeout(() => resize(), 60);
    },

    hide() {
      visible = false;
      // 离开页面就销毁高德实例：再进来时按当前数据重建，避免隐藏实例泄漏
      if (typeof AmapMap !== 'undefined') AmapMap.destroy();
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
