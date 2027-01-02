/**
 * 记录存储 — localStorage 持久化 CRUD
 * ====================================
 * 依赖: 无 (纯数据管理)
 *
 * 每条记录结构:
 * {
 *   id: string,           // UUID
 *   province: string,     // 省名
 *   city: string,         // 市名
 *   district: string,     // 县/区/县级市名
 *   postOffice: string,   // 邮局名称
 *   status: string,       // 邮局类型/状态: 'open'=营业 | 'delivery'=投递部 | 'closed'=已撤销 | 'themed'=主题邮局 | 'temporary'=临时邮局 | 'fake'=假邮局（营业但不在参考库）
 *   postalCode: string,   // 邮政编码 (6位)
 *   institutionCode: string, // 机构号 (主键，8位数字，可手动编辑)
 *   instCodeLog: Array,   // 可选：工作台逐次核验的时间、原值、新值与依据
 *   origInstCode: string, // 可选：原始机构号（机构号被人工校正前、11185 里能查到的号），只用来查坐标
 *   latitude: number,     // 可选：11185 网点纬度（与 geo/ 下的地图同为国内坐标系，直接叠加）
 *   longitude: number,    // 可选：11185 网点经度；与 latitude 成对出现，缺一个即视为没有
 *   coordCheckedAt: string, // 可选：坐标核验时间（ISO 时间戳，随机构号查询写入）
 *   coordSource: string,  // 可选：坐标来源 'lookup'=11185 查询 | 'manual'=手填 | 'amap'=高德候选
 *   cancelDate: string,   // 最早盖销日期（兼容字段）
 *   stamps: Array<{number: string, material: string, cancelDates: string[]}>, // YYYYMMDD[HH]
 *                        //   number 为空串表示「无戳号」
 *   stampNumbers: string[], // 旧字段：仅有戳号的戳号列表（由 stamps 派生，兼容旧代码）
 *   material: string,     // 旧字段：材质摘要（由 stamps 派生，兼容旧代码）
 *   hasPostageMeter: boolean,
 *   meterModel: string,   // 邮资机型号
 *   meterNo: string,      // 邮资机编号
 *   meterHeader: string,  // 表头
 *   meterLowerRing: string, // 下环
 *   hasScenicPostmark: boolean,
 *   scenicNames: string[], // 风景/文化日戳名称列表
 *   notes: string,
 *   photos: string[],     // 已保存图片相对路径（相对 images/，见 img-export.js）
 *   photoKinds: object,   // 图片相对路径 → 戳种类 id（receipt / computer / delivery / scenic / culture / temporary）
 *                         //   只记录有标记的图片；为空时不写这个字段
 *   photoStopped: object, // 图片相对路径 → true，表示该张图片的戳「已停用」
 *                         //   备注性质的标记，可与 photoKinds 并存；为空时不写这个字段
 *   wishId: string,       // 可选：来源愿望清单 id（收到求戳回件后关联）
 *   createdAt: string     // ISO 时间戳
 * }
 */

const STORE_KEY = 'postmark_records';
/** 回收站：软删除的记录（保留 30 天，可恢复） */
const TRASH_KEY = 'postmark_trash_records';
const TRASH_RETENTION_DAYS = 30;
/** 编辑历史：每条记录最近 5 个版本（localStorage，按记录 id 分组） */
const HISTORY_KEY = 'postmark_record_history';
const HISTORY_LIMIT = 5;
const HISTORY_TOTAL_LIMIT = 400;
/** 记录 JSON 解析失败时，原始串留在这里（不覆盖、不清理，供导出 / 人工抢救） */
const CORRUPT_KEY = 'postmark_records_corrupt';
const CORRUPT_AT_KEY = 'postmark_records_corrupt_at';

// ============================================================
// 读取缓存
// ------------------------------------------------------------
// localStorage 里存的是整包 JSON。以前每次 getAll / count 都重新 parse 一遍，
// 记录上千条后，列表翻页、统计刷新会反复卡在 JSON.parse 上。
// 这里在模块内缓存解析结果，所有写入都经过 _save / _saveTrash。
// P0-A 起业务数据的权威来源是 SQLite（PostmarkDB）：数据库模式下 _load / _save
// 直接走 PostmarkDB 的内存缓存 + 写队列；localStorage 只作回退。
// ============================================================
let _recordsCache = null;
let _trashCache = null;

/** 当前这次会话里检测到的损坏；null 表示数据正常 */
let _corruption = null;

/** 是否处于数据库模式（P0-A）；数据库不可用 / 回退开关打开时为 false，继续走 localStorage */
function recordDbMode() {
  return typeof window !== 'undefined' && window.PostmarkDB
    && typeof window.PostmarkDB.isDb === 'function' && window.PostmarkDB.isDb();
}

// 数据库模式下写失败会回滚内存缓存：通知一次，下一次 _load 重新取缓存数组
let _recordsDbNormalized = false;
if (typeof window !== 'undefined' && window.PostmarkDB && typeof window.PostmarkDB.on === 'function') {
  window.PostmarkDB.on('records', () => { _recordsCache = null; _recordsDbNormalized = false; });
  window.PostmarkDB.on('trash_records', () => { _trashCache = null; });
  window.PostmarkDB.on('history', () => { /* 历史直接从 PostmarkDB 读取，无本地缓存 */ });
}

/**
 * 记录数据损坏：尽量把原始串另存一份，再让界面提示导出 / 恢复。
 * 存储配额已满等情况下可能存不下，此时 preserved=false，_save 会拒绝覆盖原数据。
 */
function preserveCorruptRecords(raw, error) {
  const at = new Date().toISOString();
  let preserved = false;
  if (raw) {
    try {
      localStorage.setItem(CORRUPT_KEY, raw);
      localStorage.setItem(CORRUPT_AT_KEY, at);
      preserved = true;
    } catch (e) {
      preserved = false;
    }
  }
  _corruption = {
    raw: raw || '',
    at,
    error: error && error.message ? error.message : String(error || ''),
    preserved,
    key: CORRUPT_KEY,
  };
  console.error('[RecordStore] 记录数据损坏，已停止解析:', error);
  return _corruption;
}

// ============================================================
// 戳号 / 材质归一化
// ------------------------------------------------------------
// 记录里的日戳是「一把一条」：{ number, material }。
// 旧记录只有 stampNumbers: string[] + material: string，读取时在这里补齐；
// 空戳号不是「没填」，而是明确的「无戳号」，所以不能被 filter 掉。
// ============================================================

function cleanStampText(value) {
  return value == null ? '' : String(value).trim();
}

/** 用户把「无戳号」直接填进戳号框时，等同于留空 */
function normalizeStampNumber(value) {
  const text = cleanStampText(value);
  return text === '无戳号' ? '' : text;
}

/** 把一条记录归一化成 stamps: [{ number, material }]（兼容旧 stampNumbers + material） */
function readStampRows(record) {
  if (!record) return [];

  // 已经是新结构：保留显式空行（{number:'', material:''} 表示无戳号且材质未填）
  if (Array.isArray(record.stamps)) {
    const out = [];
    record.stamps.forEach((item) => {
      if (item && typeof item === 'object') {
        out.push({
          ...item,
          number: normalizeStampNumber(item.number),
          material: cleanStampText(item.material),
        });
      } else {
        const rawText = cleanStampText(item);
        const number = normalizeStampNumber(item);
        if (number) out.push({ number, material: cleanStampText(record.material) });
        else if (rawText === '无戳号') out.push({ number: '', material: cleanStampText(record.material) });
      }
    });
    return out;
  }

  // 旧结构：stampNumbers + 一个材质，材质套到每一把日戳上
  const raw = record.stampNumbers;
  const numbers = Array.isArray(raw) ? raw : (cleanStampText(raw) ? [raw] : []);
  const material = cleanStampText(record.material);
  const out = [];
  numbers.forEach((n) => {
    const rawText = cleanStampText(n);
    const number = normalizeStampNumber(n);
    if (number) out.push({ number, material });
    // 旧表里显式写了「无戳号」也保留成一把无号日戳
    else if (rawText === '无戳号') out.push({ number: '', material });
  });
  if (out.length === 0 && material) out.push({ number: '', material });
  return out;
}

