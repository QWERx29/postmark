/**
 * 收集概况 — 成就页与年度总结共用的汇总口径
 * ============================================
 * 依赖: RecordStore / MeterStore / MailStore / ReturnStore / WishStore /
 *       PostmarkData / PODatabase / PostalStore / PhotoKind（都按可选处理）
 *
 * 为什么单独一层
 * --------------
 * 成就评估、徽章墙进度、点亮地图、年度总结都要「记录 + 参考库」的同一套数字。
 * 如果各页面自己算，网点去重、直辖市、港澳台、完成度分母很快就会各写一套。
 * 这里只算一次，页面与评估引擎共用。
 *
 * 口径（与 docs/achievements-design.md 第 3 节一致）
 * ------------------------------------------------
 *   网点键 k1 = 省 | 有效市 | 县 | 归一化名称（有效市：直辖市取区县）
 *          k2 = 省 | 县 | 名称（忽略市）
 *          k3 = 省 | 名称（只给县为空的记录、港澳台用）
 *   匹配方向是反查：先把记录算成键集合，再扫 base 行（约 5.6 万行），
 *   命中就把该行所在的省 / 市 / 县计入覆盖。这样不用常驻 base 键索引。
 *
 *   完成度 = 可收集网点里被覆盖的数量 ÷ 可收集网点数；
 *   「可收集」= 名称不带（撤销）标注的 POST 网点（（暂停）等暂停类标注视为正常网点）。
 *   已撤销 / 假邮局 / 参考库没有的网点只算「收集过」，不进分子。
 *
 * 公开接口
 * --------
 *   Profile.build()            汇总一次（异步：等 PODatabase / PostalStore 水合）
 *   Profile.normName(s)        名称归一化
 *   Profile.parseCancelDate(v) 盖销日期解析
 *   Profile.officeKey(...)     网点键
 *   Profile.MAINLAND_PROVINCES 大陆 31 省
 *   Profile.HMT                港澳台定义
 */
