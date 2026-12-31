/**
 * 网点分布页 — 参考库网点（未收集）点位
 * ======================================
 * 「含未收集网点」开关打开后，除了本机记录，还要把参考库里该区县的网点也画到
 * 地图上。参考库（base/ 的 POST 数据，见 PODatabase；港澳台见 PostalStore）只有
 * 名称和地址、没有坐标，所以坐标按下面的顺序取：
 *
 *   1. 本机缓存（cache/coords/oref_coords.json）—— 查过 / 手动匹配过的直接复用；
 *   2. 11185 按名称查（OrgCode.lookup）—— 返回经纬度就写进缓存；
 *   3. 还是拿不到 → 交给「未收集网点坐标匹配」弹窗手动定位。
 *
 * 「已收集」的判定沿用「网点检索」页的口径：省 + 区县 + 名称（去尾部括注）+ 邮编，
 * 只认 POST、不算假邮局；港澳台用「省 + 局名」宽松匹配（见 js/tools.js）。
 * 地图上再容忍一层「省 + 区县 + 名称一致、只是邮编对不上」的情况，否则同一个
 * 网点会在图上画出实心 + 空心两个点。
 * 参考库只取 POST 当前库：SPB 与历史归档的名称口径不同，混进来会把同一个
 * 网点列两遍，也与「已收集」的匹配口径对不上。
 *
 * 依赖: PODatabase、PostalStore、PostmarkData、RecordStore、OrgCode、IdbKV
 */