/** 反向派生旧字段，避免旧导出 / 外部脚本读到过期数据 */
function syncLegacyStampFields(record) {
  const first = stampDates(record)[0];
  if (first) record.cancelDate = first;
  const stamps = Array.isArray(record.stamps) ? record.stamps : [];
  record.stampNumbers = stamps.map(s => s.number).filter(Boolean);
  const materials = Array.from(new Set(stamps.map(s => s.material).filter(Boolean)));
  record.material = materials.join('、');
}

/**
 * 归一化图片戳种类映射：只保留仍被 photos 引用的路径，值必须是非空字符串。
 * 全部为空时删掉字段，旧记录不会被凭空塞一个空对象。
 */
function normalizePhotoKinds(record) {
  const photos = Array.isArray(record && record.photos) ? record.photos : [];
  const raw = record && record.photoKinds;
  const out = {};

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    photos.forEach((relPath) => {
      if (typeof relPath !== 'string' || !relPath) return;
      const value = raw[relPath];
      if (typeof value === 'string' && value.trim()) out[relPath] = value.trim();
    });
  }

  if (record) {
    if (Object.keys(out).length > 0) record.photoKinds = out;
    else delete record.photoKinds;
  }
  return out;
}

/**
 * 归一化「戳已停用」标记：只保留仍被 photos 引用的路径，值统一成 true。
 * 停用是备注性质的附加标记，与戳种类并存（同一张图片可以既是收寄日戳、又已停用），
 * 所以单独存一个映射，不挤进 photoKinds。
 */
function normalizePhotoStopped(record) {
  const photos = Array.isArray(record && record.photos) ? record.photos : [];
  const raw = record && record.photoStopped;
  const out = {};

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    photos.forEach((relPath) => {
      if (typeof relPath !== 'string' || !relPath) return;
      if (raw[relPath]) out[relPath] = true;
    });
  }

  if (record) {
    if (Object.keys(out).length > 0) record.photoStopped = out;
    else delete record.photoStopped;
  }
  return out;
}

/** 该图片是否标记了「已停用」（备注性质，可与戳种类并存） */
function photoStoppedOf(record, relPath) {
  const map = record && record.photoStopped;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return false;
  const key = String(relPath == null ? '' : relPath);
  return Boolean(key) && Boolean(map[key]);
}

// ============================================================
// 坐标（11185 网点经纬度）
// ------------------------------------------------------------
// 机构号查询会一并返回网点坐标，查询成功时随记录写入 latitude / longitude，
// 并用 coordCheckedAt 记下核验时间。旧记录没有这三个字段，可在记录详情 /
// 网点分布页的「定位」里补；缺失时统计页仍按城市中心估算，不影响其它功能。
// ============================================================

/** 数字 / 数字字符串 → 数字；null、空串、非数字一律返回 null（Number(null) 是 0，不能直接用） */
function toCoord(value) {
  if (value == null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 记录里的有效坐标；缺一个、非数字或超出范围都返回 null */
function coordsOf(record) {
  if (!record) return null;
  const lat = toCoord(record.latitude);
  const lng = toCoord(record.longitude);
  if (lat == null || lng == null) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  // 接口偶尔回 0,0（几内亚湾），国内网点不会落在那里，按「没有坐标」处理
  if (lat === 0 && lng === 0) return null;
  return { latitude: lat, longitude: lng };
}

/** 就地校验 / 清理坐标字段；保留时返回坐标，清空时返回 null */
function normalizeCoords(record) {
  if (!record) return null;
  const coords = coordsOf(record);
  if (!coords) {
    delete record.latitude;
    delete record.longitude;
    delete record.coordCheckedAt;
    delete record.coordSource;
    return null;
  }
  record.latitude = coords.latitude;
  record.longitude = coords.longitude;
  const at = String(record.coordCheckedAt == null ? '' : record.coordCheckedAt).trim();
  if (at) record.coordCheckedAt = at;
  else delete record.coordCheckedAt;
  // 来源只认这三个值；旧数据没有就留空，不猜
  const source = String(record.coordSource == null ? '' : record.coordSource).trim();
  if (source === 'lookup' || source === 'manual' || source === 'amap') record.coordSource = source;
  else delete record.coordSource;
  return coords;
}

/**
 * 就地校验 / 清理「原始机构号」。
 * 机构号被人工校正后，11185 按号查不到坐标；这个字段记下原始号码，只用于查坐标。
 */
function normalizeOrigCode(record) {
  if (!record) return '';
  const code = String(record.origInstCode == null ? '' : record.origInstCode).trim();
  if (/^\d{8}$/.test(code)) {
    record.origInstCode = code;
    return code;
  }
  delete record.origInstCode;
  return '';
}

/**
 * 就地校验 / 清理「来源愿望」关联。
 * 只保存愿望 id，不复制愿望内容；愿望被删除时由 WishStore 清掉这里的引用。
 */
function normalizeWishLink(record) {
  if (!record) return '';
  const id = String(record.wishId == null ? '' : record.wishId).trim();
  if (/^[A-Za-z0-9_-]+$/.test(id)) {
    record.wishId = id;
    return id;
  }
  delete record.wishId;
  return '';
}

/**
 * 归一化「收藏标签」：字符串数组，去首尾空白、去空串、去重并保持顺序。
 * 没有标签时删掉字段，旧记录不会被凭空塞一个空数组。
 */
function normalizeTags(record) {
  if (!record) return [];
  const raw = record.tags;
  if (!Array.isArray(raw)) {
    delete record.tags;
    return [];
  }
  const out = [];
  const seen = new Set();
  raw.forEach((value) => {
    if (typeof value !== 'string') return;
    const name = value.trim();
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push(name);
  });
  if (out.length > 0) record.tags = out;
  else delete record.tags;
  return out;
}

/** 记录上的标签列表（副本；缺字段按空数组处理） */
function tagsOf(record) {
  const raw = record && record.tags;
  return Array.isArray(raw) ? raw.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim()) : [];
}

// 文件解析和库内候选使用同一套日期规则。无效的旧日期视为待核对，不用于排除候选。
function normalizeImportDate(value) {
  const text = String(value ?? '').trim().replace(/^(\d{4}[./-]\d{1,2}[./-]\d{1,2})\.--$/, '$1');
  const match = text.match(/^(\d{4})(\d{2})(\d{2})(\d{2})?$/)
    || text.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:[. T-](\d{1,2})(?::[0-5]\d(?::[0-5]\d)?)?)?$/);
  if (!match) return '';
  const [, year, month, day] = match.map(Number);
  const hour = Number(match[4] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1000 || date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month
      || date.getUTCDate() !== day || hour >= 24) return '';
  return String(year) + (match[4] == null ? [month, day] : [month, day, hour]).map(n => String(n).padStart(2, '0')).join('');
}

// 只在旧戳项没有独立日期字段时继承整条日期。异常值留给体检和手工修正。
function datesOfStamp(stamp, fallback) {
  const values = Object.hasOwn(stamp, 'cancelDates')
    ? (Array.isArray(stamp.cancelDates) ? stamp.cancelDates : [stamp.cancelDates])
    : cleanStampText(fallback) ? [fallback] : [];
  return [...new Set(values.map(v => normalizeImportDate(v) || cleanStampText(v)))].sort();
}

function normalizeStamps(record) {
  const groups = new Map();
  for (const s of readStampRows(record)) {
    const key = JSON.stringify([s.number, s.material]);
    const dates = datesOfStamp(s, record.cancelDate);
    const prev = groups.get(key);
    if (prev) prev.cancelDates = [...new Set([...prev.cancelDates, ...dates])].sort();
    else groups.set(key, { ...s, cancelDates: dates });
  }
  return [...groups.values()];
}

function stampDates(record) {
  const stamps = normalizeStamps(record);
  const raw = stamps.length ? stamps.flatMap(s => s.cancelDates) : [record?.cancelDate];
  return [...new Set(raw.map(normalizeImportDate).filter(Boolean))].sort();
}

function displayStampDate(value) {
  const d = normalizeImportDate(value);
  return d ? [d.slice(0,4), d.slice(4,6), d.slice(6,8), d.slice(8) || '--'].join('.') : '—';
}

