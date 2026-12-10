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
 * 三种补法（可以只用其中一种）：
 *   1. 原始号码：机构号被人工校正过、11185 按号查不到时，填 11185 里能查到的
 *      原始号码，按号查一次坐标；
 *   2. 直接填经纬度；
 *   3. 高德查找：用记录的省 / 市 / 区县 + 搜索词在高德地图里找候选 POI
 *      （或退到地理编码），点一条候选填入经纬度。搜索词默认是网点名称；
 *      假邮局默认加「中国邮政储蓄银行」，用户也可以改成地址或其它名称。
 *      高德只给候选，保存前请核对；写入时 coordSource 记为 'amap'。
 *
 * 依赖: RecordStore、OrgCode、AmapMap（可选）、Dialog（弹窗样式复用 index.html 的 .modal-overlay）
 */

const CoordDialog = (function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  let inited = false;
  let current = null;        // { record, onSaved }
  let prevOverflow = '';
  let lookupFilled = false;  // 坐标是不是「按号查」填进来的
  let amapFilled = false;    // 坐标是不是「高德候选」填进来的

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
    if (record && record.coordSource === 'amap') return '高德匹配';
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
    const amapKeyword = $('coord-amap-keyword');
    const amapHint = $('coord-amap-hint');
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

    // 高德搜索词：普通网点默认用名称；假邮局默认加「中国邮政储蓄银行」，
    // 用户也可以直接改成地址或别的地标再查。
    if (amapKeyword) {
      amapKeyword.value = (typeof AmapMap !== 'undefined' && typeof AmapMap.suggestKeyword === 'function')
        ? AmapMap.suggestKeyword(record)
        : String(record.postOffice || '');
    }
    if (amapHint) {
      amapHint.textContent = record.status === 'fake'
        ? '假邮局默认用「中国邮政储蓄银行 + 网点名」，也可以直接输入地址或其他名称。'
        : '留空则用网点名称；也可以直接输入地址或地标。';
    }

    const coords = coordsOf(record);
    if (lat) lat.value = coords ? String(Number(coords.latitude.toFixed(6))) : '';
    if (lng) lng.value = coords ? String(Number(coords.longitude.toFixed(6))) : '';

    lookupFilled = false;
    amapFilled = false;
    renderAmapResults([]);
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
        amapFilled = false;
        renderAmapResults([]);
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

  function distanceText(meters) {
    const m = Number(meters);
    if (!Number.isFinite(m) || m <= 0) return '';
    return m >= 1000 ? `约 ${(m / 1000).toFixed(1)} 公里` : `约 ${Math.round(m)} 米`;
  }

  /** 渲染高德候选列表；用 DOM 拼节点，不把高德返回的文字直接塞 innerHTML */
  function renderAmapResults(candidates) {
    const box = $('coord-amap-results');
    if (!box) return;

    box.innerHTML = '';
    const list = Array.isArray(candidates) ? candidates : [];
    if (list.length === 0) {
      box.hidden = true;
      return;
    }

    list.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'omap-item';

      const name = document.createElement('span');
      name.className = 'omap-item-name';
      name.textContent = item.name || '未命名候选';

      const meta = document.createElement('span');
      meta.className = 'omap-item-meta';
      const sourceText = item.source === 'geocode'
        ? '地址定位（近似）'
        : (item.kind === 'bank' ? '高德 POI · 储蓄银行' : '高德 POI');
      meta.textContent = [
        item.address || '',
        distanceText(item.distance),
        sourceText,
      ].filter(Boolean).join(' · ');

      btn.appendChild(name);
      btn.appendChild(meta);
      btn.addEventListener('click', () => applyAmapCandidate(item));
      box.appendChild(btn);
    });

    box.hidden = false;
  }

  function applyAmapCandidate(candidate) {
    if (!candidate) return;
    const lat = Number(candidate.lat);
    const lng = Number(candidate.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    if ($('coord-latitude')) $('coord-latitude').value = String(Number(lat.toFixed(6)));
    if ($('coord-longitude')) $('coord-longitude').value = String(Number(lng.toFixed(6)));
    lookupFilled = false;
    amapFilled = true;
    setHint(`已填入高德候选「${candidate.name}」，请核对后保存。`);
  }

  async function amapLookup() {
    if (!current) return;
    if (typeof AmapMap === 'undefined' || typeof AmapMap.searchPostOffice !== 'function') {
      setHint('高德模块未加载，可以直接填经纬度。');
      return;
    }

    const btn = $('coord-amap');
    const label = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '查询中…';
    }
    const keywordInput = $('coord-amap-keyword');
    const keyword = keywordInput ? keywordInput.value.trim() : '';
    setHint(keyword ? `正在用「${keyword}」查高德…` : '正在用网点名称查高德…');
    renderAmapResults([]);

    try {
      const res = await AmapMap.searchPostOffice(current.record, { keyword });
      if (!res || !res.ok) {
        setHint((res && res.message) || '高德查询失败，可以直接填经纬度。');
        return;
      }
      renderAmapResults(res.candidates || []);
      if (res.candidates && res.candidates.length) {
        setHint('点一条高德候选填入经纬度，核对后保存。');
      } else {
        setHint(res.message || '高德没有找到匹配的网点，可以直接填经纬度。');
      }
    } catch (e) {
      setHint('高德查询失败（网络或接口异常），可以直接填经纬度。');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = label;
      }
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
        : (lookupFilled ? 'lookup' : (amapFilled ? 'amap' : 'manual'));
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
    amapFilled = false;
    renderAmapResults([]);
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
    const amapBtn = $('coord-amap');
    if (amapBtn) amapBtn.addEventListener('click', amapLookup);
    const amapKeyword = $('coord-amap-keyword');
    if (amapKeyword) {
      amapKeyword.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        amapLookup();
      });
      // 改了搜索词，上一次的候选就不再对应当前条件，先清掉
      amapKeyword.addEventListener('input', () => renderAmapResults([]));
    }
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    // 手改坐标后不再算「按号查到」或「高德候选」
    [$('coord-latitude'), $('coord-longitude')].forEach((el) => {
      if (!el) return;
      el.addEventListener('input', () => {
        lookupFilled = false;
        amapFilled = false;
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
