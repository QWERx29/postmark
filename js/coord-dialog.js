/**
 * 地图定位维护 — 原始号码 / 经纬度
 * ================================
 * 坐标是内部数据：录入表单不出现坐标字段，记录详情也不显示经纬度，
 * 只有在地图上要「定位」某条记录时才在这里维护。
 *
 * 入口：
 *   - 网点分布页 → 未定位记录 → 点一条
 *   - 记录详情 → 「定位」按钮
 *
 * 两种补法（可以只用其中一种）：
 *   1. 原始号码：机构号被人工校正过、11185 按号查不到时，填 11185 里能查到的
 *      原始号码，按号查一次坐标；
 *   2. 直接填经纬度。
 *
 * 依赖: RecordStore、OrgCode、Dialog（弹窗样式复用 index.html 的 .modal-overlay）
 */

const CoordDialog = (function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  let inited = false;
  let current = null;        // { record, onSaved }
  let prevOverflow = '';
  let lookupFilled = false;  // 坐标是不是「按号查」填进来的

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtTime(value) {
    if (!value) return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function coordsOf(record) {
    if (typeof RecordStore !== 'undefined' && typeof RecordStore.getCoords === 'function') {
      return RecordStore.getCoords(record);
    }
    return null;
  }

  function sourceLabel(record) {
    if (record && record.coordSource === 'manual') return '手填';
    if (record && record.coordSource === 'lookup') return '11185';
    return '';
  }

  function setHint(text) {
    const el = $('coord-hint');
    if (el) el.textContent = text || '';
  }

  /** 当前定位状态（不显示经纬度数字） */
  function statusText(record) {
    const coords = coordsOf(record);
    if (!coords) return '当前未定位：这条记录还不会出现在地图上。';
    const source = sourceLabel(record);
    const at = fmtTime(record.coordCheckedAt);
    const bits = [source, at ? `${at} 核验` : ''].filter(Boolean).join(' · ');
    return bits ? `当前已定位（${bits}）。` : '当前已定位。';
  }

  function fillForm(record) {
    const title = $('coord-title');
    const office = $('coord-office');
    const status = $('coord-status');
    const orig = $('coord-orig-code');
    const lat = $('coord-latitude');
    const lng = $('coord-longitude');

    const loc = [record.province, record.city, record.district].filter(Boolean).join(' / ');
    const code = String(record.institutionCode || '').trim();
    if (title) title.textContent = '地图定位';
    if (office) {
      office.innerHTML = `${esc(loc || '—')} · ${esc(record.postOffice || '(无名称)')}`
        + `<span class="coord-office-code">机构号 ${esc(code || '无')}</span>`;
    }
    if (status) status.textContent = statusText(record);

    if (orig) orig.value = record.origInstCode || '';

    const coords = coordsOf(record);
    if (lat) lat.value = coords ? String(Number(coords.latitude.toFixed(6))) : '';
    if (lng) lng.value = coords ? String(Number(coords.longitude.toFixed(6))) : '';

    lookupFilled = false;
    setHint('坐标只用于地图定位，不在记录里显示。');
  }

  function readCoords() {
    const latText = $('coord-latitude') ? $('coord-latitude').value.trim() : '';
    const lngText = $('coord-longitude') ? $('coord-longitude').value.trim() : '';
    if (!latText && !lngText) return { empty: true };
    if (!latText || !lngText) return { error: '纬度与经度要一起填（或都留空）' };
    const lat = Number(latText);
    const lng = Number(lngText);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { error: '纬度 / 经度必须是数字' };
    if (lat < -90 || lat > 90) return { error: '纬度应在 -90 ~ 90 之间' };
    if (lng < -180 || lng > 180) return { error: '经度应在 -180 ~ 180 之间' };
    return { latitude: lat, longitude: lng };
  }

  async function lookupByCode() {
    const btn = $('coord-lookup');
    if (!btn || !current) return;

    const origInput = $('coord-orig-code');
    const recordCode = String(current.record.institutionCode || '').trim();
    let code = origInput ? origInput.value.trim() : '';
    if (!code && /^\d{8}$/.test(recordCode)) code = recordCode;

    if (!/^\d{8}$/.test(code)) {
      setHint('请先填 8 位原始号码（或确认记录的机构号是 8 位数字）');
      return;
    }

    if (typeof OrgCode === 'undefined') {
      setHint('机构号查询模块未加载，可以直接填经纬度');
      return;
    }

    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '查询中…';
    try {
      const res = await OrgCode.lookupByCode(code);
      const lat = (res && res.latitude != null) ? Number(res.latitude) : NaN;
      const lng = (res && res.longitude != null) ? Number(res.longitude) : NaN;
      const ok = res && res.matched && Number.isFinite(lat) && Number.isFinite(lng)
        && !(lat === 0 && lng === 0);
      if (ok) {
        if ($('coord-latitude')) $('coord-latitude').value = String(Number(lat.toFixed(6)));
        if ($('coord-longitude')) $('coord-longitude').value = String(Number(lng.toFixed(6)));
        lookupFilled = true;
        setHint(`已按 ${code} 查到坐标，保存后生效。`);
      } else if (res && res.ok === false && res.message) {
        setHint(`${res.message}；可以直接填经纬度。`);
      } else {
        setHint(`按 ${code} 没查到坐标，可以直接填经纬度。`);
      }
    } catch (e) {
      setHint('查坐标失败（网络或接口异常），可以直接填经纬度。');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  async function save() {
    if (!current) return;
    const record = current.record;

    const origInput = $('coord-orig-code');
    const origCode = origInput ? origInput.value.trim() : '';
    if (origCode && !/^\d{8}$/.test(origCode)) {
      await Dialog.alert('原始号码应为 8 位数字（不需要就留空）');
      return;
    }

    const coordsInput = readCoords();
    if (coordsInput.error) { await Dialog.alert(coordsInput.error); return; }

    const patch = { origInstCode: origCode };

    if (coordsInput.empty) {
      patch.latitude = undefined;
      patch.longitude = undefined;
      patch.coordCheckedAt = undefined;
      patch.coordSource = undefined;
    } else {
      const old = coordsOf(record);
      const unchanged = old
        && Math.abs(old.latitude - coordsInput.latitude) < 1e-9
        && Math.abs(old.longitude - coordsInput.longitude) < 1e-9;
      patch.latitude = coordsInput.latitude;
      patch.longitude = coordsInput.longitude;
      patch.coordCheckedAt = unchanged && record.coordCheckedAt
        ? record.coordCheckedAt
        : new Date().toISOString();
      patch.coordSource = unchanged && record.coordSource
        ? record.coordSource
        : (lookupFilled ? 'lookup' : 'manual');
    }

    const updated = RecordStore.update(record.id, patch);
    if (!updated) {
      await Dialog.alert('记录已不存在，可能已被删除。');
      close();
      return;
    }

    const cb = current.onSaved;
    close();
    if (typeof cb === 'function') cb(updated);
  }

  function clearFields() {
    if ($('coord-latitude')) $('coord-latitude').value = '';
    if ($('coord-longitude')) $('coord-longitude').value = '';
    lookupFilled = false;
    setHint('保存后将清除这条记录的坐标。');
  }

  function init() {
    if (inited) return;
    inited = true;

    const overlay = $('coord-overlay');
    if (!overlay) return;

    $('coord-close').addEventListener('click', close);
    $('coord-cancel').addEventListener('click', close);
    $('coord-save').addEventListener('click', save);
    $('coord-clear').addEventListener('click', clearFields);
    $('coord-lookup').addEventListener('click', lookupByCode);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    // 手改坐标后不再算「按号查到的」
    [$('coord-latitude'), $('coord-longitude')].forEach((el) => {
      if (!el) return;
      el.addEventListener('input', () => {
        lookupFilled = false;
        setHint('坐标只用于地图定位，不在记录里显示。');
      });
    });

    const origInput = $('coord-orig-code');
    if (origInput) {
      origInput.addEventListener('input', () => {
        origInput.value = origInput.value.replace(/\D/g, '').slice(0, 8);
      });
    }
  }

  /**
   * 打开定位维护。
   * @param {object|string} idOrRecord 记录或记录 id
   * @param {{onSaved?:function}} [opts]
   * @returns {boolean} 是否打开成功
   */
  function open(idOrRecord, opts) {
    init();
    const overlay = $('coord-overlay');
    if (!overlay) return false;

    const record = typeof idOrRecord === 'object' && idOrRecord
      ? idOrRecord
      : (typeof RecordStore !== 'undefined' ? RecordStore.getById(idOrRecord) : null);
    if (!record || !record.id) return false;

    current = { record, onSaved: opts && opts.onSaved };
    fillForm(record);

    // 已经开着（例如连着点两条未定位记录）：只换内容，不重复记 overflow
    if (overlay.classList.contains('active')) return true;

    prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    overlay.classList.add('active');
    const first = $('coord-orig-code');
    if (first) setTimeout(() => first.focus(), 30);
    return true;
  }

  /** 关闭；返回是否真的关了一个（Esc 处理用） */
  function close() {
    const overlay = $('coord-overlay');
    if (!overlay || !overlay.classList.contains('active')) return false;
    overlay.classList.remove('active');
    document.body.style.overflow = prevOverflow || '';
    current = null;
    return true;
  }

  const api = { open, close };
  window.CoordDialog = api;
  return api;
})();
