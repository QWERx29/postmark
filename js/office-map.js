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
 * 依赖: GeoPoints、RecordStore、PostmarkData、RecordDetail、CoordDialog、echarts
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
  };

  /** 未定位记录最多列这么多条，避免一次渲染上千行 */
  const MISSING_LIMIT = 100;
  const DEFAULT_CENTER = [104, 35.5];
  const DEFAULT_ZOOM = 1.2;
  const BASEMAP_KEY = 'postmark_office_map_basemap';

  let chart = null;
  /** 当前图表用的是哪张地图（china / province-<adcode>）；换图时重建实例 */
  let chartMapName = '';
  /** OSM 瓦片图层（只在 basemap = 'osm' 时启用） */
  let osm = null;
  /** 底图：builtin = 内置 GeoJSON 着色图；osm = OpenStreetMap 瓦片 */
  let basemap = 'builtin';
  let visible = false;
  let renderToken = 0;
  /** 当前筛选后的点位 */
  let points = [];
  /** 当前选中的点位（null = 没选） */
  let selectedPoint = null;
  /** 下钻到的省：{ name, adcode }；null = 全国 */
  let currentRegion = null;
  /** 未定位记录（点「定位」时按 id 找） */
  let missingRecords = [];
  let bound = false;

  const filters = { province: '', status: '', keyword: '' };

  // 上次选的底图（本机偏好）
  try {
    if (localStorage.getItem(BASEMAP_KEY) === 'osm') basemap = 'osm';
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
          return `${where}${p.data.name}\n收集 ${p.data.value[2]} 条${tail}（点击查看）`;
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

  /** 下钻到某个省（点地图上的省份触发） */
  async function drillTo(regionName) {
    if (typeof GeoPoints === 'undefined' || typeof GeoPoints.provinceByRegionName !== 'function') return;
    const province = GeoPoints.provinceByRegionName(regionName);
    if (!province) return;

    const regionEl = $('omap-current-region');
    if (regionEl) {
      regionEl.textContent = `${province.name}（加载中…）`;
      regionEl.hidden = false;
    }

    const ok = await GeoPoints.ensureProvinceMap(province.adcode);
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
    bits.push(`真实点位 <b>${real}</b>`);
    if (approx > 0) bits.push(`城市中心 <b>${approx}</b>`);
    bits.push(`已上图 <b>${mapped}</b> 条`);
    el.innerHTML = bits.join(' · ');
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

    list.innerHTML = records.map((r) => `
      <button type="button" class="omap-item" data-record-id="${esc(r.id)}">
        <span class="omap-item-name">${esc(r.postOffice || '(无名称)')}</span>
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
    selectedPoint = point && Array.isArray(point.records) ? point : null;
    renderPointList();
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
        if (currentRegion && typeof GeoPoints.ensureProvinceMap === 'function') {
          await GeoPoints.ensureProvinceMap(currentRegion.adcode);
        }
        list = await GeoPoints.build(records);
      } catch (e) {
        console.warn('[OfficeMap] 点位构建失败:', e);
        list = [];
      }
    }
    if (token !== renderToken) return;

    // OSM 瓦片是 WGS84，库里的坐标是 GCJ-02（与内置地图一致），
    // 开 OSM 底图时把点位换算过去，否则会有 400~600 米偏移。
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

    drawChart();
    renderSummary(records);
    renderPointList();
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
      if (typeof OsmLayer === 'undefined') {
        // 图层模块没加载：退回内置底图，避免选到 OSM 后只剩空白
        basemap = 'builtin';
        basemapSel.value = 'builtin';
        basemapSel.disabled = true;
        basemapSel.title = 'OSM 图层未加载';
      } else {
        basemapSel.value = basemap;
        basemapSel.addEventListener('change', () => {
          basemap = basemapSel.value === 'osm' ? 'osm' : 'builtin';
          try { localStorage.setItem(BASEMAP_KEY, basemap); } catch (e) { /* 隐私模式忽略 */ }
          // 点位在两种底图下用不同基准，切换时重建点位（不是只换底图样式）
          render();
        });
      }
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
  return {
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
    },

    refresh() {
      if (!visible) return;
      render();
    },

    resize,

    isVisible() {
      return visible;
    },
  };
})();
