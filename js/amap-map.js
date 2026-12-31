/**
 * 高德地图底图（官方 JS API 2.0）
 * ================================
 * 「网点分布」页的第三种底图。点位 / 筛选 / 选中 / 下钻的数据口径与内置地图、
 * OpenStreetMap 完全一致，这里只负责把同一份点位画到高德地图上：
 *
 *   - 脚本按需动态加载（https://webapi.amap.com/maps?v=2.0&key=...），
 *     加载前先挂 window._AMapSecurityConfig，失败或 10 秒超时返回错误，
 *     由调用方提示并退回内置底图；
 *   - 点位用 AMap.CircleMarker，按条数取颜色 / 半径，真实点位与
 *     「城市中心估算」点位用不同配色；
 *   - 悬停浮层用挂在 body 上的自定义 DOM，位置固定在点位正上方，
 *     不会被侧栏 / 卡片裁掉；点击点位把原始 point 交给调用方复用选中逻辑；
 *   - 省级边界走 AMap.DistrictSearch（level: country, subdistrict: 1），
 *     画成透明多边形，点击后由调用方执行下钻（map.setBounds 由本模块完成）。
 *   - 另外提供 suggestKeyword() / searchPostOffice()：按记录里的省 / 市 / 区县
 *     + 搜索词（默认网点名称；假邮局默认加「中国邮政储蓄银行」），
 *     用 AMap.PlaceSearch（优先）和 AMap.Geocoder（兜底）找候选坐标，
 *     只返回候选、不写记录，供「定位」弹窗人工确认后填入。
 *
 * 坐标：11185 的坐标与高德同为 GCJ-02，这里不做任何基准换算。
 *
 * Key 只存本机设置表（数据库可用时在 settings 表，回退模式在 localStorage；
 * 不写进代码或任何提交文件；设置弹窗复用 index.html 里的 .modal-overlay 样式。
 * 设置入口放在「关于」页的小字链接里，主界面（网点分布工具栏）不常驻按钮；
 * 首次选高德且未配置时仍会自动弹一次。
 *
 * 依赖: AMap（运行时加载）、ChartTheme（取当前主题色）、showToast / Dialog（可选）
 */

