/**
 * 成就页 — 收藏总结 / 点亮地图 / 徽章墙
 * ======================================
 * 依赖: Achievements（定义与状态）、Profile（汇总）、echarts、GeoPoints、PhotoKind
 *
 * 页面入口: 侧边栏「成就」(#btn-show-achievements)
 * 页面容器: #achievements-page（覆盖层，复用「关于」页的做法）
 * 由 app.js 在进入 / 离开页面时调用 show() / hide()。
 *
 * 三个 tab
 * --------
 *   徽章墙   全部徽章 + 进行中 / 已完成筛选 + 类别筛选 + 详情
 *   点亮地图 省 → 市 → 县逐级下钻，着色 = 可收集网点完成度
 *   收藏总结 默认收藏生涯，按盖销日期分年，可导出 PNG 长图
 */
const AchievementPage = (function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const SEP = '\u0001';
  const TABS = ['wall', 'map', 'year'];

  let visible = false;
  let bound = false;
  let activeTab = 'year';
  let filterState = 'all';       // all | progress | done
  let filterCategory = 'all';
  let selectedBadgeId = '';
  let selectedProvince = '';
  let selectedCity = '';
  let selectedCounty = '';
  let yearValue = '';
  let profile = null;
  let measures = new Map();
  let loading = false;
  let mapChart = null;
  let themeBound = false;
  /** 覆盖层打开前的 #app-content 滚动位置，收起时还原 */
  let contentScrollTop = 0;

  // ---- 地图层级：nation（省）→ province（市）→ city（县）----
  let mapLevel = 'nation';
  let mapProvince = null;        // { name, adcode }
  let mapCity = null;            // { name, adcode }
  let mapChartName = '';
  let mapToken = 0;

  // ============================================================
  // 小工具
  // ============================================================
  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function clean(value) {
    return String(value == null ? '' : value).trim();
  }

  function fmtNum(value) {
    const n = Number(value);
    if (!isFinite(n)) return '0';
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function esc(value) {
    const d = document.createElement('div');
    d.textContent = value == null ? '' : String(value);
    return d.innerHTML;
  }

  function escAttr(value) {
    return esc(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function setText(id, text) {
    const el = $(id);
    if (el) el.textContent = text;
  }

  function fmtDate(iso) {
    const d = new Date(iso);
    if (!d || isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  function tierLabel(key) {
    const item = Achievements.TIERS.find(t => t.key === key);
    return item ? item.label : key;
  }

  function categoryLabel(key) {
    const item = Achievements.CATEGORIES.find(c => c.key === key);
    return item ? item.label : key;
  }

  function getProvince(name) {
    try {
      if (typeof PostmarkData !== 'undefined' && PostmarkData.getProvinceByName) {
        return PostmarkData.getProvinceByName(name) || null;
      }
    } catch (e) { /* 参考数据不可用时按空处理 */ }
    return null;
  }

  function isMunicipality(province) {
    try {
      if (typeof Profile !== 'undefined' && Profile.isMunicipality) return Profile.isMunicipality(province);
    } catch (e) { /* 忽略 */ }
    return false;
  }

  function isHmtProvince(province) {
    try {
      if (typeof Profile !== 'undefined' && Profile.HMT_PROVINCES) {
        return Profile.HMT_PROVINCES.has(province);
      }
    } catch (e) { /* 忽略 */ }
    return ['香港特别行政区', '澳门特别行政区', '台湾省'].includes(province);
  }

  function round1(n) {
    return Math.round((Number(n) || 0) * 10) / 10;
  }

  function pctText(ratio) {
    const n = Math.max(0, Math.min(1, Number(ratio) || 0));
    return `${round1(n * 100)}%`;
  }

  // ============================================================
  // 数据
  // ============================================================
  async function ensureProfile(force, evaluate) {
    if (profile && !force) return profile;
    loading = true;
    renderSummary();
    try {
      if (evaluate) {
        // 进页面时顺手评估一次：既拿到最新汇总，也补上可能还排队的解锁
        const result = await Achievements.evaluateNow({});
        if (result && result.profile) {
          profile = result.profile;
          measures = Achievements.measureAll(profile);
          return profile;
        }
      }
      profile = await Profile.build();
      measures = Achievements.measureAll(profile);
    } catch (e) {
      // 失败时保留上一次的汇总，不清空页面
      console.error('[Achievements] 汇总失败:', e);
    } finally {
      loading = false;
    }
    return profile;
  }

  // ============================================================
  // 概览
  // ============================================================
  function renderSummary() {
    const el = $('ach-summary');
    if (!el) return;
    if (!profile) {
      el.textContent = loading ? '正在评估…' : '还没有数据';
      return;
    }
    const st = Achievements.getState();
    const total = Achievements.BADGES.length;
    const unlocked = Object.keys(st.unlocked).length;
    let latestId = '';
    let latestAt = '';
    Object.keys(st.unlocked).forEach((id) => {
      const at = st.unlocked[id];
      if (at && at > latestAt) {
        latestAt = at;
        latestId = id;
      }
    });
    const latestBadge = Achievements.BADGES.find(b => b.id === latestId);
    const parts = [`已解锁 ${unlocked} / ${total}`];
    if (latestBadge) parts.push(`最近：${latestBadge.title}（${fmtDate(latestAt)}）`);
    el.textContent = parts.join(' · ');
  }

  // ============================================================
  // 徽章墙
  // ============================================================
  function renderFilters() {
    const stateBox = $('ach-filter-state');
    if (stateBox) {
      const items = [
        { key: 'all', label: '全部' },
        { key: 'progress', label: '进行中' },
        { key: 'done', label: '已完成' },
      ];
      stateBox.innerHTML = items.map(item => `
        <button type="button" class="ach-chip${filterState === item.key ? ' is-active' : ''}"
                data-ach-state="${escAttr(item.key)}">${esc(item.label)}</button>
      `).join('');
    }

    const catBox = $('ach-filter-cat');
    if (catBox) {
      const items = [{ key: 'all', label: '全部类别' }].concat(Achievements.CATEGORIES);
      catBox.innerHTML = items.map(item => `
        <button type="button" class="ach-chip${filterCategory === item.key ? ' is-active' : ''}"
                data-ach-cat="${escAttr(item.key)}">${esc(item.label)}</button>
      `).join('');
    }
  }

  function badgeRatio(badge, measure) {
    const m = measure || { value: 0, goal: 1 };
    const value = Number(m.value) || 0;
    const goal = Number(m.goal) || 1;
    // ratio 型：goal 可以是 0.5（半省 / 半市这类阶梯），进度按 value ÷ goal 算
    return goal > 0 ? Math.max(0, Math.min(1, value / goal)) : 0;
  }

  function progressText(badge, measure) {
    const m = measure || { value: 0, goal: 1 };
    const value = Number(m.value) || 0;
    const goal = Number(m.goal) || 1;
    if (m.unit === 'ratio') return `${round1(value * 100)}%`;
    return `${Math.min(value, goal)}/${goal}`;
  }

  function renderWall() {
    const wall = $('ach-wall');
    if (!wall) return;
    if (!profile) {
      wall.innerHTML = `<p class="ach-empty">${loading ? '正在评估…' : '汇总失败，请点「重新评估」重试。'}</p>`;
      return;
    }
    const wishTotal = (profile.wishesAgg && Number(profile.wishesAgg.total)) || 0;
    if (!profile.totals.records && !wishTotal) {
      wall.innerHTML = '<p class="ach-empty">还没有日戳记录或愿望，先录入一条再来。</p>';
      renderDetail();
      return;
    }

    const st = Achievements.getState();
    const list = Achievements.BADGES.filter((badge) => {
      const done = Boolean(st.unlocked[badge.id]);
      if (filterState === 'done' && !done) return false;
      if (filterState === 'progress' && done) return false;
      if (filterCategory !== 'all' && badge.category !== filterCategory) return false;
      return true;
    });

    if (!list.length) {
      wall.innerHTML = '<p class="ach-empty">这个筛选下没有徽章。</p>';
      renderDetail();
      return;
    }

    wall.innerHTML = list.map((badge) => {
      const unlockedAt = st.unlocked[badge.id];
      const measure = measures.get(badge.id);
      const ratio = badgeRatio(badge, measure);
      const meta = unlockedAt ? fmtDate(unlockedAt) : progressText(badge, measure);
      return `
        <button type="button"
                class="ach-card tier-${escAttr(badge.tier)}${unlockedAt ? ' is-unlocked' : ' is-locked'}${selectedBadgeId === badge.id ? ' is-selected' : ''}"
                data-badge-id="${escAttr(badge.id)}"
                title="${escAttr(badge.desc)}">
          <span class="ach-seal"><span class="ach-seal-text">${esc(badge.short)}</span></span>
          <span class="ach-name">${esc(badge.title)}</span>
          <span class="ach-tier">${esc(tierLabel(badge.tier))}</span>
          <span class="ach-bar"><i style="width:${Math.round(ratio * 100)}%"></i></span>
          <span class="ach-meta">${esc(meta)}</span>
        </button>
      `;
    }).join('');

    wall.querySelectorAll('[data-badge-id]').forEach((el) => {
      el.addEventListener('click', () => {
        selectedBadgeId = el.dataset.badgeId;
        renderWall();
      });
    });

    renderDetail();
  }

  function renderDetail() {
    const box = $('ach-detail');
    if (!box) return;
    const badge = Achievements.BADGES.find(b => b.id === selectedBadgeId);
    if (!badge) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const st = Achievements.getState();
    const measure = measures.get(badge.id) || { value: 0, goal: 1, text: '' };
    const unlockedAt = st.unlocked[badge.id];
    box.hidden = false;
    box.innerHTML = `
      <div class="ach-detail-head">
        <strong>${esc(badge.title)}</strong>
        <span class="ach-detail-tags">${esc(tierLabel(badge.tier))} · ${esc(categoryLabel(badge.category))}</span>
        <button type="button" class="ach-detail-close" id="ach-detail-close" title="关闭">×</button>
      </div>
      <p class="ach-detail-desc">${esc(badge.desc)}</p>
      <p class="ach-detail-progress">当前：${esc(measure.text || '—')}</p>
      <p class="ach-detail-time">${unlockedAt ? `获得于 ${esc(fmtDate(unlockedAt))}` : '尚未解锁'}</p>
    `;
    const close = $('ach-detail-close');
    if (close) {
      close.addEventListener('click', () => {
        selectedBadgeId = '';
        renderWall();
      });
    }
  }

  // ============================================================
  // 点亮地图（全国 → 省 → 市逐级下钻）
  // ------------------------------------------------------------
  // 着色口径与徽章一致：该地区「可收集网点」的完成度（0–100）。
  // 没有记录的地区显示为未点亮（-1），不参与色阶。
  // ============================================================
  function mapPieces() {
    const dark = isDark();
    return [
      { value: -1, label: '未点亮', color: dark ? '#2a3138' : '#e8ecef' },
      { min: 0, max: 0.99, label: '0%', color: dark ? '#2f4433' : '#dcebdc' },
      { min: 1, max: 9.99, label: '1–10%', color: dark ? '#3a5c3f' : '#bcdcbd' },
      { min: 10, max: 24.99, label: '10–25%', color: dark ? '#47784e' : '#93c996' },
      { min: 25, max: 49.99, label: '25–50%', color: dark ? '#57975f' : '#66ae6a' },
      { min: 50, max: 74.99, label: '50–75%', color: dark ? '#69b873' : '#3d9142' },
      { min: 75, max: 99.99, label: '75–99%', color: dark ? '#7fd48a' : '#1a7522' },
      { value: 100, label: '100%', color: dark ? '#a8f0b0' : '#00580b' },
    ];
  }

  /** 一行地区数据：records / offices 来自记录侧，covered / collectable 来自 base 反查 */
  function buildRow(name, key, coverageMap, regionMap) {
    const cov = coverageMap.get(key) || null;
    const region = regionMap.get(key) || null;
    const collectable = cov ? Number(cov.collectable) || 0 : 0;
    const covered = cov ? Number(cov.coveredCollectable) || 0 : 0;
    const total = cov ? Number(cov.total) || 0 : 0;
    const records = region ? Number(region.records) || 0 : 0;
    const ratio = collectable > 0 ? Math.max(0, Math.min(1, covered / collectable)) : 0;
    return {
      name,
      key,
      records,
      offices: region ? Number(region.offices) || 0 : 0,
      covered,
      collectable,
      total,
      ratio,
      lit: records > 0,
      value: records > 0 ? round1(ratio * 100) : -1,
    };
  }

  function provinceRows() {
    const rows = [];
    let provinces = [];
    try {
      if (typeof PostmarkData !== 'undefined' && PostmarkData.getAllProvinces) {
        provinces = PostmarkData.getAllProvinces() || [];
      }
    } catch (e) { provinces = []; }

    provinces.forEach((province) => {
      const name = province && province.name;
      if (!name) return;
      const row = buildRow(name, name, profile.coverage.provinces, profile.regions.provinces);
      row.adcode = province.adcode ? String(province.adcode) : '';
      row.drillable = Boolean(row.adcode) && !isHmtProvince(name);
      rows.push(row);
    });
    return rows;
  }

  /** 某省的地市行：优先按省级地图里的区域名建行，保证与地图要素对得上 */
  function childCityRows(provinceName) {
    const rows = [];
    const seen = new Set();
    const prov = getProvince(provinceName);
    const mapName = prov && prov.adcode ? `province-${prov.adcode}` : '';
    let names = mapName && typeof GeoPoints !== 'undefined' && GeoPoints.mapFeatureNames
      ? GeoPoints.mapFeatureNames(mapName)
      : [];
    if (!names.length && prov && Array.isArray(prov.cities)) {
      names = prov.cities.map(c => clean(c && c.name)).filter(Boolean);
    }

    const prefix = provinceName + SEP;
    names.forEach((name) => {
      seen.add(name);
      rows.push(buildRow(name, prefix + name, profile.coverage.cities, profile.regions.cities));
    });

    // base 里有、地图上没有的地区也列出来（只进详情列表，地图上自然不显示）
    profile.coverage.cities.forEach((item, key) => {
      const text = String(key);
      if (!text.startsWith(prefix)) return;
      const name = text.slice(prefix.length);
      if (!name || seen.has(name)) return;
      seen.add(name);
      rows.push(buildRow(name, key, profile.coverage.cities, profile.regions.cities));
    });
    return rows;
  }

  /** 某市 / 区的县行：优先按市级地图里的区域名建行 */
  function childCountyRows(provinceName, cityName) {
    const rows = [];
    const seen = new Set();
    const mapName = mapCity ? `province-${mapCity.adcode}` : '';
    const names = mapName && typeof GeoPoints !== 'undefined' && GeoPoints.mapFeatureNames
      ? GeoPoints.mapFeatureNames(mapName)
      : [];

    const prefix = provinceName + SEP + cityName + SEP;
    names.forEach((name) => {
      seen.add(name);
      rows.push(buildRow(name, prefix + name, profile.coverage.counties, profile.regions.counties));
    });

    profile.coverage.counties.forEach((item, key) => {
      const text = String(key);
      if (!text.startsWith(prefix)) return;
      const name = text.slice(prefix.length);
      if (!name || seen.has(name)) return;
      seen.add(name);
      rows.push(buildRow(name, key, profile.coverage.counties, profile.regions.counties));
    });
    return rows;
  }

  function currentMapName() {
    if (mapLevel === 'city' && mapCity) return `province-${mapCity.adcode}`;
    if (mapLevel === 'province' && mapProvince) return `province-${mapProvince.adcode}`;
    return 'china';
  }

  function currentRows() {
    if (!profile) return [];
    if (mapLevel === 'city' && mapProvince && mapCity) {
      return childCountyRows(mapProvince.name, mapCity.name);
    }
    if (mapLevel === 'province' && mapProvince) {
      return childCityRows(mapProvince.name);
    }
    return provinceRows();
  }

  function buildMapOption(mapName, rows) {
    const dark = isDark();
    const data = rows.map(row => ({
      name: row.name,
      value: row.value,
      records: row.records,
      covered: row.covered,
      collectable: row.collectable,
    }));

    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'item',
        backgroundColor: dark ? '#1c2127' : '#ffffff',
        borderColor: dark ? '#333b44' : '#d8dee4',
        textStyle: { color: dark ? '#e6edf3' : '#1f2328', fontSize: 12 },
        formatter(params) {
          const d = params && params.data;
          if (!d || d.value == null) return esc(params.name);
          if (d.value < 0) return `${esc(params.name)}<br/>未点亮`;
          const pct = round1(Number(d.value));
          return `${esc(params.name)}<br/>记录 ${d.records} 条 · 网点 ${d.covered}/${d.collectable}（${pct}%）`;
        },
      },
      visualMap: {
        type: 'piecewise',
        pieces: mapPieces(),
        left: 12,
        bottom: 12,
        itemWidth: 14,
        itemHeight: 10,
        itemGap: 4,
        textStyle: { color: dark ? '#c9d1d9' : '#4a5259', fontSize: 11 },
      },
      series: [{
        type: 'map',
        map: mapName,
        roam: mapLevel !== 'nation',
        selectedMode: false,
        zoom: mapLevel === 'nation' ? 1.05 : 1,
        label: { show: false },
        itemStyle: {
          areaColor: dark ? '#2a3138' : '#eef1f3',
          borderColor: dark ? '#3a424b' : '#ffffff',
          borderWidth: 0.6,
        },
        emphasis: {
          label: { show: true, color: '#ffffff', fontSize: 11 },
          itemStyle: { areaColor: '#00991A' },
        },
        data,
      }],
    };
  }

  async function renderMap() {
    const el = $('ach-map');
    if (!el) return;
    if (!profile) {
      el.textContent = loading ? '正在评估…' : '还没有数据';
      return;
    }
    if (typeof echarts === 'undefined') {
      el.textContent = '图表库未加载';
      return;
    }
    if (typeof GeoPoints === 'undefined' || !GeoPoints.ensureChinaMap) {
      el.textContent = '地图组件未加载';
      return;
    }

    const token = ++mapToken;
    const mapName = currentMapName();
    let ok = false;
    if (mapLevel === 'nation') {
      ok = await GeoPoints.ensureChinaMap();
    } else if (mapLevel === 'province' && mapProvince) {
      ok = await GeoPoints.ensureProvinceMap(mapProvince.adcode);
    } else if (mapLevel === 'city' && mapCity) {
      ok = await GeoPoints.ensureProvinceMap(mapCity.adcode);
    }
    if (token !== mapToken) return;
    if (!ok) {
      // 图表已经画过时不要把容器清成纯文本（会连带销毁 canvas），只提示
      if (mapChart && !mapChart.isDisposed()) {
        setText('ach-map-tip', '地图数据加载失败');
      } else {
        el.textContent = '地图数据加载失败';
      }
      return;
    }
    if (!visible || activeTab !== 'map') return;

    if (!mapChart || mapChart.isDisposed()) {
      // 同一容器可能已经有实例（切 tab 与 renderAll 可能前后脚进来），先复用再 init
      const existing = typeof echarts.getInstanceByDom === 'function'
        ? echarts.getInstanceByDom(el)
        : null;
      mapChart = (existing && !existing.isDisposed())
        ? existing
        : echarts.init(el, null, {
          width: el.clientWidth || 720,
          height: el.clientHeight || 460,
        });
      mapChart.off('click');
      mapChart.on('click', (params) => {
        if (!params || !params.name) return;
        onRegionClick(params.name);
      });
    }

    // 换图（全国 ↔ 省 ↔ 市）时先清空，避免旧底图残留
    if (mapChartName && mapChartName !== mapName) mapChart.clear();
    mapChartName = mapName;

    const rows = currentRows();
    mapChart.setOption(buildMapOption(mapName, rows), true);
    mapChart.resize({ width: el.clientWidth || 720, height: el.clientHeight || 460 });

    updateMapChrome();
    renderMapDetail();

    const updated = profile.base.lastImportTime ? fmtDate(profile.base.lastImportTime) : '—';
    setText('ach-map-note', `按当前参考库，更新于 ${updated}。完成度按「可收集网点」算（剔除名称带（撤销）的网点；（暂停）等暂停类网点视为正常网点）；参考库更新后完成度可能下降，徽章不回收。`);
  }

  /** 点击地图上的区域：全国 → 下钻省份；省级 → 下钻地市；市级 → 选中区县 */
  async function onRegionClick(name) {
    if (mapLevel === 'nation') {
      const row = provinceRows().find(r => r.name === name);
      if (row && !row.drillable) {
        selectedProvince = name;
        renderMapDetail();
        return;
      }
      await drillToProvince(name);
      return;
    }
    if (mapLevel === 'province') {
      await pickCity(name);
      return;
    }
    selectedCounty = name;
    renderMapDetail();
  }

  async function drillToProvince(name) {
    const prov = getProvince(name);
    if (!prov || !prov.adcode) return;
    const ok = await GeoPoints.ensureProvinceMap(prov.adcode);
    if (!ok) {
      selectedProvince = name;
      renderMapDetail();
      if (window.showToast) window.showToast(`「${name}」的地图加载失败，请稍后重试。`, 'error');
      return;
    }
    mapLevel = 'province';
    mapProvince = { name, adcode: String(prov.adcode) };
    mapCity = null;
    selectedProvince = name;
    selectedCity = '';
    selectedCounty = '';
    await renderMap();
  }

  /** 省级视图点地市：有区县地图就下钻，没有就只选中（直辖市本身已到区县一级） */
  async function pickCity(name) {
    if (isMunicipality(mapProvince.name)) {
      selectedCity = name;
      renderMapDetail();
      return;
    }
    const parentMap = `province-${mapProvince.adcode}`;
    const region = (typeof GeoPoints !== 'undefined' && GeoPoints.regionByRegionName)
      ? GeoPoints.regionByRegionName(parentMap, name)
      : null;
    if (!region || !region.adcode) {
      selectedCity = name;
      renderMapDetail();
      return;
    }
    const ok = await GeoPoints.ensureProvinceMap(region.adcode);
    if (!ok) {
      selectedCity = name;
      renderMapDetail();
      setText('ach-map-tip', `「${name}」暂无区县地图，显示市级数据`);
      return;
    }
    mapLevel = 'city';
    mapCity = { name: region.name, adcode: String(region.adcode) };
    selectedCity = region.name;
    selectedCounty = '';
    await renderMap();
  }

  async function drillUp() {
    if (mapLevel === 'city') {
      mapLevel = 'province';
      mapCity = null;
      selectedCounty = '';
    } else if (mapLevel === 'province') {
      mapLevel = 'nation';
      mapProvince = null;
      selectedProvince = '';
    } else {
      return;
    }
    await renderMap();
  }

  function updateMapChrome() {
    const back = $('ach-map-back');
    if (back) back.hidden = mapLevel === 'nation';

    const crumb = $('ach-map-crumb');
    if (crumb) {
      const parts = ['全国'];
      if (mapProvince) parts.push(mapProvince.name);
      if (mapCity) parts.push(mapCity.name);
      crumb.textContent = parts.join(' › ');
    }

    const tip = $('ach-map-tip');
    if (tip) {
      let text = '';
      if (mapLevel === 'nation') text = '点击省份下钻';
      else if (mapLevel === 'province') {
        text = isMunicipality(mapProvince.name) ? '点击区县查看详情' : '点击地市查看区县';
      } else if (mapLevel === 'city') text = '点击区县查看详情';
      tip.textContent = text;
    }
  }

  function nextTargetFor(rows) {
    let best = null;
    rows.forEach((row) => {
      if (!row.collectable || !row.records || row.ratio >= 1) return;
      if (!best || row.ratio > best.ratio) best = row;
    });
    return best;
  }

  function targetText(row) {
    if (!row) return '暂无进行中的地区';
    return `${row.name} ${pctText(row.ratio)}（还差 ${Math.max(0, row.collectable - row.covered)} 个）`;
  }

  function selectedName() {
    if (mapLevel === 'city') return selectedCounty;
    if (mapLevel === 'province') return selectedCity;
    return selectedProvince;
  }

  function ensureSelection(rows) {
    const name = selectedName();
    if (name && rows.some(row => row.name === name)) return;
    const lit = rows.filter(row => row.lit).sort((a, b) => b.ratio - a.ratio);
    const pick = lit.length ? lit[0].name : (rows.length ? rows[0].name : '');
    if (mapLevel === 'city') selectedCounty = pick;
    else if (mapLevel === 'province') selectedCity = pick;
    else selectedProvince = pick;
  }

  function renderMapDetail() {
    const box = $('ach-map-detail');
    if (!box) return;
    if (!profile) return;

    const rows = currentRows();
    ensureSelection(rows);
    const name = selectedName();
    const row = rows.find(r => r.name === name) || null;
    if (!row) {
      box.innerHTML = '<p class="ach-empty">还没有点亮任何地区。</p>';
      return;
    }

    // 已点亮的市 / 县：按当前层级分别统计
    let cityCount = 0;
    let countyCount = 0;
    const scopeProvince = mapLevel === 'nation' ? row.name : (mapProvince ? mapProvince.name : '');
    if (scopeProvince) {
      profile.regions.cities.forEach((item, key) => {
        if (item && item.records > 0 && key.split(SEP)[0] === scopeProvince) cityCount++;
      });
      profile.regions.counties.forEach((item, key) => {
        if (item && item.records > 0 && key.split(SEP)[0] === scopeProvince) countyCount++;
      });
    }

    const levelLabel = mapLevel === 'city' ? '县' : (mapLevel === 'province' ? '市' : '省');
    const litChildren = rows.filter(r => r.lit).length;
    const target = nextTargetFor(rows);
    // 直辖市的市级单位就是区县，写「市」会别扭
    const cityWord = isMunicipality(row.name) ? '区' : '市';

    const list = rows
      .filter(r => r.collectable > 0 || r.lit)
      .sort((a, b) => (b.ratio - a.ratio)
        || (b.records - a.records)
        || a.name.localeCompare(b.name, 'zh-Hans-CN'))
      .slice(0, 8);

    box.innerHTML = `
      <h3 class="ach-map-title">${esc(row.name)}</h3>
      <dl class="ach-map-stats">
        <dt>记录</dt><dd>${fmtNum(row.records)} 条</dd>
        <dt>不同网点</dt><dd>${fmtNum(row.offices)} 个</dd>
        <dt>覆盖</dt><dd>${fmtNum(row.covered)} / ${fmtNum(row.collectable)} 个（参考库 ${fmtNum(row.total)} 个）</dd>
        <dt>完成度</dt><dd>${pctText(row.ratio)}</dd>
        <dt>已点亮</dt><dd>${mapLevel === 'nation'
          ? `${cityCount} ${cityWord} · ${countyCount} 县`
          : `${litChildren} / ${rows.length} 个${levelLabel}`}</dd>
      </dl>
      <p class="ach-map-next">下一个目标：${esc(targetText(target))}</p>
      <h4 class="ach-map-sub">${levelLabel}级完成度</h4>
      <div class="ach-map-list">
        ${list.length
          ? list.map(item => `
            <button type="button" data-region="${escAttr(item.name)}"${item.name === name ? ' class="is-active"' : ''}>
              <span>${esc(item.name)}</span>
              <em>${pctText(item.ratio)}</em>
            </button>`).join('')
          : '<p class="ach-empty">暂无可比较的地区。</p>'}
      </div>
    `;

    box.querySelectorAll('[data-region]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const region = btn.dataset.region;
        if (mapLevel === 'nation') {
          const hit = provinceRows().find(r => r.name === region);
          if (hit && !hit.drillable) {
            selectedProvince = region;
            renderMapDetail();
            return;
          }
          drillToProvince(region);
        } else if (mapLevel === 'province') {
          pickCity(region);
        } else {
          selectedCounty = region;
          renderMapDetail();
        }
      });
    });
  }

  // ============================================================
  // 收藏总结保留 year 入口，兼容统计页按年份跳转。
  function renderYear() {
    if (!visible || !profile || activeTab !== 'year') return;
    CollectionStory.show(profile, yearValue);
  }
  // tab 切换
  // ============================================================
  function selectTab(key, deferRender = false) {
    if (!TABS.includes(key)) key = 'year';
    activeTab = key;
    if (key !== 'year') CollectionStory.hide();

    document.querySelectorAll('#achievements-tabs .stat-tab').forEach((tab) => {
      const on = tab.dataset.achTab === key;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('#achievements-tabs .stat-tab-panel').forEach((panel) => {
      const on = panel.dataset.achPanel === key;
      panel.classList.toggle('is-active', on);
      panel.setAttribute('aria-hidden', on ? 'false' : 'true');
    });

    if (deferRender) return;
    if (key === 'map') {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => renderMap());
      else renderMap();
    } else if (key === 'year') {
      renderYear();
    }
  }

  // ============================================================
  // 事件
  // ============================================================
  async function reevaluate() {
    const btn = $('btn-achievements-reeval');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '评估中…';
    }
    try {
      const result = await Achievements.evaluateNow({});
      if (result && result.profile) {
        profile = result.profile;
        measures = Achievements.measureAll(profile);
      } else {
        await ensureProfile(true);
      }
      renderAll();
      updateDot();
    } catch (e) {
      console.error('[Achievements] 重新评估失败:', e);
      if (window.showToast) window.showToast('重新评估失败，请稍后再试。', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '重新评估';
      }
    }
  }

  function bind() {
    if (bound) return;
    bound = true;

    document.querySelectorAll('#achievements-tabs .stat-tab').forEach((tab) => {
      tab.addEventListener('click', () => selectTab(tab.dataset.achTab));
    });

    const stateBox = $('ach-filter-state');
    if (stateBox) {
      stateBox.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ach-state]');
        if (!btn) return;
        filterState = btn.dataset.achState;
        renderFilters();
        renderWall();
      });
    }

    const catBox = $('ach-filter-cat');
    if (catBox) {
      catBox.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ach-cat]');
        if (!btn) return;
        filterCategory = btn.dataset.achCat;
        renderFilters();
        renderWall();
      });
    }

    const yearSelect = $('ach-year');
    if (yearSelect) {
      yearSelect.addEventListener('change', () => {
        yearValue = yearSelect.value;
        renderYear();
      });
    }

    const reevalBtn = $('btn-achievements-reeval');
    if (reevalBtn) reevalBtn.addEventListener('click', reevaluate);

    const backBtn = $('ach-map-back');
    if (backBtn) backBtn.addEventListener('click', () => { drillUp(); });

    const posterBtn = $('ach-year-poster');
    if (posterBtn) posterBtn.addEventListener('click', () => CollectionStory.save(false));

    if (!themeBound) {
      themeBound = true;
      window.addEventListener('postmark-theme-changed', () => {
        if (visible && activeTab === 'map') renderMap();
      });
      window.addEventListener('resize', () => {
        if (visible && activeTab === 'map' && mapChart && !mapChart.isDisposed()) {
          mapChart.resize();
        }
      });
    }
  }

  // ============================================================
  // 渲染入口
  // ============================================================
  function renderAll() {
    renderFilters();
    renderSummary();
    renderWall();
    if (activeTab === 'map') renderMap();
    else if (activeTab === 'year') renderYear();
  }

  function updateDot() {
    const dot = $('achievements-dot');
    if (!dot) return;
    const n = Achievements.unseenCount();
    dot.hidden = n === 0;
    dot.textContent = n > 9 ? '9+' : String(n);
  }

  return {
    async show(opts) {
      const options = opts || {};
      const requestedYear = options.year ? String(options.year) : '';
      activeTab = TABS.includes(options.tab) ? options.tab : 'year';
      yearValue = requestedYear;

      visible = true;
      const page = $('achievements-page');
      if (page) page.hidden = false;
      document.body.classList.add('ach-open');
      // 覆盖层绝对定位在 #app-content 里：先把内容区滚回顶部，否则会跟着旧滚动位置错位
      const content = $('app-content');
      if (content) {
        contentScrollTop = content.scrollTop;
        content.scrollTop = 0;
      }

      bind();
      Achievements.markSeen();
      updateDot();
      selectTab(activeTab, true);
      await ensureProfile(true, true);
      if (!visible) return;

      renderAll();
      // 评估过程中可能又解锁了新的，页面上已经能看到，一并标为已读
      Achievements.markSeen();
      updateDot();
    },

    hide() {
      visible = false;
      CollectionStory.hide();
      const page = $('achievements-page');
      if (page) page.hidden = true;
      document.body.classList.remove('ach-open');
      const content = $('app-content');
      if (content) content.scrollTop = contentScrollTop;
      const el = $('ach-map');
      const chart = mapChart
        || (el && typeof echarts !== 'undefined' && typeof echarts.getInstanceByDom === 'function'
          ? echarts.getInstanceByDom(el)
          : null);
      if (chart && !chart.isDisposed()) chart.dispose();
      mapChart = null;
      mapChartName = '';
    },

    /** 数据变化时调用：页面可见才重算 */
    async refresh() {
      if (!visible) return;
      await ensureProfile(true);
      if (!visible) return;
      renderAll();
      Achievements.markSeen();
      updateDot();
    },

    updateDot,
    isVisible() {
      return visible;
    },
  };
})();