const OfficeRefs = (function () {
  'use strict';

  /** 磁盘缓存键：matchKey → { latitude, longitude, source, at } */
  const CACHE_KEY = 'oref_coords';
  /** 匹配键分隔符（与 tools.js 的 collectedKey 同口径） */
  const SEP = '\u0001';
  /** 一次最多查多少条：误开一个大范围时别把接口刷爆，剩下的列进待匹配 */
  const LOOKUP_LIMIT = 300;
  /** 并发查询数（11185 接口对并发敏感，4 路比较稳） */
  const CONCURRENCY = 4;
  /** 网点分布按区县全量匹配，查询半径取服务端上限（1000 km），等同不受半径限制 */
  const LOOKUP_RADIUS = 1000000;
  /** 连续这么多条都请求失败，就当作接口不可用，停止自动匹配 */
  const ERROR_STREAK_LIMIT = 4;

  /** matchKey → 坐标；ready() 之后可用 */
  let coords = null;
  let readyPromise = null;
  let dirty = false;
  /**
   * matchKey → { at, candidates, reason }：本次会话里查过、但没拿到坐标的。
   * 不落盘：每次重画都重新查一遍接口既慢又容易被限流，这里只在本会话里挡 6 小时。
   */
  const misses = new Map();
  const MISS_TTL_MS = 6 * 60 * 60 * 1000;

  function clean(value) {
    return String(value == null ? '' : value).trim();
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** 归一化网点名称：去掉末尾的状态括注（与「网点检索」一致） */
  function normName(value) {
    let name = clean(value);
    const trailingParen = /\s*[（(][^（()）]*[）)]\s*$/;
    while (trailingParen.test(name)) name = name.replace(trailingParen, '');
    return name;
  }

  /** 参考库里带「（撤销）」括注的行：不作为待收集网点（暂停类括注视为正常网点，见 isPaused） */
  function isRetired(row) {
    const name = clean(row && row.name);
    return /[（(]\s*(?:已)?撤销\s*[）)]\s*$/.test(name);
  }

  /**
   * 参考库里带「（暂停）」这类暂停营业括注的行：仍视为正常网点（参与收集统计），
   * 但地图上点位描边发灰，与正常网点区分。2026-12-26 起暂停类不再从待收集清单剔除。
   */
  function isPaused(row) {
    const name = clean(row && row.name);
    return /[（(]\s*(?:假期暂停|暂停|临时停业|停业|装修中|歇业|停用)\s*[）)]\s*$/.test(name);
  }

  /**
   * 匹配键：大陆用「省 + 区县 + 名称 + 邮编」，港澳台用「省 + 局名」。
   * @param {object} row 参考库记录或 {province, district, name, postalCode}
   * @returns {string}
   */
  function matchKey(row) {
    if (!row) return '';
    if (row.regionOffice) {
      return [clean(row.province), normName(row.name)].join(SEP);
    }
    return [clean(row.province), clean(row.district), normName(row.name), clean(row.postalCode)].join(SEP);
  }

  /**
   * 宽松匹配键：省 + 区县 + 名称（不含邮编）。
   * 只用于判断「这个参考网点是不是已经收集过」：记录里的邮编被改过、
   * 或者旧记录没填邮编时，严格键会对不上，地图上就会多出一个重复的空心圈。
   */
  function looseKey(row) {
    if (!row) return '';
    if (row.regionOffice) return matchKey(row);
    return [clean(row.province), clean(row.district), normName(row.name)].join(SEP);
  }

  /** 先按省、区县、名称建索引，邮编留给同名候选核对。 */
  function recordMatchKeys(record) {
    if (!record) return [];
    const row = {
      province: record.province,
      district: record.district,
      name: record.postOffice,
    };
    return [
      looseKey(row),
      matchKey({ province: record.province, name: record.postOffice, regionOffice: true }),
    ];
  }

  // ============================================================
  // 坐标缓存
  // ============================================================
  function ready() {
    if (readyPromise) return readyPromise;
    readyPromise = (async () => {
      coords = {};
      try {
        const stored = await IdbKV.get(CACHE_KEY);
        if (stored && typeof stored === 'object') coords = stored;
      } catch (e) {
        // 磁盘缓存不可用：本次只在内存里记，重启后重新查
        console.warn('[OfficeRefs] 坐标缓存读取失败，本次仅用内存:', e && e.message);
      }
      return true;
    })();
    return readyPromise;
  }

  /** 把内存里的坐标落盘（没有改动时直接返回） */
  async function persist() {
    if (!dirty) return;
    dirty = false;
    try {
      await IdbKV.set(CACHE_KEY, coords);
    } catch (e) {
      console.warn('[OfficeRefs] 坐标缓存写入失败:', e && e.message);
    }
  }

  /** 读某个参考网点的缓存坐标；没有 / 不合法时返回 null */
  function getCoords(row) {
    const key = matchKey(row);
    if (!key || !coords) return null;
    const hit = coords[key];
    if (!hit) return null;
    const latitude = Number(hit.latitude);
    const longitude = Number(hit.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    return {
      latitude,
      longitude,
      source: clean(hit.source) || 'manual',
      at: clean(hit.at),
    };
  }

  /**
   * 写入 / 覆盖某个参考网点的坐标（自动匹配与手动匹配都走这里）。
   * @param {object} row 参考库记录
   * @param {{latitude:number, longitude:number, source?:string, at?:string}} value
   * @returns {{latitude:number, longitude:number, source:string, at:string}|null}
   */
  function setCoords(row, value) {
    const key = matchKey(row);
    if (!key || !value) return null;
    const latitude = Number(value.latitude);
    const longitude = Number(value.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
    if (latitude === 0 && longitude === 0) return null;

    if (!coords) coords = {};
    const source = clean(value.source);
    coords[key] = {
      latitude,
      longitude,
      source: source === 'lookup' || source === 'amap' || source === 'manual' ? source : 'manual',
      at: clean(value.at) || new Date().toISOString(),
    };
    misses.delete(key);
    dirty = true;
    persist();                       // 不 await：落盘失败只记日志，不影响本次显示
    return getCoords(row);
  }

  // ============================================================
  // 参考库网点清单
  // ============================================================
  /**
   * 指定省、市或区县的 POST 网点（当前库，不含历史归档与「（撤销）」括注行，保留暂停网点）。
   * @param {{province:string, city?:string, district?:string}} scope
   * @returns {Array<object>}
   */
  function referenceOffices(scope) {
    const out = [];
    const seen = new Set();
    const province = clean(scope && scope.province);
    const city = clean(scope && scope.city);
    const district = clean(scope && scope.district);
    if (!province) return out;

    const push = (row) => {
      if (!row || !clean(row.name) || isRetired(row)) return;
      if (clean(row.source) !== 'post') return;         // SPB 与历史归档不参与
      const key = matchKey(row);
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push(row);
    };

    if (typeof PODatabase !== 'undefined' && typeof PODatabase.search === 'function') {
      try {
        PODatabase.search({
          province,
          city,
          district,
          source: 'post',
          includeHistory: false,
          limit: Number.MAX_SAFE_INTEGER,
        }).forEach(push);
      } catch (e) { /* 参考库不可用时只靠 PostalStore */ }
    }

    if (typeof PostalStore !== 'undefined' && typeof PostalStore.getAll === 'function') {
      try {
        PostalStore.getAll().forEach((row) => {
          if (!row || row.province !== province) return;
          if (district && clean(row.district) !== district) return;
          // 港澳台参考库没有区县层级，city 是「地区」写法，只在能对上时过滤
          if (city && clean(row.city) && clean(row.city) !== city) return;
          push(row);
        });
      } catch (e) { /* 港澳台数据不可用 */ }
    }

    return out;
  }

  /** 地图与查缺共用一份判定。保留命中的记录，供查缺追溯依据。 */
  function collectedIndex(records = typeof RecordStore === 'undefined' ? [] : RecordStore.getAll()) {
    const index = new Map();
    records.forEach((record) => {
      if (!record || record.status === 'fake') return;
      recordMatchKeys(record).forEach((key) => {
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(record);
      });
    });
    function find(po) {
      const matches = index.get(looseKey(po)) || [];
      if (po.regionOffice || !po.city || !matches.length) return matches;
      // 同省多个城市可能都有「城区」或空区县。容忍邮编变更时，不能把异市同名局也算进来。
      const city = PostmarkData.normalizeMunicipalityCity(po.province, po.city);
      return matches.filter(r => !r.city || PostmarkData.normalizeMunicipalityCity(r.province, r.city) === city
        || (po.postalCode && r.postalCode === po.postalCode));
    }
    return { find };
  }

  // ============================================================
  // 11185 按名称查坐标
  // ============================================================
  /** 查询结果里的坐标 → 缓存值；没有可用坐标返回 null */
  function coordsFromResult(res) {
    if (!res || !res.matched) return null;
    if (res.latitude == null || res.longitude == null) return null;
    const latitude = Number(res.latitude);
    const longitude = Number(res.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
    if (latitude === 0 && longitude === 0) return null;
    return { latitude, longitude, source: 'lookup', at: new Date().toISOString() };
  }

  /** 单条查询：被限流时退避重试（与「按邮编遍历」同一套处理） */
  async function lookupOnce(row) {
    if (typeof OrgCode === 'undefined' || typeof OrgCode.lookup !== 'function') return null;

    for (let attempt = 0; attempt < 3; attempt++) {
      let res = null;
      try {
        res = await OrgCode.lookup({
          province: clean(row.province),
          city: clean(row.city),
          district: clean(row.district),
          // 查 11185 前剥掉状态括注：11185 里的网点名没有「（暂停）」，用原始名反而更难匹配上
          name: normName(row.name),
          radius: LOOKUP_RADIUS,
        });
      } catch (e) {
        res = { ok: false, matched: false, reason: 'request-failed', message: e && e.message };
      }
      if (res && res.ok === false && res.reason === 'throttled') {
        await sleep(700 * (attempt + 1));
        continue;
      }
      return res;
    }
    return { ok: false, matched: false, reason: 'throttled' };
  }

  /**
   * 列出某区县内参考库网点，并尽量补齐坐标。
   *
   * @param {{province:string, city?:string, district?:string}} scope
   * @param {{onProgress?:function, shouldAbort?:function, office?:object}} [opts]
   *   office：从查缺清单定位时只查询这个网点，不触发整个区县的请求
   *   onProgress(done, total)：自动匹配进度；shouldAbort() 返回 true 时尽快停止
   * @returns {Promise<{
   *   total:number, collected:number, located:Array<{po:object, latitude:number, longitude:number, source:string}>,
   *   unmatched:Array<{po:object, candidates:Array, reason:string}>, cached:number, lookedUp:number,
   *   truncated:boolean, error?:string}>}
   */
  async function resolve(scope, opts) {
    await ready();
    // 参考库是异步水合的：没就位时先等一次（幂等，已就位时立刻返回）
    if (typeof PODatabase !== 'undefined' && typeof PODatabase.ready === 'function') {
      try { await PODatabase.ready(); } catch (e) { /* 参考库不可用时按空库处理 */ }
    }
    if (typeof PostalStore !== 'undefined' && typeof PostalStore.ready === 'function') {
      try { await PostalStore.ready(); } catch (e) { /* 港澳台数据不可用 */ }
    }
    const options = opts || {};

    const list = options.office ? [options.office] : referenceOffices(scope);
    const result = {
      total: list.length,
      collected: 0,
      located: [],
      unmatched: [],
      cached: 0,
      lookedUp: 0,
      truncated: false,
    };
    if (list.length === 0) return result;

    const collected = collectedIndex();
    const todo = [];

    list.forEach((po) => {
      if (collected.find(po).length) {
        result.collected++;
        return;
      }
      const hit = getCoords(po);
      if (hit) {
        result.cached++;
        result.located.push({ po, ...hit });
        return;
      }
      // 本会话已经查过、确认没有坐标：直接进待匹配，不重复请求接口
      const miss = misses.get(matchKey(po));
      if (miss && Date.now() - miss.at < MISS_TTL_MS) {
        result.unmatched.push({ po, candidates: miss.candidates, reason: miss.reason || 'cached-miss' });
        return;
      }
      todo.push(po);
    });

    const targets = todo.slice(0, LOOKUP_LIMIT);
    result.truncated = todo.length > targets.length;

    const aborted = () => typeof options.shouldAbort === 'function' && options.shouldAbort();

    let done = 0;
    let next = 0;
    let errorStreak = 0;
    let stopByError = false;
    /** 已经查过的下标：中断时用来把没查到的补进待匹配 */
    const processed = new Set();

    async function worker() {
      while (true) {
        if (aborted() || stopByError) return;
        const index = next++;
        if (index >= targets.length) return;
        const po = targets[index];
        processed.add(index);

        const res = await lookupOnce(po);
        done++;
        if (typeof options.onProgress === 'function') {
          try { options.onProgress(done, targets.length); } catch (e) { /* 忽略 */ }
        }
        if (aborted()) return;

        const hit = coordsFromResult(res);
        if (hit) {
          errorStreak = 0;
          const saved = setCoords(po, hit);
          if (saved) {
            result.lookedUp++;
            result.located.push({ po, ...saved });
          }
          continue;
        }

        // 接口连续失败（断网 / 服务端异常）：别把整批都跑一遍再报错。
        // 先把当前这条记进待匹配，再决定要不要整体停下。
        const failed = res && res.ok === false && res.reason === 'request-failed';
        const candidates = (res && Array.isArray(res.candidates)) ? res.candidates : [];
        const reason = clean(res && res.reason);
        result.unmatched.push({ po, candidates, reason });

        // 「确实没查到」记进本会话的 miss 表；限流 / 断网属于临时故障，不记
        if (reason !== 'throttled' && reason !== 'request-failed') {
          misses.set(matchKey(po), { at: Date.now(), candidates, reason });
        }

        if (failed) {
          errorStreak++;
          if (errorStreak >= ERROR_STREAK_LIMIT && result.lookedUp === 0) {
            stopByError = true;
            return;
          }
        } else {
          errorStreak = 0;
        }
      }
    }

    const workers = Math.min(CONCURRENCY, Math.max(1, targets.length));
    await Promise.all(Array.from({ length: workers }, worker));

    // 中断或超限：没查到的都列进待匹配，不丢网点
    targets.forEach((po, index) => {
      if (processed.has(index)) return;
      result.unmatched.push({
        po,
        candidates: [],
        reason: stopByError ? 'request-failed' : 'over-limit',
      });
    });
    if (result.truncated) {
      todo.slice(targets.length).forEach((po) => {
        result.unmatched.push({ po, candidates: [], reason: 'over-limit' });
      });
    }
    if (stopByError) result.error = 'request-failed';

    await persist();
    return result;
  }

  return {
    ready,
    resolve,
    referenceOffices,
    collectedIndex,
    matchKey,
    getCoords,
    setCoords,
    normName,
    isPaused,
  };
})();

window.OfficeRefs = OfficeRefs;
