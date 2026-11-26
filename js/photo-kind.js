/**
 * 戳种类定义 — 渲染层共用
 * ========================
 * 日戳图片可以标记成六类戳：收寄、电脑、投递、风景、文化、临时。
 * 颜色只在这里定义一次，表单缩略图、记录详情、图片画廊都从这里取，
 * 避免三个界面各写一套色值后慢慢漂移。
 *
 * 浏览器：<script src="js/photo-kind.js"> → window.PhotoKind
 * Node  ：require('./js/photo-kind.js') → module.exports
 *
 * 对外接口
 * --------
 *   KINDS                  种类定义数组
 *   get(id)                按 id 取定义，未知 id 返回 null
 *   idOf(photoKinds, path) 从记录里的 photoKinds 映射取有效 id
 *   of(photoKinds, path)   同上，返回定义对象
 *   labelOf(photoKinds, path)
 *   styleVars(kindOrId)    生成 CSS 变量串（--pk-color / --pk-soft）
 */

'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PhotoKind = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {

  /**
   * 六类戳。color 用于边框、标签、圆点；soft 是同色低透明度，
   * 用于背景光、悬停阴影和选中态，保证颜色有层次又不刺眼。
   * ink 是标签文字色，默认白色；浅橙等亮底上改用深色，避免小字看不清。
   */
  const KINDS = [
    { id: 'receipt',   label: '收寄日戳', short: '收寄', color: '#047857', soft: 'rgba(4, 120, 87, .20)' },
    { id: 'computer',  label: '电脑日戳', short: '电脑', color: '#1D4ED8', soft: 'rgba(29, 78, 216, .20)' },
    { id: 'delivery',  label: '投递日戳', short: '投递', color: '#DC2626', soft: 'rgba(220, 38, 38, .20)' },
    { id: 'scenic',    label: '风景日戳', short: '风景', color: '#6D28D9', soft: 'rgba(109, 40, 217, .20)' },
    { id: 'culture',   label: '文化日戳', short: '文化', color: '#EA580C', soft: 'rgba(234, 88, 12, .22)', ink: '#3B1A00' },
    { id: 'temporary', label: '临时日戳', short: '临时', color: '#334155', soft: 'rgba(51, 65, 85, .22)' },
  ];

  const BY_ID = {};
  KINDS.forEach((kind) => { BY_ID[kind.id] = kind; });

  /** 按 id 取种类定义 */
  function get(id) {
    const key = String(id == null ? '' : id).trim();
    return key ? (BY_ID[key] || null) : null;
  }

  /** 从记录的 photoKinds（相对路径 → 种类 id）里取有效 id */
  function idOf(photoKinds, relPath) {
    if (!photoKinds || typeof photoKinds !== 'object' || Array.isArray(photoKinds)) return '';
    const key = String(relPath == null ? '' : relPath);
    if (!key) return '';
    const raw = Object.prototype.hasOwnProperty.call(photoKinds, key) ? photoKinds[key] : '';
    return get(raw) ? String(raw) : '';
  }

  /** 从记录的 photoKinds 里取种类定义 */
  function of(photoKinds, relPath) {
    return get(idOf(photoKinds, relPath));
  }

  /** 种类显示名；没有标记时返回空串 */
  function labelOf(photoKinds, relPath) {
    const kind = of(photoKinds, relPath);
    return kind ? kind.label : '';
  }

  /** 生成元素上的 CSS 变量，颜色样式统一走 CSS */
  function styleVars(kindOrId) {
    const kind = typeof kindOrId === 'object' && kindOrId
      ? (get(kindOrId.id) ? kindOrId : null)
      : get(kindOrId);
    if (!kind) return '';
    return `--pk-color:${kind.color};--pk-soft:${kind.soft};--pk-ink:${kind.ink || '#FFFFFF'};`;
  }

  return {
    KINDS,
    get,
    idOf,
    of,
    labelOf,
    styleVars,
  };
});