const AmapMap = (function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const KEY_STORAGE = 'postmark_amap_js_key';
  const SECURITY_STORAGE = 'postmark_amap_security_code';
  const SCRIPT_ID = 'amap-jsapi-script';
  /** 脚本下载超时（需求要求 10 秒） */
  const LOAD_TIMEOUT = 10000;
  /** 地图实例渲染完成超时：超时基本等于 Key / 白名单 / 网络有问题 */
  const MAP_READY_TIMEOUT = 10000;

  /** 全国视图范围：与 DataV 全国 GeoJSON 的经纬度范围大致对齐，避免被南海诸岛拉得太远 */
  const NATION_BOUNDS = [[73.5, 17.5], [135.1, 53.6]];
  const NATION_CENTER = [104.2, 35.6];
  const NATION_ZOOM = 4;

  /** 高德返回的错误码 / 提示：命中就当作 Key 不可用 */
  const AUTH_ERROR_RE = /INVALID_USER_KEY|INVALID_USER_SCODE|USERKEY_PLAT_NOMATCH|INVALID_USER_DOMAIN|INVALID_USER_SIGNATURE|INVALID_USER_CODE|USER_KEY_RECYCLED|用户密钥|用户key|key.{0,12}(无效|错误|过期|不合法)/i;

  let map = null;
  let canvasEl = null;
  let statusEl = null;
  let tooltipEl = null;

  let markers = [];
  let polygons = [];
  /** 省名 → AMap.Bounds，点省份下钻时用来 setBounds */
  const provinceBounds = new Map();

  let nationReady = false;
  let districtPromise = null;
  let loadPromise = null;
  let mountPromise = null;
  /** 每次销毁 / 重建都 +1，用来丢弃过期的异步回调 */
  let mountToken = 0;

  let lastRegion = null;
  let lastRegionKey = '\u0000';
  let appliedTheme = '';
  let suppressBlank = false;

  let callbacks = { onSelect: null, onBlank: null, onDrill: null, onFatal: null };

  // 设置弹窗状态
  let settingsInited = false;
  let settingsOpen = false;
  let settingsResolve = null;
  let settingsPromise = null;
  let prevOverflow = '';

  /** 高德在 Key 无效时会调用原生 alert；挂载期间临时拦下，文字并进失败提示 */
  let alertCapture = null;

  function beginAlertCapture() {
    if (alertCapture) return;
    alertCapture = { native: window.alert, messages: [] };
    window.alert = (message) => {
      const text = String(message == null ? '' : message).trim();
      if (text) alertCapture.messages.push(text);
    };
  }

  function endAlertCapture() {
    if (!alertCapture) return;
    try { window.alert = alertCapture.native; } catch (e) { /* 忽略 */ }
    alertCapture = null;
  }

  function capturedAlertText() {
    if (!alertCapture || !alertCapture.messages.length) return '';
    return alertCapture.messages.join(' / ');
  }

  // ============================================================
  // Key 配置（只存本机）
  // ============================================================
  function getConfig() {
    let key = '';
    let security = '';
    try {
      // P0-A：数据库模式下读 settings 表；密钥只存在本机（PostmarkDB 不会把它传给备份）
      key = String(window.PostmarkDB.getPref(KEY_STORAGE) || '').trim();
      security = String(window.PostmarkDB.getPref(SECURITY_STORAGE) || '').trim();
    } catch (e) { /* 隐私模式读不到就当没配置 */ }
    return { key, security };
  }

  function saveConfig(key, security) {
    try {
      window.PostmarkDB.setPref(KEY_STORAGE, String(key || '').trim());
      window.PostmarkDB.setPref(SECURITY_STORAGE, String(security || '').trim());
    } catch (e) { /* 隐私模式忽略 */ }
  }

  function clearConfig() {
    try {
      window.PostmarkDB.setPref(KEY_STORAGE, null);
      window.PostmarkDB.setPref(SECURITY_STORAGE, null);
    } catch (e) { /* 隐私模式忽略 */ }
  }

  function hasConfig() {
    return Boolean(getConfig().key);
  }

  /** 配置指纹：设置弹窗关闭后据此判断 Key 有没有变 */
  function configSignature() {
    const cfg = getConfig();
    return `${cfg.key}\u0000${cfg.security}`;
  }

  // ============================================================
  // 设置弹窗
  // ============================================================
  function setSettingsHint(text, isError) {
    const el = $('amap-settings-hint');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('is-error', Boolean(isError));
  }

  function initSettings() {
    if (settingsInited) return;
    settingsInited = true;

    const overlay = $('amap-settings-overlay');
    if (!overlay) return;

    const closeBtn = $('amap-settings-close');
    const cancelBtn = $('amap-settings-cancel');
    const saveBtn = $('amap-settings-save');
    const clearBtn = $('amap-settings-clear');
    const keyInput = $('amap-key-input');
    const securityInput = $('amap-security-input');

    if (closeBtn) closeBtn.addEventListener('click', () => closeSettings(false));
    if (cancelBtn) cancelBtn.addEventListener('click', () => closeSettings(false));
    if (saveBtn) saveBtn.addEventListener('click', saveSettings);
    if (clearBtn) clearBtn.addEventListener('click', clearSettings);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeSettings(false);
    });

    [keyInput, securityInput].forEach((input) => {
      if (!input) return;
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveSettings();
        }
      });
    });

    // Esc 关闭：捕获阶段拦下，避免同一次按键继续传给别的弹窗
    document.addEventListener('keydown', (e) => {
      if (!settingsOpen || e.key !== 'Escape') return;
      e.stopPropagation();
      closeSettings(false);
    }, true);
  }

  /**
   * 打开 Key 设置弹窗。
   * @returns {Promise<boolean>} 用户是否保存了一份可用的 Key（清除 / 取消为 false）
   */
  function openSettings() {
    initSettings();
    const overlay = $('amap-settings-overlay');
    if (!overlay) return Promise.resolve(false);
    if (settingsOpen) return settingsPromise;

    const cfg = getConfig();
    const keyInput = $('amap-key-input');
    const securityInput = $('amap-security-input');
    if (keyInput) keyInput.value = cfg.key;
    if (securityInput) securityInput.value = cfg.security;
    setSettingsHint('Key 只保存在本机浏览器存储里，不会写进项目文件。');

    prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    overlay.classList.add('active');
    settingsOpen = true;
    if (keyInput) setTimeout(() => keyInput.focus(), 30);

    settingsPromise = new Promise((resolve) => { settingsResolve = resolve; });
    return settingsPromise;
  }

  function closeSettings(saved) {
    const overlay = $('amap-settings-overlay');
    if (overlay) overlay.classList.remove('active');
    if (settingsOpen) document.body.style.overflow = prevOverflow || '';
    settingsOpen = false;

    const resolve = settingsResolve;
    settingsResolve = null;
    settingsPromise = null;
    if (resolve) resolve(Boolean(saved));
  }

  function saveSettings() {
    const keyInput = $('amap-key-input');
    const securityInput = $('amap-security-input');
    const key = keyInput ? keyInput.value.trim() : '';
    const security = securityInput ? securityInput.value.trim() : '';

    if (!key) {
      setSettingsHint('请填写「Web 端（JS API）」类型的 Key。', true);
      if (keyInput) keyInput.focus();
      return;
    }
    if (/\s/.test(key)) {
      setSettingsHint('Key 里不能有空格。', true);
      return;
    }

    const before = configSignature();
    saveConfig(key, security);
    // Key 变了才作废已加载的脚本和实例；原样保存不动正在显示的地图
    if (before !== configSignature()) resetEngine();
    refreshKeyState();
    closeSettings(true);
  }

  function clearSettings() {
    const before = configSignature();
    clearConfig();
    const keyInput = $('amap-key-input');
    const securityInput = $('amap-security-input');
    if (keyInput) keyInput.value = '';
    if (securityInput) securityInput.value = '';
    setSettingsHint('已清除本机保存的 Key。');
    if (before !== configSignature()) resetEngine();
    refreshKeyState();
  }

  // ============================================================
  // 入口（关于页里的小字链接，主界面不放常驻按钮）
  // ============================================================
  function refreshKeyState() {
    const el = $('amap-key-state');
    if (!el) return;
    el.textContent = hasConfig() ? '已配置' : '未配置';
  }

  async function openSettingsFromAbout() {
    const before = configSignature();
    const saved = await openSettings();
    refreshKeyState();
    if (before === configSignature()) return;
    // 「关于」是覆盖层，网点分布页可能还开着：交给它处理重建 / 回退
    if (window.OfficeMapPage && typeof window.OfficeMapPage.handleAmapConfigChanged === 'function') {
      window.OfficeMapPage.handleAmapConfigChanged(saved);
    }
  }

  function initEntry() {
    const btn = $('btn-amap-key-settings');
    if (!btn || btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', openSettingsFromAbout);
    refreshKeyState();
  }

  // ============================================================
  // 脚本加载
  // ============================================================
  /** 丢掉已加载的脚本 / 全局对象（换 Key 或强制重试时用） */
  function resetEngine() {
    destroy();
    loadPromise = null;
    const script = document.getElementById(SCRIPT_ID);
    if (script && script.parentNode) script.parentNode.removeChild(script);
    try { delete window.AMap; } catch (e) { window.AMap = undefined; }
  }

  /**
   * 按需加载高德 JS API。
   * @returns {Promise<{ok:boolean, message?:string}>}
   */
  function ensureLoaded() {
    if (window.AMap && typeof window.AMap.Map === 'function') {
      return Promise.resolve({ ok: true });
    }
    if (loadPromise) return loadPromise;

    const cfg = getConfig();
    if (!cfg.key) {
      return Promise.resolve({ ok: false, message: '还没有配置高德 JS API Key。' });
    }

    const promise = new Promise((resolve) => {
      const old = document.getElementById(SCRIPT_ID);
      if (old && old.parentNode) old.parentNode.removeChild(old);
      try { delete window.AMap; } catch (e) { window.AMap = undefined; }

      // 安全密钥必须在脚本执行前挂到 window 上（官方要求）
      if (cfg.security) {
        window._AMapSecurityConfig = { securityJsCode: cfg.security };
      } else {
        try { delete window._AMapSecurityConfig; } catch (e) { window._AMapSecurityConfig = undefined; }
      }

      const script = document.createElement('script');
      script.id = SCRIPT_ID;
      script.async = true;
      script.charset = 'utf-8';
      // 页面全局是 no-referrer（为了 17TRACK 的接口），而高德的域名白名单通常要看
      // Referer；这里只对这一个脚本放开到「仅来源」，不改变页面其它请求的策略。
      script.referrerPolicy = 'origin';
      script.src = 'https://webapi.amap.com/maps?v=2.0'
        + `&key=${encodeURIComponent(cfg.key)}`
        + '&plugin=AMap.DistrictSearch';

      let settled = false;
      let timer = 0;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        // 失败时不缓存，下次可以重试
        if (!result.ok && loadPromise === promise) loadPromise = null;
        resolve(result);
      };
      timer = setTimeout(() => {
        finish({ ok: false, message: '脚本加载超时（10 秒），请检查网络或代理。' });
      }, LOAD_TIMEOUT);

      script.onload = () => {
        if (window.AMap && typeof window.AMap.Map === 'function') {
          finish({ ok: true });
        } else {
          finish({
            ok: false,
            message: '脚本已加载，但高德地图对象没有初始化（通常是 Key 无效、类型不是「Web 端（JS API）」，或被域名白名单拒绝）。',
          });
        }
      };
      script.onerror = () => {
        finish({ ok: false, message: '脚本下载失败，请检查网络、代理，或 Key 是否被拦截。' });
      };

      document.head.appendChild(script);
    });

    loadPromise = promise;
    return loadPromise;
  }

  // ============================================================
  // 服务：按网点名称查高德 POI / 地理编码（不创建地图实例）
  // ------------------------------------------------------------
  // 「定位」弹窗在记录详情里也能打开，不一定进过网点分布页，
  // 所以这里单独保证脚本与插件就位，不依赖 AmapMap.mount()。
  // ============================================================
  function ensurePlugins(names) {
    const list = (Array.isArray(names) ? names : [names]).filter(Boolean);
    const missing = () => list.filter((name) => {
      const cls = name.split('.').pop();
      return !window.AMap || typeof window.AMap[cls] !== 'function';
    });
    if (missing().length === 0) return Promise.resolve(true);

    return new Promise((resolve, reject) => {
      if (!window.AMap || typeof window.AMap.plugin !== 'function') {
        reject(new Error('高德插件加载器不可用'));
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('高德插件加载超时'));
      }, LOAD_TIMEOUT);

      window.AMap.plugin(list, () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const stillMissing = missing();
        if (stillMissing.length) reject(new Error(`高德插件未加载：${stillMissing.join('、')}`));
        else resolve(true);
      });
    });
  }

  /**
   * 只加载高德脚本与查询插件，不创建地图。
   * @returns {Promise<{ok:boolean, message?:string}>}
   */
  async function ensureService() {
    if (!hasConfig()) {
      return { ok: false, message: '还没有配置高德 JS API Key，可在「关于」页设置。' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: false, message: '当前网络未连接，无法使用高德查询。' };
    }

    beginAlertCapture();
    try {
      const loaded = await ensureLoaded();
      if (!loaded.ok) return withCapturedAlert(loaded);
      await ensurePlugins(['AMap.PlaceSearch', 'AMap.Geocoder']);
      return { ok: true };
    } catch (e) {
      let message = String((e && e.message) || e || '高德服务加载失败');
      const captured = capturedAlertText();
      if (captured && !message.includes(captured)) message += `（高德提示：${captured}）`;
      return {
        ok: false,
        message: AUTH_ERROR_RE.test(message)
          ? `高德服务加载失败：${message}（检查 Key 类型、安全密钥与域名白名单）`
          : `高德服务加载失败：${message}`,
      };
    } finally {
      endAlertCapture();
    }
  }

  function serviceErrorText(result, fallback) {
    const info = String((result && result.info) || '');
    const infocode = String((result && result.infocode) || '');
    const detail = [info, infocode].filter(Boolean).join(' / ');
    if (/DAILY_QUERY_OVER_LIMIT|OVER_QPS_LIMIT|ACCESS_TOO_FREQUENT|QUOTA|LIMIT/i.test(detail)) {
      return '高德查询次数已达上限或过于频繁，请稍后再试。';
    }
    if (AUTH_ERROR_RE.test(detail)) {
      return `高德拒绝查询：${detail}（检查 Key 类型、安全密钥与域名白名单）`;
    }
    return detail ? `${fallback}：${detail}` : fallback;
  }

  function lngLatOf(location) {
    if (!location) return null;
    const lng = typeof location.getLng === 'function' ? location.getLng() : Number(location.lng);
    const lat = typeof location.getLat === 'function' ? location.getLat() : Number(location.lat);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    return { lng, lat };
  }

  /** 去掉「中国邮政」「XX邮政支局」这类前后缀，留下可用于比对的核心名称 */
  function coreName(name) {
    return String(name == null ? '' : name)
      .replace(/（[^）]*）|\([^)]*\)/g, '')
      .replace(/中国邮政集团公司?|中国邮政|邮政集团公司?/g, '')
      .replace(/邮政支局|邮政局|邮政所|邮电所|邮局|支局|营业所|营业厅|投递部|代办所|服务点/g, '')
      .replace(/\s+/g, '')
      .trim();
  }

  function nameScore(recordName, poiName) {
    const fullRecord = String(recordName || '').replace(/\s+/g, '');
    const fullPoi = String(poiName || '').replace(/\s+/g, '');
    if (!fullRecord || !fullPoi) return 0;

    const recordCore = coreName(recordName) || fullRecord;
    const poiCore = coreName(poiName) || fullPoi;

    if (fullPoi === fullRecord || poiCore === recordCore) return 3;
    if (fullPoi.includes(fullRecord) || fullRecord.includes(fullPoi)) return 3;
    if (recordCore.length >= 2
      && (poiCore.includes(recordCore) || recordCore.includes(poiCore))) return 2;
    return 0;
  }

  function rankPois(pois, record, options) {
    const allowBank = Boolean(options && options.allowBank);
    const recordName = record && record.postOffice;
    const city = String((record && record.city) || '').replace(/[市]$/, '');
    const district = String((record && record.district) || '').replace(/[区县市旗]$/, '');
    const seen = new Set();
    const out = [];

    (pois || []).forEach((poi) => {
      const pos = lngLatOf(poi && poi.location);
      if (!pos) return;

      const poiName = String((poi && poi.name) || '');
      // ATM / 自助设备始终不要；储蓄银行只在假邮局（或用户主动搜银行）时保留，
      // 因为不少假邮局实际就设在邮政储蓄银行营业所里。
      if (/ATM|自助/.test(poiName)) return;
      const isBank = /储蓄银行|银行/.test(poiName);
      if (isBank && !allowBank) return;

      let score = nameScore(recordName, poiName);
      // 银行 POI 常写成「中国邮政储蓄银行XX支行」，名称里可能带括号，
      // nameScore 的 coreName 会去掉括号内容；这里再用原串兜一层。
      if (score <= 0 && isBank && allowBank) {
        const recordCore = coreName(recordName);
        const poiFull = poiName.replace(/\s+/g, '');
        if (recordCore && recordCore.length >= 2 && poiFull.includes(recordCore)) score = 2;
      }
      if (score <= 0) return;

      const adname = String((poi && poi.adname) || '');
      const cityname = String((poi && poi.cityname) || '');
      if (district && adname
        && (adname.includes(district) || district.includes(adname.replace(/[区县市旗]$/, '')))) {
        score += 1;
      }
      if (city && cityname
        && (cityname.includes(city) || city.includes(cityname.replace(/[市]$/, '')))) {
        score += 1;
      }

      const key = `${pos.lng.toFixed(6)}|${pos.lat.toFixed(6)}`;
      if (seen.has(key)) return;
      seen.add(key);

      out.push({
        name: String((poi && poi.name) || '未命名 POI'),
        address: String((poi && poi.address) || ''),
        lng: pos.lng,
        lat: pos.lat,
        distance: Number(poi && poi.distance) || 0,
        source: 'poi',
        kind: isBank ? 'bank' : 'poi',
        score,
      });
    });

    out.sort((a, b) => (b.score - a.score) || (a.distance - b.distance));
    return out;
  }

  function searchPoi(keyword, city) {
    return new Promise((resolve, reject) => {
      let search = null;
      try {
        search = new window.AMap.PlaceSearch({
          city: city || '',
          citylimit: Boolean(city),
          pageSize: 10,
          pageIndex: 1,
          extensions: 'all',
        });
      } catch (e) {
        reject(e);
        return;
      }
      search.search(keyword, (status, result) => {
        if (status === 'complete' || status === 'no_data') {
          const pois = (result && result.poiList && result.poiList.pois) || [];
          resolve(pois);
          return;
        }
        reject(new Error(serviceErrorText(result, '高德 POI 搜索失败')));
      });
    });
  }

  function geocodeAddress(address, city) {
    return new Promise((resolve, reject) => {
      let geocoder = null;
      try {
        geocoder = new window.AMap.Geocoder({ city: city || '' });
      } catch (e) {
        reject(e);
        return;
      }
      geocoder.getLocation(address, (status, result) => {
        if (status === 'no_data') {
          resolve(null);
          return;
        }
        if (status !== 'complete') {
          reject(new Error(serviceErrorText(result, '高德地理编码失败')));
          return;
        }
        const first = result && result.geocodes && result.geocodes[0];
        const pos = lngLatOf(first && first.location);
        if (!first || !pos) {
          resolve(null);
          return;
        }
        resolve({
          name: String(first.formattedAddress || address),
          address: String(first.formattedAddress || ''),
          lng: pos.lng,
          lat: pos.lat,
          distance: 0,
          source: 'geocode',
          level: String(first.level || ''),
        });
      });
    });
  }

  /**
   * 高德搜索词的默认值。
   * 普通网点用网点名称；假邮局默认在核心名称前加「中国邮政储蓄银行」，
   * 因为这类点位在高德里常常登记为储蓄银行营业所，直接搜「XX邮政所」找不到。
   * @param {object} record
   * @returns {string}
   */
  function suggestKeyword(record) {
    const name = String((record && record.postOffice) || '').trim();
    if (!name) return '';
    if (record && record.status === 'fake' && !/储蓄银行/.test(name)) {
      const core = coreName(name) || name;
      return `中国邮政储蓄银行${core}`;
    }
    return name;
  }

  // ============================================================
  // 路线规划：一段路 + 一种方式 → 统一的步骤列表
  // ------------------------------------------------------------
  // 高德四种方式的返回结构互不相同，这里统一成
  //   { ok, minutes, distance, cost, segments:[{ kind, line, from, to, stops, minutes, distance, first, last, text }] }
  // 失败返回 { ok:false, message }，由调用方决定是否退回估算。
  // 注意：公交规划必须带 city，跨城段会失败。
  // ============================================================
  const ROUTE_PLUGINS = {
    transit: 'AMap.Transfer',
    drive: 'AMap.Driving',
    walk: 'AMap.Walking',
    bike: 'AMap.Riding',
  };
  const ROUTE_KINDS = {
    WALK: '步行', BUS: '公交', SUBWAY: '地铁', RAILWAY: '铁路', TAXI: '出租', DRIVE: '驾车', RIDE: '骑行',
  };
  const ROUTE_TIMEOUT = 20000;
  const ROUTE_STEP_LIMIT = 14;

  /** 高德给的首末班是 "0600" 这种紧凑写法 */
  function compactClock(value) {
    const digits = String(value == null ? '' : value).replace(/\D/g, '');
    if (digits.length < 4) return '';
    return `${digits.slice(0, 2)}:${digits.slice(2, 4)}`;
  }

  function secondsToMinutes(seconds) {
    const n = Number(seconds);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.max(0, Math.round(n / 60));
  }

  /** 公交/步行混合方案：segments 里每段可能是步行、公交、地铁、铁路 */
  function segmentsOfTransfer(plan) {
    return (plan.segments || []).map((seg) => {
      const transit = seg.transit || {};
      const line = (transit.lines && transit.lines[0]) || transit.line || null;
      const code = String(seg.transit_mode || (seg.walking ? 'WALK' : '')).toUpperCase();
      const kind = ROUTE_KINDS[code] || (code ? code : '路段');
      const out = {
        kind,
        line: String((line && line.name) || ''),
        from: String((transit.on_station && transit.on_station.name) || ''),
        to: String((transit.off_station && transit.off_station.name) || ''),
        stops: Number(transit.via_num) || 0,
        minutes: secondsToMinutes(seg.time),
        distance: Number(seg.distance) || 0,
        first: compactClock(line && line.stime),
        last: compactClock(line && line.etime),
        text: '',
      };
      if (code === 'WALK' || code === 'TAXI') {
        out.line = '';
        out.from = '';
        out.to = '';
      }
      return out;
    }).filter((seg) => seg.minutes != null || seg.distance || seg.line);
  }

  /** 驾车 / 步行 / 骑行：routes[0] 里是一串动作 */
  function segmentsOfRoute(route, label) {
    const steps = route.steps || route.rides || [];
    return steps.slice(0, ROUTE_STEP_LIMIT).map((step) => ({
      kind: label,
      line: '',
      from: '',
      to: '',
      stops: 0,
      minutes: secondsToMinutes(step.time),
      distance: Number(step.distance) || 0,
      first: '',
      last: '',
      text: String(step.instruction || '').trim(),
    }));
  }

  /**
   * 规划一段路。
   * @param {{latitude:number, longitude:number, city?:string}} from
   * @param {{latitude:number, longitude:number, city?:string}} to
   * @param {'walk'|'bike'|'transit'|'drive'} mode
   * @param {{city?:string}} [options] 公交规划用哪个城市（缺省取 from.city）
   * @returns {Promise<{ok:boolean, message?:string, minutes?:number, distance?:number, cost?:number, segments?:Array}>}
   */
  function planRoute(from, to, mode, options) {
    const plugin = ROUTE_PLUGINS[mode];
    if (!plugin) return Promise.resolve({ ok: false, message: '不支持的交通方式。' });
    if (!from || !to) return Promise.resolve({ ok: false, message: '缺少起点或终点。' });

    return (async () => {
      const ready = await ensureService();
      if (!ready.ok) return ready;

      const fromPos = { lng: Number(from.longitude), lat: Number(from.latitude) };
      const toPos = { lng: Number(to.longitude), lat: Number(to.latitude) };
      if (!Number.isFinite(fromPos.lng) || !Number.isFinite(fromPos.lat)
        || !Number.isFinite(toPos.lng) || !Number.isFinite(toPos.lat)) {
        return { ok: false, message: '这一段缺坐标，没法规划。' };
      }

      try {
        await ensurePlugins([plugin]);
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) };
      }

      let service = null;
      try {
        if (mode === 'transit') {
          const city = String((options && options.city) || from.city || '').trim();
          if (!city) return { ok: false, message: '公交规划需要城市名，请先选好范围。' };
          const policy = Number(options && options.policy);
          service = new window.AMap.Transfer({
            city,
            policy: Number.isFinite(policy) ? policy : 0,
            nightflag: true,
          });
        } else if (mode === 'drive') {
          service = new window.AMap.Driving({ policy: 0, extensions: 'base' });
        } else if (mode === 'bike') {
          service = new window.AMap.Riding({});
        } else {
          service = new window.AMap.Walking({});
        }
      } catch (e) {
        return { ok: false, message: `高德路线规划初始化失败：${String((e && e.message) || e)}` };
      }

      return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => finish({ ok: false, message: '高德路线规划超时' }), ROUTE_TIMEOUT);

        try {
          service.search([fromPos.lng, fromPos.lat], [toPos.lng, toPos.lat], (status, result) => {
            if (status !== 'complete') {
              finish({ ok: false, message: serviceErrorText(result, '高德路线规划失败') });
              return;
            }
            if (mode === 'transit') {
              const plan = result && result.plans && result.plans[0];
              if (!plan) {
                finish({ ok: false, message: '没有可用的公交方案。' });
                return;
              }
              finish({
                ok: true,
                minutes: secondsToMinutes(plan.time),
                distance: Number(plan.distance) || 0,
                cost: Number(plan.cost) || 0,
                segments: segmentsOfTransfer(plan),
              });
              return;
            }
            const route = result && result.routes && result.routes[0];
            if (!route) {
              finish({ ok: false, message: '没有可用的路线方案。' });
              return;
            }
            finish({
              ok: true,
              minutes: secondsToMinutes(route.time),
              distance: Number(route.distance) || 0,
              cost: 0,
              segments: segmentsOfRoute(route, ROUTE_KINDS[{
                walk: 'WALK', bike: 'RIDE', drive: 'DRIVE',
              }[mode]] || '路段'),
            });
          });
        } catch (e) {
          finish({ ok: false, message: `高德路线规划出错：${String((e && e.message) || e)}` });
        }
      });
    })();
  }

  /**
   * 用记录里的省 / 市 / 区县 + 网点名称，在高德找候选坐标。
   * 只返回候选，不写记录；坐标是 GCJ-02，与 11185 同基准。
   * @param {object} record
   * @param {{keyword?:string}} [options] 自定义搜索词（名称 / 地址 / 银行名）
   * @returns {Promise<{ok:boolean, candidates?:Array, message?:string}>}
   */
  async function searchPostOffice(record, options) {
    if (!record) return { ok: false, message: '没有可查询的记录。' };
    const name = String(record.postOffice || '').trim();
    const customKeyword = String((options && options.keyword) || '').trim();
    if (!name && !customKeyword) {
      return { ok: false, message: '这条记录没有网点名称，请先填一个高德搜索词。' };
    }
    const province = String(record.province || '').trim();
    if (!province) return { ok: false, message: '这条记录没有省份，无法用高德查找。' };

    const ready = await ensureService();
    if (!ready.ok) return ready;

    const city = String(record.city || '').trim();
    const district = String(record.district || '').trim();
    const cityLimit = city || district || province;
    const keyword = customKeyword || suggestKeyword(record);
    // 假邮局默认允许储蓄银行候选；普通网点只有用户主动搜银行时才放开
    const allowBank = (record.status === 'fake') || /储蓄银行|银行/.test(keyword);

    let candidates = [];
    let poiError = '';

    try {
      const pois = await searchPoi(keyword, cityLimit);
      candidates = rankPois(pois, record, { allowBank });
    } catch (e) {
      poiError = String((e && e.message) || e || '');
      console.warn('[AmapMap] POI 搜索失败:', e);
    }

    // POI 没有可信结果时，退回一次地理编码（结果会标为近似）。
    // 用户填的搜索词如果已经带了省市，就直接用它，避免重复拼接。
    if (candidates.length === 0) {
      try {
        const hasRegion = Boolean(keyword)
          && (keyword.includes(province) || (city && keyword.includes(city)));
        const address = hasRegion
          ? keyword
          : [province, city, district, keyword].filter(Boolean).join('');
        const geo = await geocodeAddress(address, cityLimit);
        if (geo) candidates = [geo];
      } catch (e) {
        console.warn('[AmapMap] 地理编码失败:', e);
        if (!poiError) poiError = String((e && e.message) || e || '');
      }
    }

    if (candidates.length === 0) {
      if (poiError) return { ok: false, message: poiError };
      const hint = record.status === 'fake'
        ? '高德没有找到匹配的网点。假邮局可以试试「中国邮政储蓄银行 + 网点名」，或直接输入地址再查。'
        : '高德没有找到匹配的网点，可以直接填经纬度。';
      return { ok: true, candidates: [], message: hint };
    }

    return { ok: true, candidates: candidates.slice(0, 5) };
  }

  // ============================================================
  // 地图实例
  // ============================================================
  function isDark() {
    return typeof ChartTheme !== 'undefined' && ChartTheme.isDark();
  }

  function mapStyle() {
    return isDark() ? 'amap://styles/dark' : 'amap://styles/normal';
  }

  function setStatus(text) {
    if (!statusEl) statusEl = $('omap-amap-status');
    if (!statusEl) return;
    const value = String(text || '');
    statusEl.textContent = value;
    statusEl.hidden = !value;
  }

  /** 扫一遍容器里高德自己渲染的错误提示（Key / 白名单问题会以文字形式出现） */
  function detectAuthError() {
    if (!canvasEl) return '';
    const text = String(canvasEl.textContent || '');
    const match = text.match(AUTH_ERROR_RE);
    if (!match) return '';
    return `高德返回错误「${match[0]}」：请确认 Key 类型是「Web 端（JS API）」、安全密钥正确，并且当前来源已加入 Key 的域名白名单。`;
  }

  function markOverlayClick() {
    suppressBlank = true;
    // 高德的 overlay 点击之后不一定再触发地图 click；定时复位，避免吞掉下一次空白点击
    setTimeout(() => { suppressBlank = false; }, 0);
  }

  function bindMapEvents(instance) {
    instance.on('click', () => {
      if (suppressBlank) {
        suppressBlank = false;
        return;
      }
      hideTip();
      if (typeof callbacks.onBlank === 'function') callbacks.onBlank();
    });
    instance.on('movestart', hideTip);
    instance.on('zoomstart', hideTip);
  }

  /**
   * 创建地图实例，等 'complete' 再算成功；超时 / 容器里出现 Key 错误则失败。
   * @returns {Promise<{ok:boolean, message?:string, cancelled?:boolean}>}
   */
  function createMap(token) {
    return new Promise((resolve) => {
      let instance = null;
      try {
        instance = new window.AMap.Map(canvasEl, {
          zoom: NATION_ZOOM,
          center: NATION_CENTER.slice(),
          viewMode: '2D',
          // resize 由本模块统一处理，不再让高德挂一份窗口监听
          resizeEnable: false,
          mapStyle: mapStyle(),
          // 保留高德 logo 与版权信息
          showLogo: true,
          showLabel: true,
        });
      } catch (e) {
        console.warn('[AmapMap] 地图实例创建失败:', e);
        resolve({ ok: false, message: '地图实例创建失败，可能是 Key 无效或容器尺寸为 0。' });
        return;
      }

      if (token !== mountToken) {
        try { instance.destroy(); } catch (e) { /* 已销毁 */ }
        resolve({ ok: false, cancelled: true });
        return;
      }

      map = instance;
      appliedTheme = isDark() ? 'dark' : 'light';
      bindMapEvents(instance);

      let settled = false;
      let timer = 0;
      const fail = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (map === instance) map = null;
        try { instance.clearMap(); } catch (e) { /* 忽略 */ }
        try { instance.destroy(); } catch (e) { /* 忽略 */ }
        if (canvasEl) {
          try { canvasEl.innerHTML = ''; } catch (e) { /* 忽略 */ }
        }
        resolve({ ok: false, message });
      };
      timer = setTimeout(() => {
        fail(detectAuthError() || '底图渲染超时（10 秒），可能是 Key 无效、域名白名单不匹配或网络不通。');
      }, MAP_READY_TIMEOUT);

      instance.on('complete', () => {
        if (settled) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          fail('当前网络未连接，高德底图无法加载。');
          return;
        }
        const authError = detectAuthError();
        if (authError) {
          fail(authError);
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ ok: true });
      });
    });
  }

  function withCapturedAlert(result) {
    const captured = capturedAlertText();
    if (!captured) return result;
    const message = String((result && result.message) || '');
    if (message.includes(captured)) return result;
    return {
      ok: false,
      message: message ? `${message}（高德提示：${captured}）` : `高德提示：${captured}`,
    };
  }

  async function doMount() {
    const token = ++mountToken;
    canvasEl = $('omap-amap-canvas');
    statusEl = $('omap-amap-status');

    // 个别情况下地图销毁会带走容器节点：补回来，保证反复切换不会卡死
    if (!canvasEl) {
      const host = $('omap-amap');
      if (host) {
        canvasEl = document.createElement('div');
        canvasEl.id = 'omap-amap-canvas';
        host.insertBefore(canvasEl, host.firstChild);
      }
    }
    if (!canvasEl) return { ok: false, message: '缺少高德地图容器。' };
    if (!hasConfig()) return { ok: false, message: '还没有配置高德 JS API Key。' };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: false, message: '当前网络未连接，无法加载高德底图。' };
    }

    setStatus('高德地图加载中…');
    beginAlertCapture();
    try {
      const loaded = await ensureLoaded();
      if (token !== mountToken) return { ok: false, cancelled: true };
      if (!loaded.ok) {
        setStatus('');
        return withCapturedAlert(loaded);
      }

      const result = await createMap(token);
      if (token !== mountToken) return { ok: false, cancelled: true };
      if (!result.ok) {
        setStatus('');
        return withCapturedAlert(result);
      }

      setStatus('');
      // 省界是异步的：地图先显示出来，边界到了再能点省份下钻
      loadProvinces();
      return { ok: true };
    } finally {
      endAlertCapture();
    }
  }

  /**
   * 挂载（或复用）地图实例。重复调用只更新回调，不会创建第二个实例。
   * @param {{onSelect?:function, onBlank?:function, onDrill?:function, onFatal?:function}} cb
   */
  function mount(cb) {
    callbacks = Object.assign(
      { onSelect: null, onBlank: null, onDrill: null, onFatal: null },
      cb || {}
    );
    if (map) return Promise.resolve({ ok: true });
    if (mountPromise) return mountPromise;

    const promise = doMount();
    mountPromise = promise;
    promise.then(() => {
      if (mountPromise === promise) mountPromise = null;
    });
    return promise;
  }

  // ============================================================
  // 省级边界（点击省份下钻）
  // ============================================================
  function withDistrictSearch() {
    return new Promise((resolve, reject) => {
      if (!window.AMap) {
        reject(new Error('高德地图未加载'));
        return;
      }
      const timer = setTimeout(() => reject(new Error('DistrictSearch 插件加载超时')), LOAD_TIMEOUT);
      const build = () => {
        clearTimeout(timer);
        if (!window.AMap.DistrictSearch) {
          reject(new Error('DistrictSearch 插件未加载'));
          return;
        }
        resolve(new window.AMap.DistrictSearch({
          level: 'country',
          subdistrict: 1,
          extensions: 'all',
        }));
      };
      if (window.AMap.DistrictSearch) build();
      else if (typeof window.AMap.plugin === 'function') window.AMap.plugin('AMap.DistrictSearch', build);
      else build();
    });
  }

  function districtErrorText(result) {
    if (!result || typeof result !== 'object') return '';
    const info = String(result.info || '');
    const infocode = String(result.infocode || '');
    return [info, infocode].filter(Boolean).join(' / ');
  }

  function polygonStyle() {
    const dark = isDark();
    return {
      strokeColor: dark ? '#4a5a50' : '#9db3a3',
      strokeOpacity: 0.45,
      fillColor: dark ? '#35c759' : '#00991A',
      // 必须留一点点不透明度，否则多边形收不到点击
      fillOpacity: 0.001,
      hoverFillOpacity: dark ? 0.12 : 0.08,
    };
  }

  function unionBounds(a, b) {
    const swA = a.getSouthWest();
    const neA = a.getNorthEast();
    const swB = b.getSouthWest();
    const neB = b.getNorthEast();
    return new window.AMap.Bounds(
      [Math.min(swA.getLng(), swB.getLng()), Math.min(swA.getLat(), swB.getLat())],
      [Math.max(neA.getLng(), neB.getLng()), Math.max(neA.getLat(), neB.getLat())]
    );
  }

  function buildProvincePolygons(provinces) {
    if (!map) return;
    clearPolygons();
    const style = polygonStyle();

    provinces.forEach((province) => {
      const name = String((province && province.name) || '');
      const boundaries = province && province.boundaries;
      if (!name || !Array.isArray(boundaries)) return;

      let bounds = null;
      boundaries.forEach((path) => {
        if (!Array.isArray(path) || path.length < 3) return;

        const polygon = new window.AMap.Polygon({
          path,
          strokeColor: style.strokeColor,
          strokeWeight: 1,
          strokeOpacity: style.strokeOpacity,
          fillColor: style.fillColor,
          fillOpacity: style.fillOpacity,
          zIndex: 10,
          bubble: false,
        });
        polygon.on('click', () => {
          markOverlayClick();
          hideTip();
          // 已经在这个省里：再点省界当作点空白，取消选中（与内置地图一致）
          if (lastRegion && shortName(lastRegion.name) === shortName(name)) {
            if (typeof callbacks.onBlank === 'function') callbacks.onBlank();
            return;
          }
          if (typeof callbacks.onDrill === 'function') callbacks.onDrill(name, province.adcode);
        });
        polygon.on('mouseover', () => {
          try { polygon.setOptions({ fillOpacity: style.hoverFillOpacity }); } catch (e) { /* 忽略 */ }
        });
        polygon.on('mouseout', () => {
          try { polygon.setOptions({ fillOpacity: style.fillOpacity }); } catch (e) { /* 忽略 */ }
        });
        polygon.setMap(map);
        polygons.push(polygon);

        try {
          const box = polygon.getBounds();
          if (box) bounds = bounds ? unionBounds(bounds, box) : box;
        } catch (e) { /* 个别路径没有 bounds 时忽略 */ }
      });

      if (bounds) provinceBounds.set(name, bounds);
    });

    // 省界到得比下钻状态晚（例如切到高德时已经在下钻状态）：补一次视野
    if (lastRegion) applyRegionView(lastRegion);
  }

  function loadProvinces() {
    if (nationReady) return Promise.resolve(true);
    if (districtPromise) return districtPromise;

    const token = mountToken;
    const promise = (async () => {
      const search = await withDistrictSearch();
      const result = await new Promise((resolve, reject) => {
        search.search('中国', (status, data) => {
          if (status === 'complete' && data && Array.isArray(data.districtList) && data.districtList.length) {
            resolve(data);
            return;
          }
          reject(new Error(districtErrorText(data) || status || '未知错误'));
        });
      });

      if (!map || token !== mountToken) return false;

      const country = result.districtList[0] || {};
      const provinces = Array.isArray(country.districtList) ? country.districtList : [];
      if (!provinces.length) throw new Error('没有取到省级边界数据');

      buildProvincePolygons(provinces);
      nationReady = true;
      return true;
    })();

    districtPromise = promise;
    promise.catch((err) => {
      if (districtPromise === promise) districtPromise = null;
      const message = String((err && err.message) || err || '');
      console.warn('[AmapMap] 省级边界加载失败:', message);
      if (AUTH_ERROR_RE.test(message)) {
        // Key / 白名单问题：底图能用也没意义，交给调用方退回内置地图
        if (typeof callbacks.onFatal === 'function') callbacks.onFatal(`省级边界查询被拒绝（${message}）`);
      } else if (typeof showToast === 'function') {
        showToast('高德底图已显示，但省级边界加载失败，暂时不能点省份下钻。', 'error');
      }
    });

    return promise;
  }

  // ============================================================
  // 点位
  // ============================================================
  /** 点位按网点类型着色：与 office-map.js 的 STATUS_COLOR_KEY 一致，色值由 ChartTheme（theme.js）按主题给出 */
  const STATUS_COLOR_KEY = {
    open: 'accent',
    delivery: 'info',
    closed: 'danger',
    themed: 'themed',
    temporary: 'warn',
    fake: 'fake',
  };

  /** 点位绘制层级优先级：与 office-map.js 的 STATUS_LAYER_PRIORITY 一致；高德版换算为 zIndex = 100 + 优先级 × 10 */
  const STATUS_LAYER_PRIORITY = {
    temporary: 0,
    themed: 1,
    closed: 2,
    fake: 3,
    delivery: 4,
    open: 5,
  };

  function clearMarkers() {
    markers.forEach((marker) => {
      try {
        marker.off('click');
        marker.off('mouseover');
        marker.off('mouseout');
      } catch (e) { /* 忽略 */ }
      try { marker.setMap(null); } catch (e) { /* 忽略 */ }
    });
    markers = [];
  }

  function clearPolygons() {
    polygons.forEach((polygon) => {
      try {
        polygon.off('click');
        polygon.off('mouseover');
        polygon.off('mouseout');
      } catch (e) { /* 忽略 */ }
      try { polygon.setMap(null); } catch (e) { /* 忽略 */ }
    });
    polygons = [];
  }

  function renderMarkers(list, sizeScale) {
    clearMarkers();
    if (!map || !window.AMap || typeof window.AMap.CircleMarker !== 'function') return;

    const points = Array.isArray(list) ? list : [];

    const dark = isDark();
    const approxColor = dark ? '#7c887e' : '#b0bec5';
    const strokeColor = dark ? '#1c211e' : '#ffffff';
    const refBorder = dark ? '#35c759' : '#00991A';
    const refFill = dark ? '#1c211e' : '#ffffff';
    // 暂停营业的未收集网点：描边发灰，与正常未收集网点（绿圈）区分
    const refPausedBorder = dark ? '#8a938c' : '#9aa0a6';

    points.forEach((point) => {
      if (!point) return;
      const value = point.value || [];
      const lng = Number(value[0]);
      const lat = Number(value[1]);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;

      const count = Math.max(1, Number(value[2]) || 1);
      const approx = Boolean(point.approx);
      // 未收集网点：与内置地图一致，画成空心圈
      const isRef = Boolean(point.ref);
      // 暂停营业的未收集网点：描边发灰
      const isRefPaused = isRef && Boolean(point.refPaused);
      // 半径为原来的一半（与 ECharts 散点同步缩小），再随筛选层级放大
      // （sizeScale 由 office-map.js 传入：全国 1、省 1.3、市 1.6、县 2，县级还原原始大小）
      const radius = (Number(sizeScale) || 1) * (isRef
        ? 3
        : (approx
          ? Math.max(2, Math.min(6, 1.75 + Math.sqrt(count) * 1))
          : Math.max(2.5, Math.min(8.5, 2.25 + Math.sqrt(count) * 1.5))));

      let marker = null;
      try {
        marker = new window.AMap.CircleMarker({
          center: [lng, lat],
          radius,
          strokeColor: isRef ? (isRefPaused ? refPausedBorder : refBorder) : strokeColor,
          strokeWeight: isRef ? 2 : 1,
          strokeOpacity: 0.9,
          fillColor: isRef ? (point.refWish ? ChartTheme.color('warn') : refFill)
            : (approx ? approxColor : ChartTheme.color(STATUS_COLOR_KEY[point.status] || 'accent')),
          fillOpacity: isRef ? 1 : (approx ? 0.62 : 0.88),
          // 层级：估算点最底（60），六类状态点按优先级 100–150，未收集空心圈最上（160，与 ECharts 版 ref series 在 real series 之上保持一致）
          zIndex: isRef ? 160 : approx ? 60 : 100 + (STATUS_LAYER_PRIORITY[point.status] || 0) * 10,
          cursor: 'pointer',
          bubble: false,
        });
      } catch (e) {
        return;
      }

      marker.on('click', () => {
        markOverlayClick();
        hideTip();
        if (typeof callbacks.onSelect === 'function') callbacks.onSelect(point);
      });
      marker.on('mouseover', () => showTip(point));
      marker.on('mouseout', hideTip);
      marker.setMap(map);
      markers.push(marker);
    });
  }

  // ============================================================
  // 悬停浮层（挂在 body 上，固定在点位正上方）
  // ============================================================
  function ensureTooltip() {
    if (tooltipEl && document.body.contains(tooltipEl)) return tooltipEl;
    tooltipEl = document.createElement('div');
    tooltipEl.className = 'omap-amap-tip';
    tooltipEl.hidden = true;
    document.body.appendChild(tooltipEl);
    return tooltipEl;
  }

  function hideTip() {
    if (tooltipEl) tooltipEl.hidden = true;
  }

  function showTip(point) {
    if (!map || !canvasEl || !point) return;
    const value = point.value || [];
    const lng = Number(value[0]);
    const lat = Number(value[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;

    const tip = ensureTooltip();
    tip.textContent = '';

    const head = document.createElement('div');
    head.className = 'omap-amap-tip-head';
    // 未收集网点悬停显示名称和已有愿望，地址等放在侧边详情。
    head.textContent = point.ref
      ? (point.name || '未命名网点') + (point.refWish ? ' · 愿望' + point.refWish : '')
      : `${point.province ? `${point.province} · ` : ''}${point.name || '未命名网点'}`;

    const meta = document.createElement('div');
    meta.className = 'omap-amap-tip-meta';
    const typeText = !point.approx && point.statusLabel ? `${point.statusLabel} · ` : '';
    meta.textContent = `${typeText}收集 ${Math.max(1, Number(value[2]) || 1)} 条${point.approx ? '（城市中心估算）' : ''}（点击查看）`;

    tip.appendChild(head);
    if (!point.ref) tip.appendChild(meta);

    let pixel = null;
    try {
      pixel = map.lngLatToContainer(new window.AMap.LngLat(lng, lat));
    } catch (e) {
      pixel = null;
    }
    if (!pixel) return;

    // 先显示再量尺寸，才能按实际大小做视口内收边（同一帧内不会闪）
    tip.hidden = false;
    const rect = canvasEl.getBoundingClientRect();
    const tipWidth = tip.offsetWidth || 180;
    const tipHeight = tip.offsetHeight || 44;
    const viewWidth = window.innerWidth || document.documentElement.clientWidth || 0;
    const half = tipWidth / 2 + 6;

    let x = rect.left + pixel.getX();
    if (viewWidth) x = Math.max(half, Math.min(x, viewWidth - half));
    // 浮层向上展开：保证顶部不会被视口裁掉
    let y = rect.top + pixel.getY() - 12;
    if (y < tipHeight + 6) y = tipHeight + 6;

    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(y)}px`;
  }

  // ============================================================
  // 视野（全国 / 下钻）
  // ============================================================
  function shortName(name) {
    return String(name == null ? '' : name).trim()
      .replace(/壮族自治区$/, '')
      .replace(/回族自治区$/, '')
      .replace(/维吾尔自治区$/, '')
      .replace(/自治区$/, '')
      .replace(/特别行政区$/, '')
      .replace(/[省市]$/, '');
  }

  function findProvinceBounds(name) {
    if (!name) return null;
    if (provinceBounds.has(name)) return provinceBounds.get(name);
    const target = shortName(name);
    let found = null;
    provinceBounds.forEach((bounds, key) => {
      if (!found && shortName(key) === target) found = bounds;
    });
    return found;
  }

  function setNationView() {
    if (!map) return;
    try {
      map.setBounds(new window.AMap.Bounds(NATION_BOUNDS[0], NATION_BOUNDS[1]));
      return;
    } catch (e) { /* 退回中心点 */ }
    try {
      map.setZoomAndCenter(NATION_ZOOM, NATION_CENTER.slice());
    } catch (err) { /* 忽略 */ }
  }

  /** 经纬度范围 [[西, 南], [东, 北]] → AMap.Bounds；数据不合法时返回 null */
  function boundsFromArray(value) {
    if (!Array.isArray(value) || value.length !== 2) return null;
    const sw = value[0];
    const ne = value[1];
    if (!Array.isArray(sw) || !Array.isArray(ne)) return null;

    const lngs = [Number(sw[0]), Number(ne[0])];
    const lats = [Number(sw[1]), Number(ne[1])];
    if (![...lngs, ...lats].every(Number.isFinite)) return null;
    try {
      return new window.AMap.Bounds(
        [Math.min(...lngs), Math.min(...lats)],
        [Math.max(...lngs), Math.max(...lats)]
      );
    } catch (e) {
      return null;
    }
  }

  function applyRegionView(region) {
    if (!map) return;
    hideTip();
    if (!region) {
      setNationView();
      return;
    }
    // 市 / 区县焦点直接给经纬度范围（与 11185 同为 GCJ-02，不做换算）；
    // 省级下钻仍按 DistrictSearch 拿到的省界
    const bounds = boundsFromArray(region.bounds) || findProvinceBounds(region.name);
    if (!bounds) return; // 省界还没加载好：保持当前视野
    try {
      map.setBounds(bounds);
    } catch (e) { /* 个别边界数据异常时保持当前视野 */ }
  }

  function regionKey(region) {
    if (!region) return '__nation__';
    const bounds = Array.isArray(region.bounds) ? region.bounds.flat().join(',') : '';
    return `${region.adcode || ''}|${region.name || ''}|${bounds}`;
  }

  function applyTheme() {
    if (!map) return;
    const theme = isDark() ? 'dark' : 'light';
    if (theme === appliedTheme) return;
    appliedTheme = theme;
    try { map.setMapStyle(mapStyle()); } catch (e) { /* 旧版本没有 setMapStyle 时忽略 */ }

    const style = polygonStyle();
    polygons.forEach((polygon) => {
      try {
        polygon.setOptions({
          strokeColor: style.strokeColor,
          strokeOpacity: style.strokeOpacity,
          fillColor: style.fillColor,
          fillOpacity: style.fillOpacity,
        });
      } catch (e) { /* 忽略 */ }
    });
  }

  // ============================================================
  // 对外接口
  // ============================================================
  /**
   * 更新点位与视野。
   * @param {Array<object>} points GeoPoints.build 的结果（GCJ-02，原样使用）
   * @param {{name:string, adcode:string, bounds?:number[][]}|null} region
   *   当前范围：省级下钻 {name, adcode}，或市 / 区县焦点 {name, adcode, bounds}
   * @param {number} [sizeScale] 点位大小系数（全国 1、省 1.3、市 1.6、县 2），缺省 1
   */
  function update(points, region, sizeScale) {
    if (!map) return;
    lastRegion = region || null;
    applyTheme();
    renderMarkers(points, sizeScale);
    const key = regionKey(lastRegion);
    if (key !== lastRegionKey) {
      lastRegionKey = key;
      applyRegionView(lastRegion);
    }
  }

  function resize() {
    if (!map) return;
    hideTip();
    try { map.resize(); } catch (e) { /* 忽略 */ }
  }

  function resetView() {
    if (!map) return;
    applyRegionView(lastRegion);
  }

  function destroy() {
    mountToken += 1;
    // 正在挂载的 Promise 作废：允许紧接着重新挂载，而不是复用一个马上会返回 cancelled 的旧 Promise
    mountPromise = null;
    hideTip();
    if (tooltipEl && tooltipEl.parentNode) tooltipEl.parentNode.removeChild(tooltipEl);
    tooltipEl = null;

    clearMarkers();
    clearPolygons();
    provinceBounds.clear();
    nationReady = false;
    districtPromise = null;
    lastRegion = null;
    lastRegionKey = '\u0000';
    appliedTheme = '';

    if (map) {
      const instance = map;
      map = null;
      try { instance.clearMap(); } catch (e) { /* 忽略 */ }
      try { instance.destroy(); } catch (e) { /* 忽略 */ }
    }
    if (canvasEl) {
      try { canvasEl.innerHTML = ''; } catch (e) { /* 忽略 */ }
    }
    setStatus('');
  }

  const api = {
    hasConfig,
    configSignature,
    isMounted: () => Boolean(map),
    openSettings,
    ensureService,
    suggestKeyword,
    searchPoi,
    searchPostOffice,
    planRoute,
    mount,
    update,
    resize,
    resetView,
    destroy,
  };
  window.AmapMap = api;

  // 关于页的入口是静态节点，脚本在 body 末尾，直接绑即可（保留 readyState 判断，挪到 head 也能用）
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initEntry);
  } else {
    initEntry();
  }

  return api;
})();
