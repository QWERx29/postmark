/**
 * 地图模块 — 基于 ECharts 的中国地图着色与三级下钻
 * ============================================
 * 依赖: ECharts (全局 echarts), PostmarkData (data.js), IdbKV (idb.js)
 *
 * 职责:
 *   1. 加载本地 GeoJSON (geo/<adcode>_full.json) 并注册到 ECharts
 *   2. 全国 → 省 → 市 三级着色
 *   3. 单击省份下钻到省级地图，单击地级市下钻到区县地图
 *   4. 返回上一级 / 返回全国
 *
 * 说明:
 *   - 全国视图按省着色；省级视图按地级市着色；市级视图按区县着色。
 *   - 直辖市 / 港澳的省级文件本身就是区县，第二级即最深层，不再下钻。
 *   - 没有下级边界的市（东莞、中山、儋州、嘉峪关、济源、海南各县、
 *     新疆兵团市等）在 GeoJSON 里 childrenNum 为 0，点击时停在市级。
 */

const MapView = (function () {

  // ============================================================
  // 常量
  // ============================================================
  const CHART_DOM = 'map-chart';
  const GEO_ROOT = 'geo';
  const ADCODE_NATION = 100000;
  const COLOR_MODE_KEY = 'postmark_map_color_mode';

  // 固定的地图注册名：每次下钻覆盖注册，避免 329 个市级地图常驻内存。
  const MAP_NAME_NATION = 'china';
  const MAP_NAME_PROVINCE = 'pm_province';
  const MAP_NAME_CITY = 'pm_city';

  // DataV 没有台湾省边界；现有 geo/710000_full.json 是 403 XML。
  const NO_GEO_ADCODES = new Set([710000]);

  // 已收集数量色阶 (绿色系)。深色模式下整体压暗，避免整张地图发白。
  // 注意：这里只放“有数据”的 5 档，0 由 outOfRange 单独给灰色，
  // 否则连续渐变会把 1、2 这种低值插到接近灰色，最低那端看起来没颜色。
  const COLOR_RAMP_LIGHT = ['#a5d6a7', '#81c784', '#4caf50', '#2e7d32', '#00991A'];
  const COLOR_RAMP_DARK = ['#1d4a2a', '#245c33', '#2f8a45', '#35c759', '#7ee89a'];
  const NO_DATA_LIGHT = '#f5f5f5';
  const NO_DATA_DARK = '#232a26';

  // 各层级色阶的基准上限：全国看省、省看市、市看区县，数量级不同，
  // 不能共用同一个 0~50。数据最大值超过基准时按实际值向上取整。
  const LEVEL_BASELINE = {
    nation: 200,
    province: 50,
    city: 10,
  };

  function colorRamp() {
    return (typeof ChartTheme !== 'undefined' && ChartTheme.isDark())
      ? COLOR_RAMP_DARK
      : COLOR_RAMP_LIGHT;
  }

  // 未收集数据时的颜色
  function noDataColor() {
    return (typeof ChartTheme !== 'undefined' && ChartTheme.isDark())
      ? NO_DATA_DARK
      : NO_DATA_LIGHT;
  }

  // 浅色模式用中灰边界，既能和背景 / 浅色填充区分，又不像纯黑那么重；
  // 深色模式沿用主题边框色。
  function mapBorderColor() {
    return (typeof ChartTheme !== 'undefined' && ChartTheme.isDark())
      ? ChartTheme.color('border')
      : '#888888';
  }

  /** 向上取整到当前数量级的一个整齐上限：120 → 200，1500 → 2000 */
  function niceCeil(value) {
    const n = Math.max(1, Math.ceil(Number(value) || 0));
    const magnitude = Math.pow(10, Math.floor(Math.log10(n)));
    return Math.ceil(n / magnitude) * magnitude;
  }

  /**
   * 按层级生成连续色阶的范围。
   * 数量模式：全国默认铺到 200，省到 50，市到 10；实际最大值超过时自动抬高。
   * 覆盖模式：固定 0~100（百分比）。
   * 颜色仍然交给 ECharts 的连续渐变（inRange.color），不切成分段图例。
   */
  function buildScale(levelName, mapData, mode) {
    if (mode === 'coverage') {
      // 0% 单独落在白色，之后按原色阶从浅到深；无参考数据的区域仍走 outOfRange 灰色
      return { min: 0, max: 100, colors: ['#ffffff', ...colorRamp()] };
    }
    const values = (mapData || []).map(d => Number(d.value) || 0);
    const dataMax = values.length ? Math.max(...values) : 0;
    const baseline = LEVEL_BASELINE[levelName] || 50;
    return {
      // visualMap 的 min 是 1，max 至少为 2，避免出现 1~1 的零区间
      min: 1,
      max: Math.max(2, niceCeil(Math.max(baseline, dataMax))),
      colors: [...colorRamp()],
    };
  }

  function hexToRgb(hex) {
    const s = String(hex || '').replace('#', '');
    const full = s.length === 3 ? s.split('').map(c => c + c).join('') : s;
    const n = parseInt(full, 16);
    if (!Number.isFinite(n)) return [0, 0, 0];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function mixHex(a, b, t) {
    const ca = hexToRgb(a);
    const cb = hexToRgb(b);
    const f = Math.max(0, Math.min(1, t));
    const c = ca.map((v, i) => Math.round(v + (cb[i] - v) * f));
    return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
  }

  /** 和 ECharts 连续 visualMap 一样，在 [min, max] 区间按比例插值 */
  function getGradientColor(rate, scale) {
    const raw = Number(rate);
    if (!Number.isFinite(raw)) return noDataColor();
    const min = Number.isFinite(Number(scale.min)) ? Number(scale.min) : 1;
    const max = Math.max(min + 1, Number(scale.max) || 1);
    // 数量模式里 0 是「没有数据」，覆盖模式里 0% 是有效值，落在色阶起点。
    if (min >= 1 && raw <= 0) return noDataColor();
    const value = Math.min(max, Math.max(min, raw));
    const colors = scale.colors;
    if (!colors || colors.length === 0) return noDataColor();
    if (colors.length === 1) return colors[0];

    const pos = ((value - min) / (max - min)) * (colors.length - 1);
    const index = Math.min(colors.length - 2, Math.floor(pos));
    return mixHex(colors[index], colors[index + 1], pos - index);
  }

  /** 覆盖比例的小数规则：极小值给 <0.1%，其余按一位小数或整数显示 */
  function formatPercent(value) {
    const n = Math.max(0, Math.min(100, Number(value) || 0));
    if (n > 0 && n < 0.1) return '<0.1';
    if (n < 10) return String(Math.round(n * 10) / 10);
    return String(Math.round(n));
  }

  // ============================================================
  // 状态
  // ============================================================
  let chart = null;

  /** 着色方式：'count' 收藏数量（默认） | 'coverage' 网点覆盖比例 */
  let colorMode = readColorMode();

  /** 覆盖率快照（Profile.build() 的结果）；数据变化时作废 */
  let coverageProfile = null;
  let coverageLoad = null;
  let coverageVersion = 0;

  function readColorMode() {
    try {
      if (typeof PostmarkDB !== 'undefined' && typeof PostmarkDB.getPref === 'function') {
        if (PostmarkDB.getPref(COLOR_MODE_KEY) === 'coverage') return 'coverage';
      }
    } catch (e) { /* 读取失败用默认的数量模式 */ }
    return 'count';
  }

  function invalidateCoverage() {
    coverageVersion++;
    coverageProfile = null;
    coverageLoad = null;
  }

  /**
   * 取网点覆盖率数据。Profile.build() 会扫描参考库 5.6 万行，这里缓存一份；
   * 记录变化时 refresh 默认作废，参考库导入时由 app.js 显式作废；
   * 主题切换与切换着色方式只重绘，复用快照。
   */
  function ensureCoverage() {
    if (coverageProfile) return Promise.resolve(coverageProfile.coverage);
    if (coverageLoad && coverageLoad.version === coverageVersion) return coverageLoad.promise;
    const version = coverageVersion;
    const promise = Profile.build().then(profile => {
      if (version === coverageVersion) coverageProfile = profile;
      return profile.coverage;
    });
    coverageLoad = { version, promise };
    return promise;
  }

  /** 当前视图；level: 'nation' | 'province' | 'city' */
  let view = { level: 'nation', province: null, city: null };

  let nationGeoJson = null;
  /** 当前层级的地图数据，点击时用来判断能否继续下钻 */
  let currentGeoJson = null;
  /** 防止快速连点时旧的异步结果覆盖新视图 */
  let renderSeq = 0;
  /** adcode → GeoJSON；市级文件只放内存，不写磁盘缓存 */
  const geoMemory = new Map();

  // 回调 (由 app.js 注册)
  let onProvinceClick = null;
  let onCityClick = null;
  let onMapReady = null;

  // ============================================================
  // 视图快照 / 回调
  // ============================================================
  function snapshotView() {
    const districts = [];
    if (view.level === 'city' && currentGeoJson) {
      for (const f of (currentGeoJson.features || [])) {
        const name = f && f.properties ? f.properties.name : '';
        if (name) {
          districts.push({
            name,
            adcode: f.properties.adcode != null ? f.properties.adcode : null,
          });
        }
      }
    }
    return {
      level: view.level,
      province: view.province ? { ...view.province } : null,
      city: view.city ? { ...view.city } : null,
      districts,
      colorMode,
    };
  }

  function emitReady() {
    try {
      if (onMapReady) onMapReady(snapshotView());
    } catch (err) {
      // 地图已经画出来了，界面回调失败不应该反过来把本次下钻判为失败
      console.error('[Map] onMapReady 回调失败:', err);
    }
  }

  // ============================================================
  // ECharts 通用配置
  // ============================================================
  function makeMapOption(mapName, mapData, levelName, mode) {
    const isCoverage = mode === 'coverage';
    const scale = buildScale(levelName, mapData, mode);
    const series = [{
      type: 'map',
      map: mapName,
      roam: true,
      selectedMode: false,
      label: {
        show: false,
        fontSize: levelName === 'nation' ? 11 : 10,
        color: ChartTheme.color('text')
      },
      itemStyle: {
        borderColor: mapBorderColor(),
        borderWidth: 1,
        areaColor: noDataColor(),
      },
      emphasis: {
        label: { color: ChartTheme.color('text'), fontWeight: 'bold', fontSize: 13 },
        itemStyle: {
          areaColor: ChartTheme.isDark() ? '#2f6b3c' : '#b9f6ca',
          shadowBlur: 8,
          shadowColor: 'rgba(0,0,0,0.2)'
        }
      },
      data: mapData.map(d => ({
        name: d.name,
        // 数量模式里 0 不交给 visualMap，让它回落灰色；
        // 覆盖模式里只有「没有参考库分母」才返回 null，0% 是有效色阶起点。
        value: isCoverage
          ? (d.hasCoverage ? d.value : null)
          : (d.value > 0 ? d.value : null),
        _raw: d   // 挂载原始数据供点击回调使用
      }))
    }];

    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: ChartTheme.color('surface'),
        borderColor: ChartTheme.color('border'),
        textStyle: { color: ChartTheme.color('text') },
        formatter(params) {
          const d = params.data?._raw || {};
          if (!d.name) return `${params.name}<br/>暂无数据`;

          const val = d.value != null ? d.value : 0;
          const color = isCoverage
            ? (d.hasCoverage ? getGradientColor(val, scale) : noDataColor())
            : getGradientColor(val, scale);
          const bar = `<span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${color};margin-right:4px"></span>`;

          if (isCoverage) {
            if (!d.hasCoverage) {
              return `${bar} <b>${d.name}</b><br/>网点覆盖: 暂无参考数据<br/>已收集: ${d.collected || 0} 枚`;
            }
            return `${bar} <b>${d.name}</b><br/>网点覆盖: <b>${d.covered}/${d.collectable}</b>（${formatPercent(val)}%）<br/>已收集: ${d.collected || 0} 枚`;
          }
          return `${bar} <b>${d.name}</b><br/>已收集: <b>${val}</b> 枚`;
        }
      },
      visualMap: {
        // 数量模式里 0 在 series.data 中写成 null，回落到灰色；
        // 连续 visualMap 会把低于 min 的 0 钳到第一档，不能靠 min/outOfRange 解决。
        min: scale.min,
        max: scale.max,
        // 数量模式在“多”端标出当前层级的色阶上限；覆盖模式标百分比
        text: isCoverage ? ['100%', '0%'] : [`多 ≥${scale.max}`, '少'],
        textStyle: { color: ChartTheme.color('text2'), fontSize: 11 },
        inRange: {
          color: scale.colors
        },
        outOfRange: {
          color: noDataColor()
        },
        calculable: true,
        left: 'left',
        bottom: 20
      },
      series
    };
  }

  // ============================================================
  // GeoJSON 加载
  // ============================================================
  /**
   * 市级文件约 21 MB，只放内存；省级 / 全国使用 cache/maps 缓存。
   * 这样既不会把本地文件再复制一份到磁盘，也能避免重复解析。
   */
  async function loadGeoJson(adcode, { useIdb = true } = {}) {
    const code = String(adcode);
    if (geoMemory.has(code)) return geoMemory.get(code);

    const CACHE_KEY = `geojson_cache_${code}`;
    if (useIdb) {
      try {
        const cached = await IdbKV.get(CACHE_KEY);
        if (cached && Array.isArray(cached.features) && cached.features.length > 0) {
          geoMemory.set(code, cached);
          return cached;
        }
      } catch { /* 缓存不可用则忽略，走本地文件 */ }
    }

    const url = `${GEO_ROOT}/${code}_full.json`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10 秒超时

    try {
      const resp = await fetch(url, { signal: controller.signal });
      if (!resp.ok) throw new Error(`GeoJSON 加载失败 (${resp.status})`);

      const text = (await resp.text()).replace(/^\uFEFF/, '');
      // 710000 之类的缺失文件在旧数据源里会返回 XML / HTML，这里给出明确提示。
      if (!text.trim().startsWith('{')) throw new Error('该地区暂无地图数据');

      let geo;
      try {
        geo = JSON.parse(text);
      } catch {
        throw new Error('GeoJSON 格式错误');
      }
      if (!geo || geo.type !== 'FeatureCollection'
          || !Array.isArray(geo.features) || geo.features.length === 0) {
        throw new Error('GeoJSON 数据为空');
      }

      geoMemory.set(code, geo);
      if (useIdb) {
        try { await IdbKV.set(CACHE_KEY, geo); } catch { /* 缓存写不进去不影响本次渲染 */ }
      }
      return geo;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * 清掉旧版本留在 localStorage 里的 GeoJSON 缓存。
   * 这些副本已经不在读取路径上，却继续占着 5 MiB 配额。
   * @returns {number} 清除的键数
   */
  function purgeLegacyCache() {
    if (typeof localStorage === 'undefined') return 0;
    const doomed = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('geojson_cache_')) doomed.push(k);
      }
      for (const k of doomed) localStorage.removeItem(k);
    } catch { /* 忽略 */ }
    if (doomed.length > 0) console.log(`[Map] 已清理 localStorage 里的 ${doomed.length} 个旧 GeoJSON 缓存`);
    return doomed.length;
  }

  /** 全国地图可能已被 GeoPoints 注册，直接复用，避免重复解析。 */
  async function ensureNationGeo() {
    if (nationGeoJson) return nationGeoJson;

    const existing = (typeof echarts !== 'undefined' && typeof echarts.getMap === 'function')
      ? echarts.getMap(MAP_NAME_NATION)
      : null;
    const existingGeo = existing && (existing.geoJson || existing.geoJSON
      || (Array.isArray(existing.features) ? existing : null));
    if (existingGeo && Array.isArray(existingGeo.features) && existingGeo.features.length > 0) {
      nationGeoJson = existingGeo;
      geoMemory.set(String(ADCODE_NATION), existingGeo);
      return existingGeo;
    }

    nationGeoJson = await loadGeoJson(ADCODE_NATION);
    return nationGeoJson;
  }

  // ============================================================
  // 渲染 (清空后重绘)
  // ============================================================
  function renderMap(geoJson, mapData, mapName, levelName, mode = colorMode) {
    echarts.registerMap(mapName, geoJson);
    const option = makeMapOption(mapName, mapData, levelName, mode);
    chart.clear();
    chart.setOption(option, true);
    chart.resize();
  }

  /** 渲染全国省级地图 */
  async function renderNation() {
    if (!chart) return false;
    const mode = colorMode;
    const seq = ++renderSeq;
    try {
      const geo = await ensureNationGeo();
      if (seq !== renderSeq) return false;

      let mapData;
      if (mode === 'coverage') {
        const coverage = await ensureCoverage();
        if (seq !== renderSeq) return false;
        mapData = PostmarkData.getMapData('province', null, { mode: 'coverage', coverage });
      } else {
        mapData = PostmarkData.getMapData('province');
      }
      renderMap(geo, mapData, MAP_NAME_NATION, 'nation', mode);

      currentGeoJson = geo;
      view = { level: 'nation', province: null, city: null };
      emitReady();
      return true;
    } catch (err) {
      if (seq !== renderSeq) return false;
      console.error('全国地图渲染失败:', err);
      showChartError('地图加载失败: ' + err.message);
      return false;
    }
  }

  /** 渲染某省份的市级地图 */
  async function renderProvince(provinceAdcode) {
    if (!chart) return false;
    const mode = colorMode;
    const code = Number(provinceAdcode);
    if (!code || NO_GEO_ADCODES.has(code)) return false;

    const prov = PostmarkData.getProvince(code);
    if (!prov) return false;

    const seq = ++renderSeq;
    try {
      const geo = await loadGeoJson(code);
      if (seq !== renderSeq) return true; // 已被更新的下钻取代，由新请求负责提示/渲染

      let mapData;
      if (mode === 'coverage') {
        const coverage = await ensureCoverage();
        if (seq !== renderSeq) return true;
        mapData = PostmarkData.getMapData('city', code, { mode: 'coverage', coverage });
      } else {
        mapData = PostmarkData.getMapData('city', code);
      }
      renderMap(geo, mapData, MAP_NAME_PROVINCE, 'province', mode);

      currentGeoJson = geo;
      view = {
        level: 'province',
        province: { adcode: code, name: prov.name },
        city: null,
      };
      emitReady();
      return true;
    } catch (err) {
      if (seq !== renderSeq) return true;
      console.error(`省级地图渲染失败 (${code}):`, err);
      return false;
    }
  }

  /** 渲染某市的区县地图 */
  async function renderCity(provinceAdcode, cityAdcode, { skipDrillCheck = false } = {}) {
    if (!chart) return false;
    const mode = colorMode;
    const pcode = Number(provinceAdcode);
    const ccode = Number(cityAdcode);
    if (!pcode || !ccode) return false;

    const prov = PostmarkData.getProvince(pcode);
    const city = prov
      ? prov.cities.find(c => Number(c.adcode) === ccode)
      : null;
    if (!prov || !city) return false;
    if (!skipDrillCheck && !canDrillToCity(ccode)) return false;

    const seq = ++renderSeq;
    try {
      // 市级文件只读本地、不写磁盘缓存，避免 21 MB 再复制一份。
      const geo = await loadGeoJson(ccode, { useIdb: false });
      if (seq !== renderSeq) return true; // 已被更新的下钻取代

      const features = (geo.features || [])
        .map(f => ({
          name: f && f.properties ? f.properties.name : '',
          adcode: f && f.properties ? f.properties.adcode : null,
        }))
        .filter(f => f.name);
      if (features.length === 0) throw new Error('区县边界为空');

      let data;
      let unmatched = 0;
      if (mode === 'coverage') {
        const coverage = await ensureCoverage();
        if (seq !== renderSeq) return true;
        ({ data, unmatched } = PostmarkData.getCityDistrictMapData(
          pcode, ccode, features, { mode: 'coverage', coverage }
        ));
      } else {
        ({ data, unmatched } = PostmarkData.getCityDistrictMapData(pcode, ccode, features));
      }
      if (unmatched > 0) {
        console.warn(`[Map] ${city.name} 有 ${unmatched} 条记录的区县名未匹配到边界`);
      }

      renderMap(geo, data, MAP_NAME_CITY, 'city', mode);

      currentGeoJson = geo;
      view = {
        level: 'city',
        province: { adcode: pcode, name: prov.name },
        city: { adcode: ccode, name: city.name },
      };
      emitReady();
      return true;
    } catch (err) {
      if (seq !== renderSeq) return true;
      console.error(`市级地图渲染失败 (${ccode}):`, err);
      return false;
    }
  }

  /** 当前省级地图里，该市是否有下级区县边界 */
  function canDrillToCity(cityAdcode) {
    if (view.level !== 'province' || !currentGeoJson) return false;
    const code = String(cityAdcode);
    const feature = (currentGeoJson.features || []).find(
      f => f && f.properties && String(f.properties.adcode) === code
    );
    return !!(feature && Number(feature.properties.childrenNum) > 0);
  }

  /** 显示错误占位 */
  function showChartError(msg) {
    chart.clear();
    chart.setOption({
      graphic: {
        type: 'text',
        left: 'center',
        top: 'center',
        style: {
          text: msg,
          fontSize: 16,
          fill: ChartTheme.color('text5')
        }
      }
    });
  }

  // ============================================================
  // 事件绑定
  // ============================================================
  function bindEvents() {
    chart.off('click');
    chart.on('click', function (params) {
      const raw = params.data?._raw;
      if (!raw) return;

      if (view.level === 'nation') {
        if (onProvinceClick) onProvinceClick(raw.adcode, raw.name);
      } else if (view.level === 'province') {
        // 直辖市 / 港澳的省级文件里是区县，不是地级市；点区县不再下钻。
        const feature = (currentGeoJson && currentGeoJson.features || []).find(
          f => f && f.properties && String(f.properties.adcode) === String(raw.adcode)
        );
        if (feature && feature.properties.level === 'city' && onCityClick) {
          onCityClick(raw.adcode, raw.name, view.province.adcode);
        }
      }
      // 市级视图点击区县不再下钻；悬停 tooltip 已足够。
    });
  }

  function syncModeButtons() {
    document.querySelectorAll('.map-mode-switch').forEach((group) => {
      group.dataset.activeMode = colorMode;
    });
    document.querySelectorAll('[data-map-mode]').forEach((btn) => {
      const active = btn.dataset.mapMode === colorMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function bindModeButtons() {
    document.querySelectorAll('[data-map-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.mapMode === colorMode) return;
        setColorMode(btn.dataset.mapMode);
      });
    });
    syncModeButtons();
  }

  /**
   * 按当前视图重绘。
   * 默认作废覆盖率缓存（记录 / 参考库变化时由调用方触发 refresh）；
   * 仅换配色（主题切换）或切换着色方式时传 keepCoverage: true 复用快照。
   */
  async function refreshView({ keepCoverage = false } = {}) {
    if (!keepCoverage) invalidateCoverage();
    if (!chart) return false;
    if (view.level === 'city') {
      return renderCity(view.province.adcode, view.city.adcode, { skipDrillCheck: true });
    }
    if (view.level === 'province') return renderProvince(view.province.adcode);
    return renderNation();
  }

  async function setColorMode(mode) {
    const next = mode === 'coverage' ? 'coverage' : 'count';
    if (next === colorMode) {
      syncModeButtons();
      return true;
    }
    colorMode = next;
    try {
      if (typeof PostmarkDB !== 'undefined' && typeof PostmarkDB.setPref === 'function') {
        PostmarkDB.setPref(COLOR_MODE_KEY, colorMode);
      }
    } catch (e) { /* 持久化失败不影响本次切换 */ }
    syncModeButtons();
    return refreshView({ keepCoverage: true });
  }

  // ============================================================
  // 公开 API
  // ============================================================
  return {

    /** 初始化地图 */
    async init() {
      const dom = document.getElementById(CHART_DOM);
      if (!dom) throw new Error('找不到地图容器 #' + CHART_DOM);

      // 旧版本把 GeoJSON 缓存在 localStorage，先清掉腾出配额
      purgeLegacyCache();

      chart = echarts.init(dom, null, { renderer: 'canvas' });
      bindEvents();
      bindModeButtons();

      // 窗口自适应
      window.addEventListener('resize', () => chart?.resize());

      return renderNation();
    },

    /** 下钻到省份；失败返回 false（由 app.js 给提示） */
    async drillToProvince(adcode) {
      return renderProvince(adcode);
    },

    /** 下钻到市；失败返回 false（无下级边界 / 文件缺失） */
    async drillToCity(provinceAdcode, cityAdcode) {
      return renderCity(provinceAdcode, cityAdcode);
    },

    /** 返回全国视图 */
    async backToNation() {
      return renderNation();
    },

    /** 返回上一级：市 → 省，省 → 全国 */
    async goBack() {
      if (view.level === 'city') return renderProvince(view.province.adcode);
      if (view.level === 'province') return renderNation();
      return false;
    },

    /** 按当前层级重绘（记录变化 / 刷新时用） */
    async refresh(options) {
      return refreshView(options);
    },

    /** 切换着色方式：'count' 收藏数量 | 'coverage' 网点覆盖比例 */
    setColorMode,

    /** 当前着色方式 */
    getColorMode() {
      return colorMode;
    },

    /** 作废覆盖率快照（记录 / 参考库变化后由 app.js 或 refresh 调用） */
    invalidateCoverage,

    /** 当前视图快照 */
    getViewState() {
      return snapshotView();
    },

    /** 获取当前视图层级：nation / province / city */
    getCurrentLevel() {
      return view.level;
    },

    /** 获取当前省份 adcode */
    getCurrentProvince() {
      return view.province ? view.province.adcode : null;
    },

    /** 获取当前市 adcode */
    getCurrentCity() {
      return view.city ? view.city.adcode : null;
    },

    /** 当前省级地图里该市能否继续下钻 */
    canDrillToCity,

    /** 注册回调 */
    onProvinceClick(cb) { onProvinceClick = cb; },
    onCityClick(cb) { onCityClick = cb; },
    onMapReady(cb) { onMapReady = cb; },

    /** 调整大小 */
    resize() {
      chart?.resize();
    },

    /** 销毁 */
    dispose() {
      chart?.dispose();
      chart = null;
    }
  };

})();