// 迁移时保留原戳项顺序、重复行、额外属性和历史时间戳。仅在读取和主动保存时归并。
function fillStampDates(record) {
  if (!Array.isArray(record.stamps)) return false;
  let changed = false;
  record.stamps.forEach((item, i) => {
    if (item && typeof item === 'object' && Object.hasOwn(item, 'cancelDates')) return;
    const s = item && typeof item === 'object' ? item : readStampRows({ ...record, stamps: [item] })[0];
    if (!s) return;
    record.stamps[i] = { ...s, cancelDates: datesOfStamp(s, record.cancelDate) };
    changed = true;
  });
  const first = stampDates(record)[0];
  if (first && record.cancelDate !== first) {
    record.cancelDate = first;
    changed = true;
  }
  return changed;
}

// 合并同网点的同号同材质日戳，保留每次盖销的原始记录，便于年度统计和追溯。
function stampInventory(records) {
  const map = new Map();
  for (const r of records) {
    const office = typeof Profile !== 'undefined' && Profile.officeKey
      ? Profile.officeKey(r.province, r.city, r.district, r.postOffice)
      : JSON.stringify([r.province, r.city, r.district, r.postOffice].map(cleanStampText));
    for (const s of normalizeStamps(r)) {
      const key = JSON.stringify([r.postOffice ? office : r.id, s.number, s.material]);
      if (!map.has(key)) map.set(key, { key, office, r, number: s.number, material: s.material, sources: new Map() });
      const item = map.get(key);
      for (const value of s.cancelDates) {
        const d = normalizeImportDate(value);
        if (d && !item.sources.has(d)) item.sources.set(d, r);
      }
    }
  }
  return [...map.values()].map(item => {
    const cancelDates = [...item.sources.keys()].sort();
    return { ...item, cancelDates, first: cancelDates[0] || '' };
  });
}

// 导入时只有已核实的 8 位号码能标识网点。待核占位号、假邮局号码不参与按号判重。
function importIdentity(r) {
  const compact = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, '');
  const code = String(r.institutionCode ?? '').trim();
  const reliable = r.status !== 'fake' && !r.instCodePending && /^\d{8}$/.test(code);
  // 保留有实际区分作用的括注，仅去掉营业状态，避免合并同名分所。
  const name = compact(r.postOffice).replace(/(?:\((?:已?撤销|假期暂停|暂停|停用|歇业|装修中|临时停业)\))+$/, '');
  const region = [r.province, r.city, r.district].map(compact);
  const place = region[0] && name ? JSON.stringify([...region, name, r.status === 'fake']) : '';
  const days = new Set(stampDates(r).map(d => d.slice(0, 8)));
  const day = days.values().next().value || '';
  // 一条记录可能有多把戳。按「戳号、材质、日期」比较，忽略录入顺序。
  const stamps = normalizeStamps(r).map(s => JSON.stringify([compact(s.number), compact(s.material), s.cancelDates])).sort();
  return { id: r.id, code: reliable ? code : '', place, day, days, stamps: stamps.length ? JSON.stringify(stamps) : '' };
}

// 两份索引分别维护原文件 / 库中的证据，以及按本次逐行选择推演出的可覆盖对象。
function importIndex() {
  const ids = new Map();
  const codes = new Map();
  const places = new Map();
  function change(entry, remove) {
    const { id, code, place } = entry.identity;
    for (const [map, key] of [[ids, id], [codes, code], [places, place]]) {
      if (!key) continue;
      if (!map.has(key)) map.set(key, new Set());
      const bucket = map.get(key);
      if (remove) {
        bucket.delete(entry);
        if (!bucket.size) map.delete(key);
      } else bucket.add(entry);
    }
  }

  function find(identity) {
    const { id, code, place, day } = identity;
    const byId = ids.get(id) || new Set();
    const byCode = codes.get(code) || new Set();
    const hits = new Set(byId);
    const result = { hits, byId, byCode, otherDay: null, conflict: false };
    // 同一个 ID 即使业务字段不同也需要核对。ID 和号分别指向不同对象时都列出来。
    function consider(entry, conflict) {
      const other = entry.identity;
      if (conflict) result.conflict = true;
      if (!conflict && day && other.day && ![...identity.days].some(d => other.days.has(d))) {
        if (!byId.has(entry)) result.otherDay ??= entry;
        return;
      }
      hits.add(entry);
    }
    const differentCode = [...byId].some(hit => hit.identity.code !== code);
    for (const entry of byCode) consider(entry, differentCode && !byId.has(entry));
    for (const entry of places.get(place) || []) {
      if (!code || !entry.identity.code) consider(entry, false);
    }
    return result;
  }
  return { add: entry => change(entry, false), remove: entry => change(entry, true), find };
}

