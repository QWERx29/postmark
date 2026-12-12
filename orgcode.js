/**
 * 机构号查询 —— 按网点名称取 8 位机构号
 * ======================================
 * 数据来源是 11185 商城 H5「网点信息」页背后的网点列表接口：
 *
 *   POST https://dey.11185.cn/ZxptRestDeyWECHAT/dey/wechat/findWddNetPointByLocation
 *
 * 该接口没有文档，行为是按「名称关键字 + 经纬度 + 距离」做模糊检索，几条实测结论
 * 决定了这里的调用方式：
 *
 *   1. `orgName` 只对 2~4 个字有效；传完整名称（5 字以上）会被忽略，
 *      退化成「返回坐标附近最近的网点」。
 *   2. 2 字关键字是较严格的匹配，但个别名称（如「黄河」）匹配不到「黄河路」，
 *      所以按 2 → 3 → 4 字逐级放宽，命中即停（正常情况只发一次请求）。
 *   3. 距离是硬过滤，经纬度必填。应用里没有区县坐标，用「市中心 + 200 km」代替：
 *      实测江苏 / 浙江 / 广东 / 四川 / 湖北 36 个网点，阶梯式查询全部命中。
 *   4. 同一名称在全国可能有多处（如「黄河路邮政支局」），必须再用
 *      省 / 市 / 县过滤，否则拿到的是随机一条。
 *
 * 只做单次查询，不建本地表；结果在内存里缓存 30 分钟，避免同一网点反复请求。
 *
 * 入口：lookup({ province, city, district, name }, { root })
 */

'use strict';

const https = require('https');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

// ==================== 配置 ====================

const API_HOST = 'dey.11185.cn';
const API_PATH = '/ZxptRestDeyWECHAT/dey/wechat/findWddNetPointByLocation';
/** 按机构号查单条网点（商城 H5 网点详情页用的就是这个接口） */
const DETAIL_PATH = '/ZxptRestDeyWECHAT/dey/wechat/findNetPointByLocationDetail';
/** 网点营业状态：负责人 / 联系人 / 分公司 / 营业时间（只接受 GET） */
const STATUS_PATH = '/ZxptRestDeyWECHAT/dey/wechat/queryyyztcx';

const TIMEOUT_MS = 12000;
/** 检索半径：以市中心为圆心，覆盖绝大多数地级市下辖的区县 */
const SEARCH_RADIUS_M = 200000;
const PAGE_SIZE = 100;
/** 名称关键字逐级放宽的取字长度 */
const PREFIX_LENGTHS = [2, 3, 4];

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 500;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

// ==================== 缓存 ====================

/** key → { at, value } */
const lookupCache = new Map();
/** adcode → Map(要素名 → [lng, lat]) */
const cityCenterCache = new Map();
/** 省名 → { adcode, center } */
let nationalCache = null;

// ==================== 工具函数 ====================

function normalizeText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, '');
}

function toLngLat(pair) {
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const lng = Number(pair[0]);
  const lat = Number(pair[1]);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return { lng, lat };
}

