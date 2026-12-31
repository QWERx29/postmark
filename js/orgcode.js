/**
 * 机构号查询 — 渲染层封装
 * =======================
 * 真正请求 11185 网点接口的是服务端（files/crawl/org.rs）：
 *   POST /api/orgcode/lookup       按网点名称查机构号
 *   POST /api/orgcode/lookup-code  按机构号查网点
 * 接口对带 Origin 的跨源请求返回 403，浏览器里直接 fetch 拿不到数据。
 *
 * 这里只做三件事：参数规整、同一次会话内缓存、结果解读。
 */

(function () {
  'use strict';

  const CACHE_MAX = 200;
  const cache = new Map();

  function normalize(value) {
    return String(value == null ? '' : value).replace(/\s+/g, '');
  }

  function remember(key, value) {
    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, value);
    return value;
  }

  /**
   * 按网点名称查机构号。
   * @param {{province?:string, city?:string, district?:string, name?:string}} input
   * @param {{signal?:AbortSignal, fresh?:boolean}} [options] 工作台独立管理带时间的缓存
   * @returns {Promise<object>} 服务端原样返回的结构
   */
  async function lookup(input, options = {}) {
    const province = normalize(input && input.province);
    const city = normalize(input && input.city);
    const district = normalize(input && input.district);
    const name = normalize(input && input.name);
    const radius = Number(input && input.radius) || 0;

    if (!name || name.length < 2) {
      return { ok: true, matched: false, reason: 'name-too-short', message: '网点名称至少需要 2 个字' };
    }
    if (!province) {
      return { ok: true, matched: false, reason: 'no-province', message: '请先选择省份' };
    }

    const key = [province, city, district, name, radius].join('|');
    if (!options.fresh && cache.has(key)) return cache.get(key);

    if (typeof fetch !== 'function') {
      throw new Error('当前环境不支持 fetch');
    }

    const payload = { province, city, district, name };
    if (radius) payload.radius = radius;
    if (options.fresh) payload.fresh = true;

    const res = await fetch('/api/orgcode/lookup', {
      method: 'POST',
      signal: options.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 429) return { ok: false, reason: 'throttled', message: '查询过于频繁，请稍后重试' };
    if (!res.ok) throw new Error('机构号查询接口返回 HTTP ' + res.status);
    const data = await res.json();
    // 请求失败（网络 / 接口异常）不进缓存，下次还能重试
    if (options.fresh || options.signal?.aborted || (data && data.ok === false)) return data;
    return remember(key, data);
  }

  /** 机构号前 6 位（网点邮编）；不是 8 位数字时返回空串 */
  function postalPrefix(code) {
    const text = String(code == null ? '' : code).trim();
    return /^\d{8}$/.test(text) ? text.slice(0, 6) : '';
  }

  /**
   * 按机构号查网点。
   * @param {string} orgCode 8 位机构号
   * @param {{orgTypes?:string[], signal?:AbortSignal, fresh?:boolean}} [options] 默认查询 ['5','9']
   * @returns {Promise<object>} 服务端原样返回的结构（含 orgName / orgAddress / provName）
   */
  async function lookupByCode(orgCode, options) {
    const code = String(orgCode == null ? '' : orgCode).replace(/\D/g, '');
    if (!/^\d{8}$/.test(code)) {
      return { ok: true, matched: false, reason: 'bad-code', message: '机构号应为 8 位数字' };
    }

    const orgTypes = options && Array.isArray(options.orgTypes)
      ? options.orgTypes.filter(Boolean)
      : [];
    const key = '#code|' + code + '|' + (orgTypes.join(',') || '5,9');
    if (!options?.fresh && cache.has(key)) return cache.get(key);
    if (typeof fetch !== 'function') throw new Error('当前环境不支持 fetch');

    const payload = { orgCode: code };
    if (orgTypes.length) payload.orgTypes = orgTypes;
    if (options?.fresh) payload.fresh = true;

    const res = await fetch('/api/orgcode/lookup-code', {
      method: 'POST',
      signal: options?.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 429) return { ok: false, reason: 'throttled', message: '查询过于频繁，请稍后重试' };
    if (!res.ok) throw new Error('机构号查询接口返回 HTTP ' + res.status);
    const data = await res.json();
    if (options?.fresh || options?.signal?.aborted || (data && data.ok === false)) return data;
    return remember(key, data);
  }

  /**
   * 在坐标附近找同邮编的主题邮局（按邮编遍历时补全主题邮局用）。
   * @param {{postalCode:string, latitude:number, longitude:number}} input
   * @returns {Promise<{ok:boolean, items:object[], reason?:string, message?:string}>}
   */
  async function themeByPostal(input) {
    const postalCode = String((input && input.postalCode) || '').replace(/\D/g, '');
    if (!/^\d{6}$/.test(postalCode)) return { ok: true, items: [], reason: 'bad-code' };

    const res = await fetch('/api/orgcode/theme-by-postal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        postalCode,
        latitude: input && input.latitude,
        longitude: input && input.longitude,
      }),
    });
    if (!res.ok) throw new Error('主题邮局查询接口返回 HTTP ' + res.status);
    return res.json();
  }

  /**
   * 按机构号查全部营业状态字段（负责人 / 联系人 / 分公司 / 营业时间 / 业务范围 / 门头照片）。
   * 结果不缓存：接口里带门头照片地址，每次都要拿最新的。
   * @param {string} orgCode 8 位机构号
   * @returns {Promise<object>} { ok, hasData, raw, managerName, ... }
   */
  async function lookupStatus(orgCode) {
    const code = String(orgCode == null ? '' : orgCode).replace(/\D/g, '');
    if (!/^\d{8}$/.test(code)) return { ok: true, hasData: false, reason: 'bad-code' };
    if (typeof fetch !== 'function') throw new Error('当前环境不支持 fetch');

    const res = await fetch('/api/orgcode/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgCode: code }),
    });
    if (!res.ok) throw new Error('营业状态接口返回 HTTP ' + res.status);
    return res.json();
  }

  /**
   * 从省名 + 地址里拆出市 / 区县。
   * 接口只给 provName（cityName 常为空），地址里则完整写着省市区，
   * 因此用行政区划表里的市 / 区县名去地址里匹配（长名优先，避免短名误中）。
   */
  function regionFromAddress(province, address) {
    const prov = String(province || '').replace(/\s+/g, '');
    const addr = String(address || '').replace(/\s+/g, '');
    const out = { province: prov, city: '', district: '' };
    if (!addr || typeof PostmarkData === 'undefined') return out;

    const byLength = (a, b) => b.length - a.length;
    const city = PostmarkData.getProvinceCityNames(prov).slice().sort(byLength)
      .find((name) => addr.includes(name));
    if (!city) return out;
    out.city = city;

    const district = PostmarkData.getDistricts(city).slice().sort(byLength)
      .find((name) => addr.includes(name));
    if (district) out.district = district;
    return out;
  }

  /**
   * 邮编与机构号前 6 位是否不一致。
   * 只用于提示，不参与保存校验。
   * @returns {null|{codePrefix:string, postalCode:string}}
   */
  function mismatch(code, postalCode) {
    const c = String(code == null ? '' : code).trim();
    const p = String(postalCode == null ? '' : postalCode).trim();
    if (!/^\d{8}$/.test(c) || !/^\d{6}$/.test(p)) return null;
    const prefix = c.slice(0, 6);
    return prefix === p ? null : { codePrefix: prefix, postalCode: p };
  }

  window.OrgCode = {
    lookup,
    lookupByCode,
    lookupStatus,
    themeByPostal,
    regionFromAddress,
    postalPrefix,
    mismatch,
  };
})();
