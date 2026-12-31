/**
 * 坐标基准换算（GCJ-02 ↔ WGS84）
 * ================================
 * 本应用里的坐标有两个来源：
 *   - 11185 网点接口返回的经纬度：GCJ-02（国测局坐标），与 geo/ 下的
 *     DataV 行政区 GeoJSON 同一基准；
 *   - OpenStreetMap 瓦片：WGS84（GPS 坐标）。
 *
 * 国内两者相差约 400~600 米（东北方向），直接把 GCJ-02 点位叠到 OSM 上
 * 会明显偏移。所以 OSM 底图开启时，点位要先用 gcj02ToWgs84() 换算；
 * 内置地图（GCJ-02）保持原样。
 *
 * 算法为公开的 GCJ-02 偏移公式；反算用迭代逼近（5 次，误差 < 1e-7°）。
 * 境外坐标不做换算。
 */

const CoordDatum = (function () {
  'use strict';

  const PI = Math.PI;
  const A = 6378245.0;
  const EE = 0.00669342162296594323;

  /** 粗略判断是否在国内（不含港澳台以外的境外区域） */
  function outOfChina(lng, lat) {
    return !(lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55);
  }

  function transformLat(x, y) {
    let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(y * PI) + 40.0 * Math.sin(y / 3.0 * PI)) * 2.0 / 3.0;
    ret += (160.0 * Math.sin(y / 12.0 * PI) + 320 * Math.sin(y * PI / 30.0)) * 2.0 / 3.0;
    return ret;
  }

  function transformLng(x, y) {
    let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(x * PI) + 40.0 * Math.sin(x / 3.0 * PI)) * 2.0 / 3.0;
    ret += (150.0 * Math.sin(x / 12.0 * PI) + 300.0 * Math.sin(x / 30.0 * PI)) * 2.0 / 3.0;
    return ret;
  }

  /**
   * WGS84 → GCJ-02。
   * @returns {[number, number]} [lng, lat]
   */
  function wgs84ToGcj02(lng, lat) {
    if (outOfChina(lng, lat)) return [lng, lat];

    let dLat = transformLat(lng - 105.0, lat - 35.0);
    let dLng = transformLng(lng - 105.0, lat - 35.0);
    const radLat = lat / 180.0 * PI;
    let magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
    dLng = (dLng * 180.0) / (A / sqrtMagic * Math.cos(radLat) * PI);
    return [lng + dLng, lat + dLat];
  }

  /**
   * GCJ-02 → WGS84（迭代反算）。
   * @returns {[number, number]} [lng, lat]
   */
  function gcj02ToWgs84(lng, lat) {
    if (outOfChina(lng, lat)) return [lng, lat];

    let wgsLng = lng;
    let wgsLat = lat;
    for (let i = 0; i < 5; i++) {
      const [gcjLng, gcjLat] = wgs84ToGcj02(wgsLng, wgsLat);
      wgsLng += lng - gcjLng;
      wgsLat += lat - gcjLat;
    }
    return [wgsLng, wgsLat];
  }

  return { gcj02ToWgs84, wgs84ToGcj02, outOfChina };
})();