function readGeoFile(root, fileName) {
  try {
    const file = path.join(root, 'geo', fileName);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

/** 全国省级索引：省名 → adcode + 省级中心点 */
function loadNational(root) {
  if (nationalCache) return nationalCache;
  const map = new Map();
  const json = readGeoFile(root, '100000_full.json');
  for (const feature of (json && json.features) || []) {
    const props = feature.properties || {};
    if (!props.name || !props.adcode) continue;
    map.set(props.name, {
      adcode: props.adcode,
      center: toLngLat(props.center || props.centroid),
    });
  }
  nationalCache = map;
  return map;
}

/** 省级 GeoJSON 里的市 / 区县中心点 */
function loadCityCenters(root, adcode) {
  if (cityCenterCache.has(adcode)) return cityCenterCache.get(adcode);
  const map = new Map();
  const json = readGeoFile(root, `${adcode}_full.json`);
  for (const feature of (json && json.features) || []) {
    const props = feature.properties || {};
    const center = toLngLat(props.center || props.centroid);
    if (props.name && center) map.set(props.name, center);
  }
  cityCenterCache.set(adcode, map);
  return map;
}

/**
 * 取查询圆心：优先用所选「市」的中心点。
 * 直辖市（北京 / 上海 / 天津 / 重庆）的省级文件是区级要素，没有同名市，
 * 此时用所选「区县」的中心点；再没有就退回省级中心点。
 */
function resolveCenter(root, province, city, district) {
  const national = loadNational(root);
  const prov = national.get(province);
  if (!prov) return null;
  const centers = loadCityCenters(root, prov.adcode);
  if (city && centers.has(city)) return centers.get(city);
  if (district && centers.has(district)) return centers.get(district);
  return prov.center || null;
}

// ==================== 接口请求 ====================

function requestJson(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {
      Accept: 'application/json, text/plain, */*',
      'Accept-Encoding': 'identity',
      // 接口对带 Origin 的请求会返回 403，这里只发最朴素的头
      'User-Agent': USER_AGENT,
    };
    if (payload) {
      headers['Content-Type'] = 'application/json;charset=UTF-8';
      headers['Content-Length'] = payload.length;
    }

    const req = https.request(
      {
        host: API_HOST,
        path: apiPath,
        method,
        timeout: TIMEOUT_MS,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          let buffer = Buffer.concat(chunks);
          // 已经要了 identity，但上游偶尔仍按 gzip 回包，这里兜一层
          const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
          try {
            if (encoding.includes('gzip')) buffer = zlib.gunzipSync(buffer);
            else if (encoding.includes('deflate')) buffer = zlib.inflateSync(buffer);
            else if (encoding.includes('br')) buffer = zlib.brotliDecompressSync(buffer);
          } catch (e) {
            reject(new Error('网点接口响应解压失败'));
            return;
          }
          const text = buffer.toString('utf8');
          if (res.statusCode !== 200) {
            reject(new Error(`网点接口返回 HTTP ${res.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch (e) {
            reject(new Error('网点接口返回的不是 JSON'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('网点接口请求超时')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function postJson(apiPath, body) {
  return requestJson('POST', apiPath, body);
}

function getJson(apiPath) {
  return requestJson('GET', apiPath, null);
}

/** 名称关键字：2 字起，逐级放宽到 4 字（名称本身不足则只取现有长度） */
function buildPrefixes(name) {
  const out = [];
  for (const len of PREFIX_LENGTHS) {
    if (name.length >= len) {
      const prefix = name.slice(0, len);
      if (!out.includes(prefix)) out.push(prefix);
    }
  }
  return out.length ? out : [name];
}

/** 去掉「邮政支局 / 邮政所」后缀，用来容忍支局与所的写法差异 */
function coreName(value) {
  return normalizeText(value).replace(/邮政(支局|所|局)$/, '');
}

function sameOfficeName(apiName, wanted) {
  const a = normalizeText(apiName);
  const b = normalizeText(wanted);
  if (!a || !b) return false;
  if (a === b) return true;
  const coreA = coreName(a);
  const coreB = coreName(b);
  return coreA.length >= 2 && coreA === coreB;
}

/**
 * 省 / 市 / 县过滤。
 * 接口返回的地址格式不统一（有时带空格、直辖市不重复写市名），
 * 因此省用 provName 精确比，县 / 市用地址包含判断。
 */
function inRegion(record, region) {
  const address = normalizeText(record.orgAddress);
  const provName = normalizeText(record.provName);
  if (region.province && provName && provName !== normalizeText(region.province)) return false;
  if (region.district) {
    if (!address) return false;
    return address.includes(normalizeText(region.district));
  }
  if (region.city) {
    if (!address) return false;
    return address.includes(normalizeText(region.city));
  }
  return true;
}

function toResult(record) {
  const lat = Number(record.latitude);
  const lng = Number(record.longitude);
  return {
    orgCode: String(record.orgCode || ''),
    orgName: String(record.orgName || ''),
    orgAddress: String(record.orgAddress || ''),
    orgType: String(record.orgType || ''),
    provName: String(record.provName || ''),
    distCode: String(record.distCode || ''),
    postalCode: String(record.orgCode || '').slice(0, 6),
    latitude: Number.isFinite(lat) ? lat : null,
    longitude: Number.isFinite(lng) ? lng : null,
  };
}

/**
 * 候选网点：除名称 / 地址外带上坐标。
 * 「未收集网点坐标匹配」弹窗要靠它直接填经纬度，只给名称和地址没法用。
 */
function toCandidate(record) {
  const row = record || {};
  const lat = Number(row.latitude);
  const lng = Number(row.longitude);
  return {
    orgCode: String(row.orgCode || ''),
    orgName: String(row.orgName || ''),
    orgAddress: String(row.orgAddress || ''),
    provName: String(row.provName || ''),
    latitude: Number.isFinite(lat) ? lat : null,
    longitude: Number.isFinite(lng) ? lng : null,
  };
}

function remember(key, value) {
  if (lookupCache.size >= CACHE_MAX) {
    // 简单的先进先出淘汰，够用即可
    const oldest = lookupCache.keys().next().value;
    if (oldest !== undefined) lookupCache.delete(oldest);
  }
  lookupCache.set(key, { at: Date.now(), value });
  return value;
}

// ==================== 对外入口 ====================

/**
 * 按网点名称查机构号。
 *
 * @param {{province?:string, city?:string, district?:string, name?:string, radius?:number}} input
 * @param {{root:string}} options root 为项目根目录（geo 目录所在处）
 * @returns {Promise<object>} 形如
 *   { ok, matched, orgCode, orgName, orgAddress, postalCode, candidates, tried }
 */
async function lookup(input, options) {
  const opts = options || {};
  const root = opts.root;
  const province = normalizeText(input && input.province);
  const city = normalizeText(input && input.city);
  const district = normalizeText(input && input.district);
  const name = normalizeText(input && input.name);
  // 只按省筛选（分公司模式）时要把半径放大，否则查不到省内离省会较远的网点
  const requestedRadius = Number(input && input.radius);
  const radius = Number.isFinite(requestedRadius) && requestedRadius > 0
    ? Math.min(Math.max(requestedRadius, 5000), 1000000)
    : SEARCH_RADIUS_M;

  if (!name || name.length < 2) {
    return { ok: true, matched: false, reason: 'name-too-short', message: '网点名称至少需要 2 个字' };
  }
  if (!province) {
    return { ok: true, matched: false, reason: 'no-province', message: '请先选择省份' };
  }
  if (!root) {
    return { ok: true, matched: false, reason: 'no-root', message: '服务端缺少项目根目录' };
  }

  const key = [province, city, district, name, radius].join('|');
  const cached = lookupCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  const center = resolveCenter(root, province, city, district);
  if (!center) {
    return remember(key, {
      ok: true,
      matched: false,
      reason: 'no-geo',
      message: '缺少该地区的中心点，无法定位查询范围',
    });
  }

  const prefixes = buildPrefixes(name);
  const tried = [];
  let lastExact = [];

  for (const prefix of prefixes) {
    tried.push(prefix);
    let json;
    try {
      json = await postJson(API_PATH, {
        orgClassify: 'A',
        transPlace: '',
        distance: radius,
        latitude: center.lat,
        longitude: center.lng,
        orgTypes: ['5', '9'],
        onlineProductTags: [],
        hotStoreTags: [],
        specialEventTags: [],
        orgName: prefix,
        pageSize: PAGE_SIZE,
        pageNo: 1,
      });
    } catch (e) {
      return {
        ok: false,
        matched: false,
        reason: 'request-failed',
        message: e.message || '网点接口请求失败',
        tried,
      };
    }

    const rows = (json && json.data && json.data.orgInfo) || [];
    // 接口限流时会回 retCode -1：交给调用方退避重试，不能当成「没找到」，
    // 否则批量匹配时会把网点误判成未匹配。
    if (String(json && json.retCode) === '-1') {
      return {
        ok: false,
        matched: false,
        reason: 'throttled',
        message: (json && json.retMessage) || '前方拥挤，请稍后重试',
        tried,
      };
    }
    // 先认完全同名的；没有完全同名时，再容忍「支局 / 所」的写法差异
    const exactRows = rows.filter((row) => normalizeText(row.orgName) === name);
    const looseRows = exactRows.length
      ? exactRows
      : rows.filter((row) => sameOfficeName(row.orgName, name));
    const inRegionRows = looseRows.filter((row) => inRegion(row, { province, city, district }));

    if (inRegionRows.length === 1) {
      const result = {
        ok: true,
        matched: true,
        ...toResult(inRegionRows[0]),
        tried,
        candidates: [],
      };
      return remember(key, result);
    }
    if (inRegionRows.length > 1) {
      // 同名 / 同核心名在一个区县里有多个：不猜，交回候选让人选
      return remember(key, {
        ok: true,
        matched: false,
        reason: 'ambiguous',
        message: `该地区有 ${inRegionRows.length} 个名称相近的网点，请从候选里选`,
        candidates: inRegionRows.slice(0, 5).map(toCandidate),
        tried,
      });
    }

    lastExact = looseRows;
  }

  // 名称对得上、但不在所选行政区：把候选带回去，界面上可以提示「同名网点在别处」
  const candidates = lastExact.slice(0, 5).map(toCandidate);

  return remember(key, {
    ok: true,
    matched: false,
    reason: candidates.length ? 'region-mismatch' : 'not-found',
    message: candidates.length
      ? '找到同名网点，但不在所选省 / 市 / 县'
      : '没有在该地区的 11185 网点数据里找到这个名称',
    candidates,
    tried,
  });
}

/**
 * 按机构号查网点。
 *
 * 详情接口的 orgType 必填，营业网点传 '5'、主题邮局传 '9'；
 * 机构号本身不含类型信息，默认先按 '5' 查、查不到再按 '9' 查一次。
 * 按邮编遍历时一次要发上百个请求，可以只传 ['5'] 减少一半流量。
 *
 * @param {{orgCode?:string, orgTypes?:string[]}} input
 * @returns {Promise<object>} 形如 { ok, matched, orgCode, orgName, orgAddress, provName, distCode }
 */
async function lookupByCode(input) {
  const code = String((input && input.orgCode) || '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(code)) {
    return { ok: true, matched: false, reason: 'bad-code', message: '机构号应为 8 位数字' };
  }

  const requested = input && Array.isArray(input.orgTypes) ? input.orgTypes.filter(Boolean) : [];
  const orgTypes = requested.length ? requested : ['5', '9'];

  const key = '#code|' + code + '|' + orgTypes.join(',');
  const cached = lookupCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  let lastError = null;
  for (const orgType of orgTypes) {
    let json;
    try {
      json = await postJson(DETAIL_PATH, {
        distance: 2000,
        filters: ['postmark'],
        latitude: null,
        longitude: null,
        orgType,
        orgCode: code,
        transPlace: '',
      });
    } catch (e) {
      lastError = e;
      break;
    }

    // 接口限流时会回 retCode -1，交给调用方退避重试
    if (String(json && json.retCode) === '-1') {
      return {
        ok: false,
        matched: false,
        reason: 'throttled',
        message: (json && json.retMessage) || '前方拥挤，请稍后重试',
      };
    }

    const row = json && json.data && json.data.orgInfo && json.data.orgInfo[0];
    if (row) {
      return remember(key, {
        ok: true,
        matched: true,
        ...toResult(row),
        cityName: String(row.cityName || ''),
        orgType: String(row.orgType || orgType),
      });
    }
  }

  if (lastError) {
    return {
      ok: false,
      matched: false,
      reason: 'request-failed',
      message: lastError.message || '网点接口请求失败',
    };
  }
  return remember(key, {
    ok: true,
    matched: false,
    reason: 'not-found',
    message: '没有找到该机构号对应的网点',
  });
}

/**
 * 在某个坐标附近找同邮编的主题邮局。
 * 主题邮局的机构号也是「邮编 + 序号」，但详情接口按 orgType 5 查不到，
 * 逐个后缀再查一遍太费请求，这里用网点列表接口按坐标一次取回、再按邮编前缀过滤。
 *
 * @param {{postalCode?:string, latitude?:number, longitude?:number}} input
 * @returns {Promise<{ok:boolean, items:object[], reason?:string, message?:string}>}
 */
async function listThemeByPostal(input) {
  const postalCode = String((input && input.postalCode) || '').replace(/\D/g, '');
  const lat = Number(input && input.latitude);
  const lng = Number(input && input.longitude);
  if (!/^\d{6}$/.test(postalCode)) {
    return { ok: true, items: [], reason: 'bad-code' };
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { ok: true, items: [], reason: 'no-coords' };
  }

  let json;
  try {
    json = await postJson(API_PATH, {
      orgClassify: 'A',
      transPlace: '',
      distance: 20000,
      latitude: lat,
      longitude: lng,
      orgTypes: ['9'],
      onlineProductTags: [],
      hotStoreTags: [],
      specialEventTags: [],
      orgName: '',
      pageSize: 100,
      pageNo: 1,
    });
  } catch (e) {
    return { ok: false, items: [], reason: 'request-failed', message: e.message || '网点接口请求失败' };
  }

  if (String(json && json.retCode) === '-1') {
    return {
      ok: false,
      items: [],
      reason: 'throttled',
      message: (json && json.retMessage) || '前方拥挤，请稍后重试',
    };
  }

  const rows = (json && json.data && json.data.orgInfo) || [];
  const items = rows
    .filter((row) => String(row.orgCode || '').startsWith(postalCode))
    .map(toResult);
  return { ok: true, items };
}

/**
 * 按机构号查网点的全部营业状态字段（负责人 / 联系人 / 分公司 / 营业时间 / 业务范围 / 门头照片）。
 *
 * 数据来自营业状态接口（只接受 GET）。投递、速递类网点会返回「无数据」。
 * 结果**不缓存**：接口里带门头照片地址，每次都要拿最新的。
 *
 * @param {{orgCode?:string}} input
 * @returns {Promise<object>} { ok, hasData, raw, managerName, ... }
 */
async function lookupStatus(input) {
  const code = String((input && input.orgCode) || '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(code)) {
    return { ok: true, hasData: false, reason: 'bad-code', message: '机构号应为 8 位数字' };
  }

  let json;
  try {
    json = await getJson(`${STATUS_PATH}?netPointId=${encodeURIComponent(code)}`);
  } catch (e) {
    return { ok: false, hasData: false, reason: 'request-failed', message: e.message || '营业状态接口请求失败' };
  }

  const row = json && json.content && json.content[0];
  if (!row) {
    const reason = String((json && json.reason) || '').trim();
    return {
      ok: true,
      hasData: false,
      message: reason && reason !== '成功' ? reason : '没有该网点的营业信息',
    };
  }

  const clean = (value) => String(value == null ? '' : value).trim();
  const hours = clean(row.V_BZYYSJ_YYJTSJD) || clean(row.V_YYSJ);
  return {
    ok: true,
    hasData: true,
    managerName: clean(row.V_FZRXM),
    managerPhone: clean(row.V_FZRDH),
    contactName: clean(row.V_RYXM),
    contactPhone: clean(row.V_RYDH),
    branchProvince: clean(row.V_SFMC),
    branchCity: clean(row.V_DSMC),
    branchCounty: clean(row.V_XSMC),
    businessHours: hours === '-' ? '' : hours,
    // 原样带回全部字段（含门头照片地址）
    raw: row,
  };
}

module.exports = { lookup, lookupByCode, lookupStatus, listThemeByPostal };
