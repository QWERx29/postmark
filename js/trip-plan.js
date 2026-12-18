/**
 * 行程规划页
 * ==========
 * 把一天要跑的邮局排成一条路线：起点 → 若干途经邮局 → 终点，每段可选
 * 交通方式，给出用时、到达时刻、每站停留与总时长。
 *
 * 候选池来自参考库（OfficeRefs.referenceOffices，与「网点分布」同一口径：
 * 只取 POST 当前库、排除已撤销），已收集网点的坐标从日戳记录里取，未收集的
 * 从 11185 坐标缓存取，都没有就标「未定位」，可在站点行里逐条补。
 *
 * P1 的用时是「直线距离 × 绕行系数 ÷ 平均速度」，不请求高德路线接口：
 * 换区县、拖顺序、改方式都能立刻出结果，也不消耗配额。真实路线（驾车 /
 * 步行 / 公交分段，含等车与末班校验）留到 P2，届时替换 estimateMinutes()
 * 一处即可，渲染逻辑不用动。
 *
 * 依赖: PODatabase、RecordStore、OfficeRefs、WishStore、Tools、AmapMap、
 *       CalendarPopup、CoordDialog、OfficeRefDialog、Dialog、showToast
 */
const TripPlan = (function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  // ============================================================
  // 常量
  // ============================================================
  /** 每站默认停留（分钟）：贴票、盖戳、拍照的均值 */
  const DWELL_DEFAULT = 7;
  /** 站点软上限：再多时间轴就长得没法看了，超出时问一句再继续 */
  const MAX_STOPS = 30;
  /** 默认出发时刻 */
  const DEFAULT_HOUR = 9;
  /** 高德地点搜索最少几个字才发请求（与高德 POI 搜索的惯例一致） */
  const POI_MIN_CHARS = 2;
  /** 公交方案里单次步行的上限（公里）；超过就改要「少步行」方案 */
  const WALK_LIMIT_KM = 1.2;

  /**
   * 交通方式参数（P1 估算用）。
   *   speed  平均速度 km/h，已含路口、上下车与站点损耗，取常见通勤值；
   *   detour 直线距离 → 实际路程的绕行系数，步行取 1.3（街区绕行），
   *          公交取 1.4（线路不一定走直线）；
   *   wait   固定等待分钟数。公交按「平均发车间隔的一半」粗估 5 分钟，
   *          P2 接入高德班次后改为按段计算，这里只是占位。
   */
  const MODES = {
    walk:    { label: '步行', speed: 4.5, detour: 1.30, wait: 0 },
    bike:    { label: '骑行', speed: 14,  detour: 1.30, wait: 0 },
    transit: { label: '公交', speed: 18,  detour: 1.40, wait: 5 },
    drive:   { label: '驾车', speed: 30,  detour: 1.35, wait: 0 },
  };
  const MODE_ORDER = ['walk', 'bike', 'transit', 'drive'];

  /** 坐标来源 → 显示文案 */
  const COORD_LABEL = {
    record: '记录坐标',
    ref: '11185 坐标',
    amap: '高德坐标',
  };

  // ============================================================
  // 状态
  // ============================================================
  /** 有序站点：stops[0] 是起点，stops[stops.length - 1] 是终点 */
  let stops = [];
  /** 当前区县的参考库网点 */
  let candidates = [];
  /** 经过名称筛选后、与列表一一对应的下标数组 */
  let visible = [];
  /** 候选池范围 */
  let scope = { province: '', city: '', district: '' };
  let filterText = '';
  /** 每站停留（分钟） */
  let dwell = DWELL_DEFAULT;
  /** 新加站点的默认交通方式 */
  let defaultMode = 'walk';
  /** 出发时刻；y / m / d 为 0 时表示「今天」，渲染前先补齐 */
  let start = { y: 0, m: 0, d: 0, hour: DEFAULT_HOUR, minute: 0 };
  let cal = null;
  let initialized = false;
  let filling = false;
  let dragIndex = -1;
  /** 站点 id 自增，只用于 DOM key */
  let seq = 0;
  /** 高德路线结果缓存，键见 routeKey() */
  const routeCache = new Map();
  /** 本次行程各段的高德结果，下标与 computePlan().legs 对齐 */
  let legRoutes = [];
  /** 站点结构 / 出发时刻的指纹，变了就丢弃 legRoutes */
  let routeSignature = '';
  /** 是否正在跑路线规划 */
  let planning = false;

  // ============================================================
  // 小工具
  // ============================================================
  const pad2 = (n) => String(n).padStart(2, '0');

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escAttr(value) {
    return esc(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(message, kind) {
    if (typeof showToast === 'function') showToast(message, kind);
  }

  function today() {
    const now = new Date();
    return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
  }

  /** 出发时刻补齐：y / m / d 为 0 时按今天算 */
  function startDate() {
    if (!start.y) {
      const t = today();
      start.y = t.y; start.m = t.m; start.d = t.d;
    }
    return start;
  }

  function fmtDate(y, m, d) {
    return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  function fmtClock(minutes) {
    if (minutes == null || !Number.isFinite(minutes)) return '—';
    const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
    return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
  }

  function fmtDuration(minutes) {
    const total = Math.max(0, Math.round(minutes));
    if (total < 60) return `${total} 分钟`;
    const h = Math.floor(total / 60);
    const m = total % 60;
    return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
  }

  function fmtKm(km) {
    if (km == null || !Number.isFinite(km)) return '—';
    return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
  }

  // ============================================================
  // 距离与用时估算
  // ============================================================
  function hasCoord(stop) {
    return Boolean(stop)
      && Number.isFinite(stop.latitude)
      && Number.isFinite(stop.longitude);
  }

  /**
   * 两点间大圆距离（km）。
   * 坐标都是 GCJ-02（11185 / 高德）时最准；记录里手填的 WGS84 与 GCJ-02
   * 在国内相差不到 1%，对「估个用时」够用，这里不做坐标纠偏。
   */
  function haversine(a, b) {
    const R = 6371;
    const toRad = (x) => x * Math.PI / 180;
    const dLat = toRad(b.latitude - a.latitude);
    const dLng = toRad(b.longitude - a.longitude);
    const s = Math.sin(dLat / 2) ** 2
      + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  /** 一段路的用时（分钟）；P2 换真实路线时只改这里 */
  function estimateMinutes(km, modeKey) {
    const mode = MODES[modeKey] || MODES.walk;
    const moving = km * mode.detour / mode.speed * 60;
    return Math.max(1, Math.round(moving)) + mode.wait;
  }

  // ============================================================
  // 站点对象
  // ============================================================
  function newStop(fields) {
    seq += 1;
    return Object.assign({
      id: `trip${seq}`,
      kind: 'office',
      name: '',
      province: '',
      city: '',
      district: '',
      postalCode: '',
      address: '',
      source: 'post',
      regionOffice: false,
      latitude: null,
      longitude: null,
      coordSource: '',
      recordId: '',
      mode: defaultMode,
    }, fields || {});
  }

  /** 参考库网点 → 站点 */
  function officeStop(po) {
    return newStop({
      kind: 'office',
      name: po.name,
      province: po.province,
      city: po.city,
      district: po.district,
      postalCode: po.postalCode,
      address: po.address,
      source: po.source || 'post',
      regionOffice: Boolean(po.regionOffice),
    });
  }

  /** 高德 POI → 站点 */
  function poiStop(poi) {
    const loc = poi && poi.location;
    const lng = loc && typeof loc.getLng === 'function' ? loc.getLng() : Number(loc && loc.lng);
    const lat = loc && typeof loc.getLat === 'function' ? loc.getLat() : Number(loc && loc.lat);
    return newStop({
      kind: 'poi',
      name: poi && poi.name ? poi.name : '高德地点',
      address: (poi && poi.address) || '',
      latitude: Number.isFinite(lat) ? lat : null,
      longitude: Number.isFinite(lng) ? lng : null,
      coordSource: 'amap',
    });
  }

  /** 网点去重键（与 OfficeRefs / Tools 的「已收集」口径一致） */
  function officeKeyOf(po) {
    if (!po) return '';
    return ['office', po.province, po.district, po.name, po.postalCode].join('|');
  }

  function stopKey(stop) {
    if (!stop) return '';
    if (stop.kind === 'poi') {
      return ['poi', stop.name, stop.longitude, stop.latitude].join('|');
    }
    return officeKeyOf(stop);
  }

  // ---- 坐标与愿望匹配的会话级缓存 ----
  // 候选列表每次筛选都重画，逐行重查记录与愿望清单太浪费：
  // 记录 / 愿望 / 11185 坐标缓存发生变化时整体失效（见下面的 onChange 订阅）。
  let coordMemo = new Map();
  let wishKeySet = null;

  function invalidateMemo() {
    coordMemo = new Map();
    wishKeySet = null;
  }

  if (typeof RecordStore !== 'undefined' && typeof RecordStore.onChange === 'function') {
    RecordStore.onChange(invalidateMemo);
  }
  if (typeof WishStore !== 'undefined' && typeof WishStore.onChange === 'function') {
    WishStore.onChange(invalidateMemo);
  }

  /** 愿望清单的网点键集合（口径与 WishStore.officeKey 一致） */
  function getWishKeySet() {
    if (wishKeySet) return wishKeySet;
    wishKeySet = new Set();
    if (typeof WishStore !== 'undefined' && typeof WishStore.getAll === 'function'
      && typeof WishStore.officeKey === 'function') {
      try {
        WishStore.getAll().forEach((wish) => {
          if (!wish) return;
          wishKeySet.add(WishStore.officeKey({
            province: wish.province,
            city: wish.city,
            district: wish.district,
            name: wish.name,
            postalCode: wish.postalCode,
          }));
        });
      } catch (e) { /* 愿望清单不可用时按空集处理 */ }
    }
    return wishKeySet;
  }

  /**
   * 查一个网点当前可用的坐标。
   * 顺序：已收集记录的坐标 → 11185 坐标缓存 → 都没有。
   * 返回 { latitude, longitude, source, recordId }，recordId 在「有记录但没坐标」时也会给出。
   */
  function computeCoordOfOffice(po) {
    const out = { latitude: null, longitude: null, source: '', recordId: '' };

    if (typeof Tools !== 'undefined' && typeof Tools.findCollectedRecords === 'function') {
      let records = [];
      try { records = Tools.findCollectedRecords(po) || []; } catch (e) { records = []; }
      if (records.length) {
        out.recordId = records[0].id || '';
        for (const rec of records) {
          const coords = typeof RecordStore !== 'undefined' && typeof RecordStore.getCoords === 'function'
            ? RecordStore.getCoords(rec)
            : null;
          if (coords) {
            out.latitude = coords.latitude;
            out.longitude = coords.longitude;
            out.source = 'record';
            return out;
          }
        }
        // 有记录但没坐标：recordId 已记下，行里给「去定位」；
        // 继续往下看 11185 缓存里有没有（网点分布页可能手动匹配过）
      }
    }

    if (typeof OfficeRefs !== 'undefined' && typeof OfficeRefs.getCoords === 'function') {
      let hit = null;
      try { hit = OfficeRefs.getCoords(po); } catch (e) { hit = null; }
      if (hit) {
        out.latitude = hit.latitude;
        out.longitude = hit.longitude;
        out.source = 'ref';
      }
    }
    return out;
  }

  function coordOfOffice(po) {
    const key = officeKeyOf(po);
    if (!key) return computeCoordOfOffice(po);
    const cached = coordMemo.get(key);
    if (cached) return cached;
    const result = computeCoordOfOffice(po);
    coordMemo.set(key, result);
    return result;
  }

  /** 把 coordOfOffice 的结果写进站点（有坐标才覆盖） */
  function applyCoord(stop, coords) {
    if (!stop || !coords) return false;
    if (coords.recordId) stop.recordId = coords.recordId;
    if (!Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude)) return false;
    stop.latitude = coords.latitude;
    stop.longitude = coords.longitude;
    stop.coordSource = coords.source || '';
    return true;
  }

  // ============================================================
  // 候选池
  // ============================================================
  /** 没有选范围时，默认落到最近一条记录的省 / 市 / 区县，进页面就有东西可挑 */
  function defaultScope() {
    if (typeof RecordStore === 'undefined' || typeof RecordStore.getAll !== 'function') return null;
    let records = [];
    try { records = RecordStore.getAll() || []; } catch (e) { return null; }
    for (let i = records.length - 1; i >= 0; i--) {
      const rec = records[i];
      if (rec && rec.province) {
        return { province: rec.province, city: rec.city || '', district: rec.district || '' };
      }
    }
    return null;
  }

  async function refreshCandidates() {
    if (typeof PODatabase === 'undefined') {
      candidates = [];
      renderCandidates();
      return;
    }
    try {
      if (typeof PODatabase.ready === 'function') await PODatabase.ready();
    } catch (e) { /* 参考库不可用时按空库处理 */ }

    if (scope.province && typeof OfficeRefs !== 'undefined'
      && typeof OfficeRefs.referenceOffices === 'function') {
      try {
        candidates = OfficeRefs.referenceOffices(scope) || [];
      } catch (e) {
        candidates = [];
      }
    } else {
      candidates = [];
    }
    renderCandidates();
  }

  function candidateStatus(po) {
    const out = { collected: false, wished: false, located: false };
    const coords = coordOfOffice(po);
    out.located = Number.isFinite(coords.latitude) && Number.isFinite(coords.longitude);
    try {
      out.collected = typeof Tools !== 'undefined' && typeof Tools.isCollected === 'function'
        ? Boolean(Tools.isCollected(po))
        : false;
    } catch (e) { out.collected = false; }
    try {
      out.wished = typeof WishStore !== 'undefined' && typeof WishStore.officeKey === 'function'
        ? getWishKeySet().has(WishStore.officeKey({
          province: po.province,
          city: po.city,
          district: po.district,
          name: po.name,
          postalCode: po.postalCode,
        }))
        : false;
    } catch (e) { out.wished = false; }
    return out;
  }

  function matchFilter(po) {
    const kw = filterText.trim().toLowerCase();
    if (!kw) return true;
    return String(po.name || '').toLowerCase().includes(kw)
      || String(po.postalCode || '').includes(kw)
      || String(po.address || '').toLowerCase().includes(kw);
  }

  function renderCandidates() {
    const list = $('trip-cand-list');
    const empty = $('trip-cand-empty');
    const meta = $('trip-candidate-meta');
    if (!list || !empty) return;

    visible = [];
    candidates.forEach((po, index) => { if (matchFilter(po)) visible.push(index); });

    if (meta) {
      meta.textContent = candidates.length
        ? `${visible.length} / ${candidates.length} 个网点`
        : (scope.province ? '该范围没有参考库网点' : '先选省 / 市 / 区县');
    }

    if (!visible.length) {
      list.innerHTML = '';
      empty.style.display = 'block';
      empty.textContent = candidates.length
        ? '没有名称匹配的网点，换个关键字试试。'
        : (scope.province
          ? '这个范围里没有参考库网点，换个区县或先刷新参考库。'
          : '先在上面选省 / 市 / 区县，再从列表里挑网点。');
      return;
    }
    empty.style.display = 'none';

    const chosen = new Set(stops.map(stopKey));
    list.innerHTML = visible.map((index, i) => {
      const po = candidates[index];
      const status = candidateStatus(po);
      const tags = [];
      if (status.collected) tags.push('<span class="trip-tag trip-tag-done">已收集</span>');
      if (status.wished) tags.push('<span class="trip-tag trip-tag-wish">愿望</span>');
      if (!status.located) tags.push('<span class="trip-tag trip-tag-miss">未定位</span>');

      const inTrip = chosen.has(officeKeyOf(po));
      const loc = [po.province, po.city, po.district]
        .filter(Boolean)
        .filter((part, idx, arr) => part !== arr[idx - 1])
        .join(' / ');
      const sub = [loc, po.postalCode, po.address].filter(Boolean).join(' · ');

      return '<div class="trip-cand' + (inTrip ? ' in-trip' : '') + '" data-pos="' + i + '">'
        + '<div class="trip-cand-main">'
        + '<span class="trip-cand-name">' + esc(po.name) + '</span>'
        + tags.join('')
        + '<span class="trip-cand-sub">' + esc(sub) + '</span>'
        + '</div>'
        + '<button type="button" class="btn-small trip-cand-add" data-pos="' + i + '">'
        + (inTrip ? '已在行程' : '加入') + '</button>'
        + '</div>';
    }).join('');
  }

  // ============================================================
  // 站点列表
  // ============================================================
  function stopSub(stop) {
    const loc = [stop.province, stop.city, stop.district]
      .filter(Boolean)
      .filter((part, idx, arr) => part !== arr[idx - 1])
      .join(' / ');
    const bits = [];
    if (loc) bits.push(loc);
    if (stop.postalCode) bits.push(stop.postalCode);
    if (stop.kind === 'poi' && stop.address) bits.push(stop.address);
    if (hasCoord(stop)) {
      const label = COORD_LABEL[stop.coordSource];
      if (label) bits.push(label);
    } else {
      bits.push('未定位');
    }
    return bits.join(' · ');
  }

  function modeOptions(selected) {
    return MODE_ORDER.map((key) => '<option value="' + key + '"'
      + (key === selected ? ' selected' : '') + '>' + MODES[key].label + '</option>').join('');
  }

  function renderStops() {
    const list = $('trip-stop-list');
    const empty = $('trip-stop-empty');
    if (!list || !empty) return;

    if (!stops.length) {
      list.innerHTML = '';
      empty.style.display = 'block';
      return;
    }
    empty.style.display = 'none';

    const last = stops.length - 1;
    list.innerHTML = stops.map((stop, i) => {
      const isFirst = i === 0;
      const isLast = i === last;
      const role = isFirst ? '起点' : (isLast ? '终点' : `途经 ${i}`);
      const roleCls = isFirst ? 'start' : (isLast ? 'end' : 'via');
      const located = hasCoord(stop);

      let locateBtn = '';
      if (!located) {
        if (stop.recordId) {
          locateBtn = '<button type="button" class="btn-small trip-stop-locate" data-idx="' + i
            + '" title="打开这条日戳记录的定位维护">去定位</button>';
        } else {
          locateBtn = '<button type="button" class="btn-small trip-stop-locate" data-idx="' + i
            + '" data-manual="1" title="手动匹配这个网点的坐标">手动匹配</button>';
        }
      }

      return '<div class="trip-stop ' + roleCls + (located ? '' : ' no-coord')
        + '" data-idx="' + i + '" draggable="true">'
        + '<span class="trip-drag" title="按住拖动调整顺序">⋮⋮</span>'
        + '<span class="trip-role ' + roleCls + '">' + role + '</span>'
        + '<div class="trip-stop-main">'
        + '<span class="trip-stop-name">' + esc(stop.name) + '</span>'
        + '<span class="trip-stop-sub">' + esc(stopSub(stop)) + '</span>'
        + '</div>'
        + locateBtn
        + (isLast ? '' : '<select class="form-select trip-stop-mode" data-idx="' + i
          + '" title="从这一站到下一站怎么走">' + modeOptions(stop.mode) + '</select>')
        + '<button type="button" class="trip-stop-del" data-idx="' + i
        + '" title="移出行程">×</button>'
        + '</div>';
    }).join('');
  }

  // ============================================================
  // 时间轴
  // ============================================================
  function computePlan() {
    const startMin = startDate().hour * 60 + startDate().minute;
    const legs = [];
    let cursor = startMin;
    let kmSum = 0;
    let unknown = false;

    for (let i = 0; i < stops.length - 1; i++) {
      const from = stops[i];
      const to = stops[i + 1];
      const modeKey = MODES[from.mode] ? from.mode : defaultMode;
      const depart = cursor;
      let km = null;
      let minutes = null;
      let arrive = null;
      const routed = Boolean(legRoutes[i] && legRoutes[i].ok && legRoutes[i].minutes != null);

      if (hasCoord(from) && hasCoord(to)) {
        // 有高德结果就用真实里程与用时，没有就退回直线估算
        km = routed ? (Number(legRoutes[i].distance) || 0) / 1000 : haversine(from, to);
        minutes = routed ? legRoutes[i].minutes : estimateMinutes(km, modeKey);
        arrive = depart + minutes;
        // 停留时间只对网点计：起终点若是高德地点（车站、路口），没人会在那里站 7 分钟
        cursor = arrive + (to.kind === 'office' ? dwell : 0);
        kmSum += km;
      } else {
        unknown = true;
        cursor = null;                     // 后面的时刻算不出来，统一显示「—」
      }

      legs.push({ from, to, modeKey, km, minutes, depart, arrive, routed, index: i });
    }

    const lastArrive = legs.length ? legs[legs.length - 1].arrive : null;
    const lastStop = stops[stops.length - 1];
    const tailDwell = lastStop && lastStop.kind === 'office' ? dwell : 0;
    const total = (legs.length && lastArrive != null) ? (lastArrive + tailDwell) - startMin : null;
    return { startMin, legs, kmSum, unknown, total, lastArrive };
  }

  function legText(leg) {
    if (!leg) return '—';
    const mode = MODES[leg.modeKey] || MODES.walk;
    if (leg.minutes == null) return '缺少坐标，这一段算不出用时';
    const parts = [mode.label, fmtKm(leg.km), `${leg.minutes} 分钟`];
    if (mode.wait) parts.push(`含等车 ${mode.wait} 分`);
    return parts.join(' · ');
  }

  // ============================================================
  // 高德路线规划（P2）
  // ============================================================
  /** "22:30" → 1350 */
  function clockToMinutes(text) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
    if (!m) return null;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (!Number.isFinite(h) || !Number.isFinite(mi)) return null;
    return h * 60 + mi;
  }

  /** 缓存键：同起终点、同方式、出发时刻按 15 分钟取整 */
  function routeKey(from, to, modeKey, departMin) {
    const bucket = departMin == null ? 'x' : Math.round(departMin / 15) * 15;
    return [from.latitude, from.longitude, to.latitude, to.longitude, modeKey, bucket].join('|');
  }

  function cityOfStop(stop) {
    return String((stop && (stop.city || scope.city)) || '').trim();
  }

  function setPlanStatus(text, kind) {
    const el = $('trip-plan-status');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'trip-plan-status' + (kind ? ` ${kind}` : '');
  }

  /** 站点结构或出发时刻一变，之前规划的结果就对不上了，整批丢弃 */
  function syncRouteSignature() {
    const sig = stops.map((s) => `${s.id}:${s.mode}`).join(',')
      + `|${start.y}-${start.m}-${start.d}|${start.hour}:${start.minute}|${dwell}`;
    if (sig !== routeSignature) {
      routeSignature = sig;
      legRoutes = [];
      setPlanStatus('');
    }
  }

  function routeSummaryText(route, modeKey) {
    const mode = MODES[modeKey] || MODES.walk;
    const parts = [mode.label, fmtKm((Number(route.distance) || 0) / 1000), `${route.minutes} 分钟`];
    const lines = (route.segments || [])
      .filter((seg) => seg.line)
      .map((seg) => seg.line + (seg.stops ? `(${seg.stops}站)` : ''));
    if (lines.length) parts.push(lines.join(' → '));
    return parts.join(' · ');
  }

  /** 公交方案里最长的一段步行（公里），用来判断要不要换「少步行」策略 */
  function maxWalkKm(route) {
    let max = 0;
    ((route && route.segments) || []).forEach((seg) => {
      if (seg.kind === '步行') {
        max = Math.max(max, (Number(seg.distance) || 0) / 1000);
      }
    });
    return max;
  }

  /** 末班校验：按已规划的时刻推算到站时间，晚于末班就提示 */
  function legWarnings(leg, route) {
    const out = [];
    if (!route || !route.ok || !leg || leg.depart == null) return out;
    let clock = leg.depart;
    (route.segments || []).forEach((seg) => {
      const lastMin = clockToMinutes(seg.last);
      if (lastMin != null && clock > lastMin) {
        out.push(`${seg.line || '这条线路'}末班 ${seg.last}，这个点可能赶不上`);
      }
      if (seg.minutes != null) clock += seg.minutes;
    });
    return out;
  }

  function renderLegDetail(index, route) {
    const segs = route && route.segments ? route.segments : [];
    if (!segs.length) return '';
    const rows = segs.map((seg) => {
      const main = [];
      if (seg.line) main.push(`<span class="trip-seg-line">${esc(seg.line)}</span>`);
      if (seg.from || seg.to) {
        main.push(`<span class="trip-seg-route">${esc(seg.from || '上车')} → ${esc(seg.to || '下车')}`
          + (seg.stops ? ` · ${seg.stops} 站` : '') + '</span>');
      }
      if (seg.text) main.push(`<span class="trip-seg-route">${esc(seg.text)}</span>`);

      const meta = [];
      if (seg.distance) meta.push(fmtKm(seg.distance / 1000));
      if (seg.minutes != null) meta.push(`${seg.minutes} 分`);
      const times = [];
      if (seg.first) times.push(`首 ${seg.first}`);
      if (seg.last) times.push(`末 ${seg.last}`);

      return '<div class="trip-seg">'
        + `<span class="trip-seg-kind">${esc(seg.kind)}</span>`
        + '<span class="trip-seg-main">' + main.join(' ') + '</span>'
        + '<span class="trip-seg-meta">' + esc(meta.join(' · '))
        + (times.length ? `<em>${esc(times.join(' '))}</em>` : '') + '</span>'
        + '</div>';
    });
    return '<div class="trip-leg-detail" data-leg-detail="' + index + '" style="display:none;">'
      + rows.join('') + '</div>';
  }

  /**
   * 逐段串行规划：每一段的出发时刻取上一段的到达时刻，
   * 公交方案随时刻变化，不能并发。
   */
  async function startPlanning() {
    if (planning) return;
    if (stops.length < 2) {
      toast('至少要有起点和终点才能规划。', 'error');
      return;
    }
    if (typeof AmapMap === 'undefined' || typeof AmapMap.planRoute !== 'function') {
      toast('高德模块还没加载，无法规划。', 'error');
      return;
    }
    if (typeof AmapMap.hasConfig === 'function' && !AmapMap.hasConfig()) {
      toast('还没有配置高德 JS API Key，可在「关于」页设置。', 'error');
      return;
    }

    syncRouteSignature();
    planning = true;
    const btn = $('trip-plan-btn');
    if (btn) btn.disabled = true;

    const total = computePlan().legs.length;
    let okCount = 0;
    let failCount = 0;
    let firstMessage = '';

    try {
      for (let i = 0; i < total; i++) {
        // 每轮重算：上一段的真实用时会影响下一段的出发时刻
        const leg = computePlan().legs[i];
        if (!leg) break;                  // 规划途中行程被改短了
        if (!hasCoord(leg.from) || !hasCoord(leg.to)) {
          legRoutes[i] = { ok: false, message: '这一段缺坐标' };
          failCount += 1;
          renderTimeline();
          continue;
        }

        const key = routeKey(leg.from, leg.to, leg.modeKey, leg.depart);
        let route = routeCache.get(key);
        if (!route) {
          setPlanStatus(`正在规划第 ${i + 1}/${total} 段…`);
          const opts = { city: cityOfStop(leg.from) };
          route = await AmapMap.planRoute(leg.from, leg.to, leg.modeKey, opts);
          // 先要最少时间；某一段步行超过上限时，再按「少步行」要一次，取步行更短的那个
          if (leg.modeKey === 'transit' && route && route.ok) {
            const walkKm = maxWalkKm(route);
            if (walkKm > WALK_LIMIT_KM) {
              const alt = await AmapMap.planRoute(leg.from, leg.to, leg.modeKey, { ...opts, policy: 3 });
              if (alt && alt.ok && maxWalkKm(alt) < walkKm) route = alt;
            }
          }
          routeCache.set(key, route);
        }
        legRoutes[i] = route;

        if (route && route.ok) {
          okCount += 1;
        } else {
          failCount += 1;
          if (!firstMessage) firstMessage = (route && route.message) || '';
        }
        renderTimeline();
      }
    } finally {
      planning = false;
      if (btn) btn.disabled = false;
      renderTimeline();
    }

    if (okCount && !failCount) {
      setPlanStatus(`已规划 ${okCount} 段`, 'ok');
      toast(`已规划 ${okCount} 段路线。`);
    } else if (okCount) {
      setPlanStatus(`已规划 ${okCount} 段，${failCount} 段退回估算`, 'warn');
      toast(`已规划 ${okCount} 段，${failCount} 段退回估算${firstMessage ? `：${firstMessage}` : ''}`, 'error');
    } else {
      setPlanStatus('规划失败，仍按估算显示', 'error');
      toast(firstMessage || '高德没有返回可用路线。', 'error');
    }
  }

  function renderTimeline() {
    const wrap = $('trip-timeline');
    const summary = $('trip-summary');
    if (!wrap || !summary) return;
    syncRouteSignature();

    if (stops.length < 2) {
      wrap.innerHTML = '';
      summary.innerHTML = stops.length === 1
        ? '<span class="trip-hint">再加一个站点，就能排出路段用时。</span>'
        : '';
      return;
    }

    const plan = computePlan();
    const rows = [];

    stops.forEach((stop, i) => {
      const isFirst = i === 0;
      const isLast = i === stops.length - 1;
      const role = isFirst ? '起点' : (isLast ? '终点' : `途经 ${i}`);
      const roleCls = isFirst ? 'start' : (isLast ? 'end' : 'via');
      const leg = i > 0 ? plan.legs[i - 1] : null;
      const clock = isFirst ? fmtClock(plan.startMin) : fmtClock(leg && leg.arrive);

      const note = hasCoord(stop) ? `${role} · 停留 ${dwell} 分` : `${role} · 未定位`;

      rows.push('<div class="trip-tl-stop ' + roleCls + '">'
        + '<span class="trip-tl-time">' + clock + '</span>'
        + '<span class="trip-tl-dot"></span>'
        + '<div class="trip-tl-body">'
        + '<span class="trip-tl-name">' + esc(stop.name) + '</span>'
        + '<span class="trip-tl-note">' + esc(note) + '</span>'
        + '</div></div>');

      if (i < stops.length - 1) {
        // 这一段是从第 i 站出发的那一段（不是到达第 i 站的那一段）
        const out = plan.legs[i];
        const route = out && out.routed ? legRoutes[i] : null;
        const minutesText = out && out.minutes != null ? `${out.minutes} 分` : '—';
        const legTextOut = route ? routeSummaryText(route, out.modeKey) : legText(out);
        const hasDetail = Boolean(route && route.segments && route.segments.length);
        const warns = route ? legWarnings(out, route) : [];

        rows.push('<div class="trip-tl-leg">'
          + '<span class="trip-tl-time">' + minutesText + '</span>'
          + '<span class="trip-tl-line"></span>'
          + '<span class="trip-tl-leg-text">' + esc(legTextOut)
          + (route ? '' : ' <em class="trip-est">估算</em>')
          + '</span>'
          + (hasDetail ? `<button type="button" class="trip-leg-toggle" data-leg-toggle="${i}">详情</button>` : '')
          + '</div>');
        if (warns.length) {
          rows.push('<div class="trip-tl-leg trip-tl-warn"><span class="trip-tl-time"></span>'
            + '<span class="trip-tl-line"></span>'
            + '<span class="trip-tl-leg-text">' + esc(warns.join('；')) + '</span></div>');
        }
        if (hasDetail) rows.push(renderLegDetail(i, route));
      }
    });

    wrap.innerHTML = rows.join('');

    const bits = [];
    bits.push(`共 ${stops.length} 站`);
    bits.push(`全程约 ${fmtKm(plan.kmSum)}`);
    if (plan.total != null) bits.push(`预计 ${fmtDuration(plan.total)}`);
    const head = bits.join(' · ');

    const routedCount = plan.legs.filter((leg) => leg.routed).length;
    const clockLine = plan.lastArrive != null
      ? `出发 ${fmtClock(plan.startMin)} → 到达终点 ${fmtClock(plan.lastArrive)}`
        + `（含每站停留 ${dwell} 分钟${routedCount ? `，${routedCount} 段走高德路线` : ''}）`
      : `出发 ${fmtClock(plan.startMin)} · 部分路段缺少坐标，用时没算全`;

    summary.innerHTML = '<span class="trip-sum-main">' + esc(head) + '</span>'
      + '<span class="trip-sum-sub">' + esc(clockLine) + '</span>';
  }

  function renderAll() {
    renderCandidates();
    renderStops();
    renderTimeline();
  }

  // ============================================================
  // 增删与排序
  // ============================================================
  async function addStop(stop) {
    if (!stop) return;
    const key = stopKey(stop);
    if (stops.some((item) => stopKey(item) === key)) {
      toast('这个网点已经在行程里了。');
      return;
    }
    if (stops.length >= MAX_STOPS) {
      let ok = true;
      if (typeof Dialog !== 'undefined' && typeof Dialog.confirm === 'function') {
        ok = await Dialog.confirm(
          `行程里已经有 ${stops.length} 站，再加时间轴会很长。\n\n仍要添加吗？`
        );
      }
      if (!ok) return;
    }

    const coords = stop.kind === 'office' ? coordOfOffice(stop) : null;
    if (coords) applyCoord(stop, coords);

    // 终点已经指定成高德地点时，新加的网点插在它前面，别把终点顶成途经
    const tail = stops.length > 1 && stops[stops.length - 1].kind === 'poi'
      ? stops.length - 1
      : stops.length;
    stops.splice(tail, 0, stop);
    renderAll();
  }

  function removeStop(index) {
    if (index < 0 || index >= stops.length) return;
    stops.splice(index, 1);
    renderAll();
  }

  function moveStop(from, to) {
    if (from === to || from < 0 || to < 0) return;
    if (from >= stops.length || to >= stops.length) return;
    const [moved] = stops.splice(from, 1);
    stops.splice(to, 0, moved);
    renderAll();
  }

  function clearStops() {
    stops = [];
    renderAll();
  }

  // ============================================================
  // 起终点：改成高德地点
  // ============================================================
  function applyPoi(slot, poi) {
    const stop = poiStop(poi);
    if (slot === 'start') {
      if (stops.length && stops[0].kind === 'poi') stops.shift();
      stops.unshift(stop);
    } else {
      if (stops.length && stops[stops.length - 1].kind === 'poi') stops.pop();
      stops.push(stop);
    }
    renderAll();
    toast(`已设为${slot === 'start' ? '起点' : '终点'}：${stop.name}`);
  }

  function bindPoiSearch(inputId, slot) {
    const input = $(inputId);
    if (!input || !input.parentNode) return;

    const wrap = input.parentNode;
    let panel = null;
    let timer = 0;
    let requestId = 0;

    const hide = () => {
      if (panel) {
        panel.style.display = 'none';
        panel.innerHTML = '';
      }
    };

    const ensurePanel = () => {
      if (!panel) {
        panel = document.createElement('div');
        panel.className = 'po-suggestions trip-se-suggestions';
        wrap.appendChild(panel);
      }
      return panel;
    };

    const search = async () => {
      const keyword = input.value.trim();
      if (keyword.length < POI_MIN_CHARS) { hide(); return; }

      const myId = ++requestId;
      const box = ensurePanel();
      box.innerHTML = '<div class="po-suggestions-header">正在搜索…</div>';
      box.style.display = 'block';

      try {
        if (typeof AmapMap === 'undefined' || typeof AmapMap.searchPoi !== 'function') {
          throw new Error('高德模块未加载');
        }
        const ready = await AmapMap.ensureService();
        if (!ready || !ready.ok) throw new Error((ready && ready.message) || '高德服务不可用');
        const pois = await AmapMap.searchPoi(keyword, scope.city || scope.province || '');
        if (myId !== requestId) return;
        if (!pois || !pois.length) {
          box.innerHTML = '<div class="po-suggestions-header">没搜到地点，换个关键字试试</div>';
          return;
        }
        box.innerHTML = '<div class="po-suggestions-header">高德地点（点击设为'
          + (slot === 'start' ? '起点' : '终点') + '）：</div>';
        pois.slice(0, 10).forEach((poi) => {
          const item = document.createElement('div');
          item.className = 'po-suggestion-item';
          item.innerHTML = '<span class="po-si-name">' + esc(poi.name) + '</span>'
            + '<span class="po-si-loc">' + esc(poi.address || '') + '</span>';
          // mousedown：抢在 blur 收起之前处理
          item.addEventListener('mousedown', (event) => {
            event.preventDefault();
            applyPoi(slot, poi);
            hide();
            input.value = '';
          });
          box.appendChild(item);
        });
      } catch (error) {
        if (myId !== requestId) return;
        box.innerHTML = '<div class="po-suggestions-header">'
          + esc((error && error.message) || '搜索失败') + '</div>';
      }
    };

    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(search, 350);
    });
    input.addEventListener('blur', () => { setTimeout(hide, 180); });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      clearTimeout(timer);
      search();
    });
  }

  // ============================================================
  // 补齐坐标
  // ============================================================
  function setFillStatus(text) {
    const el = $('trip-fill-status');
    if (el) el.textContent = text || '';
  }

  /**
   * 对涉及到的每个区县跑一次 OfficeRefs.resolve（11185 按名称查）。
   * resolve 会跳过已收集网点，所以「有记录但没坐标」的站点不在这里解决，
   * 它们在站点行里给出「去定位」入口。
   */
  async function fillCoords() {
    if (filling) return;

    const targets = stops.filter((stop) => stop.kind === 'office' && !hasCoord(stop));
    if (!targets.length) {
      toast('所有站点都已有坐标。');
      return;
    }
    if (typeof OfficeRefs === 'undefined' || typeof OfficeRefs.resolve !== 'function') {
      toast('参考库模块未加载，无法补齐坐标。', 'error');
      return;
    }

    filling = true;
    const btn = $('trip-fill-coords');
    if (btn) btn.disabled = true;

    const groups = new Map();
    targets.forEach((stop) => {
      const key = [stop.province, stop.city, stop.district].join('|');
      if (!groups.has(key)) {
        groups.set(key, {
          province: stop.province,
          city: stop.city,
          district: stop.district,
          items: [],
        });
      }
      groups.get(key).items.push(stop);
    });

    let unmatchedCount = 0;
    let done = 0;
    try {
      for (const group of groups.values()) {
        const where = [group.city, group.district].filter(Boolean).join(' ') || group.province;
        setFillStatus(`补齐坐标 ${done + 1}/${groups.size}：${where}`);
        let result = null;
        try {
          result = await OfficeRefs.resolve(
            { province: group.province, city: group.city, district: group.district },
            {
              onProgress: (n, total) => setFillStatus(`补齐坐标：${where} ${n}/${total}`),
            }
          );
        } catch (error) {
          result = null;
        }
        if (result && Array.isArray(result.unmatched)) unmatchedCount += result.unmatched.length;
        done += 1;
      }
    } finally {
      filling = false;
      if (btn) btn.disabled = false;
      setFillStatus('');
    }

    // 11185 刚写进坐标缓存，丢掉旧结果再重新取
    invalidateMemo();
    stops.forEach((stop) => {
      if (stop.kind !== 'office' || hasCoord(stop)) return;
      applyCoord(stop, coordOfOffice(stop));
    });
    renderAll();

    const left = stops.filter((stop) => stop.kind === 'office' && !hasCoord(stop)).length;
    if (!left) {
      toast('坐标已补齐。');
    } else if (unmatchedCount) {
      toast(`还有 ${left} 个站点没定位，可在站点行里手动匹配。`, 'error');
    } else {
      toast(`还有 ${left} 个站点没定位，可在站点行里逐条补。`, 'error');
    }
  }

  /** 未定位站点：有记录的去记录里定位，没记录的手动匹配参考库坐标 */
  function openLocate(index) {
    const stop = stops[index];
    if (!stop) return;

    if (stop.recordId && typeof CoordDialog !== 'undefined' && typeof CoordDialog.open === 'function') {
      const opened = CoordDialog.open(stop.recordId, {
        onSaved: () => {
          const record = typeof RecordStore !== 'undefined' ? RecordStore.getById(stop.recordId) : null;
          const coords = record && typeof RecordStore.getCoords === 'function'
            ? RecordStore.getCoords(record)
            : null;
          if (coords) {
            stop.latitude = coords.latitude;
            stop.longitude = coords.longitude;
            stop.coordSource = 'record';
          }
          renderAll();
        },
      });
      if (opened) return;
    }

    if (typeof OfficeRefDialog === 'undefined' || typeof OfficeRefDialog.open !== 'function') {
      toast('定位弹窗未加载，无法补这个站点。', 'error');
      return;
    }
    OfficeRefDialog.open({
      scope: { province: stop.province, city: stop.city, district: stop.district },
      items: [{ po: stop, candidates: [] }],
      title: '手动匹配站点坐标',
      onSaved: () => {
        invalidateMemo();
        stops.forEach((item) => {
          if (item.kind !== 'office' || hasCoord(item)) return;
          applyCoord(item, coordOfOffice(item));
        });
        renderAll();
      },
    });
  }

  // ============================================================
  // 参数控件
  // ============================================================
  function updateDateText() {
    const el = $('trip-date-text');
    if (!el) return;
    const d = startDate();
    const t = today();
    const isToday = d.y === t.y && d.m === t.m && d.d === t.d;
    el.textContent = isToday ? '今天' : fmtDate(d.y, d.m, d.d);
    el.style.color = 'var(--text)';
  }

  function populateTimeSelects() {
    const hourSel = $('trip-hour');
    const minSel = $('trip-minute');
    if (hourSel) {
      let html = '';
      for (let h = 0; h < 24; h++) html += `<option value="${h}">${pad2(h)}</option>`;
      hourSel.innerHTML = html;
      hourSel.value = String(start.hour);
    }
    if (minSel) {
      let html = '';
      for (let m = 0; m < 60; m += 5) html += `<option value="${m}">${pad2(m)}</option>`;
      minSel.innerHTML = html;
      minSel.value = String(start.minute);
    }
  }

  function populateModeSelect() {
    const sel = $('trip-mode');
    if (!sel) return;
    sel.innerHTML = modeOptions(defaultMode);
    sel.value = defaultMode;
  }

  function bindDate() {
    const input = $('trip-date-input');
    const popup = $('trip-cal-popup');
    if (!input || !popup) return;
    if (typeof CalendarPopup === 'undefined' || typeof CalendarPopup.create !== 'function') return;

    cal = CalendarPopup.create({
      popup,
      onPick(y, m, d) {
        start.y = y; start.m = m; start.d = d;
        updateDateText();
        if (cal) cal.close();
        renderTimeline();
      },
      onClose() { input.classList.remove('active'); },
    });

    input.addEventListener('click', () => {
      if (!cal) return;
      const d = startDate();
      input.classList.add('active');
      cal.open({ selected: { y: d.y, m: d.m, d: d.d }, anchor: input });
    });
  }

  function bindScopeSelects() {
    const provinceSel = $('trip-province');
    const citySel = $('trip-city');
    const districtSel = $('trip-district');
    if (!provinceSel || !citySel || !districtSel) return;

    provinceSel.addEventListener('change', () => {
      scope.province = provinceSel.value;
      scope.city = '';
      scope.district = '';
      populateCities();
      populateDistricts();
      refreshCandidates();
    });
    citySel.addEventListener('change', () => {
      scope.city = citySel.value;
      scope.district = '';
      populateDistricts();
      refreshCandidates();
    });
    districtSel.addEventListener('change', () => {
      scope.district = districtSel.value;
      refreshCandidates();
    });
  }

  function populateProvinces() {
    const sel = $('trip-province');
    if (!sel) return;
    const keep = scope.province;
    sel.innerHTML = '<option value="">全部省份</option>';
    if (typeof PODatabase !== 'undefined' && typeof PODatabase.getDataProvinces === 'function') {
      try {
        PODatabase.getDataProvinces().forEach((province) => {
          sel.innerHTML += `<option value="${escAttr(province.name)}">${esc(province.name)}</option>`;
        });
      } catch (e) { /* 参考库不可用 */ }
    }
    const has = Array.prototype.some.call(sel.options, (opt) => opt.value === keep);
    if (has) {
      sel.value = keep;
    } else if (sel.options.length > 1) {
      sel.value = '';
      scope.province = '';
    }
    // 只剩占位项（参考库还没就位）时保留 scope，避免把默认范围清掉
  }

  function populateCities() {
    const sel = $('trip-city');
    if (!sel) return;
    const keep = scope.city;
    sel.innerHTML = '<option value="">全部城市</option>';
    if (scope.province && typeof PODatabase !== 'undefined' && typeof PODatabase.getDataCities === 'function') {
      try {
        PODatabase.getDataCities(scope.province).forEach((city) => {
          sel.innerHTML += `<option value="${escAttr(city)}">${esc(city)}</option>`;
        });
      } catch (e) { /* 参考库不可用 */ }
    }
    sel.disabled = !scope.province;
    const has = Array.prototype.some.call(sel.options, (opt) => opt.value === keep);
    if (has) {
      sel.value = keep;
    } else if (sel.options.length > 1) {
      sel.value = '';
      scope.city = '';
    }
  }

  function populateDistricts() {
    const sel = $('trip-district');
    if (!sel) return;
    const keep = scope.district;
    sel.innerHTML = '<option value="">全部区县</option>';
    if (scope.province && scope.city
      && typeof PODatabase !== 'undefined' && typeof PODatabase.getDataDistricts === 'function') {
      try {
        PODatabase.getDataDistricts(scope.province, scope.city).forEach((district) => {
          sel.innerHTML += `<option value="${escAttr(district)}">${esc(district)}</option>`;
        });
      } catch (e) { /* 参考库不可用 */ }
    }
    sel.disabled = !scope.city;
    const has = Array.prototype.some.call(sel.options, (opt) => opt.value === keep);
    if (has) {
      sel.value = keep;
    } else if (sel.options.length > 1) {
      sel.value = '';
      scope.district = '';
    }
  }

  // ============================================================
  // 事件绑定
  // ============================================================
  function bindCandidateList() {
    const list = $('trip-cand-list');
    if (!list) return;
    list.addEventListener('click', (event) => {
      const btn = event.target.closest('.trip-cand-add');
      const row = event.target.closest('.trip-cand');
      const node = btn || row;
      if (!node) return;
      const pos = Number(node.dataset.pos);
      if (!Number.isFinite(pos)) return;
      const index = visible[pos];
      if (index == null) return;
      const po = candidates[index];
      if (!po) return;
      addStop(officeStop(po));
    });
  }

  function bindStopList() {
    const list = $('trip-stop-list');
    if (!list) return;

    list.addEventListener('click', (event) => {
      const del = event.target.closest('.trip-stop-del');
      if (del) {
        removeStop(Number(del.dataset.idx));
        return;
      }
      const locate = event.target.closest('.trip-stop-locate');
      if (locate) openLocate(Number(locate.dataset.idx));
    });

    list.addEventListener('change', (event) => {
      const sel = event.target.closest('.trip-stop-mode');
      if (!sel) return;
      const index = Number(sel.dataset.idx);
      const stop = stops[index];
      if (!stop) return;
      stop.mode = MODES[sel.value] ? sel.value : defaultMode;
      stop.modeTouched = true;             // 手动选过，切默认方式时不再覆盖
      renderTimeline();
    });

    list.addEventListener('dragstart', (event) => {
      const row = event.target.closest('.trip-stop');
      if (!row) return;
      dragIndex = Number(row.dataset.idx);
      row.classList.add('dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        try { event.dataTransfer.setData('text/plain', String(dragIndex)); } catch (e) { /* 忽略 */ }
      }
    });

    list.addEventListener('dragend', () => {
      dragIndex = -1;
      list.querySelectorAll('.trip-stop').forEach((row) => {
        row.classList.remove('dragging', 'drag-over');
      });
    });

    list.addEventListener('dragover', (event) => {
      if (dragIndex < 0) return;
      event.preventDefault();
      const row = event.target.closest('.trip-stop');
      list.querySelectorAll('.trip-stop').forEach((item) => {
        item.classList.toggle('drag-over', item === row && Number(item.dataset.idx) !== dragIndex);
      });
    });

    list.addEventListener('drop', (event) => {
      if (dragIndex < 0) return;
      event.preventDefault();
      const row = event.target.closest('.trip-stop');
      if (!row) return;
      const to = Number(row.dataset.idx);
      const from = dragIndex;
      dragIndex = -1;
      list.querySelectorAll('.trip-stop').forEach((item) => {
        item.classList.remove('dragging', 'drag-over');
      });
      moveStop(from, to);
    });
  }

  function bindToolbar() {
    const refreshBtn = $('trip-cand-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        populateProvinces();
        populateCities();
        populateDistricts();
        refreshCandidates();
      });
    }

    const filter = $('trip-cand-filter');
    if (filter) {
      filter.addEventListener('input', () => {
        filterText = filter.value;
        renderCandidates();
      });
    }

    const fillBtn = $('trip-fill-coords');
    if (fillBtn) fillBtn.addEventListener('click', () => { fillCoords(); });

    const planBtn = $('trip-plan-btn');
    if (planBtn) planBtn.addEventListener('click', () => { startPlanning(); });

    // 路段详情是渲染出来的，用委托，避免每次重画都重新绑
    const timeline = $('trip-timeline');
    if (timeline) {
      timeline.addEventListener('click', (event) => {
        const btn = event.target.closest('.trip-leg-toggle');
        if (!btn) return;
        const index = btn.dataset.legToggle;
        const detail = timeline.querySelector(`.trip-leg-detail[data-leg-detail="${index}"]`);
        if (!detail) return;
        const open = detail.style.display !== 'none';
        detail.style.display = open ? 'none' : 'block';
        btn.textContent = open ? '详情' : '收起';
      });
    }

    const clearBtn = $('trip-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', async () => {
        if (!stops.length) return;
        let ok = true;
        if (typeof Dialog !== 'undefined' && typeof Dialog.confirm === 'function') {
          ok = await Dialog.confirm(`清空行程里的 ${stops.length} 个站点？`);
        }
        if (ok) clearStops();
      });
    }

    const hourSel = $('trip-hour');
    if (hourSel) {
      hourSel.addEventListener('change', () => {
        start.hour = Number(hourSel.value) || 0;
        renderTimeline();
      });
    }
    const minSel = $('trip-minute');
    if (minSel) {
      minSel.addEventListener('change', () => {
        start.minute = Number(minSel.value) || 0;
        renderTimeline();
      });
    }

    const dwellInput = $('trip-dwell');
    if (dwellInput) {
      dwellInput.addEventListener('change', () => {
        const value = Number(dwellInput.value);
        dwell = Number.isFinite(value) ? Math.min(180, Math.max(0, Math.round(value))) : DWELL_DEFAULT;
        dwellInput.value = String(dwell);
        renderTimeline();
      });
    }

    const modeSel = $('trip-mode');
    if (modeSel) {
      modeSel.addEventListener('change', () => {
        defaultMode = MODES[modeSel.value] ? modeSel.value : 'walk';
        // 只改「还没单独设过」的站点：用户手动选过的方式不覆盖
        stops.forEach((stop) => {
          if (!stop.modeTouched) stop.mode = defaultMode;
        });
        renderStops();
        renderTimeline();
      });
    }
  }

  // ============================================================
  // 对外接口
  // ============================================================
  /** 进页面时调用：参考库可能刚导入完，重拉一次行政区与候选池 */
  async function refresh() {
    init();
    // 参考库是启动后才水合的：没就位时先等一次，否则行政区下拉会是空的
    if (typeof PODatabase !== 'undefined' && typeof PODatabase.ready === 'function') {
      try { await PODatabase.ready(); } catch (e) { /* 按空库处理 */ }
    }
    if (!scope.province) {
      const fallback = defaultScope();
      if (fallback) {
        scope = { province: fallback.province, city: fallback.city, district: fallback.district };
      }
    }
    populateProvinces();
    populateCities();
    populateDistricts();
    await refreshCandidates();
    updateDateText();
    renderStops();
    renderTimeline();
  }

  function init() {
    if (initialized) return;
    initialized = true;

    if (!start.y) {
      const t = today();
      start.y = t.y; start.m = t.m; start.d = t.d;
    }

    populateTimeSelects();
    populateModeSelect();
    bindDate();
    bindScopeSelects();
    bindCandidateList();
    bindStopList();
    bindToolbar();
    bindPoiSearch('trip-start-input', 'start');
    bindPoiSearch('trip-end-input', 'end');

    updateDateText();
  }

  const api = {
    init,
    refresh,
    isInitialized: () => initialized,
    /** 供调试 / 后续 P2 复用 */
    stops: () => stops.map((stop) => Object.assign({}, stop)),
  };
  window.TripPlan = api;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  return api;
})();
