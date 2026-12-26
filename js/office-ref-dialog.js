/**
 * 未收集网点坐标匹配弹窗
 * ========================
 * 「网点分布」页打开「含未收集网点」后，参考库里该区县的网点如果按名称查不到
 * 坐标（11185 没有匹配、断网、超过单次查询上限），会收集到这里手动定位：
 *
 *   - 高德查找：用参考库的省 / 市 / 区县 + 网点名称（可改成地址或地标）找候选，
 *     点一条候选填入经纬度；
 *   - 直接填经纬度；
 *   - 保存后写入本机坐标缓存（js/office-refs.js），地图上立即出现这个点位。
 *
 * 弹窗只管「未收集网点」的坐标，不动日戳记录；日戳记录的坐标仍在
 * 「地图定位」弹窗（js/coord-dialog.js）里维护。
 *
 * 依赖: OfficeRefs、AmapMap（可选；弹窗样式复用 index.html 的 .modal-overlay）
 */

const OfficeRefDialog = (function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  let inited = false;
  /** { scope, items: [{po, candidates}], onSaved, index } */
  let state = null;
  let prevOverflow = '';
  /** 当前坐标的来源：'' = 手填，'amap' = 高德候选，'lookup' = 11185 同名候选 */
  let pickedSource = '';

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** 干净网点名：剥掉末尾状态括注（OfficeRefs.normName）；OfficeRefs 不可用时原样返回 */
  function cleanName(name) {
    if (typeof OfficeRefs !== 'undefined' && typeof OfficeRefs.normName === 'function') {
      return OfficeRefs.normName(name);
    }
    return String(name == null ? '' : name);
  }

  function setStatus(text, isError) {
    const el = $('oref-status');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('is-error', Boolean(isError));
  }

  function officeMeta(po) {
    if (!po) return '';
    return [
      po.postalCode ? `邮编 ${po.postalCode}` : '',
      po.address || '',
    ].filter(Boolean).join(' · ');
  }

  function scopeText(scope) {
    return [scope && scope.province, scope && scope.city, scope && scope.district]
      .filter(Boolean).join(' / ');
  }

  function distanceText(meters) {
    const m = Number(meters);
    if (!Number.isFinite(m) || m <= 0) return '';
    return m >= 1000 ? `约 ${(m / 1000).toFixed(1)} 公里` : `约 ${Math.round(m)} 米`;
  }

  // ============================================================
  // 列表 / 编辑视图
  // ============================================================
  function renderList() {
    const list = $('oref-list');
    if (!list) return;

    const items = state ? state.items : [];
    if (items.length === 0) {
      list.innerHTML = '<p class="omap-empty">全部匹配完成</p>';
      return;
    }

    list.innerHTML = items.map((item, index) => `
      <button type="button" class="omap-item" data-index="${index}">
        <span class="omap-item-name">${esc(cleanName(item.po && item.po.name) || '(无名称)')}</span>
        <span class="omap-item-meta">${esc(officeMeta(item.po) || '参考库没有地址')}</span>
        <span class="omap-item-action">匹配</span>
      </button>
    `).join('');

    list.querySelectorAll('[data-index]').forEach((btn) => {
      btn.addEventListener('click', () => openEdit(Number(btn.dataset.index)));
    });
  }

  function showList() {
    if (state) state.index = -1;
    const list = $('oref-list');
    const edit = $('oref-edit');
    const actions = $('oref-list-actions');
    if (edit) edit.hidden = true;
    if (list) list.hidden = false;
    if (actions) actions.hidden = false;
    renderList();
  }

  function openEdit(index) {
    if (!state || !state.items[index]) return;
    state.index = index;
    const item = state.items[index];
    const po = item.po || {};

    const nameEl = $('oref-edit-name');
    if (nameEl) nameEl.textContent = cleanName(po.name) || '(无名称)';
    const metaEl = $('oref-edit-meta');
    if (metaEl) metaEl.textContent = officeMeta(po) || '参考库没有地址';

    const keyword = $('oref-amap-keyword');
    if (keyword) keyword.value = cleanName(po.name) || '';
    const lat = $('oref-latitude');
    const lng = $('oref-longitude');
    if (lat) lat.value = '';
    if (lng) lng.value = '';
    pickedSource = '';
    setStatus('');

    // 自动匹配时 11185 可能返回同名候选（不在该区县 / 重名）：先摆出来，核对地址后点选
    const initial = Array.isArray(item.candidates) ? item.candidates : [];
    renderCandidates(initial);
    if (initial.length > 0) {
      setStatus('11185 找到同名网点，核对地址后点一条填入坐标。');
    }

    const list = $('oref-list');
    const edit = $('oref-edit');
    const actions = $('oref-list-actions');
    if (list) list.hidden = true;
    if (edit) edit.hidden = false;
    if (actions) actions.hidden = true;
  }

  // ============================================================
  // 高德 / 11185 候选
  // ============================================================
  /**
   * 统一两种候选的形状：
   *   - 高德 POI：{ name, address, lat, lng, distance, source:'poi'|'geocode' }
   *   - 11185 同名网点：{ orgName, orgAddress, latitude, longitude, orgCode }
   */
  function normalizeCandidate(raw) {
    if (!raw) return null;
    const lat = Number(raw.lat != null ? raw.lat : raw.latitude);
    const lng = Number(raw.lng != null ? raw.lng : raw.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return {
      name: String(raw.name || raw.orgName || '未命名候选'),
      address: String(raw.address || raw.orgAddress || ''),
      lat,
      lng,
      distance: Number(raw.distance) || 0,
      source: String(raw.source || (raw.orgCode ? 'orgcode' : '')),
      kind: String(raw.kind || ''),
    };
  }

  function renderCandidates(candidates) {
    const box = $('oref-amap-results');
    if (!box) return;

    box.innerHTML = '';
    const list = (Array.isArray(candidates) ? candidates : [])
      .map(normalizeCandidate)
      .filter(Boolean);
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
      name.textContent = item.name;

      const meta = document.createElement('span');
      meta.className = 'omap-item-meta';
      const sourceText = item.source === 'geocode'
        ? '地址定位（近似）'
        : item.source === 'orgcode'
          ? '11185 同名网点'
          : (item.kind === 'bank' ? '高德 POI · 储蓄银行' : '高德 POI');
      meta.textContent = [item.address, distanceText(item.distance), sourceText]
        .filter(Boolean).join(' · ');

      btn.appendChild(name);
      btn.appendChild(meta);
      btn.addEventListener('click', () => applyCandidate(item));
      box.appendChild(btn);
    });

    box.hidden = false;
  }

  function applyCandidate(candidate) {
    if (!candidate) return;
    const lat = Number(candidate.lat);
    const lng = Number(candidate.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    if ($('oref-latitude')) $('oref-latitude').value = String(Number(lat.toFixed(6)));
    if ($('oref-longitude')) $('oref-longitude').value = String(Number(lng.toFixed(6)));
    pickedSource = candidate.source === 'orgcode' ? 'lookup' : 'amap';
    setStatus(`已填入候选「${candidate.name}」，请核对后保存。`);
  }

  async function amapLookup() {
    if (!state || state.index < 0) return;
    if (typeof AmapMap === 'undefined' || typeof AmapMap.searchPostOffice !== 'function') {
      setStatus('高德模块未加载，可以直接填经纬度。', true);
      return;
    }

    const item = state.items[state.index];
    const keywordInput = $('oref-amap-keyword');
    const keyword = keywordInput ? keywordInput.value.trim() : '';
    const btn = $('oref-amap');
    const label = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '查询中…';
    }
    setStatus(keyword ? `正在用「${keyword}」查高德…` : '正在用网点名称查高德…');
    renderCandidates([]);

    // 参考库记录的形状和日戳记录不同，这里拼一个查询用的「伪记录」
    const pseudo = {
      province: item.po.province,
      city: item.po.city,
      district: item.po.district,
      postOffice: cleanName(item.po.name),
      status: 'open',
    };

    try {
      const res = await AmapMap.searchPostOffice(pseudo, { keyword });
      if (!res || !res.ok) {
        setStatus((res && res.message) || '高德查询失败，可以直接填经纬度。', true);
        return;
      }
      renderCandidates(res.candidates || []);
      if (res.candidates && res.candidates.length) {
        setStatus('点一条高德候选填入经纬度，核对后保存。');
      } else {
        setStatus(res.message || '高德没有找到匹配的网点，可以直接填经纬度。');
      }
    } catch (e) {
      setStatus('高德查询失败（网络或接口异常），可以直接填经纬度。', true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = label;
      }
    }
  }

  // ============================================================
  // 保存 / 跳过
  // ============================================================
  function save() {
    if (!state || state.index < 0) return;
    if (typeof OfficeRefs === 'undefined') {
      setStatus('参考网点模块未加载，无法保存坐标。', true);
      return;
    }
    const item = state.items[state.index];

    const latText = $('oref-latitude') ? $('oref-latitude').value.trim() : '';
    const lngText = $('oref-longitude') ? $('oref-longitude').value.trim() : '';
    if (!latText || !lngText) {
      setStatus('纬度与经度要一起填。', true);
      return;
    }
    const latitude = Number(latText);
    const longitude = Number(lngText);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      setStatus('纬度 / 经度必须是数字。', true);
      return;
    }
    if (latitude < -90 || latitude > 90) {
      setStatus('纬度应在 -90 ~ 90 之间。', true);
      return;
    }
    if (longitude < -180 || longitude > 180) {
      setStatus('经度应在 -180 ~ 180 之间。', true);
      return;
    }

    const saved = OfficeRefs.setCoords(item.po, {
      latitude,
      longitude,
      source: pickedSource || 'manual',
    });
    if (!saved) {
      setStatus('坐标不合法，没有保存。', true);
      return;
    }

    state.items.splice(state.index, 1);
    const cb = state.onSaved;
    showList();
    if (typeof cb === 'function') {
      try { cb(item.po, saved); } catch (e) { /* 回调异常不影响弹窗 */ }
    }
  }

  function skip() {
    if (!state) return;
    showList();
  }

  // ============================================================
  // 初始化 / 开关
  // ============================================================
  function init() {
    if (inited) return;
    inited = true;

    const overlay = $('oref-overlay');
    if (!overlay) return;

    const bind = (id, fn) => {
      const el = $(id);
      if (el) el.addEventListener('click', fn);
    };
    bind('oref-close', close);
    bind('oref-done', close);
    bind('oref-edit-back', skip);
    bind('oref-skip', skip);
    bind('oref-save', save);
    bind('oref-amap', amapLookup);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });

    const keyword = $('oref-amap-keyword');
    if (keyword) {
      keyword.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        amapLookup();
      });
      keyword.addEventListener('input', () => renderCandidates([]));
    }

    [$('oref-latitude'), $('oref-longitude')].forEach((el) => {
      if (!el) return;
      el.addEventListener('input', () => { pickedSource = ''; });
    });
  }

  /**
   * 打开弹窗。
   * @param {{scope?:object, items?:Array, onSaved?:function, title?:string}} opts
   *   items 每项形如 { po, candidates }（candidates 可省略）
   * @returns {boolean} 是否打开成功
   */
  function open(opts) {
    init();
    const overlay = $('oref-overlay');
    if (!overlay) return false;

    const scope = (opts && opts.scope) || {};
    const items = (opts && Array.isArray(opts.items) ? opts.items : [])
      .map((item) => {
        if (!item) return null;
        const po = item.po || item;
        if (!po || !po.name) return null;
        return { po, candidates: Array.isArray(item.candidates) ? item.candidates : [] };
      })
      .filter(Boolean);

    state = { scope, items, onSaved: opts && opts.onSaved, index: -1 };

    const title = $('oref-title');
    if (title) title.textContent = (opts && opts.title) || '未收集网点坐标匹配';
    const scopeEl = $('oref-scope');
    if (scopeEl) scopeEl.textContent = scopeText(scope);

    showList();

    if (!overlay.classList.contains('active')) {
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      overlay.classList.add('active');
    }
    return true;
  }

  /** 关闭；返回是否真的关了一个 */
  function close() {
    const overlay = $('oref-overlay');
    if (!overlay || !overlay.classList.contains('active')) return false;
    overlay.classList.remove('active');
    document.body.style.overflow = prevOverflow || '';
    state = null;
    return true;
  }

  const api = { open, close };
  window.OfficeRefDialog = api;
  return api;
})();
