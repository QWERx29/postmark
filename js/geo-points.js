/**
 * 网点点位 — 记录 → 地图散点
 * ============================
 * 「网点分布」页的点位口径：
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
 * 另外提供 ensureRegionMap()：按「省 / 市 + 名称」找某个市或区县的边界，
 * 把所属地图注册好并给出聚焦范围，供网点分布页「只看这个区县」用。
 *
 * 另外，OSM 瓦片底图用 WGS84，提供 wgs-* 的 WGS84 版地图（边界逐顶点换算）。
 *
 * 依赖: RecordStore.getCoords（可选）、PostmarkData、CoordDatum（WGS84 地图用）、
 *       echarts、geo/*.json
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
  /** adcode → 整份 GeoJSON（省级 / 市级文件各一份；失败也缓存，避免反复请求） */
  const geoJsonCache = new Map();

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

  /**
   * 全国地图只注册一次；统计页和网点分布页共用。
   * @param {string} [datum] 传 'wgs84' 时额外注册 WGS84 版（OSM 瓦片底图用）
   */
  async function ensureChinaMap(datum) {
    if (typeof echarts === 'undefined') return false;
    const ok = await ensureChinaBase();
    if (!ok) return false;
    if (datum !== 'wgs84') return true;
    return ensureWgsMap(MAP_NAME);
  }

  /** 全国地图（GCJ-02 原图，内置地图 / 高德 / 统计页共用） */
  async function ensureChinaBase() {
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

  /** 读取并缓存某个 adcode 的 GeoJSON（省级 / 市级文件同名规则）；失败返回 null */
  async function loadGeoJson(adcode) {
    const key = String(adcode == null ? '' : adcode).trim();
    if (!/^\d{6}$/.test(key)) return null;
    if (geoJsonCache.has(key)) return geoJsonCache.get(key);

    try {
      const resp = await fetch(`geo/${key}_full.json`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const geo = await resp.json();
      geoJsonCache.set(key, geo);
      return geo;
    } catch (e) {
      // 没有下级边界的市（东莞、中山等）本来就没有市级文件，不算异常
      geoJsonCache.set(key, null);
      return null;
    }
  }

  // ============================================================
  // WGS84 版地图（OSM 瓦片底图用）
  // ============================================================
  // DataV 的 GeoJSON 是 GCJ-02，OSM 瓦片是 WGS84：除了点位，行政区边界
  // 也必须逐顶点换算，否则高亮轮廓会和瓦片上的边界错开约 400~600 米。
  // 原地图（china / province-* / city-*）保持 GCJ-02 不动，供内置地图、
  // 统计页等继续使用；这里另外注册一份带 wgs- 前缀的 WGS84 版。

  /** WGS84 版地图名：china → wgs-china */
  function wgsMapName(name) {
    return `wgs-${clean(name)}`;
  }

  /** 按坐标基准取地图名（datum: 'wgs84' | 'gcj02'） */
  function mapNameForDatum(name, datum) {
    return datum === 'wgs84' ? wgsMapName(name) : String(name || '');
  }

  /** 单个 [lng, lat, ...] → WGS84（境外 / 非法值原样返回） */
  function wgsPair(coord) {
    const lng = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return coord.slice();
    const pair = CoordDatum.gcj02ToWgs84(lng, lat);
    return coord.length > 2 ? pair.concat(coord.slice(2)) : pair;
  }

  function wgsCoordinates(coords) {
    if (!Array.isArray(coords) || coords.length === 0) return coords;
    if (typeof coords[0] === 'number') return wgsPair(coords);
    return coords.map(wgsCoordinates);
  }

  /** 整份 GeoJSON 的 WGS84 副本（不改原对象） */
  function toWgs84Geo(geo) {
    if (!geo || !Array.isArray(geo.features)) return geo;
    return {
      ...geo,
      features: geo.features.map((feature) => {
        if (!feature || !feature.geometry) return feature;
        const props = feature.properties ? { ...feature.properties } : feature.properties;
        if (props) {
          ['center', 'centroid'].forEach((key) => {
            if (Array.isArray(props[key]) && props[key].length >= 2) {
              props[key] = wgsPair(props[key]);
            }
          });
        }
        const geometry = feature.geometry;
        const converted = Array.isArray(geometry.coordinates)
          ? { ...geometry, coordinates: wgsCoordinates(geometry.coordinates) }
          : geometry;
        return { ...feature, properties: props, geometry: converted };
      }),
    };
  }

  /** 原地图名 → WGS84 版 GeoJSON（按原地图名缓存） */
  const wgsGeoCache = new Map();
  const wgsMapPromises = new Map();

  /** 把已注册的原地图换算成 WGS84 并注册为 wgs-<原名> */
  async function ensureWgsMap(baseName) {
    if (typeof echarts === 'undefined' || typeof CoordDatum === 'undefined') return false;
    const name = wgsMapName(baseName);
    if (typeof echarts.getMap === 'function' && echarts.getMap(name)) {
      // 已注册（比如页面刷新前就注册过）：把 GeoJSON 补进缓存，聚焦时算范围要用
      if (!wgsGeoCache.has(baseName)) {
        const existing = mapGeoJson(name);
        if (existing) wgsGeoCache.set(baseName, existing);
      }
      return true;
    }
    if (wgsMapPromises.has(name)) return wgsMapPromises.get(name);

    const promise = Promise.resolve().then(() => {
      let geo = wgsGeoCache.get(baseName);
      if (!geo) {
        const source = mapGeoJson(baseName);
        if (!source) {
          wgsMapPromises.delete(name);
          return false;
        }
        geo = toWgs84Geo(source);
        wgsGeoCache.set(baseName, geo);
      }
      if (typeof echarts.getMap !== 'function' || !echarts.getMap(name)) {
        echarts.registerMap(name, geo);
      }
      return true;
    }).catch((err) => {
      console.warn(`[GeoPoints] WGS84 地图注册失败: ${baseName}`, err);
      wgsMapPromises.delete(name);
      return false;
    });
    wgsMapPromises.set(name, promise);
    return promise;
  }

  async function loadProvinceCenters(adcode) {
    const key = String(adcode);
    if (provinceCentersCache.has(key)) return provinceCentersCache.get(key);

    const map = new Map();
    const geo = await loadGeoJson(key);
    if (geo) {
      (geo.features || []).forEach((feature) => {
        const p = (feature && feature.properties) || {};
        const center = p.center || p.centroid;
        if (p.name && Array.isArray(center) && center.length >= 2) {
          map.set(String(p.name), [Number(center[0]), Number(center[1])]);
        }
      });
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

  /**
   * 省级地图：geo/{adcode}_full.json 注册成 province-<adcode>
   * @param {string|number} adcode
   * @param {string} [datum] 传 'wgs84' 时额外注册 WGS84 版
   */
  async function ensureProvinceMap(adcode, datum) {
    const code = String(adcode || '').trim();
    if (!/^\d{6}$/.test(code)) return false;
    if (typeof echarts === 'undefined') return false;

    const name = `province-${code}`;
    let ready = Boolean(typeof echarts.getMap === 'function' && echarts.getMap(name));
    if (!ready) {
      let promise = provinceMapPromises.get(name);
      if (!promise) {
        promise = loadGeoJson(code).then((geo) => {
          if (!geo) {
            console.warn(`[GeoPoints] 省地图加载失败: ${code}`);
            // 失败不留缓存，下次进入 / 重试时还能再取一次
            geoJsonCache.delete(code);
            provinceMapPromises.delete(name);
            return false;
          }
          if (typeof echarts.getMap !== 'function' || !echarts.getMap(name)) {
            echarts.registerMap(name, geo);
          }
          return true;
        });
        provinceMapPromises.set(name, promise);
      }
      ready = await promise;
    }
    if (!ready) return false;
    if (datum !== 'wgs84') return true;
    return ensureWgsMap(name);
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

  // ============================================================
  // 行政区焦点（网点分布页：只看某个市 / 区县）
  // ============================================================

  /** 去掉区县名末尾的行政级别后缀，用于「米林市 / 米林县」这类唯一匹配 */
  function regionStem(name) {
    return clean(name).replace(/(自治县|自治旗|林区|特区|新区|矿区|区|县|市|旗)$/, '');
  }

  /**
   * 在 GeoJSON 里按名称找要素。
   * 先精确匹配，再按去掉后缀后的唯一名称兜底；不唯一时宁可不匹配。
   * @param {object} geo
   * @param {string} name
   * @returns {object|null}
   */
  function findFeatureByName(geo, name) {
    const target = clean(name);
    if (!geo || !target) return null;
    const features = (geo.features || []).filter(
      (f) => f && f.properties && clean(f.properties.name)
    );

    const exact = features.find((f) => clean(f.properties.name) === target);
    if (exact) return exact;

    const stem = regionStem(target);
    if (!stem) return null;
    let hit = null;
    for (const feature of features) {
      if (regionStem(feature.properties.name) !== stem) continue;
      if (hit) return null; // 不唯一
      hit = feature;
    }
    return hit;
  }

  /**
   * 要素的经纬度范围 [[西, 南], [东, 北]]。
   * @param {object} feature
   * @returns {number[][]|null}
   */
  function featureBounds(feature) {
    const geometry = feature && feature.geometry;
    if (!geometry) return null;

    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    const walk = (coords) => {
      if (!Array.isArray(coords)) return;
      if (typeof coords[0] === 'number') {
        const lng = Number(coords[0]);
        const lat = Number(coords[1]);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
        if (lng < west) west = lng;
        if (lng > east) east = lng;
        if (lat < south) south = lat;
        if (lat > north) north = lat;
        return;
      }
      coords.forEach(walk);
    };
    walk(geometry.coordinates);

    if (![west, south, east, north].every(Number.isFinite)) return null;
    if (east <= west || north <= south) return null;
    return [[west, south], [east, north]];
  }

  /**
   * 找某个市 / 区县（或省级焦点下的省自身）的边界，并把所属地图注册好。
   * 查找顺序：省级焦点直接在全国图；区县焦点 市级文件（区县边界）→ 省级文件；
   * 市级焦点直接走省级文件——市级文件里只有区县要素，拿市名进去找会被词干
   * 兜底错配到同名词干的下辖区县（乌鲁木齐市 → 乌鲁木齐县这类）。
   *
   * @param {{provinceAdcode:string|number, cityAdcode?:string|number, name:string, provinceLevel?:boolean, level?:string}} target
   * @param {string} [datum] 传 'wgs84' 时返回 WGS84 版地图名与范围（OSM 底图用）
   * @returns {Promise<{mapName:string, featureName:string, adcode:string,
   *   bounds:number[][]|null}|null>}
   */
  async function ensureRegionMap(target, datum) {
    if (typeof echarts === 'undefined') return null;

    const provinceAdcode = String((target && target.provinceAdcode) || '').trim();
    const cityAdcode = String((target && target.cityAdcode) || '').trim();
    const name = clean(target && target.name);
    if (!name) return null;
    const level = clean(target && target.level);

    const candidates = [];
    // 省级焦点（只选了省）：在全国图里找省自身的要素，拿到省界闭合边界（featureName）
    // 与真实范围（高德版靠 bounds 缩放；OSM / 内置版靠 regions 画闭合边界）
    if (target && target.provinceLevel) {
      candidates.push({ adcode: '100000', mapName: MAP_NAME });
    }
    // 区县焦点：普通省份的区县边界在市级文件里，直辖市 / 港澳的区县直接在省级文件里。
    // 市级焦点必须跳过市级文件：全国有 24 个地级市与其下辖区县同名词干
    // （乌鲁木齐市↔乌鲁木齐县、长沙市↔长沙县、克拉玛依市↔克拉玛依区等），
    // 市名在市级文件里精确匹配不到，词干兜底会把这些区县错认成市本身；
    // 市自身的边界在省级文件里，跳过市级文件即不会错配
    if (/^\d{6}$/.test(cityAdcode) && cityAdcode !== provinceAdcode && level !== 'city') {
      candidates.push({ adcode: cityAdcode, mapName: `city-${cityAdcode}` });
    }
    if (/^\d{6}$/.test(provinceAdcode)) {
      candidates.push({ adcode: provinceAdcode, mapName: `province-${provinceAdcode}` });
    }

    for (const candidate of candidates) {
      const geo = await loadGeoJson(candidate.adcode);
      const feature = findFeatureByName(geo, name);
      if (!feature) continue;

      const registered = typeof echarts.getMap === 'function' && echarts.getMap(candidate.mapName);
      if (!registered) echarts.registerMap(candidate.mapName, geo);

      let mapName = candidate.mapName;
      let focusFeature = feature;
      if (datum === 'wgs84') {
        const ok = await ensureWgsMap(candidate.mapName);
        if (ok) {
          mapName = wgsMapName(candidate.mapName);
          const wgsGeo = wgsGeoCache.get(candidate.mapName) || mapGeoJson(mapName);
          focusFeature = findFeatureByName(wgsGeo, name) || feature;
        }
      }

      const props = feature.properties || {};
      return {
        mapName,
        featureName: clean(props.name),
        adcode: props.adcode == null ? '' : String(props.adcode),
        bounds: featureBounds(focusFeature),
      };
    }
    return null;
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
    ensureRegionMap,
    wgsMapName,
    mapNameForDatum,
  };
})();