const Profile = (function () {
  'use strict';

  const SEP = '\u0001';
  const GOALS_KEY = 'postmark_stats_goals';
  const ACH_KEY = 'postmark_achievements';

  const MUNICIPALITIES = new Set(['北京市', '天津市', '上海市', '重庆市']);

  const HMT = [
    { key: 'hk', province: '香港特别行政区', label: '香港' },
    { key: 'mo', province: '澳门特别行政区', label: '澳门' },
    { key: 'tw', province: '台湾省', label: '台湾' },
  ];
  const HMT_PROVINCES = new Set(HMT.map(h => h.province));

  let _mainlandCache = null;

  // ============================================================
  // 基础工具
  // ============================================================
  function clean(value) {
    return String(value == null ? '' : value).trim();
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  /**
   * 网点名称归一化：去首尾空白、压缩连续空白、去掉末尾状态括注。
   * 参考库里有「安大新区邮政所（暂停）」这类写法，括注是状态不是名称。
   */
  function normName(value) {
    let s = clean(value).replace(/\s+/g, ' ');
    let prev;
    do {
      prev = s;
      s = s.replace(/\s*[（(][^（()）]*[）)]\s*$/, '').trim();
    } while (s !== prev);
    return s;
  }

  /** 名称末尾是否带（撤销）状态标注（（暂停）等暂停类标注视为正常网点，不再剔除） */
  function isRevokedName(value) {
    return /[（(]\s*(?:已)?撤销\s*[）)]\s*$/.test(clean(value));
  }

  function isMunicipality(province) {
    return MUNICIPALITIES.has(clean(province));
  }

  /** 有效市：直辖市把区县当市用（base 导入时 _correctCity 就是这么存的） */
  function effectiveCity(province, city, district) {
    const p = clean(province);
    const d = clean(district);
    return isMunicipality(p) ? (d || clean(city)) : clean(city);
  }

  function officeKey(province, city, district, name) {
    return [
      clean(province),
      effectiveCity(province, city, district),
      clean(district),
      normName(name),
    ].join(SEP);
  }

  function keyNoCity(province, district, name) {
    return [clean(province), clean(district), normName(name)].join(SEP);
  }

  function keyNameOnly(province, name) {
    return [clean(province), normName(name)].join(SEP);
  }

  /** 大陆 31 个省级行政区（PROVINCE_DATA 去掉港澳台） */
  function mainlandProvinces() {
    if (_mainlandCache) return _mainlandCache;
    let list = [];
    try {
      if (typeof PostmarkData !== 'undefined' && PostmarkData.getAllProvinces) {
        list = PostmarkData.getAllProvinces()
          .map(p => p && p.name)
          .filter(name => name && !HMT_PROVINCES.has(name));
      }
    } catch (e) { list = []; }
    _mainlandCache = list;
    return _mainlandCache;
  }

  function safeArray(fn) {
    try {
      const v = fn();
      return Array.isArray(v) ? v : [];
    } catch (e) {
      return [];
    }
  }

  // ============================================================
  // 日期
  // ------------------------------------------------------------
  // 盖销日期在库里出现过两种写法：YYYYMMDDHH 与 YYYY.MM.DD.HH。
  // 解析不出来就返回 null，由调用方回退 createdAt，不猜。
  // ============================================================
  function parseCancelDate(value) {
    const s = clean(value);
    if (!s) return null;

    let m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})?$/);
    let y;
    let mo;
    let d;
    let h = 0;
    if (m) {
      y = Number(m[1]);
      mo = Number(m[2]);
      d = Number(m[3]);
      h = m[4] ? Number(m[4]) : 0;
    } else {
      m = s.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[.\sT-](\d{1,2}))?/);
      if (!m) return null;
      y = Number(m[1]);
      mo = Number(m[2]);
      d = Number(m[3]);
      h = m[4] ? Number(m[4]) : 0;
    }
    if (!(y >= 1900 && y <= 2200) || !(mo >= 1 && mo <= 12) || !(d >= 1 && d <= 31)) return null;

    return {
      y, m: mo, d, h,
      year: String(y),
      monthKey: `${y}-${pad2(mo)}`,
      dateKey: `${y}-${pad2(mo)}-${pad2(d)}`,
      digits: `${y}${pad2(mo)}${pad2(d)}${pad2(h)}`,
    };
  }

  /** 本地时区的日期键 YYYY-MM-DD；解析失败返回空串 */
  function localDateKey(value) {
    const d = value instanceof Date ? value : new Date(value);
    if (!d || isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function yearOfDate(value) {
    const d = value instanceof Date ? value : new Date(value);
    if (!d || isNaN(d.getTime())) return '';
    return String(d.getFullYear());
  }

  function dayNumber(dateKey) {
    const m = String(dateKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return NaN;
    return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
  }

  function shiftDateKey(dateKey, delta) {
    const n = dayNumber(dateKey);
    if (!Number.isFinite(n)) return '';
    const d = new Date((n + delta) * 86400000);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  }

  // ============================================================
  // 参考库读取（按签名缓存行数组）
  // ============================================================
  let _baseCache = { sig: '', postRows: [], spbRows: [] };

  function baseSignature() {
    let stats = null;
    try {
      stats = (typeof PODatabase !== 'undefined' && PODatabase.getStats) ? PODatabase.getStats() : null;
    } catch (e) { stats = null; }
    let hmt = 0;
    try {
      hmt = (typeof PostalStore !== 'undefined' && PostalStore.count) ? PostalStore.count() : 0;
    } catch (e) { hmt = 0; }
    return [
      (stats && stats.lastImportTime) || '',
      (stats && stats.totalCount) || 0,
      hmt,
    ].join('|');
  }

  function getBaseRows() {
    const sig = baseSignature();
    if (_baseCache.sig === sig) return _baseCache;

    let all = [];
    try {
      if (typeof PODatabase !== 'undefined' && PODatabase.search) {
        // search 默认 limit 200，这里必须显式放开
        all = PODatabase.search({ includeHistory: false, limit: Infinity }) || [];
      }
    } catch (e) {
      all = [];
    }

    _baseCache = {
      sig,
      postRows: all.filter(r => r && r.source === 'post'),
      spbRows: all.filter(r => r && r.source === 'spb'),
    };
    return _baseCache;
  }

  /** 港澳台各地区分母：优先 PostalStore 实际条数，没有就退回静态估算 */
  function hmtTotals() {
    const out = {};
    let stats = null;
    try {
      stats = (typeof PostalStore !== 'undefined' && PostalStore.getStats) ? PostalStore.getStats() : null;
    } catch (e) { stats = null; }

    if (stats) {
      if (stats.hk > 0) out['香港特别行政区'] = stats.hk;
      if (stats.mo > 0) out['澳门特别行政区'] = stats.mo;
      if (stats.tw > 0) out['台湾省'] = stats.tw;
    }
    if (typeof PostmarkData !== 'undefined' && PostmarkData.getProvinceByName) {
      HMT.forEach((h) => {
        if (out[h.province] > 0) return;
        try {
          const p = PostmarkData.getProvinceByName(h.province);
          if (p && p.total > 0) out[h.province] = p.total;
        } catch (e) { /* 静态数据缺失就留空 */ }
      });
    }
    return out;
  }

  // ============================================================
  // 地区计数
  // ============================================================
  function emptyRegion() {
    return {
      records: 0,
      offices: 0,
      total: 0,
      collectable: 0,
      covered: 0,
      coveredCollectable: 0,
    };
  }

  function bumpRegion(map, key, collectable) {
    let item = map.get(key);
    if (!item) {
      item = emptyRegion();
      map.set(key, item);
    }
    item.total++;
    if (collectable) item.collectable++;
    return item;
  }

  /** 只建条目、不动 total（记录侧的省 / 市 / 县计数用） */
  function touchRegion(map, key) {
    let item = map.get(key);
    if (!item) {
      item = emptyRegion();
      map.set(key, item);
    }
    return item;
  }

  function markCovered(item, collectable) {
    if (!item) return;
    item.covered++;
    if (collectable) item.coveredCollectable++;
  }

  // ============================================================
  // 记录 → 网点
  // ============================================================
  function stampsOf(record) {
    try {
      if (typeof RecordStore !== 'undefined' && RecordStore.getStamps) {
        return RecordStore.getStamps(record) || [];
      }
    } catch (e) { /* 走下面的兜底 */ }
    return Array.isArray(record && record.stamps) ? record.stamps : [];
  }

  function addRecordOffice(record, offices) {
    const province = clean(record && record.province);
    const name = normName(record && record.postOffice);
    // 省或网点名缺失的记录不进网点统计（仍计入记录数）
    if (!province || !name) return;

    const city = clean(record.city);
    const district = clean(record.district);
    const k1 = officeKey(province, city, district, name);

    let office = offices.get(k1);
    if (!office) {
      office = {
        key: k1,
        province,
        city,
        district,
        name,
        recordIds: [],
        stamps: new Set(),
        kinds: new Set(),
        photos: 0,
        inBase: false,
        collectable: false,
        spb: false,
        // 假邮局：营业但不在参考库。同一个网点只要有一条记录这样标，
        // 就整户不参与 base 反查（仍算「收集过」）。
        fake: false,
      };
      offices.set(k1, office);
    }

    office.recordIds.push(record.id || '');
    if (clean(record.status) === 'fake') office.fake = true;

    stampsOf(record).forEach((stamp) => {
      office.stamps.add(clean(stamp && stamp.number) || '无戳号');
    });

    const photos = Array.isArray(record.photos) ? record.photos.filter(Boolean) : [];
    if (photos.length) {
      office.photos += photos.length;
      photos.forEach((relPath) => {
        let kind = '';
        try {
          if (typeof PhotoKind !== 'undefined' && PhotoKind.idOf) {
            kind = PhotoKind.idOf(record.photoKinds, relPath) || '';
          }
        } catch (e) { kind = ''; }
        if (kind) office.kinds.add(kind);
      });
    }
  }

  // ============================================================
  // base 反查
  // ------------------------------------------------------------
  // 扫描 5.6 万行时每行都要算键，这里用「已归一化」的快速版本：
  // 省 / 市 / 县 / 名称都由调用方先 clean / normName，避免重复正则与数组拼接。
  // ============================================================
  function matchOfficeRaw(lookup, province, city, district, name) {
    const effCity = isMunicipality(province) ? (district || city) : city;
    return lookup.get(province + SEP + effCity + SEP + district + SEP + name)
      || lookup.get(province + SEP + district + SEP + name)
      || lookup.get(province + SEP + name)
      || null;
  }

  function scanPost(rows, lookup, coverage) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const province = clean(row.province);
      if (!province) continue;
      const city = clean(row.city);
      const district = clean(row.district);
      const rawName = clean(row.name);
      const name = normName(rawName);
      if (!name) continue;

      const collectable = !isRevokedName(rawName);
      const provinceItem = bumpRegion(coverage.provinces, province, collectable);
      const cityItem = bumpRegion(coverage.cities, province + SEP + city, collectable);
      const countyItem = bumpRegion(coverage.counties, province + SEP + city + SEP + district, collectable);

      const office = matchOfficeRaw(lookup, province, city, district, name);
      if (!office) continue;

      office.inBase = true;
      if (collectable) office.collectable = true;
      markCovered(provinceItem, collectable);
      markCovered(cityItem, collectable);
      markCovered(countyItem, collectable);
    }
  }

  /**
   * 港澳台：PostalStore 单独一份，不能并进 PODatabase。
   * 只按「省 + 局名」匹配（两地行政区划口径不同）。
   */
  function scanHmt(lookup, coverage, totals) {
    const rows = safeArray(() => (typeof PostalStore !== 'undefined' && PostalStore.getAll ? PostalStore.getAll() : []));
    const covered = new Map();

    rows.forEach((row) => {
      const province = clean(row && row.province);
      const name = normName(row && row.name);
      if (!province || !name) return;
      const office = lookup.get(province + SEP + name);
      if (!office) return;
      office.inBase = true;
      office.collectable = true;
      covered.set(province, (covered.get(province) || 0) + 1);
    });

    const out = {};
    HMT.forEach((h) => {
      const total = Number(totals[h.province]) || 0;
      const n = covered.get(h.province) || 0;
      coverage.provinces.set(h.province, {
        records: 0,
        offices: 0,
        total,
        collectable: total,
        covered: n,
        coveredCollectable: n,
      });
      out[h.key] = { total, covered: n };
    });
    return out;
  }

  /** SPB 备案网点：只认「没对上 POST」的记录，避免同名 POST 网点被误算 */
  function scanSpb(rows, lookup) {
    let covered = 0;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const province = clean(row.province);
      const name = normName(row.name);
      if (!province || !name) continue;
      const office = matchOfficeRaw(lookup, province, clean(row.city), clean(row.district), name);
      if (!office || office.inBase || office.spb) continue;
      office.spb = true;
      covered++;
    }
    return covered;
  }

  // ============================================================
  // 年度切片
  // ============================================================
  function getYearSlice(map, year) {
    let slice = map.get(year);
    if (!slice) {
      slice = {
        year,
        records: 0,
        dated: 0,
        fallback: 0,
        created: 0,
        offices: new Set(),
        provinces: new Set(),
        cities: new Set(),
        counties: new Set(),
        provinceCount: new Map(),
        cityCount: new Map(),
        officeCount: new Map(),
        monthCount: new Map(),
        photos: 0,
        meters: 0,
        kinds: new Map(),
        materials: new Map(),
        meterModels: new Map(),
        scenic: new Set(),
        first: null,
        last: null,
        newProvinces: new Set(),
        newCities: new Set(),
        newCounties: new Set(),
      };
      map.set(year, slice);
    }
    return slice;
  }

  function incMap(map, key) {
    if (!key) return;
    map.set(key, (map.get(key) || 0) + 1);
  }

  function buildYears(records, offices) {
    const years = new Map();
    const firstYear = {
      province: new Map(),
      city: new Map(),
      county: new Map(),
    };

    // 第一遍：每个地区最早出现的年份（用于「本年新点亮」）
    records.forEach((record) => {
      const parsed = parseCancelDate(record.cancelDate);
      const year = parsed ? parsed.year : yearOfDate(record.createdAt);
      if (!year) return;
      const province = clean(record.province);
      const city = clean(record.city);
      const district = clean(record.district);
      if (!province) return;
      const setFirst = (map, key) => {
        if (!key) return;
        const prev = map.get(key);
        if (!prev || year < prev) map.set(key, year);
      };
      setFirst(firstYear.province, province);
      if (city) setFirst(firstYear.city, province + SEP + city);
      if (district) setFirst(firstYear.county, province + SEP + city + SEP + district);
    });

    // 第二遍：按年汇总
    records.forEach((record) => {
      const parsed = parseCancelDate(record.cancelDate);
      const createdYear = yearOfDate(record.createdAt);
      const year = parsed ? parsed.year : createdYear;
      if (!year) return;

      const slice = getYearSlice(years, year);
      slice.records++;
      if (parsed) {
        slice.dated++;
        incMap(slice.monthCount, parsed.monthKey);
      } else {
        slice.fallback++;
      }
      if (createdYear) {
        getYearSlice(years, createdYear).created++;
      }

      const province = clean(record.province);
      const city = clean(record.city);
      const district = clean(record.district);
      if (province) {
        slice.provinces.add(province);
        incMap(slice.provinceCount, province);
        if (firstYear.province.get(province) === year) slice.newProvinces.add(province);
      }
      if (province && city) {
        const cityKey = province + SEP + city;
        slice.cities.add(cityKey);
        incMap(slice.cityCount, cityKey);
        if (firstYear.city.get(cityKey) === year) slice.newCities.add(cityKey);
      }
      if (province && district) {
        const countyKey = province + SEP + city + SEP + district;
        slice.counties.add(countyKey);
        if (firstYear.county.get(countyKey) === year) slice.newCounties.add(countyKey);
      }
      const officeKeyOfRecord = officeKey(province, city, district, record.postOffice);
      if (province && normName(record.postOffice)) {
        incMap(slice.officeCount, officeKeyOfRecord);
      }

      const photos = Array.isArray(record.photos) ? record.photos.filter(Boolean) : [];
      slice.photos += photos.length;

      const stamps = stampsOf(record);
      stamps.forEach((stamp) => {
        const material = clean(stamp && stamp.material);
        if (material) incMap(slice.materials, material);
      });

      if (record.hasPostageMeter) {
        slice.meters++;
        const model = clean(record.meterModel);
        if (model) incMap(slice.meterModels, model);
      }

      photos.forEach((relPath) => {
        let kind = '';
        try {
          if (typeof PhotoKind !== 'undefined' && PhotoKind.idOf) {
            kind = PhotoKind.idOf(record.photoKinds, relPath) || '';
          }
        } catch (e) { kind = ''; }
        if (kind) incMap(slice.kinds, kind);
      });

      const scenic = Array.isArray(record.scenicNames) ? record.scenicNames : [];
      scenic.forEach((name) => {
        const s = clean(name);
        if (s) slice.scenic.add(s);
      });

      // 首末记录：统一成 10 位数字串再比较（缺日期按录入日补 00 时）
      const fallbackKey = localDateKey(record.createdAt).replace(/-/g, '');
      const dateKey = parsed ? parsed.digits : (fallbackKey ? fallbackKey + '00' : '');
      const label = parsed
        ? `${parsed.y}-${pad2(parsed.m)}-${pad2(parsed.d)}`
        : localDateKey(record.createdAt);
      const item = { dateKey, label, name: clean(record.postOffice), province };
      if (dateKey && (!slice.first || dateKey < slice.first.dateKey)) slice.first = item;
      if (dateKey && (!slice.last || dateKey > slice.last.dateKey)) slice.last = item;
    });

    // 每个网点的记录归属年份（概览里的「不同网点」按年去重）
    const byId = new Map();
    records.forEach((record) => { if (record && record.id) byId.set(record.id, record); });
    offices.forEach((office) => {
      const yearsOfOffice = new Set();
      office.recordIds.forEach((id) => {
        const record = byId.get(id);
        if (!record) return;
        const parsed = parseCancelDate(record.cancelDate);
        const year = parsed ? parsed.year : yearOfDate(record.createdAt);
        if (year) yearsOfOffice.add(year);
      });
      yearsOfOffice.forEach((year) => {
        const slice = years.get(year);
        if (slice) slice.offices.add(office.key);
      });
    });

    return years;
  }

  // ============================================================
  // 连续录入
  // ============================================================
  function buildStreaks(records) {
    const days = new Set();
    records.forEach((record) => {
      const key = localDateKey(record.createdAt);
      if (key) days.add(key);
    });

    const sorted = Array.from(days).sort();
    let longest = 0;
    let run = 0;
    let prev = '';
    sorted.forEach((day) => {
      if (!prev) {
        run = 1;
      } else {
        const gap = dayNumber(day) - dayNumber(prev);
        run = gap === 1 ? run + 1 : 1;
      }
      if (run > longest) longest = run;
      prev = day;
    });

    let current = 0;
    if (sorted.length) {
      const today = localDateKey(new Date());
      let cursor = days.has(today) ? today : shiftDateKey(today, -1);
      while (cursor && days.has(cursor)) {
        current++;
        cursor = shiftDateKey(cursor, -1);
      }
    }

    return { longest, current, days: sorted.length };
  }

  // ============================================================
  // 其它表的汇总
  // ============================================================
  function buildMeters(meters) {
    const models = new Map();
    const byYear = new Map();
    let total = 0;

    meters.forEach((meter) => {
      if (!meter || typeof meter !== 'object') return;
      total++;
      const model = clean(meter.meterModel);
      if (model) models.set(model, (models.get(model) || 0) + 1);
      const parsed = parseCancelDate(meter.printDate);
      const year = parsed ? parsed.year : yearOfDate(meter.createdAt);
      if (year) byYear.set(year, (byYear.get(year) || 0) + 1);
    });

    return { total, models, byYear };
  }

  function buildMails(mails) {
    const byStatus = { pending: 0, transit: 0, delivered: 0 };
    const byYear = new Map();
    let total = 0;

    mails.forEach((mail) => {
      if (!mail || typeof mail !== 'object') return;
      total++;
      const status = ['pending', 'transit', 'delivered'].includes(mail.status) ? mail.status : 'pending';
      byStatus[status]++;
      const year = yearOfDate(mail.sendDate) || yearOfDate(mail.createdAt);
      if (year) byYear.set(year, (byYear.get(year) || 0) + 1);
    });

    return { total, byStatus, byYear };
  }

  function buildReturns(returns) {
    const countries = new Set();
    const byYear = new Map();
    let total = 0;

    returns.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      total++;
      const country = clean(item.countryZh) || clean(item.countryEn) || clean(item.countryCode);
      if (country) countries.add(country);
      const year = yearOfDate(item.sendDate) || yearOfDate(item.createdAt);
      if (year) byYear.set(year, (byYear.get(year) || 0) + 1);
    });

    return { total, countries, byYear };
  }

  // ============================================================
  // 本地存储：目标与成就标记
  // ============================================================
  function readGoals() {
    try {
      const raw = window.PostmarkDB.getPref(GOALS_KEY);
      if (!raw) return { annual: 0, monthly: 0 };
      const obj = JSON.parse(raw) || {};
      return {
        annual: Math.max(0, Math.floor(Number(obj.annual) || 0)),
        monthly: Math.max(0, Math.floor(Number(obj.monthly) || 0)),
      };
    } catch (e) {
      return { annual: 0, monthly: 0 };
    }
  }

  function readFlags() {
    try {
      let obj;
      if (window.PostmarkDB && typeof window.PostmarkDB.isDb === 'function' && window.PostmarkDB.isDb()) {
        obj = window.PostmarkDB.loadAchievements();
      } else {
        const raw = localStorage.getItem(ACH_KEY);
        if (!raw) return {};
        obj = JSON.parse(raw);
      }
      return (obj && typeof obj.flags === 'object' && obj.flags) ? obj.flags : {};
    } catch (e) {
      return {};
    }
  }

  // ============================================================
  // 汇总入口
  // ============================================================
  async function build() {
    try {
      if (typeof PODatabase !== 'undefined' && PODatabase.ready) await PODatabase.ready();
    } catch (e) { /* 参考库不可用按空处理 */ }
    try {
      if (typeof PostalStore !== 'undefined' && PostalStore.ready) await PostalStore.ready();
    } catch (e) { /* 港澳台数据不可用按空处理 */ }

    const records = safeArray(() => (typeof RecordStore !== 'undefined' ? RecordStore.getAll() : []));
    const meters = safeArray(() => (typeof MeterStore !== 'undefined' ? MeterStore.getAll() : []));
    const mails = safeArray(() => (typeof MailStore !== 'undefined' ? MailStore.getAll() : []));
    const returns = safeArray(() => (typeof ReturnStore !== 'undefined' ? ReturnStore.getAll() : []));
    const wishes = safeArray(() => (typeof WishStore !== 'undefined' ? WishStore.getAll() : []));

    // 记录 → 网点（k1 去重）
    const offices = new Map();
    const lookup = new Map();
    records.forEach(record => addRecordOffice(record, offices));
    // 假邮局不放进 lookup：scanPost / scanHmt / scanSpb 就匹配不到它，
    // 即使名称与参考库某行相同也不会进 coveredBase。
    offices.forEach((office) => {
      if (office.fake) return;
      const { province, city, district, name } = office;
      lookup.set(office.key, office);
      lookup.set(keyNoCity(province, district, name), office);
      if (!district || HMT_PROVINCES.has(province)) {
        lookup.set(keyNameOnly(province, name), office);
      }
    });

    // 记录 → 省 / 市 / 县（点亮与年度总结用）
    // 市键用「有效市」：直辖市取区县，与 base 反查时 coverage 的键保持同一口径，
    // 否则「北京市 / 北京市 / 东城区」的记录和「北京市 / 东城区」的参考库行对不上。
    const regions = { provinces: new Map(), cities: new Map(), counties: new Map() };
    records.forEach((record) => {
      const province = clean(record.province);
      if (!province) return;
      const city = clean(record.city);
      const district = clean(record.district);
      const effCity = effectiveCity(province, city, district);

      const provinceItem = touchRegion(regions.provinces, province);
      provinceItem.records++;
      if (effCity) {
        const cityItem = touchRegion(regions.cities, province + SEP + effCity);
        cityItem.records++;
      }
      if (district) {
        const countyItem = touchRegion(regions.counties, province + SEP + effCity + SEP + district);
        countyItem.records++;
      }
    });

    // 网点按省 / 市 / 县计数（去重后；市键同样用有效市）
    offices.forEach((office) => {
      const provinceItem = regions.provinces.get(office.province);
      if (provinceItem) provinceItem.offices++;
      const effCity = effectiveCity(office.province, office.city, office.district);
      if (effCity) {
        const cityItem = regions.cities.get(office.province + SEP + effCity);
        if (cityItem) cityItem.offices++;
      }
      if (office.district) {
        const countyItem = regions.counties.get(office.province + SEP + effCity + SEP + office.district);
        if (countyItem) countyItem.offices++;
      }
    });

    // base 反查：省 / 市 / 县 的分母与覆盖
    const coverage = { provinces: new Map(), cities: new Map(), counties: new Map() };
    const baseRows = getBaseRows();
    scanPost(baseRows.postRows, lookup, coverage);
    const hmtCovered = scanHmt(lookup, coverage, hmtTotals());
    const spbCovered = scanSpb(baseRows.spbRows, lookup);

    // 港澳台的分母与覆盖并进省级视图（一省通允许港澳台参与）
    HMT.forEach((h) => {
      const item = coverage.provinces.get(h.province);
      if (!item) return;
      const provinceRegion = regions.provinces.get(h.province);
      if (provinceRegion) {
        item.records = provinceRegion.records;
        item.offices = provinceRegion.offices;
      }
    });

    // 其它汇总
    const totals = { records: records.length, offices: offices.size, photos: 0, stamps: 0 };
    const kinds = new Map();
    const materials = new Map();
    const scenicNames = new Set();

    records.forEach((record) => {
      const photos = Array.isArray(record.photos) ? record.photos.filter(Boolean) : [];
      totals.photos += photos.length;
      photos.forEach((relPath) => {
        let kind = '';
        try {
          if (typeof PhotoKind !== 'undefined' && PhotoKind.idOf) {
            kind = PhotoKind.idOf(record.photoKinds, relPath) || '';
          }
        } catch (e) { kind = ''; }
        if (kind) kinds.set(kind, (kinds.get(kind) || 0) + 1);
      });

      stampsOf(record).forEach((stamp) => {
        totals.stamps++;
        const material = clean(stamp && stamp.material);
        if (material) materials.set(material, (materials.get(material) || 0) + 1);
      });

      const scenic = Array.isArray(record.scenicNames) ? record.scenicNames : [];
      scenic.forEach((name) => {
        const s = clean(name);
        if (s) scenicNames.add(s);
      });
    });

    const years = buildYears(records, offices);
    const streaks = buildStreaks(records);
    const metersAgg = buildMeters(meters);
    const mailsAgg = buildMails(mails);
    const returnsAgg = buildReturns(returns);
    // 求戳清单：统计页漏斗 / 徽章 / 首页提醒共用 WishStore 的同一套口径
    const wishesAgg = (typeof WishStore !== 'undefined' && typeof WishStore.statsOf === 'function')
      ? WishStore.statsOf(wishes)
      : {
        total: wishes.length,
        byStatus: { todo: 0, sent: 0, replied: 0, abandoned: 0 },
        todo: 0, sent: 0, replied: 0, abandoned: 0,
        avgReplyDays: null, replyDaysCount: 0,
        overdueTodo: 0, overdueSent: 0, overdueTotal: 0,
        byProvince: new Map(), replies: [],
      };
    const goals = readGoals();
    const flags = readFlags();

    let postTotal = 0;
    coverage.provinces.forEach((item) => { postTotal += item.total; });
    let spbTotal = 0;
    try {
      const stats = (typeof PODatabase !== 'undefined' && PODatabase.getStats) ? PODatabase.getStats() : null;
      if (stats && Array.isArray(stats.provinces)) {
        stats.provinces.forEach((p) => { spbTotal += Number(p && p.spbCount) || 0; });
      }
    } catch (e) { spbTotal = 0; }

    const hmt = {};
    HMT.forEach((h) => {
      const item = coverage.provinces.get(h.province) || emptyRegion();
      const total = Number(item.total) || 0;
      hmt[h.key] = {
        key: h.key,
        province: h.province,
        label: h.label,
        total,
        covered: Number(item.covered) || 0,
        completion: total > 0 ? (Number(item.covered) || 0) / total : 0,
        records: Number(item.records) || 0,
        coveredFromHmt: (hmtCovered[h.key] && hmtCovered[h.key].covered) || 0,
      };
    });

    return {
      generatedAt: new Date().toISOString(),
      records,
      meters,
      mails,
      returns,
      wishes,
      offices,
      officeList: Array.from(offices.values()),
      regions,
      coverage,
      base: {
        signature: baseRows.sig,
        postRows: baseRows.postRows.length,
        spbRows: baseRows.spbRows.length,
        postTotal,
        spbTotal,
        lastImportTime: (() => {
          try {
            const stats = (typeof PODatabase !== 'undefined' && PODatabase.getStats) ? PODatabase.getStats() : null;
            return (stats && stats.lastImportTime) || '';
          } catch (e) { return ''; }
        })(),
      },
      hmt,
      totals,
      kinds,
      materials,
      scenicNames,
      streaks,
      years,
      goals,
      flags,
      metersAgg,
      mailsAgg,
      returnsAgg,
      wishesAgg,
      spb: { covered: spbCovered, total: spbTotal },
    };
  }

  return {
    build,
    normName,
    isRevokedName,
    parseCancelDate,
    officeKey,
    effectiveCity,
    isMunicipality,
    mainlandProvinces,
    HMT,
    HMT_PROVINCES,
    MAINLAND_PROVINCES: mainlandProvinces(),
  };
})();
