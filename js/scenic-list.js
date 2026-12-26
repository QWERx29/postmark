/**
 * 风景/文化日戳页面（P2-03-01）
 * =================================
 * 列表：种类 / 省市区筛选、搜索、排序、分页；戳种标签跟在戳名右侧（颜色取 PhotoKind），
 *       网点单元格主行名称、辅行行政区（与邮资机戳页一致），空态样式也与邮资机戳页一致。
  * 表单：种类、10 位编号（自动取号 + 可手改）、戳名、盖销日期（日历 + 小时，选填）、
  *       归属网点（含 8 位机构号）、省 / 市 / 区、图片（photos，绑定风景记录）、备注。
 *
 * 依赖：ScenicStore、OfficeLinks、PostmarkData、Dialog、CalendarPopup、PhotoKind、showToast
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const SORT_PREF_KEY = 'postmark_scenic_sort';
  const SCENIC_PAGE_SIZE = 16;

  const KIND_LABEL = { scenic: '风景', culture: '文化' };

  let els = null;
  let sortKey = 'id';
  let sortDir = 'asc';
  let pageNo = 1;
  let filterKind = '';
  let filterProvince = '';
  let filterCity = '';
  let searchText = '';
  let formOpen = false;
  let editingId = null;
  let suggestionsEl = null;
  let officeId = '';
  let pageVisible = false;
  let cal = null;
  let selY = 0;
  let selM = 0;
  let selD = 0;
  let scenicPhotos = [];

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg, kind) {
    if (typeof window.showToast === 'function') window.showToast(msg, kind || 'info');
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  /** 盖销日期显示：兼容 10 位整数与旧格式 YYYY.MM.DD.HH */
  function fmtCancelDate(val) {
    if (!val) return '—';
    const s = String(val);
    if (/^\d{10}$/.test(s)) {
      return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:00`;
    }
    if (/^\d{4}\.\d{2}\.\d{2}\.\d{2}$/.test(s)) {
      return s.replace(/\./g, '-').replace(/-(\d{2})$/, ' $1:00');
    }
    return esc(s);
  }

  function cacheEls() {
    if (els) return;
    els = {
      page: $('scenic-page'),
      kindFilter: $('f-scenic-kind'),
      provinceFilter: $('f-scenic-province'),
      cityFilter: $('f-scenic-city'),
      search: $('f-scenic-search'),
      sortSel: $('f-scenic-sort'),
      sortDirBtn: $('btn-scenic-sort-dir'),
      addBtn: $('btn-scenic-add'),
      pager: $('scenic-pager'),
      pagerInfo: $('scenic-pager-info'),
      count: $('scenic-count'),
      prevBtn: $('btn-scenic-prev'),
      nextBtn: $('btn-scenic-next'),
      tbody: $('scenic-tbody'),
      overlay: $('scenic-form-overlay'),
      form: $('scenic-form'),
      formTitle: $('scenic-form-title'),
      fKind: $('sf-kind'),
      fId: $('sf-id'),
      fIdAuto: $('sf-id-auto'),
      fIdHint: $('sf-id-hint'),
      fName: $('sf-name'),
      dateInput: $('sf-date-input'),
      dateText: $('sf-date-text'),
      dateHour: $('sf-date-hour'),
      calPopup: $('sf-cal-popup'),
      calTitle: $('sf-cal-title'),
      calGrid: $('sf-cal-grid'),
      calPrev: $('sf-cal-prev'),
      calNext: $('sf-cal-next'),
      fProvince: $('sf-province'),
      fCity: $('sf-city'),
      districtContainer: $('sf-district-container'),
      fOfficeGroup: $('sf-office-group'),
      fOffice: $('sf-office'),
      fOfficeCode: $('sf-office-code'),
      photoArea: $('sf-photo-area'),
      photoList: $('sf-photo-list'),
      photoAddBtn: $('sf-photo-add'),
      photoInput: $('sf-photo-input'),
      photoCount: $('sf-photo-count'),
      fNotes: $('sf-notes'),
      cancel: $('sf-cancel'),
      cancelTop: $('sf-cancel-top'),
      submit: $('sf-submit'),
    };
  }

  // ============================================================
  // 筛选下拉
  // ============================================================
  function populateProvinceSelect(sel, placeholder) {
    sel.innerHTML = `<option value="">${esc(placeholder)}</option>`;
    if (typeof PostmarkData === 'undefined') return;
    PostmarkData.getAllProvinces().forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.name;
      opt.textContent = p.name;
      sel.appendChild(opt);
    });
  }

  function populateCitySelect(sel, province, placeholder) {
    sel.innerHTML = `<option value="">${esc(placeholder)}</option>`;
    if (!province || typeof PostmarkData === 'undefined') { sel.disabled = true; return; }
    PostmarkData.getProvinceCityNames(province).forEach(c => {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      sel.appendChild(opt);
    });
    sel.disabled = false;
  }

  // ============================================================
  // 排序
  // ============================================================
  function loadSortPref() {
    try {
      const raw = window.PostmarkDB.getPref(SORT_PREF_KEY);
      if (!raw) return;
      const o = JSON.parse(raw);
      if (o && typeof o.key === 'string' && ScenicStore.SORT_OPTIONS.some(x => x.key === o.key)) sortKey = o.key;
      if (o && o.dir === 'asc') sortDir = 'asc';
      if (o && o.dir === 'desc') sortDir = 'desc';
    } catch (e) { /* 用默认排序 */ }
  }

  function saveSortPref() {
    try {
      window.PostmarkDB.setPref(SORT_PREF_KEY, JSON.stringify({ key: sortKey, dir: sortDir }));
    } catch (e) { /* 忽略 */ }
  }

  function renderSortUI() {
    els.sortSel.innerHTML = ScenicStore.SORT_OPTIONS
      .map(o => `<option value="${o.key}">${esc(o.label)}</option>`).join('');
    els.sortSel.value = sortKey;
    const desc = sortDir !== 'asc';
    els.sortDirBtn.textContent = desc ? '↓ 降序' : '↑ 升序';
    els.sortDirBtn.title = desc ? '当前降序，点击切换为升序' : '当前升序，点击切换为降序';
  }

  // ============================================================
  // 列表渲染
  // ============================================================
  function currentList() {
    let list = ScenicStore.getSorted(sortKey, sortDir);
    if (filterKind) list = list.filter(r => r.kind === filterKind);
    if (filterProvince) list = list.filter(r => r.province === filterProvince);
    if (filterCity) list = list.filter(r => r.city === filterCity);
    const q = searchText.trim().toLowerCase();
    if (q) {
      list = list.filter(r => {
        const hay = [r.id, KIND_LABEL[r.kind] || '', r.name, r.province, r.city, r.district,
          r.officeName, r.officeCode, r.cancelDate, fmtCancelDate(r.cancelDate), r.notes]
          .join(' ').toLowerCase();
        return hay.includes(q);
      });
    }
    return list;
  }

  function render() {
    if (!els) return;
    const list = currentList();
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / SCENIC_PAGE_SIZE));
    if (pageNo > totalPages) pageNo = totalPages;
    if (pageNo < 1) pageNo = 1;
    const start = (pageNo - 1) * SCENIC_PAGE_SIZE;
    const rows = list.slice(start, start + SCENIC_PAGE_SIZE);

    if (rows.length === 0) {
      // 与「邮资机戳」页同一套空态：居中、浅色、20px 内边距，无匹配记录时同样处理
      els.tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-5);padding:20px;">${
        total === 0 ? '暂无风景/文化日戳，可点「+ 新增」录入' : '没有匹配的记录'
      }</td></tr>`;
    } else {
      els.tbody.innerHTML = rows.map(r => {
        // 行政区辅行：与邮资机戳页 officeCell 一致（直辖市同名部分不重复显示）
        const parts = [r.province, r.city, r.district].filter(Boolean)
          .filter((p, i, arr) => p !== arr[i - 1]);
        const loc = parts.join(' ');
        // 戳种标签：色值统一取 PhotoKind（与图片标签同色），文字用短名
        const pk = (typeof PhotoKind !== 'undefined' && PhotoKind.get) ? PhotoKind.get(r.kind) : null;
        const kindLabel = pk ? (pk.short || pk.label) : (KIND_LABEL[r.kind] || '—');
        const kindStyle = pk ? ` style="${esc(PhotoKind.styleVars(pk))}"` : '';
        return `<tr data-id="${esc(r.id)}">
          <td class="scenic-id-cell">${esc(r.id || '—')}</td>
          <td class="scenic-name-cell" title="${esc(r.name || '')}">
            <div class="scenic-name-wrap">
              <span class="scenic-name-text">${esc(r.name || '—')}</span>
              <span class="scenic-kind-tag"${kindStyle}>${esc(kindLabel)}</span>
            </div>
          </td>
          <td class="scenic-date-cell">${fmtCancelDate(r.cancelDate)}</td>
          <td class="scenic-office-cell" title="${esc([r.officeName, loc].filter(Boolean).join(' '))}">${esc(r.officeName || '—')}${loc ? `<span class="scenic-office-loc">${esc(loc)}</span>` : ''}</td>
          <td class="scenic-ops-cell rec-actions">
            <button type="button" class="btn-detail" data-act="detail" data-id="${esc(r.id)}" title="查看详情">详情</button>
            <button type="button" class="btn-edit" data-act="edit" data-id="${esc(r.id)}" title="编辑">编辑</button>
            <button type="button" class="btn-del" data-act="del" data-id="${esc(r.id)}" title="删除">删除</button>
          </td>
        </tr>`;
      }).join('');
    }

    els.pager.hidden = total === 0;
    els.pagerInfo.textContent = `第 ${pageNo} / ${totalPages} 页 · 共 ${total} 条`;
    els.count.textContent = total ? `（当前显示第 ${start + 1}–${Math.min(start + SCENIC_PAGE_SIZE, total)} 条）` : '';
    els.prevBtn.disabled = pageNo <= 1;
    els.nextBtn.disabled = pageNo >= totalPages;
  }

  // ============================================================
  // 盖销日期：统一日历组件（js/calendar.js）+ 小时下拉
  // ============================================================
  function openCalendar() {
    if (!cal) return;
    cal.open({
      year: selY || undefined,
      month: selM || undefined,
      selected: selY ? { y: selY, m: selM, d: selD } : null,
      anchor: els.dateInput,
    });
  }

  function closeCalendar() {
    if (cal) cal.close();
  }

  function toggleCalendar() {
    if (!cal) return;
    if (cal.isOpen()) closeCalendar();
    else openCalendar();
  }

  /** 选中日期；silent=true 时不关弹窗（用于回填已有记录） */
  function setDate(y, m, d, silent) {
    selY = y; selM = m; selD = d;
    els.dateText.textContent = `${y}年${pad2(m)}月${pad2(d)}日`;
    els.dateText.style.color = 'var(--text)';
    if (!silent) closeCalendar();
  }

  function clearDate() {
    selY = 0; selM = 0; selD = 0;
    els.dateText.textContent = '请选择日期';
    els.dateText.style.color = '';
  }

  function populateHourSelect(selected) {
    const h = selected || '08';
    els.dateHour.innerHTML = '';
    for (let i = 0; i < 24; i++) {
      const v = pad2(i);
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v + ':00';
      if (v === h) opt.selected = true;
      els.dateHour.appendChild(opt);
    }
  }

  /** 回填 10 位整数 / 旧格式；空值或无法识别时保持"未选" */
  function setCancelDateValue(val) {
    const s = String(val || '');
    let y = 0, m = 0, d = 0, h = '08';
    if (/^\d{10}$/.test(s)) {
      y = +s.slice(0, 4); m = +s.slice(4, 6); d = +s.slice(6, 8); h = s.slice(8, 10);
    } else if (/^\d{4}\.\d{2}\.\d{2}\.\d{2}$/.test(s)) {
      const p = s.split('.'); y = +p[0]; m = +p[1]; d = +p[2]; h = p[3];
    }
    if (!y) { clearDate(); populateHourSelect(null); return; }
    setDate(y, m, d, true);
    populateHourSelect(h);
  }

  /** 日历 + 小时 → 10 位整数 YYYYMMDDHH；没选日期返回空串 */
  function getCancelDateValue() {
    if (!selY) return '';
    return `${selY}${pad2(selM)}${pad2(selD)}${els.dateHour.value}`;
  }

  // ============================================================
  // 表单：省 / 市 / 区 联动
  // ============================================================
  function districtEl() {
    return els.districtContainer.querySelector('#sf-district, input');
  }

  function getDistrictValue() {
    const el = districtEl();
    return el ? String(el.value || '').trim() : '';
  }

  function setDistrictValue(val) {
    const el = districtEl();
    if (!el) return;
    if (el.tagName === 'SELECT') {
      if (val && !Array.from(el.options).some(o => o.value === val)) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = val;
        el.appendChild(opt);
      }
      el.value = val || '';
    } else {
      el.value = val || '';
    }
  }

  function updateFormCities() {
    const provName = els.fProvince.value;
    const cities = provName && typeof PostmarkData !== 'undefined'
      ? PostmarkData.getProvinceCityNames(provName) : [];
    els.fCity.innerHTML = '<option value="">请选择市</option>';
    cities.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      els.fCity.appendChild(opt);
    });
    els.fCity.disabled = !provName;
    updateFormDistricts();
  }

  function updateFormDistricts() {
    const cityName = els.fCity.value;
    const dists = cityName && typeof PostmarkData !== 'undefined'
      ? PostmarkData.getDistricts(cityName) : [];
    els.districtContainer.innerHTML = '';
    let el;
    if (!cityName) {
      el = document.createElement('select');
      el.innerHTML = '<option value="">请先选择市</option>';
      el.disabled = true;
    } else if (dists.length > 0) {
      el = document.createElement('select');
      el.innerHTML = '<option value="">请选择区/县</option>';
      dists.forEach(d => { el.innerHTML += `<option value="${esc(d)}">${esc(d)}</option>`; });
    } else {
      el = document.createElement('input');
      el.type = 'text';
      el.placeholder = '直接输入区/县名称';
      el.autocomplete = 'off';
    }
    el.id = 'sf-district';
    el.className = el.tagName === 'SELECT' ? 'form-select' : 'form-input';
    els.districtContainer.appendChild(el);
  }

  function setSelectValue(sel, val) {
    if (!val) { sel.value = ''; return; }
    if (!Array.from(sel.options).some(o => o.value === val)) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val;
      sel.appendChild(opt);
    }
    sel.value = val;
  }

  // ============================================================
  // 归属网点候选（OfficeLinks）
  // ============================================================
  function ensureSuggestionsEl() {
    if (!suggestionsEl) {
      suggestionsEl = document.createElement('div');
      suggestionsEl.id = 'sf-office-suggestions';
      suggestionsEl.className = 'po-suggestions';
      els.fOfficeGroup.appendChild(suggestionsEl);
    }
    return suggestionsEl;
  }

  function hideSuggestions() {
    if (suggestionsEl) { suggestionsEl.style.display = 'none'; suggestionsEl.innerHTML = ''; }
  }

  function findOfficeCandidates(keyword) {
    const kw = (keyword || '').trim().toLowerCase();
    const prov = els.fProvince.value;
    const city = els.fCity.value;
    const out = [];
    const seen = new Set();

    function push(o, from) {
      if (!o || !o.name) return;
      const code = String(o.code || '').replace(/\s+/g, '');
      const key = code ? 'c:' + code : `n:${o.name}|${o.province || ''}|${o.city || ''}|${o.district || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        id: o.id || '', code, name: o.name,
        province: o.province || '', city: o.city || '', district: o.district || '', from,
      });
    }

    // 1) 已保存的网点关联（优先，带稳定 id）
    OfficeLinks.getAll().forEach(o => {
      if (prov && o.province && o.province !== prov) return;
      if (city && o.city && o.city !== city) return;
      if (kw && !`${o.name} ${o.code}`.toLowerCase().includes(kw)) return;
      push(o, '已保存网点');
    });

    // 2) 已收集的日戳记录里能确认机构号的网点（供首次选择，选中后建立网点关联）
    if (typeof RecordStore !== 'undefined' && typeof RecordStore.getAll === 'function') {
      try {
        RecordStore.getAll().forEach(r => {
          const code = String(r.institutionCode || '').replace(/\s+/g, '');
          if (!/^\d{8}$/.test(code) || !r.postOffice) return;
          if (prov && r.province && r.province !== prov) return;
          if (city && r.city && r.city !== city) return;
          if (kw && !`${r.postOffice} ${code}`.toLowerCase().includes(kw)) return;
          push({ code, name: r.postOffice, province: r.province, city: r.city, district: r.district }, '已收集网点');
        });
      } catch (e) { /* 读取旧记录失败时忽略，仅用已保存网点 */ }
    }

    return out.slice(0, 8);
  }

  function showSuggestions(list) {
    const container = ensureSuggestionsEl();
    if (list.length === 0) {
      container.innerHTML = '<div class="po-suggestions-header">没有匹配的已保存网点，可直接填写网点名称和 8 位机构号新增。</div>';
      container.style.display = 'block';
      return;
    }
    container.innerHTML = '<div class="po-suggestions-header">已保存的归属网点（点击选择）：</div>';
    list.forEach(o => {
      const item = document.createElement('div');
      item.className = 'po-suggestion-item';
      const loc = [o.province, o.city, o.district].filter(Boolean).join('/');
      item.innerHTML =
        `<span class="po-si-name">${esc(o.name)}</span>` +
        `<span class="po-si-code">${esc(o.code || '无机构号')}</span>` +
        `<span class="po-si-loc">${esc(loc)}${o.from ? ' · ' + esc(o.from) : ''}</span>`;
      item.addEventListener('mousedown', (e) => { e.preventDefault(); applyOffice(o); });
      container.appendChild(item);
    });
    container.style.display = 'block';
  }

  function refreshSuggestions() {
    if (!formOpen) return;
    const q = els.fOffice.value.trim();
    if (!q && !els.fProvince.value && !els.fCity.value) { hideSuggestions(); return; }
    showSuggestions(findOfficeCandidates(q));
  }

  function applyOffice(o) {
    officeId = o.id || '';
    els.fOffice.value = o.name || '';
    els.fOfficeCode.value = o.code || '';
    if (o.province) {
      setSelectValue(els.fProvince, o.province);
      updateFormCities();
    }
    if (o.city) {
      setSelectValue(els.fCity, o.city);
      updateFormDistricts();
    }
    if (o.district) setDistrictValue(o.district);
    hideSuggestions();
    autoFillId(false);
  }

  // ============================================================
  // 编号自动取号
  // ============================================================
  function updateIdHint() {
    const kind = els.fKind.value;
    const code = els.fOfficeCode.value.replace(/\s+/g, '');
    if (!/^\d{8}$/.test(code)) {
      els.fIdHint.textContent = '编号 10 位：前 8 位为网点机构号，后 2 位为序号。';
      return;
    }
    const range = ScenicStore.ID_RANGES[kind];
    els.fIdHint.textContent = range
      ? `自动段 ${String(range.min).padStart(2, '0')}–${String(range.max).padStart(2, '0')}（同网点同种类取最小未占用）；81–99 为备用段，可手填。`
      : '编号 10 位：前 8 位为网点机构号，后 2 位为序号。';
  }

  /** 新记录：按种类 + 机构号自动取号；编辑时只在点「自动取号」时改号 */
  function autoFillId(force) {
    updateIdHint();
    const kind = els.fKind.value;
    const code = els.fOfficeCode.value.replace(/\s+/g, '');
    if (!force && editingId) return;
    if (!/^\d{8}$/.test(code)) { if (!force) els.fId.value = ''; return; }
    const next = ScenicStore.nextAutoId(kind, code, editingId || '');
    if (next) {
      els.fId.value = next;
      els.fIdHint.textContent = `已自动取号 ${next}（可手动修改）。`;
    } else if (force || !editingId) {
      if (!force) els.fId.value = '';
      els.fIdHint.textContent = '该网点此种类自动编号已用尽，请手填 81–99 备用段（前 8 位仍须为网点机构号）。';
    }
  }

  // ============================================================
  // 风景/文化日戳图片（与「日戳图片」同一套约定：文件由服务端写到 images/<子目录>/，
  // 记录里只存相对路径；上传后立即落盘，点「保存」时才把路径写进 photos）

  function savedFileName(relPath) {
    const s = String(relPath == null ? '' : relPath);
    const i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }

  /** 编辑已保存的记录时按记录 ID 归档；新增记录（还没 ID）落到 _unfiled */
  function scenicPhotoSubdir() {
    const id = els && els.fId ? els.fId.value : '';
    return id ? `scenic_${id}` : '';
  }

  function updateScenicPhotoCount() {
    if (!els || !els.photoCount) return;
    els.photoCount.textContent = scenicPhotos.length
      ? `已保存 ${scenicPhotos.length} 张`
      : '';
  }

  function renderScenicPhotos() {
    if (!els || !els.photoList) return;
    els.photoList.innerHTML = '';

    scenicPhotos.forEach((relPath) => {
      const thumb = document.createElement('div');
      thumb.className = 'photo-thumb';

      const img = document.createElement('img');
      img.alt = savedFileName(relPath);
      img.title = savedFileName(relPath);
      img.loading = 'lazy';
      img.src = '/images/' + String(relPath).split('/').map(encodeURIComponent).join('/');

      const bar = document.createElement('div');
      bar.className = 'photo-thumb-bar';
      const nameEl = document.createElement('span');
      nameEl.className = 'photo-thumb-name';
      nameEl.textContent = savedFileName(relPath);
      bar.appendChild(nameEl);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'photo-thumb-del';
      del.textContent = '×';
      del.title = '从记录中移除';
      del.addEventListener('click', () => {
        const i = scenicPhotos.indexOf(relPath);
        if (i >= 0) scenicPhotos.splice(i, 1);
        renderScenicPhotos();
      });

      thumb.append(img, bar, del);
      els.photoList.appendChild(thumb);
    });

    updateScenicPhotoCount();
  }

  /** 直接保存一张图片（不进入编辑器），失败时提示并返回 null */
  async function uploadScenicPhoto(file) {
    if (typeof ImageUpload === 'undefined') {
      await Dialog.alert('图片上传模块未加载，请刷新页面后重试。');
      return null;
    }
    try {
      return await ImageUpload.save(file, {
        record: {
          institutionCode: els.fOfficeCode.value.replace(/\s+/g, ''),
          cancelDate: getCancelDateValue(),
          postOffice: els.fOffice.value.trim(),
        },
        subdir: scenicPhotoSubdir(),
        index: scenicPhotos.length + 1,
      });
    } catch (err) {
      await Dialog.alert((err && err.message) || '图片上传失败。');
      return null;
    }
  }

  async function handleScenicFilesPicked(fileList) {
    const files = Array.from(fileList || []);
    for (const file of files) {
      const result = await uploadScenicPhoto(file);
      // 上传期间表单可能已被关闭：不要再把路径塞进下一次录入
      if (!formOpen) return;
      if (!result) continue;
      scenicPhotos.push(result.relPath);
      renderScenicPhotos();
    }
  }

  // ============================================================
  // 新增 / 编辑表单
  // ============================================================
  function openForm(record) {
    cacheEls();
    const rec = record || null;
    editingId = rec ? rec.id : null;
    officeId = rec ? (rec.officeId || '') : '';
    formOpen = true;

    els.formTitle.textContent = rec ? '编辑风景/文化日戳' : '新增风景/文化日戳';
    els.fKind.value = rec ? rec.kind : 'scenic';
    els.fName.value = rec ? rec.name : '';
    els.fId.value = rec ? rec.id : '';
    els.fOffice.value = rec ? (rec.officeName || '') : '';
    els.fOfficeCode.value = rec ? (rec.officeCode || '') : '';
    els.fNotes.value = rec ? (rec.notes || '') : '';
    scenicPhotos = rec && Array.isArray(rec.photos) ? rec.photos.slice() : [];
    renderScenicPhotos();
    els.submit.textContent = rec ? '保存' : '保存';

    // 盖销日期：编辑时回填已存值（空则保持未选），新增时默认今天 + 当前小时（与邮资机戳一致）
    if (rec) {
      setCancelDateValue(rec.cancelDate || '');
    } else {
      const n = new Date();
      setDate(n.getFullYear(), n.getMonth() + 1, n.getDate(), true);
      populateHourSelect(pad2(n.getHours()));
    }

    // 省 / 市 / 区
    if (rec && rec.province) {
      setSelectValue(els.fProvince, rec.province);
      updateFormCities();
      setSelectValue(els.fCity, rec.city || '');
      updateFormDistricts();
      setDistrictValue(rec.district || '');
    } else {
      els.fProvince.value = '';
      updateFormCities();
    }

    hideSuggestions();
    updateIdHint();
    els.overlay.classList.add('active');
    document.body.style.overflow = 'hidden';
    setTimeout(() => { try { els.fName.focus(); } catch (e) {} }, 50);
  }

  function closeForm() {
    if (!formOpen) return false;
    formOpen = false;
    editingId = null;
    officeId = '';
    closeCalendar();
    hideSuggestions();
    scenicPhotos = [];
    renderScenicPhotos();
    els.overlay.classList.remove('active');
    document.body.style.overflow = '';
    return true;
  }

  async function submitForm(e) {
    if (e) e.preventDefault();
    const kind = els.fKind.value;
    const code = els.fOfficeCode.value.replace(/\s+/g, '');
    const name = els.fName.value.trim();
    const id = els.fId.value.replace(/\s+/g, '');
    const officeName = els.fOffice.value.trim();
    const province = els.fProvince.value;
    const city = els.fCity.value;
    const district = getDistrictValue();

    if (kind !== 'scenic' && kind !== 'culture') { await Dialog.alert('请选择种类（风景 / 文化）。'); return; }
    if (!name) { await Dialog.alert('请填写戳名。'); return; }
    if (!officeName) { await Dialog.alert('请填写归属网点名称。'); return; }
    if (!/^\d{8}$/.test(code)) { await Dialog.alert('请填写 8 位网点机构号（网点编号）。'); return; }
    if (!province || !city) { await Dialog.alert('请选择归属网点所在省 / 市。'); return; }
    if (!/^\d{10}$/.test(id)) { await Dialog.alert('编号必须为 10 位数字（8 位网点机构号 + 2 位序号）。'); return; }

    // 找到或建立网点（机构号唯一；已存在则复用原 id）
    let office = officeId ? OfficeLinks.getById(officeId) : null;
    if (!office) office = OfficeLinks.getByCode(code);
    if (!office) {
      office = OfficeLinks.add({ code, name: officeName, province, city, district });
      if (!office) { await Dialog.alert('归属网点保存失败：机构号可能已存在或无效。'); return; }
    }
    const rec = {
      id, kind, name, province, city, district,
      officeId: office.id,
      officeCode: office.code || code,
      officeName: office.name || officeName,
      cancelDate: getCancelDateValue(),
      notes: els.fNotes.value.trim(),
      photos: scenicPhotos.slice(),
    };

    const err = ScenicStore.validate(rec, editingId || '');
    if (err) { await Dialog.alert(err); return; }

    if (editingId) {
      const r = ScenicStore.update(editingId, rec);
      if (!r) { await Dialog.alert('保存失败：记录不存在。'); return; }
      if (r.conflict) { await Dialog.alert(`编号 ${rec.id} 已被占用，请更换编号。`); return; }
      if (r.error) { await Dialog.alert(r.error); return; }
    } else {
      const r = ScenicStore.add(rec);
      if (!r) { await Dialog.alert('保存失败：编号可能已被占用，请更换编号。'); return; }
    }

    // P2-03：保存后把本记录图片登记到 ImageLinks 并关联网点（网点解析不到则跳过；已存在则不覆盖）。
    // 风景 / 文化日戳统一归 kind=scenic，戳种类（scenic / culture）记入 stampKind，适配画廊「风景 / 文化日戳」栏。
    if (office && office.id && typeof ImageLinks !== 'undefined' && typeof ImageLinks.add === 'function') {
      scenicPhotos.forEach((relPath) => {
        const p = String(relPath || '').trim();
        if (!p) return;
        ImageLinks.add({
          relPath: p,
          name: p.split('/').pop() || p,
          officeId: office.id,
          officeCode: office.code || '',
          officeName: office.name || officeName,
          kind: 'scenic',
          stampKind: kind,
        });
      });
    }

    closeForm();
    render();
    toast('已保存', 'success');
  }

  async function deleteRecord(id) {
    const rec = ScenicStore.getById(id);
    if (!rec) return;
    const ok = await Dialog.confirm(`确定删除「${rec.name}」（编号 ${rec.id}）吗？\n删除后可在「数据安全 → 回收站」30 天内恢复。`);
    if (!ok) return;
    if (ScenicStore.remove(id)) {
      render();
      toast('已移入回收站', 'success');
    }
  }

  // ============================================================
  // 事件
  // ============================================================
  function bindEvents() {
    // 工具栏筛选
    els.kindFilter.addEventListener('change', () => { filterKind = els.kindFilter.value; pageNo = 1; render(); });
    els.provinceFilter.addEventListener('change', () => {
      filterProvince = els.provinceFilter.value;
      populateCitySelect(els.cityFilter, filterProvince, '全部城市');
      els.cityFilter.value = '';
      filterCity = '';
      pageNo = 1;
      render();
    });
    els.cityFilter.addEventListener('change', () => { filterCity = els.cityFilter.value; pageNo = 1; render(); });
    let searchTimer = null;
    els.search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { searchText = els.search.value; pageNo = 1; render(); }, 150);
    });
    els.sortSel.addEventListener('change', () => { sortKey = els.sortSel.value; pageNo = 1; saveSortPref(); renderSortUI(); render(); });
    els.sortDirBtn.addEventListener('click', () => { sortDir = sortDir === 'asc' ? 'desc' : 'asc'; saveSortPref(); renderSortUI(); render(); });
    els.prevBtn.addEventListener('click', () => { if (pageNo > 1) { pageNo--; render(); } });
    els.nextBtn.addEventListener('click', () => { pageNo++; render(); });
    els.addBtn.addEventListener('click', () => openForm(null));

    // 表格操作（事件委托）
    els.tbody.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const id = btn.getAttribute('data-id');
      const act = btn.getAttribute('data-act');
      if (act === 'detail') {
        if (window.RecordDetail && typeof window.RecordDetail.openScenic === 'function') {
          window.RecordDetail.openScenic(id);
        }
      } else if (act === 'edit') openForm(ScenicStore.getById(id));
      else if (btn.getAttribute('data-act') === 'del') deleteRecord(id);
    });

    // 表单
    els.form.addEventListener('submit', submitForm);
    els.cancel.addEventListener('click', closeForm);
    els.cancelTop.addEventListener('click', closeForm);
    els.overlay.addEventListener('click', (e) => { if (e.target === els.overlay) closeForm(); });

    els.fProvince.addEventListener('change', () => { updateFormCities(); refreshSuggestions(); });
    els.fCity.addEventListener('change', () => { updateFormDistricts(); refreshSuggestions(); });
    els.dateInput.addEventListener('click', toggleCalendar);

    // 风景/文化日戳图片：选择 / 拖拽后直接上传，不进入编辑器
    if (els.photoAddBtn && els.photoInput) {
      els.photoAddBtn.addEventListener('click', () => els.photoInput.click());
      els.photoInput.addEventListener('change', async function () {
        // FileList 是活对象：先拷贝再清空，否则会连拷贝一起清掉
        const files = Array.from(this.files || []);
        this.value = '';
        await handleScenicFilesPicked(files);
      });
    }
    if (els.photoArea) {
      els.photoArea.addEventListener('dragover', (e) => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
        e.preventDefault();
        els.photoArea.classList.add('photo-dragover');
      });
      els.photoArea.addEventListener('dragleave', (e) => {
        if (e.target === els.photoArea) els.photoArea.classList.remove('photo-dragover');
      });
      els.photoArea.addEventListener('drop', async (e) => {
        if (!e.dataTransfer || !e.dataTransfer.files || e.dataTransfer.files.length === 0) return;
        e.preventDefault();
        els.photoArea.classList.remove('photo-dragover');
        await handleScenicFilesPicked(e.dataTransfer.files);
      });
    }

    els.fKind.addEventListener('change', () => {
      updateIdHint();
      if (!editingId) autoFillId(false);
    });
    els.fOfficeCode.addEventListener('input', () => {
      const code = els.fOfficeCode.value.replace(/\s+/g, '');
      // 机构号变化后，已选网点如果对不上就清掉 officeId，按新机构号重新找
      if (officeId) {
        const o = OfficeLinks.getById(officeId);
        if (!o || o.code !== code) officeId = '';
      }
      if (!editingId) autoFillId(false);
      else updateIdHint();
    });
    els.fIdAuto.addEventListener('click', () => autoFillId(true));

    els.fOffice.addEventListener('input', () => {
      // 手工改了名称：先不急着清 officeId（可能只是还没选候选）；机构号变了会清
      refreshSuggestions();
    });
    els.fOffice.addEventListener('focus', refreshSuggestions);
    els.fOffice.addEventListener('blur', () => { setTimeout(hideSuggestions, 200); });
    els.fOfficeCode.addEventListener('focus', refreshSuggestions);
  }

  function init() {
    cacheEls();
    if (!els.page) return;
    populateProvinceSelect(els.provinceFilter, '全部省份');
    populateCitySelect(els.cityFilter, '', '全部城市');
    populateProvinceSelect(els.fProvince, '请选择省份');
    els.fCity.innerHTML = '<option value="">请先选择省份</option>';
    els.fCity.disabled = true;
    els.districtContainer.innerHTML = '<select id="sf-district" class="form-select" disabled><option value="">请先选择市</option></select>';
    if (typeof CalendarPopup !== 'undefined' && CalendarPopup && CalendarPopup.create) {
      cal = CalendarPopup.create({
        popup: els.calPopup,
        title: els.calTitle,
        grid: els.calGrid,
        prev: els.calPrev,
        next: els.calNext,
        onPick: (y, m, d) => setDate(y, m, d),
      });
    }
    loadSortPref();
    renderSortUI();
    bindEvents();
    render();

    if (typeof ScenicStore !== 'undefined' && ScenicStore.onChange) {
      ScenicStore.onChange(() => { if (pageVisible) render(); });
    }
    if (typeof OfficeLinks !== 'undefined' && OfficeLinks.onChange) {
      OfficeLinks.onChange(() => { /* 网点变化不影响列表快照，表单候选下次打开时重取 */ });
    }
  }

  function show() {
    cacheEls();
    pageVisible = true;
    pageNo = 1;
    render();
  }

  function hide() {
    pageVisible = false;
    closeForm();
  }

  window.ScenicList = {
    show,
    hide,
    render,
    openForm,
    closeForm,
    setSort(key, dir) {
      if (ScenicStore.SORT_OPTIONS.some(o => o.key === key)) sortKey = key;
      if (dir === 'asc' || dir === 'desc') sortDir = dir;
      renderSortUI();
      render();
    },
  };

  document.addEventListener('DOMContentLoaded', init);
})();
