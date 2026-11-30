/**
 * OpenStreetMap 底图图层
 * ======================
 * 在 ECharts 的 geo 画布下面铺一层 OSM 瓦片，作为「网点分布」页的可选底图。
 *
 * 为什么自己铺瓦片而不是引入地图库：
 *   - 项目不新增依赖，点位 / 下钻 / 点击都仍然由 ECharts geo 负责；
 *   - 这层只做「背景」，不参与交互（pointer-events: none）。
 *
 * 关键点：ECharts 的 geo 用的是经纬度线性投影，OSM 瓦片是 Web Mercator。
 * 所以每张瓦片不按整幅缩放，而是用 chart.convertToPixel 把瓦片的西 / 东 /
 * 南 / 北四条边分别换算成像素，单独摆放：经度方向两者都是线性的，完全对齐；
 * 纬度方向按瓦片上下边分别定位，瓦片内部残余的 Mercator 畸变在单张瓦片内
 * 可以忽略。这样点位与 OSM 地物能对得上。
 *
 * 依赖: echarts 实例（由调用方传入）、本地服务端 /api/osm/*（见 server.js 的瓦片代理）
 */

const OsmLayer = (function () {
  'use strict';

  // 走本地服务端代取（见 server.js 的 serveOsmTile）：
  // 页面设了 no-referrer，直接向 OSM 取会被 403；服务端还能带上合规的 User-Agent。
  const TILE_URL = '/api/osm/{z}/{x}/{y}.png';
  const TILE_SIZE = 256;
  const MIN_ZOOM = 2;
  /** OSM 标准瓦片最高 19 级；放得太深会模糊，这里按 19 封顶 */
  const MAX_ZOOM = 19;
  /** 一次最多铺多少张瓦片，防止极端视野下节点爆炸 */
  const MAX_TILES = 120;

  function lonToTileX(lon, z) {
    return (lon + 180) / 360 * Math.pow(2, z);
  }

  function latToTileY(lat, z) {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const rad = clamped * Math.PI / 180;
    return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * Math.pow(2, z);
  }

  function tileXToLon(x, z) {
    return x / Math.pow(2, z) * 360 - 180;
  }

  function tileYToLat(y, z) {
    const n = Math.PI - 2 * Math.PI * y / Math.pow(2, z);
    return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }

  /**
   * 给一个 ECharts 实例挂一层瓦片。
   * @returns {{setEnabled:function, update:function, destroy:function, isEnabled:function}|null}
   */
  function attach(chart) {
    if (!chart || typeof chart.getDom !== 'function') return null;
    const dom = chart.getDom();
    if (!dom) return null;

    let layer = dom.querySelector('.osm-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'osm-layer';
      dom.insertBefore(layer, dom.firstChild);
    }

    /** key(z/x/y) → img */
    const tiles = new Map();
    let enabled = false;
    let destroyed = false;
    let raf = 0;

    function clearTiles() {
      tiles.forEach((img) => img.remove());
      tiles.clear();
    }

    function schedule() {
      if (!enabled || destroyed || raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        update();
      });
    }

    const onResize = () => schedule();

    function toPixel(lng, lat) {
      try {
        const p = chart.convertToPixel({ geoIndex: 0 }, [lng, lat]);
        if (!Array.isArray(p)) return null;
        const x = Number(p[0]);
        const y = Number(p[1]);
        return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
      } catch (e) {
        return null;
      }
    }

    /** 当前视图覆盖的经纬度范围（由 geo 的四个角反算） */
    function viewBounds() {
      const w = chart.getWidth();
      const h = chart.getHeight();
      if (!w || !h) return null;
      try {
        const tl = chart.convertFromPixel({ geoIndex: 0 }, [0, 0]);
        const br = chart.convertFromPixel({ geoIndex: 0 }, [w, h]);
        if (!tl || !br) return null;
        const west = Number(tl[0]);
        const north = Number(tl[1]);
        const east = Number(br[0]);
        const south = Number(br[1]);
        if (![west, north, east, south].every(Number.isFinite)) return null;
        return {
          w,
          h,
          west: Math.min(west, east),
          east: Math.max(west, east),
          north: Math.max(north, south),
          south: Math.min(north, south),
        };
      } catch (e) {
        return null;
      }
    }

    function tileRange(bounds, z) {
      const scale = Math.pow(2, z);
      const x0 = Math.max(0, Math.floor(lonToTileX(bounds.west, z)) - 1);
      const x1 = Math.min(scale - 1, Math.floor(lonToTileX(bounds.east, z)) + 1);
      const y0 = Math.max(0, Math.floor(latToTileY(bounds.north, z)) - 1);
      const y1 = Math.min(scale - 1, Math.floor(latToTileY(bounds.south, z)) + 1);
      return { x0, x1, y0, y1, count: Math.max(0, (x1 - x0 + 1) * (y1 - y0 + 1)) };
    }

    function update() {
      if (!enabled || destroyed) return;

      const bounds = viewBounds();
      if (!bounds) { clearTiles(); return; }

      const lngSpan = Math.max(1e-6, bounds.east - bounds.west);
      const pxPerDeg = bounds.w / lngSpan;
      // 多取一级瓦片：更清晰，单张瓦片内的 Mercator 畸变也更小
      let z = Math.round(Math.log2(pxPerDeg * 360 / TILE_SIZE)) + 1;
      z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));

      let range = tileRange(bounds, z);
      // 瓦片太多就降一级
      while (range.count > MAX_TILES && z > MIN_ZOOM) {
        z -= 1;
        range = tileRange(bounds, z);
      }

      const needed = new Set();
      let placed = 0;

      for (let ty = range.y0; ty <= range.y1 && placed < MAX_TILES; ty++) {
        for (let tx = range.x0; tx <= range.x1 && placed < MAX_TILES; tx++) {
          const west = tileXToLon(tx, z);
          const east = tileXToLon(tx + 1, z);
          const north = tileYToLat(ty, z);
          const south = tileYToLat(ty + 1, z);

          const pNW = toPixel(west, north);
          const pNE = toPixel(east, north);
          const pSW = toPixel(west, south);
          if (!pNW || !pNE || !pSW) continue;

          const left = pNW[0];
          const top = pNW[1];
          const width = pNE[0] - left;
          const height = pSW[1] - top;
          if (!(width > 0) || !(height > 0)) continue;

          const key = `${z}/${tx}/${ty}`;
          needed.add(key);
          placed++;

          let img = tiles.get(key);
          if (!img) {
            img = document.createElement('img');
            img.className = 'osm-tile';
            img.alt = '';
            img.draggable = false;
            img.decoding = 'async';
            img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
            img.src = TILE_URL.replace('{z}', z).replace('{x}', tx).replace('{y}', ty);
            layer.appendChild(img);
            tiles.set(key, img);
          }
          img.style.left = `${left}px`;
          img.style.top = `${top}px`;
          img.style.width = `${width + 0.5}px`;
          img.style.height = `${height + 0.5}px`;
        }
      }

      tiles.forEach((img, key) => {
        if (!needed.has(key)) {
          img.remove();
          tiles.delete(key);
        }
      });
    }

    function setEnabled(on) {
      enabled = Boolean(on);
      layer.style.display = enabled ? 'block' : 'none';
      if (enabled) schedule();
      else clearTiles();
    }

    function destroy() {
      destroyed = true;
      enabled = false;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      clearTiles();
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', onResize);
      }
      if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
    }

    chart.on('georoam', schedule);
    chart.on('finished', schedule);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', onResize);
    }

    return {
      setEnabled,
      update: schedule,
      destroy,
      isEnabled: () => enabled,
    };
  }

  return { attach };
})();