const RecordStore = {
  importDate: normalizeImportDate,
  getStampDates: stampDates,
  stampInventory,
  displayStampDate,
  dateSummary(record) {
    const dates = stampDates(record);
    return displayStampDate(dates[0]) + (dates.length > 1 ? ' 等' : '');
  },
  datedStamps(record) {
    return normalizeStamps(record).map(s => this.formatStamp(s) + ' · ' +
      (s.cancelDates.map(displayStampDate).join('、') || '未填日期')).join('；');
  },

  // ==========================================================
  // 内部方法
  // ==========================================================
  _load() {
    if (_recordsCache) return _recordsCache;

    if (recordDbMode()) {
      // 数据库模式：数据在启动时已从库读进 PostmarkDB 缓存；这里只做一次旧字段归一化，
      // 之后所有读取共享同一数组（对象身份稳定，写入按 id + JSON 比较 diff）。
      const records = window.PostmarkDB.load('records');
      if (!_recordsDbNormalized) {
        let migrated = false;
        const marker = 'postmark_stamp_dates_v1';
        const firstRun = !window.PostmarkDB.getSetting(marker);
        for (const r of records) {
          if (!r || typeof r !== 'object') continue;
          if (r.status == null) {
            r.status = r.isClosed ? 'closed' : 'open';
            delete r.isClosed;
            migrated = true;
          }
          if (!Array.isArray(r.stamps)) {
            r.stamps = readStampRows(r);
            migrated = true;
          }
          if (firstRun || r.stamps.some(s => !s || !Object.hasOwn(s, 'cancelDates'))) {
            if (fillStampDates(r)) migrated = true;
          }
        }
        // save 和 setSetting 同步入队，由 dbclient 在同一笔 /tx 中提交。
        _recordsDbNormalized = true;
        if (migrated || firstRun) {
          try {
            if (migrated) this._save(records);
            if (firstRun) window.PostmarkDB.setSetting(marker, '1');
          } catch (e) { console.warn('[RecordStore] 旧数据迁移写回失败:', e); }
        }
      }
      _recordsCache = records;
      return _recordsCache;
    }

    let raw = '';
    try {
      raw = localStorage.getItem(STORE_KEY) || '';
    } catch (e) {
      console.warn('[RecordStore] 读取本地存储失败:', e);
      _recordsCache = [];
      return _recordsCache;
    }
    if (!raw) {
      _recordsCache = [];
      return _recordsCache;
    }

    try {
      const records = JSON.parse(raw);
      if (!Array.isArray(records)) throw new Error('记录数据不是数组');
      // 向后兼容: 将旧 isClosed 字段迁移为 status；旧戳号字段迁移为 stamps
      let migrated = false;
      // 数组里混进 null / 字符串时剔除，不要因此把整份数据判成损坏
      for (let i = records.length - 1; i >= 0; i--) {
        if (!records[i] || typeof records[i] !== 'object') {
          records.splice(i, 1);
          migrated = true;
        }
      }
      for (const r of records) {
        if (r.status == null) {
          r.status = r.isClosed ? 'closed' : 'open';
          delete r.isClosed;
          migrated = true;
        }
        if (!Array.isArray(r.stamps)) {
          r.stamps = readStampRows(r);
          migrated = true;
        }
        if (fillStampDates(r)) migrated = true;
      }
      _recordsCache = records;
      if (migrated) {
        try {
          this._save(records);
        } catch (e) {
          // 迁移写回失败（多为配额）不是数据损坏：本次仍按内存结果展示，
          // 下次读取会重新解析旧串并再试一次。
          console.warn('[RecordStore] 旧数据迁移写回失败:', e);
          _recordsCache = records;
        }
      }
      return _recordsCache;
    } catch (e) {
      // 不要悄悄返回空数组：那会让「数据损坏」看起来像「记录全没了」，
      // 用户一保存就把原串覆盖掉。这里先留档，再交给界面提示。
      preserveCorruptRecords(raw, e);
      _recordsCache = [];
      return _recordsCache;
    }
  },

  _save(records) {
    if (_corruption) {
      // 原串还没被用户处理（导出 / 恢复 / 明确忽略）时，拒绝覆盖。
      _recordsCache = null;
      throw new Error('检测到记录数据损坏，已阻止写入。请先导出原始数据或从备份恢复。');
    }
    if (recordDbMode()) {
      _recordsCache = records;
      window.PostmarkDB.save('records', records);
      return;
    }
    let raw;
    try {
      raw = JSON.stringify(records);
      localStorage.setItem(STORE_KEY, raw);
    } catch (e) {
      // 写失败（多为配额已满）时丢掉缓存，下一次读取回到磁盘上的旧数据
      _recordsCache = null;
      throw e;
    }
    _recordsCache = records;
  },

  _genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  },

  /** 补齐缺省字段并把戳号归一化（新增 / 导入 / 恢复共用同一套口径） */
  _normalizeRecord(record) {
    const rec = { ...(record || {}) };
    if (!rec.id) rec.id = this._genId();
    if (!rec.createdAt) rec.createdAt = new Date().toISOString();
    rec.stamps = normalizeStamps(rec);
    syncLegacyStampFields(rec);
    if (!Array.isArray(rec.scenicNames)) rec.scenicNames = [];
    if (!Array.isArray(rec.photos)) rec.photos = [];
    normalizePhotoKinds(rec);
    normalizePhotoStopped(rec);
    normalizeCoords(rec);
    normalizeOrigCode(rec);
    normalizeWishLink(rec);
    normalizeTags(rec);
    return rec;
  },

  // ==========================================================
  // 编辑历史（最近 5 个版本）
  // ----------------------------------------------------------
  // 只存记录本身的快照，不存图片；恢复时整条覆盖业务字段，
  // id / createdAt 保留当前值，避免记录在列表里突然换位置。
  // 历史不参与备份：恢复备份会清空历史，避免版本指向另一份数据。
  // ==========================================================
  _loadHistory() {
    if (recordDbMode()) {
      try {
        const h = window.PostmarkDB.loadHistory();
        const entries = (h && h.entries && typeof h.entries === 'object' && !Array.isArray(h.entries))
          ? h.entries : {};
        return { v: 1, entries };
      } catch (e) {
        return { v: 1, entries: {} };
      }
    }
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      if (!raw) return { v: 1, entries: {} };
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { v: 1, entries: {} };
      const entries = (obj.entries && typeof obj.entries === 'object' && !Array.isArray(obj.entries))
        ? obj.entries
        : {};
      return { v: 1, entries };
    } catch (e) {
      return { v: 1, entries: {} };
    }
  },

  /** 写历史；配额满时先丢最旧的一半再试一次，仍失败就静默放弃（不阻断编辑） */
  _saveHistory(history) {
    const h = history || { v: 1, entries: {} };
    if (recordDbMode()) {
      try {
        window.PostmarkDB.saveHistory(h);
        return true;
      } catch (e) {
        console.warn('[RecordStore] 编辑历史写入失败，已跳过本次记录:', e);
        return false;
      }
    }
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(h));
      return true;
    } catch (e) {
      this._pruneHistory(h, Math.ceil(HISTORY_TOTAL_LIMIT / 2));
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(h));
        return true;
      } catch (e2) {
        console.warn('[RecordStore] 编辑历史写入失败，已跳过本次记录:', e2);
        return false;
      }
    }
  },

  /** 把总版本数压到 limit 以内（先删最旧的） */
  _pruneHistory(history, limit) {
    const h = history;
    if (!h || !h.entries) return;
    const max = Number.isInteger(limit) && limit > 0 ? limit : HISTORY_TOTAL_LIMIT;
    const flat = [];
    Object.keys(h.entries).forEach((id) => {
      const list = Array.isArray(h.entries[id]) ? h.entries[id] : [];
      list.forEach((entry, index) => flat.push({ id, index, at: String(entry && entry.at || '') }));
    });
    if (flat.length <= max) return;
    flat.sort((a, b) => a.at.localeCompare(b.at));
    const remove = flat.slice(0, flat.length - max);
    const byId = new Map();
    remove.forEach((item) => {
      if (!byId.has(item.id)) byId.set(item.id, new Set());
      byId.get(item.id).add(item.index);
    });
    byId.forEach((indexes, id) => {
      const list = Array.isArray(h.entries[id]) ? h.entries[id] : [];
      const kept = list.filter((entry, index) => !indexes.has(index));
      if (kept.length) h.entries[id] = kept;
      else delete h.entries[id];
    });
  },

  /** 是否值得记历史：只改 wishId 的关联操作不记，避免求戳联动刷满版本 */
  _shouldSnapshot(patch) {
    const keys = Object.keys(patch || {});
    if (keys.length === 0) return false;
    return keys.some(k => k !== 'wishId');
  },

  /** 把一条记录的当前状态压进历史（同一状态不重复记） */
  _snapshotHistory(record, action) {
    if (!record || !record.id) return false;
    let data;
    try {
      data = JSON.parse(JSON.stringify(record));
    } catch (e) {
      return false;
    }
    const h = this._loadHistory();
    const list = Array.isArray(h.entries[record.id]) ? h.entries[record.id] : [];
    const last = list[0];
    if (last && last.data && JSON.stringify(last.data) === JSON.stringify(data)) return false;
    list.unshift({ at: new Date().toISOString(), action: action || 'update', data });
    h.entries[record.id] = list.slice(0, HISTORY_LIMIT);
    this._pruneHistory(h, HISTORY_TOTAL_LIMIT);
    return this._saveHistory(h);
  },

  /** 某条记录的历史版本（新的在前；返回副本，外部改动不会写回存储） */
  getHistory(id) {
    if (!id) return [];
    const h = this._loadHistory();
    const list = Array.isArray(h.entries[id]) ? h.entries[id] : [];
    return list
      .filter(entry => entry && entry.data)
      .map(entry => ({
        at: String(entry.at || ''),
        action: String(entry.action || 'update'),
        data: JSON.parse(JSON.stringify(entry.data)),
      }));
  },

  /**
   * 恢复到某个历史版本。
   * 恢复前先把当前状态记一份，恢复后还能再撤回。
   * @param {string} id
   * @param {string} at 历史条目的时间戳
   * @returns {object|null} 恢复后的记录
   */
  restoreVersion(id, at) {
    const history = this.getHistory(id);
    const hit = history.find(entry => entry.at === at);
    if (!hit) return null;

    const records = this._load();
    const idx = records.findIndex(r => r.id === id);
    if (idx === -1) return null;

    this._snapshotHistory(records[idx], 'restore');
    const restored = this._normalizeRecord({
      ...hit.data,
      id,
      createdAt: records[idx].createdAt,
    });
    // 恢复业务字段也要能追溯之前确认过的机构号。
    if (records[idx].instCodeLog) restored.instCodeLog = records[idx].instCodeLog;
    records[idx] = restored;
    this._save(records);
    this._notifyChange();
    return restored;
  },

  /** 清空某条记录的历史 */
  clearHistory(id) {
    const h = this._loadHistory();
    if (!h.entries[id]) return false;
    delete h.entries[id];
    this._saveHistory(h);
    return true;
  },

  /** 清空全部历史（恢复备份 / 清空记录时用） */
  _clearAllHistory() {
    if (recordDbMode()) {
      try { window.PostmarkDB.saveHistory({ v: 1, entries: {} }); } catch (e) { /* ignore */ }
      return;
    }
    try {
      localStorage.removeItem(HISTORY_KEY);
    } catch (e) { /* 隐私模式忽略 */ }
  },

  // ==========================================================
  // 回收站（软删除）
  // ----------------------------------------------------------
  // 删除不再直接 splice：记录连同 deletedAt 一起移进 postmark_trash_records，
  // 30 天内可以在「数据安全 → 回收站」里恢复；读取回收站时顺手清掉过期的。
  // ==========================================================
  _loadTrash() {
    if (_trashCache) return _trashCache;
    if (recordDbMode()) {
      _trashCache = window.PostmarkDB.loadTrash('records');
      return _trashCache;
    }
    try {
      const raw = localStorage.getItem(TRASH_KEY);
      if (!raw) {
        _trashCache = [];
        return _trashCache;
      }
      const list = JSON.parse(raw);
      _trashCache = Array.isArray(list) ? list.filter(r => r && typeof r === 'object') : [];
      return _trashCache;
    } catch (e) {
      _trashCache = [];
      return _trashCache;
    }
  },

  _saveTrash(list) {
    if (recordDbMode()) {
      _trashCache = list;
      window.PostmarkDB.saveTrash('records', list);
      return;
    }
    try {
      localStorage.setItem(TRASH_KEY, JSON.stringify(list));
    } catch (e) {
      _trashCache = null;
      throw e;
    }
    _trashCache = list;
  },

  _addToTrash(record) {
    const list = this._loadTrash();
    list.push({ ...record, deletedAt: new Date().toISOString() });
    this._saveTrash(list);
    this.purgeExpiredTrash();
  },

  /** 回收站里的记录（新的在前；顺手清理超过 30 天的） */
  getTrash() {
    this.purgeExpiredTrash();
    return this._loadTrash().sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || '')));
  },

  trashCount() {
    this.purgeExpiredTrash();
    return this._loadTrash().length;
  },

  /** 从回收站恢复一条记录（原 id 已被占用时换一个新 id） */
  restore(id) {
    const trash = this._loadTrash();
    const idx = trash.findIndex(r => r.id === id);
    if (idx === -1) return false;

    const [raw] = trash.splice(idx, 1);
    const rec = this._normalizeRecord(raw);
    delete rec.deletedAt;

    const records = this._load();
    if (records.some(r => r.id === rec.id)) rec.id = this._genId();
    records.push(rec);

    this._save(records);
    this._saveTrash(trash);
    this._notifyChange();
    return true;
  },

  /** 从回收站彻底删除一条（不可恢复） */
  purgeTrash(id) {
    const trash = this._loadTrash();
    const idx = trash.findIndex(r => r.id === id);
    if (idx === -1) return false;
    trash.splice(idx, 1);
    this._saveTrash(trash);
    this.clearHistory(id);
    this._notifyChange();
    return true;
  },

  /** 清空回收站 */
  emptyTrash() {
    const list = this._loadTrash();
    const n = list.length;
    list.forEach((r) => { if (r && r.id) this.clearHistory(r.id); });
    if (recordDbMode()) {
      _trashCache = [];
      window.PostmarkDB.saveTrash('records', []);
      if (n > 0) this._notifyChange();
      return n;
    }
    localStorage.removeItem(TRASH_KEY);
    _trashCache = [];
    if (n > 0) this._notifyChange();
    return n;
  },

  /** 整表替换回收站（恢复备份用） */
  replaceTrash(list) {
    const arr = (Array.isArray(list) ? list : []).filter(r => r && typeof r === 'object');
    this._saveTrash(arr);
    this._notifyChange();
    return arr.length;
  },

  /** 删除超过保留期的回收站记录（读取回收站时自动调用） */
  purgeExpiredTrash() {
    const list = this._loadTrash();
    if (list.length === 0) return 0;
    const cutoff = Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const kept = list.filter(r => {
      const t = Date.parse(r.deletedAt || '');
      // 没有 / 解析不出删除时间的条目宁可保留，也不要在读取时把它悄悄清掉
      return !Number.isFinite(t) || t >= cutoff;
    });
    if (kept.length === list.length) return 0;
    const keptIds = new Set(kept.map(r => r && r.id).filter(Boolean));
    list.forEach((r) => {
      if (r && r.id && !keptIds.has(r.id)) this.clearHistory(r.id);
    });
    this._saveTrash(kept);
    return list.length - kept.length;
  },

  // ==========================================================
  // CRUD
  // ==========================================================

  // 机构号不在这里生成：一律按网点名称查 11185（js/form.js 录入时查、js/import-preview.js 按需补查），
  // 查不到的记录留空并标 instCodePending，进待核清单。
  // 唯一的例外是录入表单保存时：按名称查不到就用邮编生成一个兜底码并标待核
  // （js/form.js 的 buildFallbackInstCode），保证网点能存进去，事后再纠正。

  /** 获取所有记录 */
  getAll() {
    return this._load();
  },

  /** 根据 ID 获取 */
  getById(id) {
    return this._load().find(r => r.id === id) || null;
  },

  /** 根据机构号获取 */
  getByInstCode(code) {
    return this._load().find(r => r.institutionCode === code) || null;
  },

  /** 按网点状态和省级归属判断核验范围，兼容旧状态字段与撤销标注。 */
  needsInstCheck(r) {
    if (!r || r.status === 'fake' || r.status === 'closed' || r.status === 'temporary' || (!r.status && r.isClosed)) return false;
    const province = String(r.province || '').trim();
    if (/^(?:香港|澳[门門])(?:特[别別]行政[区區]|特[区區])?$|^[台臺][湾灣]省?$/.test(province)) return false;
    if (/[（(]\s*(?:已)?撤销\s*[）)]\s*$/.test(r.postOffice || '')) return false;
    return r.instCodePending === true || !/^\d{8}$/.test(String(r.institutionCode || '').trim());
  },

  /** 机构号核验和坐标回填都在排队写入前复查原记录，快照与选中项一次提交。 */
  async _commitVerified(prepare, action, applyChange) {
    if (!recordDbMode() || _corruption) throw new Error('数据库不可用，请先恢复 SQLite 数据库');
    const updates = [];
    await window.PostmarkDB.commitRecordChanges(() => {
      const records = this._load();
      const changes = prepare(records);
      if (!changes.size) throw new Error('没有可写入的核验结果');
      const at = new Date().toISOString();
      const history = JSON.parse(JSON.stringify(this._loadHistory()));
      records.forEach(r => {
        const change = changes.get(r.id);
        if (!change) return;
        const updated = applyChange(r, change, at);
        const list = Array.isArray(history.entries[r.id]) ? history.entries[r.id] : [];
        const data = JSON.parse(JSON.stringify(r));
        history.entries[r.id] = [{ at, action, data }, ...list].slice(0, HISTORY_LIMIT);
        updates.push(updated);
      });
      if (updates.length !== changes.size) throw new Error('待核记录已变化，请重新核验');
      this._pruneHistory(history);
      return { updates, history };
    });
    this._notifyChange();
    return updates.length;
  },

  /** 仅改机构号和待核标记。保留手工坐标、原始机构号、照片路径与所有网点级登记。 */
  confirmInstCodes(prepare) {
    return this._commitVerified(prepare, 'instCheck', (r, change, at) => {
      if (!this.needsInstCheck(r) || !/^\d{8}$/.test(change.code)) {
        throw new Error('记录或机构号已变化，请重新核验');
      }
      const entry = { ...change, at, before: r.institutionCode || '', pending: r.instCodePending === true };
      const log = Array.isArray(r.instCodeLog) ? r.instCodeLog : [];
      const updated = { ...r, institutionCode: change.code, instCodeLog: [...log, entry] };
      delete updated.instCodePending;
      return updated;
    });
  },

  /**
   * 按「省 + 市 + 县 + 邮局名」找同网点记录（录入时识别重复网点用）。
   * 区县两边都为空才算相同；一边有一边空不算命中，避免把同名不同区的网点合并。
   *
   * @param {{province?:string, city?:string, district?:string, postOffice?:string}} record
   * @param {string} [excludeId] 编辑自己时排除自身
   * @returns {Array<object>}
   */
  findSameOffice(record, excludeId) {
    if (!record) return [];
    const norm = (v) => String(v == null ? '' : v).trim();
    const province = norm(record.province);
    const city = norm(record.city);
    const district = norm(record.district);
    const name = norm(record.postOffice);
    if (!province || !city || !name) return [];

    return this._load().filter(r => {
      if (excludeId && r.id === excludeId) return false;
      return norm(r.province) === province
        && norm(r.city) === city
        && norm(r.district) === district
        && norm(r.postOffice) === name;
    });
  },

  /** 添加记录 */
  add(record) {
    const records = this._load();
    // 确保必填字段
    if (!record.id) record.id = this._genId();
    if (!record.createdAt) record.createdAt = new Date().toISOString();
    record.stamps = normalizeStamps(record);
    if (!record.stamps.length || record.stamps.some(s => !s.cancelDates.length || s.cancelDates.some(d => !normalizeImportDate(d)))) {
      throw new Error('每把日戳均须填写有效的盖销日期');
    }
    syncLegacyStampFields(record);
    if (!record.scenicNames) record.scenicNames = [];
    if (!record.photos) record.photos = [];
    normalizePhotoKinds(record);
    normalizePhotoStopped(record);
    normalizeCoords(record);
    normalizeOrigCode(record);
    normalizeWishLink(record);
    normalizeTags(record);
    records.push(record);
    this._save(records);
    return record;
  },

  /** 更新记录 */
  update(id, updates) {
    const records = this._load();
    const idx = records.findIndex(r => r.id === id);
    if (idx === -1) return null;

    const current = records[idx];
    const merged = { ...current, ...updates, id }; // 保护 ID

    // 旧调用仅修改材质或戳号时，尽量保留对应日戳已有的日期。
    if (!Array.isArray(updates.stamps) && updates.stampNumbers != null) {
      const old = normalizeStamps(current);
      merged.stamps = readStampRows({ stampNumbers: updates.stampNumbers, material: merged.material })
        .map(s => old.find(t => t.number === s.number && t.material === s.material) || s);
    } else if (!Array.isArray(updates.stamps) && updates.material != null) {
      const material = cleanStampText(updates.material);
      const base = normalizeStamps(current);
      merged.stamps = base.length ? base.map(s => ({ ...s, material })) : [{ number: '', material }];
    }
    if (updates.cancelDate != null && !updates.stamps) {
      const date = normalizeImportDate(updates.cancelDate);
      if (!date) throw new Error('无效的盖销日期');
      merged.cancelDate = date;
      merged.stamps = readStampRows(merged).map(s => ({ ...s, cancelDates: [date] }));
    }
    merged.stamps = normalizeStamps(merged);
    if (Array.isArray(updates.stamps) && merged.stamps.some(s => !s.cancelDates.length || s.cancelDates.some(d => !normalizeImportDate(d)))) {
      throw new Error('每把日戳均须填写有效的盖销日期');
    }
    syncLegacyStampFields(merged);
    normalizePhotoKinds(merged);
    normalizePhotoStopped(merged);
    normalizeCoords(merged);
    normalizeOrigCode(merged);
    normalizeWishLink(merged);
    normalizeTags(merged);
    records[idx] = merged;
    this._save(records);
    // 只在业务字段真的变化时记历史；关联 wishId 的联动不记
    if (this._shouldSnapshot(updates) && JSON.stringify(current) !== JSON.stringify(merged)) {
      this._snapshotHistory(current, 'update');
    }
    return records[idx];
  },

  /**
   * 记录里的有效坐标（11185 网点经纬度）。
   * @returns {null|{latitude:number, longitude:number}}
   */
  getCoords(record) {
    return coordsOf(record);
  },

  canFillCoords(r) {
    return !!r && r.status !== 'fake' && !coordsOf(r)
      && r.coordSource !== 'manual' && r.coordSource !== 'amap';
  },

  /** 11185 批量候选还须在现有地图的国内范围内，拦截零值和经纬颠倒。 */
  lookupCoords(item) {
    if (!item || ![item.latitude, item.longitude].every(v =>
      typeof v === 'number' || (typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v.trim())))) return null;
    const coords = coordsOf(item);
    return coords && !CoordDatum.outOfChina(coords.longitude, coords.latitude) ? coords : null;
  },

  confirmMissingCoords(prepare) {
    return this._commitVerified(prepare, 'coordFill', (r, change) => {
      const coords = this.lookupCoords(change);
      if (!this.canFillCoords(r) || !coords || !Number.isFinite(change.checkedAt)) {
        throw new Error('记录已定位或候选坐标无效，请重新核对');
      }
      return { ...r, ...coords, coordSource: 'lookup', coordCheckedAt: new Date(change.checkedAt).toISOString() };
    });
  },

  /**
   * 该图片是否标记了「已停用」。
   * 停用是备注性质的标记，与戳种类并存，不参与戳种类 / 成就的统计。
   */
  isPhotoStopped(record, relPath) {
    return photoStoppedOf(record, relPath);
  },

  /**
   * 批量写入坐标（批量维护用，一次读写，避免逐条 update 反复解析全量数据）。
   * @param {Array<{id:string, latitude:number, longitude:number, coordCheckedAt?:string}>} list
   * @returns {number} 实际写入的条数
   */
  setCoordsBatch(list) {
    const arr = Array.isArray(list) ? list : [];
    if (arr.length === 0) return 0;

    const records = this._load();
    const byId = new Map(records.map((r, i) => [r.id, i]));
    const now = new Date().toISOString();
    let written = 0;

    arr.forEach((item) => {
      if (!item || !item.id) return;
      const idx = byId.get(item.id);
      if (idx == null) return;
      const coords = coordsOf(item);
      if (!coords) return;
      records[idx] = {
        ...records[idx],
        latitude: coords.latitude,
        longitude: coords.longitude,
        coordCheckedAt: String(item.coordCheckedAt || now),
        coordSource: 'lookup',
      };
      written++;
    });

    if (written > 0) {
      this._save(records);
      this._notifyChange();
    }
    return written;
  },

  /**
   * 一条记录里的日戳明细（兼容旧记录）。
   * @returns {Array<{number:string, material:string, cancelDates:string[]}>} number 为空串表示「无戳号」
   */
  getStamps(record) {
    return normalizeStamps(record);
  },

  /** 单把日戳的显示文本：无戳号 + 材质 */
  formatStamp(stamp) {
    const s = stamp || {};
    const label = normalizeStampNumber(s.number) || '无戳号';
    const material = cleanStampText(s.material);
    return material ? `${label}（${material}）` : label;
  },

  /** 一条记录的日戳显示文本，如「1（字钉）、无戳号（拨轮）」 */
  formatStamps(record, separator) {
    return this.getStamps(record).map(s => this.formatStamp(s)).join(separator || '、');
  },

  /** 只显示戳号（不含材质），用于「日戳记录」列表 */
  formatStampNumbers(record, separator) {
    const labels = this.getStamps(record)
      .map(s => normalizeStampNumber(s.number) || '无戳号');
    return Array.from(new Set(labels)).join(separator || '、');
  },

  /** 标签列表（副本，缺字段按空数组处理） */
  getTags(record) {
    return tagsOf(record);
  },

  /**
   * 全部标签及使用次数，按次数降序、同次数按名称排序。
   * @returns {Array<{name:string, count:number}>}
   */
  listTagCounts() {
    const counts = new Map();
    this._load().forEach((rec) => {
      tagsOf(rec).forEach((name) => {
        counts.set(name, (counts.get(name) || 0) + 1);
      });
    });
    return Array.from(counts, ([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  },

  /**
   * 合并两个标签（重命名为已存在的标签时就是合并）：逐条替换、去重。
   * 不动 notes，不删除任何藏品；合并前的影响范围由调用方先展示确认。
   * @returns {{affected:number, merged:number}} affected=被改写的记录数，merged=其中已存在目标标签的记录数
   */
  mergeTag(fromName, toName) {
    const from = String(fromName == null ? '' : fromName).trim();
    const to = String(toName == null ? '' : toName).trim();
    if (!from || !to || from === to) return { affected: 0, merged: 0 };
    let affected = 0;
    let merged = 0;
    this._load().forEach((rec) => {
      const tags = tagsOf(rec);
      if (!tags.includes(from)) return;
      const hadTarget = tags.includes(to);
      const next = tags.map((t) => (t === from ? to : t)).filter((t, i, arr) => arr.indexOf(t) === i);
      rec.tags = next;
      affected++;
      if (hadTarget) merged++;
    });
    if (affected > 0) {
      this._save(this._load());
      this._notifyChange();
    }
    return { affected, merged };
  },

  /** 从所有记录移除一个标签，不删除任何藏品；返回受影响的记录数 */
  removeTag(name) {
    const target = String(name == null ? '' : name).trim();
    if (!target) return 0;
    let affected = 0;
    this._load().forEach((rec) => {
      const tags = tagsOf(rec);
      if (!tags.includes(target)) return;
      const next = tags.filter((t) => t !== target);
      if (next.length > 0) rec.tags = next;
      else delete rec.tags;
      affected++;
    });
    if (affected > 0) {
      this._save(this._load());
      this._notifyChange();
    }
    return affected;
  },

  /**
   * 删除记录 = 移入回收站（30 天内可恢复）。
   * 真正清理由「回收站 → 彻底删除 / 清空」或到期自动清理完成。
   */
  delete(id) {
    const records = this._load();
    const idx = records.findIndex(r => r.id === id);
    if (idx === -1) return false;
    const [removed] = records.splice(idx, 1);
    this._save(records);
    try {
      this._addToTrash(removed);
    } catch (e) {
      // 回收站写不进去（多为配额已满）：记录已经删除，这里只留下日志，
      // 不让一次删除操作因为"备份失败"而表现得像没删掉。
      console.warn('[RecordStore] 记录未能写入回收站:', e);
    }
    // 清掉愿望清单上的反向引用（记录已在回收站，恢复后不再自动挂回愿望）
    try {
      if (typeof WishStore !== 'undefined' && typeof WishStore.unlinkRecord === 'function') {
        WishStore.unlinkRecord(id);
      }
    } catch (e) {
      console.warn('[RecordStore] 清理愿望关联失败:', e);
    }
    return true;
  },

  /**
   * 整表替换（恢复备份 / 覆盖恢复用）。
   * @param {Array} list
   * @returns {number} 写入的条数
   */
  replaceAll(list) {
    const records = (Array.isArray(list) ? list : []).map(r => this._normalizeRecord(r));
    // 恢复备份 / 覆盖恢复是用户明确选择的重写；允许它覆盖损坏的原数据，
    // 原始串仍保留在 postmark_records_corrupt 中。
    _corruption = null;
    this._save(records);
    this._clearAllHistory();
    this._notifyChange();
    return records.length;
  },

  /**
   * 按 id 合并（恢复备份 / 合并导入用）：只补缺失的，不校验业务字段。
   * @param {Array} list
   * @param {{overwrite?:boolean}} [opts] overwrite=true 时同 id 用备份内容覆盖
   * @returns {{added:number, updated:number, skipped:number}}
   */
  mergeAll(list, opts) {
    const overwrite = Boolean(opts && opts.overwrite);
    // 合并导入同样视为用户明确的恢复动作，允许写入
    const records = this._load();
    _corruption = null;
    const byId = new Map(records.map((r, i) => [r.id, i]));
    const result = { added: 0, updated: 0, skipped: 0 };

    (Array.isArray(list) ? list : []).forEach((incoming) => {
      if (!incoming || typeof incoming !== 'object') { result.skipped++; return; }
      const rec = this._normalizeRecord(incoming);
      const idx = byId.get(rec.id);
      if (idx == null) {
        records.push(rec);
        byId.set(rec.id, records.length - 1);
        result.added++;
      } else if (overwrite) {
        records[idx] = rec;
        result.updated++;
      } else {
        result.skipped++;
      }
    });

    if (result.added || result.updated) this._save(records);
    if (result.added || result.updated) this._notifyChange();
    return result;
  },

  /**
   * 预览和写入共用此推演。evidence 负责说明原始冲突，live 维护当前可覆盖的记录。
   * 覆盖绑定稳定的库 ID 或文件序号，前一行改选后不能悄悄改为覆盖另一条。
   */
  planImport(list, opts = {}) {
    const arr = Array.isArray(list) ? list : [];
    const records = this._load();
    const evidence = importIndex();
    const live = importIndex();
    const current = new Map();
    const originals = new Map();
    const changed = new Map();
    const added = new Map();
    const rows = [];
    const result = { total: arr.length, duplicates: 0, byId: 0, byInstCode: 0, byName: 0,
      invalid: 0, skipped: 0, replaced: 0, unchanged: 0, unresolved: 0 };
    const codeOf = r => String(r.institutionCode ?? '').trim();
    function index(record, source) {
      const id = record.id;
      const old = current.get(id);
      if (old) live.remove(old);
      const origin = old?.origin ?? (source == null ? 'db:' + id : 'file:' + source);
      const key = JSON.stringify([origin, source, source != null && !!opts.lookedUp?.[source]]);
      const entry = { record, source, key, origin, identity: importIdentity(record) };
      current.set(id, entry);
      live.add(entry);
      if (source == null) evidence.add(entry);
    }
    for (const record of records) {
      originals.set(record.id, record);
      index(record, null);
    }
    arr.forEach((raw, i) => {
      const row = { index: i, action: 'skip', error: opts.errors?.[i] || '' };
      rows.push(row);
      if (!row.error) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) row.error = '记录必须是对象';
        else if (typeof raw.province !== 'string' || !raw.province.trim()) row.error = '缺少省份';
        else if (typeof raw.postOffice !== 'string' || !raw.postOffice.trim()) row.error = '缺少邮局名称';
        else if (raw.id != null && typeof raw.id !== 'string') row.error = '记录 ID 应为文本';
      }
      if (row.error) { result.invalid++; return; }

      const rec = { ...raw, institutionCode: codeOf(raw) };
      if (!/^\d{8}$/.test(rec.institutionCode)) {
        rec.institutionCode = '';
        rec.instCodePending = true;
      }
      const code = rec.institutionCode;
      row.record = rec;
      const identity = importIdentity(rec);
      const rawMatches = evidence.find(identity);
      const matches = live.find(identity);
      evidence.add({ record: rec, source: i, identity });
      for (const hit of rawMatches.hits) {
        const isId = rawMatches.byId.has(hit);
        const isCode = rawMatches.byCode.has(hit);
        if (hit.source == null) {
          if (isId) row.dbId = true;
          if (isCode) row.dbCode = true;
          if (!isId && !isCode) row.dbName = true;
        } else {
          if (isId) row.fileId ??= hit.source;
          if (isCode) row.fileCode ??= hit.source;
          if (!isId && !isCode) row.fileName ??= hit.source;
        }
      }
      row.inFile = row.fileId != null || row.fileCode != null || row.fileName != null;
      row.inDb = !!(row.dbId || row.dbCode || row.dbName);
      // 只按相似度排列供对照的候选，排序本身不决定哪条被覆盖。
      const rank = t => (matches.byId.has(t) ? 4 : 0) + (matches.byCode.has(t) ? 2 : 0)
        + (identity.stamps && identity.stamps === t.identity.stamps ? 1 : 0);
      row.targets = [...matches.hits].sort((a, b) => rank(b) - rank(a));
      row.codeConflict = rawMatches.conflict || matches.conflict;
      row.otherDay = matches.otherDay || rawMatches.otherDay;
      row.missingDate = !identity.day || row.targets.some(t => !t.identity.day);
      row.duplicate = row.inFile || row.inDb || !!row.targets.length;
      if (row.duplicate) {
        result.duplicates++;
        if (row.dbId || row.fileId != null) result.byId++;
        else if (row.dbCode || row.fileCode != null) result.byInstCode++;
        else result.byName++;
      }

      const choice = opts.choices?.[i];
      const picked = choice?.target && row.targets.find(t => t.key === choice.target);
      const target = picked || (row.targets.length === 1 ? row.targets[0] : undefined);
      row.target = target;
      if (target) {
        row.preserveCode = !identity.code && !!target.identity.code;
        row.stampMatch = !identity.stamps || !target.identity.stamps ? '戳号或材质信息不全'
          : identity.stamps === target.identity.stamps ? '戳号、材质和日期一致' : '戳号、材质或日期有差异，可作为独立藏品';
      }
      const requiresChoice = row.duplicate || row.missingDate;
      const strategy = row.duplicate && opts.strategy;
      row.action = choice?.action || strategy || (requiresChoice ? 'review' : 'new');
      if (row.action === 'overwrite' && (!target || (choice?.target && !picked) || (row.codeConflict && !picked))) {
        row.action = 'review';
        row.warning = '覆盖对象已变化或不唯一，请重新选择';
      }
      if (target) {
        const base = { ...target.record };
        // 旧格式用 stampNumbers 表达戳号，不能让原有 stamps 优先于导入的值。
        if (!Array.isArray(rec.stamps) && rec.stampNumbers != null) delete base.stamps;
        const merged = { ...base, ...rec, id: base.id };
        // 按地区名称命中后允许更新收藏内容，但空号或占位号不能冲掉可靠号码。
        if (row.preserveCode) {
          merged.institutionCode = base.institutionCode;
          delete merged.instCodePending;
        } else if (code && !rec.instCodePending && (opts.lookedUp?.[i] || code !== codeOf(base))) {
          delete merged.instCodePending;
        }
        if (opts.lookedUp?.[i] && this.getCoords(base)) {
          for (const field of ['latitude', 'longitude', 'coordSource', 'coordCheckedAt']) merged[field] = base[field];
        }
        row.merged = this._normalizeRecord(merged);
      }
      if (row.action === 'overwrite') {
        const merged = row.merged;
        if (JSON.stringify(merged) === JSON.stringify(target.record)) { result.unchanged++; return; }
        if (target.source != null) result.replaced++;
        if (originals.has(merged.id)) changed.set(merged.id, merged);
        else added.set(merged.id, merged);
        index(merged, i);
      } else if (row.action === 'new') {
        const next = this._normalizeRecord(rec);
        if (next.status == null) {
          next.status = next.isClosed ? 'closed' : 'open';
          delete next.isClosed;
        }
        if (row.duplicate && rec.id) next.id = this._genId();
        while (current.has(next.id)) next.id = this._genId();
        added.set(next.id, next);
        index(next, i);
      } else if (row.action === 'skip') {
        result.skipped++;
      } else {
        row.action = 'review';
        result.unresolved++;
      }
    });
    for (const [id, rec] of changed) {
      if (JSON.stringify(rec) === JSON.stringify(originals.get(id))) {
        changed.delete(id);
        result.unchanged++;
      }
    }
    return { ...result, rows, added: added.size, updated: changed.size,
      updates: [...changed.values()], inserts: [...added.values()] };
  },

  /** 原 strategy 调用仍同步返回；逐行预览在 SQLite 模式下等待本批事务回执。 */
  importRecords(list, opts = {}) {
    let result;
    const prepare = () => {
      if (_corruption) throw new Error('记录数据损坏，已阻止导入');
      if (opts.snapshot != null && JSON.stringify(this._load()) !== opts.snapshot) {
        throw new Error('库中记录已变化，请重新选择文件并核对预览');
      }
      // 预览已经包含最终 ID、录入时间和字段归一化结果，库快照一致时原样采用。
      const plan = opts.snapshot != null && opts.preview ? opts.preview : this.planImport(list, opts);
      if (plan.unresolved) throw new Error('还有 ' + plan.unresolved + ' 行需要明确选择处理方式');
      const { rows, updates, inserts, ...counts } = plan;
      result = counts;
      return { updates, inserts };
    };
    if (opts.snapshot != null && recordDbMode()) {
      return window.PostmarkDB.commitRecordChanges(prepare).then(() => {
        this._notifyChange();
        return result;
      });
    }
    const { updates, inserts } = prepare();
    if (updates.length || inserts.length) {
      const byId = new Map(updates.map(r => [r.id, r]));
      this._save(this._load().map(r => byId.get(r.id) || r).concat(inserts));
      this._notifyChange();
    }
    return result;
  },

  /** 清空所有记录 */
  clear() {
    if (recordDbMode()) {
      _recordsCache = [];
      window.PostmarkDB.save('records', []);
      this._clearAllHistory();
      return;
    }
    localStorage.removeItem(STORE_KEY);
    _recordsCache = [];
    this._clearAllHistory();
  },

  // ==========================================================
  // 损坏数据 / 缓存维护
  // ==========================================================

  /** 当前会话检测到的损坏数据；没有损坏时返回 null */
  getCorruption() {
    return _corruption;
  },

  /** 用户已经导出 / 决定从备份恢复 / 明确忽略：解除写入拦截（原始串仍保留） */
  acknowledgeCorruption() {
    _corruption = null;
  },

  /** 外部直接改过 localStorage 时，让下一次读取重新解析 */
  invalidateCache() {
    _recordsCache = null;
    _trashCache = null;
  },

  // ==========================================================
  // 查询与统计
  // ==========================================================

  /** 按省份筛选 */
  getByProvince(provinceName) {
    return this._load().filter(r => r.province === provinceName);
  },

  /** 按城市筛选 */
  getByCity(cityName) {
    return this._load().filter(r => r.city === cityName);
  },

  /** 获取所有记录的汇总统计 */
  getSummary() {
    const records = this._load();
    const provinces = new Set();
    const cities = new Set();
    records.forEach(r => {
      provinces.add(r.province);
      cities.add(r.city);
    });
    return {
      totalRecords: records.length,
      coveredProvinces: provinces.size,
      coveredCities: cities.size,
      records
    };
  },

  /**
   * 按省份聚合统计（用于参考库完成率）。
   * 只统计状态为「营业」的记录：假邮局虽然营业，但不在参考库，不能进分子；
   * 已撤销、主题 / 临时邮局同理。
   */
  getProvinceStats() {
    const records = this._load().filter(r => r.status === 'open');
    const map = {};
    records.forEach(r => {
      if (!map[r.province]) map[r.province] = { collected: 0, cities: new Set() };
      map[r.province].collected++;
      map[r.province].cities.add(r.city);
    });
    return map;
  },

  /** 按城市聚合统计（用于参考库完成率，口径同 getProvinceStats） */
  getCityStats(provinceName) {
    const records = (provinceName
      ? this._load().filter(r => r.province === provinceName)
      : this._load()).filter(r => r.status === 'open');
    const map = {};
    records.forEach(r => {
      if (!map[r.city]) map[r.city] = { collected: 0 };
      map[r.city].collected++;
    });
    return map;
  },

  /**
   * 按区县聚合统计（直辖市 / 市级地图用，口径同 getProvinceStats）。
   * @param {string} provinceName
   * @param {string} [cityName] 传入时只统计该市；直辖市传空即可
   */
  getDistrictStats(provinceName, cityName) {
    const records = this._load().filter(r =>
      r.status === 'open'
      && (!provinceName || r.province === provinceName)
      && (!cityName || r.city === cityName)
    );
    const map = {};
    records.forEach(r => {
      const key = r.district || r.city;
      if (!map[key]) map[key] = { collected: 0 };
      map[key].collected++;
    });
    return map;
  },

  /** 获取记录总数 */
  count() {
    return this._load().length;
  },

  /** 记录数变化时通知回调 */
  _changeListeners: [],

  onChange(cb) {
    this._changeListeners.push(cb);
  },

  _notifyChange() {
    this._changeListeners.forEach(cb => cb(this.count()));
  }
};

// 覆写 CRUD 方法以触发通知
const _origAdd = RecordStore.add;
RecordStore.add = function (record) {
  const r = _origAdd.call(this, record);
  this._notifyChange();
  return r;
};
const _origUpdate = RecordStore.update;
RecordStore.update = function (id, updates) {
  const r = _origUpdate.call(this, id, updates);
  this._notifyChange();
  return r;
};
const _origDelete = RecordStore.delete;
RecordStore.delete = function (id) {
  const r = _origDelete.call(this, id);
  this._notifyChange();
  return r;
};
const _origClear = RecordStore.clear;
RecordStore.clear = function () {
  _origClear.call(this);
  this._notifyChange();
};
