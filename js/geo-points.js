/**
 * 网点点位 — 记录 → 地图散点
 * ============================
 * 统计页的「收集网点分布」和独立的「网点分布」页共用这一份口径：
 *
 *   1. 记录带 11185 网点坐标（latitude / longitude）→ 真实点位，按坐标聚合
 *      （同一网点的多条记录落在同一点，保留 4 位小数约 11 m）。
 *   2. 没有坐标的旧记录 → 用本地 GeoJSON 的 properties.center / centroid
 *      按「省 + 市 / 县」聚合到城市中心，作为估算点；港澳台 / 直辖市用
 *      区县名匹配，匹配不到时退回省级中心点。
 *
 * 返回的点位形如：
 *   { name, province, value: [lng, lat, 条数], records, approx: boolean }
 *
 * 依赖: RecordStore.getCoords（可选）、PostmarkData、echarts、geo/*.json
 */

const GeoPoints = (function () {
  'use strict';

  const MAP_NAME = 'china';
  const MUNICIPALITY_SHORT = new Set(['北京', '天津', '上海', '重庆', '香港', '澳门']);

  let nationGeo = null;
  let mapReady = false;
  let mapPromise = null;
  /** adcode → Map(要素名 → [lng, lat]) */
  const provinceCentersCache = new Map();

  function clean(value) {
    return String(value == null ? '' : value).trim();
  }

  /** 图表里用短省名：内蒙古自治区 → 内蒙古，北京市 → 北京 */
  function shortProvince(name) {
    const s = clean(name);
    if (!s || s === '未填写') return s;
    return s
      .replace(/壮族自治区$/, '')
      .replace(/回族自治区$/, '')
      .replace(/维吾尔自治区$/, '')
      .replace(/自治区$/, '')
      .replace(/特别行政区$/, '')
      .replace(/[省市]$/, '');
  }

  /** 全国地图只注册一次；统计页和网点分布页共用 */
  async function ensureChinaMap() {
    if (mapReady) return true;
    if (typeof echarts === 'undefined') return false;
    if (typeof echarts.getMap === 'function' && echarts.getMap(MAP_NAME)) {
      const existing = echarts.getMap(MAP_NAME);
      nationGeo = (existing && existing.geoJson) ? existing.geoJson : existing;
      mapReady = true;
      return true;
    }
    if (!mapPromise) {
      mapPromise = fetch('geo/100000_full.json')
        .then((resp) => {
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          return resp.json();
        })
        .then((geo) => {
          echarts.registerMap(MAP_NAME, geo);
          nationGeo = geo;
          mapReady = true;
          return true;
        })
        .catch((err) => {
          console.warn('[GeoPoints] 全国地图加载失败:', err);
          mapPromise = null;
          return false;
        });
    }
    return mapPromise;
  }

  async function loadProvinceCenters(adcode) {
    const key = String(adcode);
    if (provinceCentersCache.has(key)) return provinceCentersCache.get(key);

    const map = new Map();
    try {
      const resp = await fetch(`geo/${key}_full.json`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const geo = await resp.json();
      (geo.features || []).forEach((feature) => {
        const p = (feature && feature.properties) || {};
        const center = p.center || p.centroid;
        if (p.name && Array.isArray(center) && center.length >= 2) {
          map.set(String(p.name), [Number(center[0]), Number(center[1])]);
        }
      });
    } catch (e) {
      // 单个省加载失败不影响其它省；退回省级中心点
    }
    provinceCentersCache.set(key, map);
    return map;
  }

  function provinceAdcode(name) {
    if (typeof PostmarkData === 'undefined') return null;
    try {
      const prov = typeof PostmarkData.getProvinceByName === 'function'
        ? PostmarkData.getProvinceByName(name)
        : null;
      return prov && prov.adcode ? prov.adcode : null;
    } catch (e) {
      return null;
    }
  }

  function nationProvinceCenter(name) {
    if (!nationGeo) return null;
    const target = shortProvince(name);
    const feature = (nationGeo.features || []).find((f) => {
      const p = (f && f.properties) || {};
      return shortProvince(p.name) === target;
    });
    const p = (feature && feature.properties) || {};
    const center = p.center || p.centroid;
    return Array.isArray(center) && center.length >= 2
      ? [Number(center[0]), Number(center[1])]
      : null;
  }

  /** 记录里可用的真实坐标（11185 网点经纬度）；没有返回 null */
  function recordCoords(r) {
    if (typeof RecordStore !== 'undefined' && typeof RecordStore.getCoords === 'function') {
      return RecordStore.getCoords(r);
    }
    if (!r || r.latitude == null || r.longitude == null) return null;
    const lat = Number(r.latitude);
    const lng = Number(r.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    return { latitude: lat, longitude: lng };
  }

  /** 同一点位上的网点名：一个就用它，多个给「第一个 等 N 个网点」 */
  function pointLabel(records) {
    const names = [];
    (records || []).forEach((r) => {
      const name = clean(r && r.postOffice);
      if (name && !names.includes(name)) names.push(name);
    });
    if (names.length === 0) return '未命名网点';
    return names.length === 1 ? names[0] : `${names[0]} 等 ${names.length} 个网点`;
  }

  /** adcode → 省地图注册 Promise（每个省只注册一次） */
  const provinceMapPromises = new Map();

  /** 省级地图：geo/{adcode}_full.json 注册成 province-<adcode> */
  async function ensureProvinceMap(adcode) {
    const code = String(adcode || '').trim();
    if (!/^\d{6}$/.test(code)) return false;
    if (typeof echarts === 'undefined') return false;

    const name = `province-${code}`;
    if (typeof echarts.getMap === 'function' && echarts.getMap(name)) return true;
    if (provinceMapPromises.has(name)) return provinceMapPromises.get(name);

    const promise = fetch(`geo/${code}_full.json`)
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.json();
      })
      .then((geo) => {
        echarts.registerMap(name, geo);
        return true;
      })
      .catch((err) => {
        console.warn('[GeoPoints] 省地图加载失败:', err);
        provinceMapPromises.delete(name);
        return false;
      });
    provinceMapPromises.set(name, promise);
    return promise;
  }

  /** 按全国地图里的区域名找省 { name, adcode }（点击省份下钻用） */
  function provinceByRegionName(name) {
    if (!nationGeo) return null;
    const target = clean(name);
    if (!target) return null;
    const feature = (nationGeo.features || []).find((f) => {
      const p = (f && f.properties) || {};
      return clean(p.name) === target || shortProvince(p.name) === shortProvince(target);
    });
    const props = (feature && feature.properties) || {};
    if (!props.adcode) return null;
    return { name: String(props.name || target), adcode: String(props.adcode) };
  }

  /** 已注册地图的 GeoJSON（echarts.getMap 在不同版本里可能直接给 geoJson） */
  function mapGeoJson(mapName) {
    if (typeof echarts === 'undefined' || typeof echarts.getMap !== 'function') return null;
    const item = echarts.getMap(String(mapName || ''));
    if (!item) return null;
    return item.geoJson || item;
  }

  /** 地图里的下级区域名：省图给地市、市图给区县 */
  function mapFeatureNames(mapName) {
    const geo = mapGeoJson(mapName);
    return ((geo && geo.features) || [])
      .map((f) => clean(f && f.properties && f.properties.name))
      .filter(Boolean);
  }

  /** 在指定地图里按区域名找下级区域 { name, adcode }（逐级下钻用） */
  function regionByRegionName(mapName, name) {
    const geo = mapGeoJson(mapName);
    const target = clean(name);
    if (!geo || !target) return null;
    const feature = (geo.features || []).find((f) => {
      return clean(f && f.properties && f.properties.name) === target;
    });
    const props = (feature && feature.properties) || {};
    if (!props.adcode) return null;
    return { name: String(props.name || target), adcode: String(props.adcode) };
  }

  /**
   * 记录 → 地图点位。
   * @param {Array<object>} records
   * @returns {Promise<Array<{name:string, province:string, value:number[], records:Array, approx:boolean}>>}
   */
  async function build(records) {
    // 真实点位：按坐标聚合（同一网点的多条记录落在同一点）
    const realGroups = new Map();
    // 没有坐标的记录：按「省 + 市 / 县」聚合到城市中心，作为估算点
    const approxGroups = new Map();

    (records || []).forEach((r) => {
      if (!r || typeof r !== 'object') return;

      const coords = recordCoords(r);
      if (coords) {
        const key = `${coords.latitude.toFixed(4)}|${coords.longitude.toFixed(4)}`;
        let group = realGroups.get(key);
        if (!group) {
          group = { latitude: coords.latitude, longitude: coords.longitude, records: [] };
          realGroups.set(key, group);
        }
        group.records.push(r);
        return;
      }

      const province = clean(r.province);
      if (!province) return;

      const shortP = shortProvince(province);
      const isMunicipality = MUNICIPALITY_SHORT.has(shortP);
      const city = clean(r.city);
      const district = clean(r.district);
      const place = isMunicipality
        ? (district || city || shortP)
        : (city || district || shortP);
      if (!place) return;

      const key = `${province}|${place}`;
      if (!approxGroups.has(key)) approxGroups.set(key, { province, place, records: [] });
      approxGroups.get(key).records.push(r);
    });

    if (realGroups.size === 0 && approxGroups.size === 0) return [];

    const ok = await ensureChinaMap();
    if (!ok) return [];

    const points = [];

    realGroups.forEach((group) => {
      points.push({
        name: pointLabel(group.records),
        province: clean(group.records[0] && group.records[0].province),
        value: [group.longitude, group.latitude, group.records.length],
        records: group.records,
        approx: false,
      });
    });

    if (approxGroups.size > 0) {
      // 先把涉及的省份 GeoJSON 并发取回来（每个省只取一次），再逐点匹配
      const adcodes = Array.from(new Set(
        Array.from(approxGroups.values())
          .map((g) => provinceAdcode(g.province))
          .filter(Boolean)
      ));
      await Promise.all(adcodes.map((adcode) => loadProvinceCenters(adcode)));

      for (const group of approxGroups.values()) {
        let coord = null;
        const adcode = provinceAdcode(group.province);
        if (adcode) {
          const centers = provinceCentersCache.get(String(adcode)) || new Map();
          coord = centers.get(group.place)
            || centers.get(group.place.replace(/[市县区旗]$/, ''))
            || null;
        }
        if (!coord) coord = nationProvinceCenter(group.province);
        if (!coord) continue;

        points.push({
          name: group.place,
          province: group.province,
          value: [coord[0], coord[1], group.records.length],
          records: group.records,
          approx: true,
        });
      }
    }

    return points;
  }

  return {
    build,
    ensureChinaMap,
    ensureProvinceMap,
    provinceByRegionName,
    mapGeoJson,
    mapFeatureNames,
    regionByRegionName,
  };
})();
