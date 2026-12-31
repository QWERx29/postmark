/**
 * 邮资机戳 — 独立数据表的列表与录入界面
 * ======================================
 * 依赖: MeterStore（数据）、PostmarkData（行政区划）、PODatabase（可选，网点候选）、
 *       RecordStore（可选，从自己录入的日戳记录里出候选）、Dialog（index.html 内联）
 *
 * 页面只认 MeterStore 这一张表：日戳记录里的邮资机字段只在
 * 「从日戳记录移植」时被读一次，之后两边的修改互不影响
 * （业务约定：邮资机戳一律在本页维护）。
 *
 * 列表列 = 型号 / 编号 / 上环 / 下环 / 表头 / 打印日期 / 打印网点。
 * 备注不占列：行内「详情」打开记录详情弹窗（与日戳记录共用 RecordDetail），
 * 完整 Markdown 排版在详情弹窗查看。
 * 「打印网点」由 省 → 市 → 县 三级选定后再填网点名称，候选建议与「录入日戳」同源：
 * 先给本机日戳记录里已录入的邮局，再补 base 参考库的匹配项。
 * 列表支持按不同要素升降序排序（选择记在 localStorage，下次打开保持）。
 * 列表按每页 16 条分页，避免一次插入大量行。
 *
 * 对外接口（app.js 使用）: window.MeterList
 */
(function () {

  const $ = (id) => document.getElementById(id);
  const pad2 = (n) => String(n).padStart(2, '0');

  /** 排序偏好的存储键（与侧边栏折叠状态一样，属于界面偏好，不进记录） */
  const SORT_PREF_KEY = 'postmark_meter_sort';

  /** 每页展示的邮资机戳条数（分页渲染，避免一次插入过多行） */
  const METER_PAGE_SIZE = 16;

  let els = null;
  let formOpen = false;
  let searchTerm = '';

  /** 列表的行政区筛选（与录入表单里的省 / 市 / 县互不影响） */
  let filterProvince = '';
  let filterCity = '';
  let filterDistrict = '';

  /** 当前页码（1 起）；搜索 / 排序变化时回到第 1 页 */
  let pageNo = 1;

  /** 排序要素与方向（默认打印日期新的在前） */
  let sortKey = 'printDate';
  let sortDir = 'desc';

  /** 已选中的打印日期；selY === 0 表示还没选（提交时按空处理） */
  let selY = 0, selM = 0, selD = 0;
  /** 日历组件实例 */
  let cal = null;

  /** 网点候选下拉（懒建） */
  let suggestionsEl = null;
  let officeDebounce = null;
  /** 当前表单选中网点的稳定 id（OfficeLinks）；新增或改动机构号后为空 */
  let officeId = '';

  /** 当前表单里已保存的邮资机戳图片相对路径 */
  let meterPhotos = [];

  function cacheEls() {
    els = {
      page: $('meter-page'),
      count: $('meter-count'),
      search: $('f-meter-search'),
      fProvinceFilter: $('f-meter-province'),
      fCityFilter: $('f-meter-city'),
      fDistrictFilter: $('f-meter-district'),
      sortSel: $('f-meter-sort'),
      sortDirBtn: $('btn-meter-sort-dir'),
      addBtn: $('btn-meter-add'),
      exportBtn: $('btn-meter-export'),
      exportExcelBtn: $('btn-meter-export-excel'),
      importBtn: $('btn-meter-import'),
      importFile: $('f-meter-import-file'),
      tbody: $('meter-tbody'),
      tbodyScroll: $('meter-tbody-scroll'),
      pager: $('meter-pager'),
      pagerInfo: $('meter-pager-info'),
      pagerPrev: $('btn-meter-prev'),
      pagerNext: $('btn-meter-next'),
      overlay: $('meter-form-overlay'),
      form: $('meter-form'),
      formTitle: $('meter-form-title'),
      fId: $('mf-id'),
      fProvince: $('mf-province'),
      fCity: $('mf-city'),
      districtContainer: $('mf-district-container'),
      officeGroup: $('mf-office-group'),
      fOffice: $('mf-print-office'),
      fOfficeCode: $('mf-office-code'),
      fModel: $('mf-model'),
      fNo: $('mf-no'),
      fUpper: $('mf-upper'),
      fLower: $('mf-lower'),
      fHeader: $('mf-header'),
      fNotes: $('mf-notes'),
      photoArea: $('mf-photo-area'),
      photoList: $('mf-photo-list'),
      photoAddBtn: $('mf-photo-add'),
      photoInput: $('mf-photo-input'),
      photoCount: $('mf-photo-count'),
      dateInput: $('mf-date-input'),
      dateText: $('mf-date-text'),
      dateHour: $('mf-date-hour'),
      calPopup: $('mf-cal-popup'),
      calTitle: $('mf-cal-title'),
      calGrid: $('mf-cal-grid'),
      calPrev: $('mf-cal-prev'),
      calNext: $('mf-cal-next'),
    };
  }

  function esc(s) {
    const d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }

  /** 打开某条邮资机戳的详情（记录详情弹窗与日戳记录共用一套） */
  function openDetail(id) {
    if (typeof RecordDetail !== 'undefined' && typeof RecordDetail.openMeter === 'function') {
      RecordDetail.openMeter(id);
    }
  }

  /** 打印日期纯文本：兼容 10 位整数与旧格式 YYYY.MM.DD.HH，未填返回空串 */
  function fmtPrintDateText(val) {
    if (!val) return '';
    const s = String(val);
    if (/^\d{10}$/.test(s)) {
      return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:00`;
    }
    if (/^\d{4}\.\d{2}\.\d{2}\.\d{2}$/.test(s)) {
      return s.replace(/\./g, '-').replace(/-(\d{2})$/, ' $1:00');
    }
    return s;
  }

  /** 打印日期显示：未填显示占位，其余按纯文本转义 */
  function fmtPrintDate(val) {
    if (!val) return '-';
    return esc(fmtPrintDateText(val));
  }

  // ============================================================
  // 打印日期：统一日历组件（js/calendar.js）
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

  /** 清空日期，回到「请选择日期」的灰色占位（selY = 0 → 提交时按空处理） */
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

  /** 回填 10 位整数 / 旧格式；无法识别时保持"未选" */
  function setPrintDateValue(val) {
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
  function getPrintDateValue() {
    if (!selY) return '';
    return `${selY}${pad2(selM)}${pad2(selD)}${els.dateHour.value}`;
  }

  // ============================================================
  // 省 → 市 → 县（与「录入日戳」同款三级联动）
  // ============================================================
  function districtEl() {
    return els.districtContainer.querySelector('#mf-district, input');
  }

  function getDistrictValue() {
    const el = districtEl();
    return el ? el.value : '';
  }

  /** 行政区名可能不在参考表里（旧记录 / 手工导入），临时补一个选项免得被静默清空 */
  function setSelectValue(sel, val) {
    const v = val || '';
    if (v && !Array.from(sel.options).some(o => o.value === v)) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      sel.appendChild(opt);
    }
    sel.value = v;
  }

  function setDistrictValue(val) {
    const el = districtEl();
    if (!el) return;
    if (el.tagName === 'SELECT' && val && !Array.from(el.options).some(o => o.value === val)) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val;
      el.appendChild(opt);
    }
    el.value = val || '';
  }

  function updateCities() {
    const provName = els.fProvince.value;
    const cities = provName ? PostmarkData.getProvinceCityNames(provName) : [];
    els.fCity.innerHTML = '<option value="">请选择市</option>';
    cities.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      els.fCity.appendChild(opt);
    });
    els.fCity.disabled = !provName;
    updateDistricts();
  }

  /** 按当前市重建区县控件：参考表里有区县就用下拉，没有则退化成文本框 */
  function updateDistricts() {
    const cityName = els.fCity.value;
    const dists = cityName ? PostmarkData.getDistricts(cityName) : [];
    els.districtContainer.innerHTML = '';

    let el;
    if (!cityName) {
      el = document.createElement('select');
      el.innerHTML = '<option value="">请先选择市</option>';
      el.disabled = true;
    } else if (dists.length > 0) {
      el = document.createElement('select');
      el.innerHTML = '<option value="">请选择区/县</option>';
      dists.forEach(d => { el.innerHTML += `<option value="${d}">${d}</option>`; });
    } else {
      el = document.createElement('input');
      el.type = 'text';
      el.placeholder = '直接输入区/县名称';
      el.autocomplete = 'off';
      el.addEventListener('input', refreshSuggestionsIfOpen);
    }
    el.id = 'mf-district';
    el.className = el.tagName === 'SELECT' ? 'form-select' : 'form-input';
    el.addEventListener('change', refreshSuggestionsIfOpen);
    els.districtContainer.appendChild(el);
  }

  function populateProvinces() {
    els.fProvince.innerHTML = '<option value="">请选择省份</option>';
    PostmarkData.getAllProvinces().forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.name;
      opt.textContent = p.name;
      els.fProvince.appendChild(opt);
    });
  }

  // ============================================================
  // 网点候选建议（与「录入日戳」同源，另加本机日戳记录）
  // ============================================================
  function ensureSuggestionsEl() {
    if (!suggestionsEl) {
      suggestionsEl = document.createElement('div');
      suggestionsEl.id = 'mf-office-suggestions';
      suggestionsEl.className = 'po-suggestions';
      els.officeGroup.appendChild(suggestionsEl);
    }
    return suggestionsEl;
  }

  function hideSuggestions() {
    if (suggestionsEl) { suggestionsEl.style.display = 'none'; suggestionsEl.innerHTML = ''; }
  }

  function refreshSuggestionsIfOpen() {
    if (suggestionsEl && suggestionsEl.style.display === 'block') refreshSuggestions();
  }

  /** 省 / 市 / 县 / 网点名称的当前取值 */
  function currentFilter() {
    return {
      province: els.fProvince.value,
      city: els.fCity.value,
      district: getDistrictValue().trim(),
    };
  }

  /**
   * 候选网点：先给本机日戳记录里已录入的邮局（按已选行政区过滤），再补参考库匹配。
   * 关键字不足 2 个字、但已经选了省份时，也把该辖区的网点列出来供挑选。
   */
  function findCandidates(keyword) {
    const f = currentFilter();
    const kw = (keyword || '').trim().toLowerCase();
    const out = [];
    const seen = new Set();

    function push(id, code, name, postalCode, province, city, district, from) {
      if (!name) return;
      const c = String(code || '').replace(/\s+/g, '');
      const key = c ? 'c:' + c : `n:${name}|${province || ''}|${city || ''}|${district || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ id: id || '', code: c, name, postalCode, province, city, district, from });
    }

    // 0) 已保存的网点关联（优先，带稳定 id）
    if (typeof OfficeLinks !== 'undefined') {
      OfficeLinks.getAll().forEach(o => {
        if (f.province && o.province && o.province !== f.province) return;
        if (f.city && o.city && o.city !== f.city) return;
        if (kw && !`${o.name} ${o.code}`.toLowerCase().includes(kw)) return;
        push(o.id, o.code, o.name, '', o.province, o.city, o.district, '已保存网点');
      });
    }

    // 1) 自己录入过的日戳记录（带机构号，选中后建立网点关联）
    if (typeof RecordStore !== 'undefined') {
      RecordStore.getAll().forEach(r => {
        if (f.province && r.province !== f.province) return;
        if (f.city && r.city !== f.city) return;
        if (f.district && r.district && r.district !== f.district) return;
        if (kw && !String(r.postOffice || '').toLowerCase().includes(kw)) return;
        push('', r.institutionCode, r.postOffice, r.postalCode, r.province, r.city, r.district, '日戳记录');
      });
    }

    // 2) base 参考库（_buildAllRecords 有缓存，重复调用不重建）
    //    只取当前有效网点：归档里的已撤销 / 更名前旧名称不该出现在录入候选里
    if (typeof PODatabase !== 'undefined') {
      try {
        const base = {
          keyword: kw, province: f.province, city: f.city,
          limit: 8, includeHistory: false,
        };
        let found = PODatabase.search({ ...base, district: f.district });
        // 参考库的区县写法未必与行政区划表一致：按区县查空了就放宽到市，别让候选整片空掉
        if (found.length === 0 && f.district) found = PODatabase.search(base);
        found.forEach(r => push('', r.code, r.name, r.postalCode, r.province, r.city, r.district, '参考库'));
      } catch (e) { /* 参考库还没水合时忽略，候选为空即可 */ }
    }

    return out.slice(0, 8);
  }

  function showSuggestions(list) {
    const container = ensureSuggestionsEl();
    if (list.length === 0) { hideSuggestions(); return; }

    container.innerHTML = '<div class="po-suggestions-header">候选网点（点击选择）：</div>';
    list.forEach(c => {
      const item = document.createElement('div');
      item.className = 'po-suggestion-item';
      // 直辖市参考库把区县写进「市」，映射后省 / 市 同名的部分只留一次
      const city = PostmarkData.normalizeMunicipalityCity(c.province, c.city);
      const locParts = [c.province, city, c.district].filter(Boolean)
        .filter((p, i, arr) => p !== arr[i - 1]);
      const loc = locParts.join('/');
      item.innerHTML =
        `<span class="po-si-name">${esc(c.name)}</span>` +
        `<span class="po-si-code">${esc(c.code || c.postalCode || '')}</span>` +
        `<span class="po-si-loc">${esc(loc)}${c.from ? ' · ' + esc(c.from) : ''}</span>`;
      // mousedown：抢在 blur 之前处理，否则先收起就没得点了
      item.addEventListener('mousedown', (e) => { e.preventDefault(); applyCandidate(c); });
      container.appendChild(item);
    });
    container.style.display = 'block';
  }

  /** 选中候选：网点名填入，省 / 市 / 县若还空着则一并补齐（与「录入日戳」一致） */
  function applyCandidate(c) {
    if (c.province && !els.fProvince.value) {
      setSelectValue(els.fProvince, c.province);
      updateCities();
    }
    if (c.city && !els.fCity.value) {
      // 直辖市的参考库把区县写进「市」，回填时映射回直辖市名
      setSelectValue(els.fCity, PostmarkData.normalizeMunicipalityCity(c.province, c.city));
      updateDistricts();
    }
    if (c.district && !getDistrictValue()) setDistrictValue(c.district);
    els.fOffice.value = c.name;
    els.fOfficeCode.value = c.code || '';
    officeId = c.id || '';
    hideSuggestions();
  }

  function refreshSuggestions() {
    if (!formOpen) return;
    const f = currentFilter();
    const q = els.fOffice.value.trim();
    // 关键字太短又没有行政区条件时，全库扫描没有意义
    if (q.length < 2 && !f.province && !f.city) { hideSuggestions(); return; }
    showSuggestions(findCandidates(q));
  }

  // ============================================================
  // 排序
  // ============================================================
  function loadSortPref() {
    try {
      const raw = window.PostmarkDB.getPref(SORT_PREF_KEY);
      if (!raw) return;
      const o = JSON.parse(raw);
      // 只认当前支持的要素：键被改坏时退回默认，免得下拉框显示空白
      if (o && typeof o.key === 'string' && MeterStore.SORT_OPTIONS.some(x => x.key === o.key)) sortKey = o.key;
      if (o && o.dir === 'asc') sortDir = 'asc';
    } catch (e) { /* 隐私模式 / 脏数据：用默认排序 */ }
  }

  function saveSortPref() {
    try {
      window.PostmarkDB.setPref(SORT_PREF_KEY, JSON.stringify({ key: sortKey, dir: sortDir }));
    } catch (e) { /* 隐私模式忽略 */ }
  }

  function renderSortUI() {
    els.sortSel.innerHTML = MeterStore.SORT_OPTIONS
      .map(o => `<option value="${o.key}">${esc(o.label)}</option>`)
      .join('');
    els.sortSel.value = sortKey;
    const desc = sortDir !== 'asc';
    els.sortDirBtn.textContent = desc ? '↓ 降序' : '↑ 升序';
    els.sortDirBtn.title = desc ? '当前降序，点击切换为升序' : '当前升序，点击切换为降序';
  }

  // ============================================================
  // 列表渲染
  // ============================================================
  /** 搜索范围覆盖列表上的全部字段（含备注与省 / 市 / 县） */
  function haystack(r) {
    return [
      r.meterModel, r.meterNo, r.meterUpperRing, r.meterLowerRing, r.meterHeader,
      r.printOffice, r.notes, r.province, r.city, r.district,
      fmtPrintDate(r.printDate).replace(/-/g, ''),
    ].map(v => String(v || '')).join(' ').toLowerCase();
  }

  // ---- 列表的省 / 市 / 县筛选（与录入表单的三级联动分开，互不干扰） ----
  /** 按当前选中的省重建城市下拉；未选省时清空并禁用 */
  function populateFilterCities() {
    const sel = els.fCityFilter;
    if (!sel) return;
    const provName = els.fProvinceFilter ? els.fProvinceFilter.value : '';
    const cities = provName ? PostmarkData.getProvinceCityNames(provName) : [];
    sel.innerHTML = '<option value="">全部城市</option>';
    cities.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      sel.appendChild(opt);
    });
    sel.disabled = !provName;
    // 换省后原来的市可能不在新列表里，此时退回「全部城市」
    if (filterCity && cities.includes(filterCity)) sel.value = filterCity;
    else filterCity = '';
  }

  /** 按当前选中的市重建区县下拉；未选市时清空并禁用 */
  function populateFilterDistricts() {
    const sel = els.fDistrictFilter;
    if (!sel) return;
    const cityName = els.fCityFilter ? els.fCityFilter.value : '';
    const dists = cityName ? PostmarkData.getDistricts(cityName) : [];
    sel.innerHTML = '<option value="">全部区县</option>';
    dists.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d;
      opt.textContent = d;
      sel.appendChild(opt);
    });
    sel.disabled = !cityName;
    if (filterDistrict && dists.includes(filterDistrict)) sel.value = filterDistrict;
    else filterDistrict = '';
  }

  /** 进入本页时把省下拉填满，再按已有筛选逐级还原市 / 县 */
  function populateFilterProvinces() {
    const sel = els.fProvinceFilter;
    if (!sel) return;
    sel.innerHTML = '<option value="">全部省份</option>';
    PostmarkData.getAllProvinces().forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.name;
      opt.textContent = p.name;
      sel.appendChild(opt);
    });
    sel.value = filterProvince || '';
    populateFilterCities();
    populateFilterDistricts();
  }

  /** 是否有任何筛选条件（关键字或行政区） */
  function hasActiveFilter(term) {
    return !!(term || filterProvince || filterCity || filterDistrict);
  }

  function currentList() {
    const term = searchTerm.trim().toLowerCase();
    let list = MeterStore.getSorted(sortKey, sortDir);
    if (filterProvince) list = list.filter(r => r.province === filterProvince);
    if (filterCity) list = list.filter(r => r.city === filterCity);
    if (filterDistrict) list = list.filter(r => r.district === filterDistrict);
    if (term) list = list.filter(r => haystack(r).includes(term));
    return list;
  }

  /** 打印网点单元格：主行网点名称 + 浅色行政区辅行（直辖市同名部分不重复显示） */
  function officeCell(r) {
    const name = esc(r.printOffice) || '-';
    const parts = [r.province, r.city, r.district].filter(Boolean)
      .filter((p, i, arr) => p !== arr[i - 1]);
    const loc = parts.join(' ');
    return loc ? `${name}<span class="meter-office-loc">${esc(loc)}</span>` : name;
  }

  function render() {
    if (!els) cacheEls();
    const list = currentList();
    const total = MeterStore.count();
    const term = searchTerm.trim();

    // 总数由分页条统一显示，这里只补筛选结果数；无筛选时留空
    // （`.records-pager-meta > span:empty` 会把它收起）。
    els.count.textContent = hasActiveFilter(term)
      ? `筛选出 ${list.length} / 共 ${total} 条`
      : '';

    if (list.length === 0) {
      els.tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--text-5);padding:20px;">${
        total === 0 ? '暂无邮资机戳，可点「+ 新增」录入' : '没有匹配的记录'
      }</td></tr>`;
      renderPager(1, 1, 0);
      return;
    }

    const totalPages = Math.max(1, Math.ceil(list.length / METER_PAGE_SIZE));
    if (pageNo > totalPages) pageNo = totalPages;
    if (pageNo < 1) pageNo = 1;
    const start = (pageNo - 1) * METER_PAGE_SIZE;
    const pageRows = list.slice(start, start + METER_PAGE_SIZE);

    els.tbody.innerHTML = pageRows.map(r => `
      <tr>
        <td>${esc(r.meterModel) || '-'}</td>
        <td>${esc(r.meterNo) || '-'}</td>
        <td>${esc(r.meterUpperRing) || '-'}</td>
        <td>${esc(r.meterLowerRing) || '-'}</td>
        <td>${esc(r.meterHeader) || '-'}</td>
        <td>${fmtPrintDate(r.printDate)}</td>
        <td>${officeCell(r)}</td>
        <td class="rec-actions">
          <button type="button" class="btn-detail" data-id="${r.id}">详情</button>
          <button type="button" class="btn-edit" data-id="${r.id}">编辑</button>
          <button type="button" class="btn-del" data-id="${r.id}">删除</button>
        </td>
      </tr>
    `).join('');

    els.tbody.querySelectorAll('.btn-detail').forEach(btn => {
      btn.addEventListener('click', () => openDetail(btn.dataset.id));
    });
    els.tbody.querySelectorAll('.btn-edit').forEach(btn => {
      btn.addEventListener('click', () => openForm(MeterStore.getById(btn.dataset.id)));
    });
    els.tbody.querySelectorAll('.btn-del').forEach(btn => {
      btn.addEventListener('click', async () => {
        const rec = MeterStore.getById(btn.dataset.id);
        if (!rec) return;
        const label = rec.meterNo || rec.meterModel || rec.printOffice || '该邮资机戳';
        if (await Dialog.confirm(`确定删除「${label}」？\n\n会先移入回收站，30 天内可在「数据安全 → 回收站」恢复。`)) {
          MeterStore.remove(btn.dataset.id);
        }
      });
    });

    renderPager(pageNo, totalPages, list.length);
    if (els.tbodyScroll) els.tbodyScroll.scrollTop = 0;
  }

  /** 底部分页信息与上一页 / 下一页按钮 */
  function renderPager(page, totalPages, total) {
    if (!els || !els.pager) return;
    if (!total) {
      els.pager.hidden = true;
      return;
    }
    els.pager.hidden = false;
    if (els.pagerInfo) {
      els.pagerInfo.textContent = `第 ${page} / ${totalPages} 页 · 共 ${total} 条`;
    }
    if (els.pagerPrev) els.pagerPrev.disabled = page <= 1;
    if (els.pagerNext) els.pagerNext.disabled = page >= totalPages;
  }

  // ============================================================
  // 邮资机戳图片
  // ============================================================
  // 与「日戳图片」同一套约定：文件由服务端写到 images/<子目录>/，
  // 记录里只存相对路径；上传后立即落盘，点「保存」时才把路径写进 photos。

  function savedFileName(relPath) {
    const s = String(relPath == null ? '' : relPath);
    const i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }

  /** 编辑已保存的记录时按记录 ID 归档；新增记录（还没 ID）落到 _unfiled */
  function meterPhotoSubdir() {
    const id = els && els.fId ? els.fId.value : '';
    return id ? `meter_${id}` : '';
  }

  function updateMeterPhotoCount() {
    if (!els || !els.photoCount) return;
    els.photoCount.textContent = meterPhotos.length
      ? `已保存 ${meterPhotos.length} 张`
      : '';
  }

  function renderMeterPhotos() {
    if (!els || !els.photoList) return;
    els.photoList.innerHTML = '';

    meterPhotos.forEach((relPath) => {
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
        const i = meterPhotos.indexOf(relPath);
        if (i >= 0) meterPhotos.splice(i, 1);
        renderMeterPhotos();
      });

      thumb.append(img, bar, del);
      els.photoList.appendChild(thumb);
    });

    updateMeterPhotoCount();
  }

  /** 直接保存一张图片（不进入编辑器），失败时提示并返回 null */
  async function uploadMeterPhoto(file) {
    if (typeof ImageUpload === 'undefined') {
      await Dialog.alert('图片上传模块未加载，请刷新页面后重试。');
      return null;
    }
    try {
      return await ImageUpload.save(file, {
        record: {
          cancelDate: getPrintDateValue(),
          postOffice: els.fOffice.value.trim(),
        },
        subdir: meterPhotoSubdir(),
        index: meterPhotos.length + 1,
      });
    } catch (err) {
      await Dialog.alert((err && err.message) || '图片上传失败。');
      return null;
    }
  }

  async function handleMeterFilesPicked(fileList) {
    const files = Array.from(fileList || []);
    for (const file of files) {
      const result = await uploadMeterPhoto(file);
      // 上传期间表单可能已被关闭：不要再把路径塞进下一次录入
      if (!formOpen) return;
      if (!result) continue;
      meterPhotos.push(result.relPath);
      renderMeterPhotos();
    }
  }

  // ============================================================
  // 新增 / 编辑表单
  // ============================================================
  function openForm(rec) {
    if (!els) cacheEls();
    const isEdit = !!rec;
    els.formTitle.textContent = isEdit ? '编辑邮资机戳' : '新增邮资机戳';
    els.fId.value = isEdit ? rec.id : '';

    // 省 → 市 → 县：逐级回填（历史记录里的行政区名可能已不在参考表里，setSelectValue 会兜住）
    setSelectValue(els.fProvince, isEdit ? rec.province : '');
    updateCities();
    setSelectValue(els.fCity, isEdit ? rec.city : '');
    updateDistricts();
    setDistrictValue(isEdit ? rec.district : '');

    els.fOffice.value = isEdit ? rec.printOffice : '';
    els.fOfficeCode.value = isEdit ? (rec.officeCode || '') : '';
    officeId = isEdit ? (rec.officeId || '') : '';
    els.fModel.value = isEdit ? rec.meterModel : '';
    els.fNo.value = isEdit ? rec.meterNo : '';
    els.fUpper.value = isEdit ? rec.meterUpperRing : '';
    els.fLower.value = isEdit ? rec.meterLowerRing : '';
    els.fHeader.value = isEdit ? rec.meterHeader : '';
    els.fNotes.value = isEdit ? rec.notes : '';
    if (typeof Markdown !== 'undefined') Markdown.refresh(els.fNotes);
    meterPhotos = isEdit && Array.isArray(rec.photos) ? rec.photos.slice() : [];
    renderMeterPhotos();
    hideSuggestions();

    // 打印日期：编辑时回填已存值，新增时默认今天 + 当前小时（与「录入日戳」一致）
    if (isEdit && rec.printDate) {
      setPrintDateValue(rec.printDate);
    } else {
      const n = new Date();
      setDate(n.getFullYear(), n.getMonth() + 1, n.getDate(), true);
      populateHourSelect(pad2(n.getHours()));
    }

    formOpen = true;
    els.overlay.classList.add('active');
    document.body.style.overflow = 'hidden';
    // 聚焦网点名称：已选省 / 市时顺手把候选列出来
    setTimeout(() => { els.fOffice.focus(); refreshSuggestions(); }, 50);
  }

  /** @returns {boolean} 是否真的关掉了一个打开中的表单（供 Esc 处理判断） */
  function closeForm() {
    if (!formOpen) return false;
    formOpen = false;
    officeId = '';
    closeCalendar();
    hideSuggestions();
    meterPhotos = [];
    renderMeterPhotos();
    els.overlay.classList.remove('active');
    document.body.style.overflow = '';
    return true;
  }

  async function submitForm(e) {
    if (e) e.preventDefault();
    const prov = els.fProvince.value;
    const city = els.fCity.value;
    const district = getDistrictValue().trim();
    const printOffice = els.fOffice.value.trim();
    const code = els.fOfficeCode.value.replace(/\s+/g, '');

    if (!prov) { await Dialog.alert('请选择省/自治区/直辖市'); return; }
    if (!city) { await Dialog.alert('请选择市'); return; }
    if (!printOffice) {
      await Dialog.alert('请填写打印网点');
      els.fOffice.focus();
      return;
    }
    if (!/^\d{8}$/.test(code)) {
      await Dialog.alert('请填写 8 位机构号（网点编号）。');
      els.fOfficeCode.focus();
      return;
    }

    // 找到或建立网点关联（机构号唯一；已存在则复用原 id）
    let office = null;
    if (typeof OfficeLinks !== 'undefined') {
      office = officeId ? OfficeLinks.getById(officeId) : null;
      if (!office) office = OfficeLinks.getByCode(code);
      if (!office) {
        office = OfficeLinks.add({ code, name: printOffice, province: prov, city, district });
        if (!office) { await Dialog.alert('网点关联保存失败：机构号可能已存在或无效。'); return; }
      }
    }

    const data = {
      province: prov,
      city,
      district,
      printOffice,
      officeId: office ? office.id : '',
      officeCode: office ? (office.code || code) : code,
      officeName: office ? (office.name || printOffice) : printOffice,
      meterModel: els.fModel.value.trim(),
      meterNo: els.fNo.value.trim(),
      meterUpperRing: els.fUpper.value.trim(),
      meterLowerRing: els.fLower.value.trim(),
      meterHeader: els.fHeader.value.trim(),
      printDate: getPrintDateValue(),
      notes: els.fNotes.value.trim(),
      photos: meterPhotos.slice(),
    };

    const id = els.fId.value;
    if (id) {
      const rec = MeterStore.getById(id);
      if (!rec) { closeForm(); await Dialog.alert('该记录已不存在，可能已被删除'); return; }
      // 移植来源等辅助字段原样保留，不在表单里出现
      MeterStore.update(id, data);
    } else {
      // 新增后回到第 1 页，避免新记录落在看不到的页码
      pageNo = 1;
      MeterStore.add(data);
    }

    // P2-03：保存后把本记录图片登记到 ImageLinks 并关联网点（网点解析不到则跳过；已存在则不覆盖）。
    // 邮资机戳图片统一归 kind=meter。
    if (office && office.id && typeof ImageLinks !== 'undefined' && typeof ImageLinks.add === 'function') {
      meterPhotos.forEach((relPath) => {
        const p = String(relPath || '').trim();
        if (!p) return;
        ImageLinks.add({
          relPath: p,
          name: p.split('/').pop() || p,
          officeId: office.id,
          officeCode: office.code || '',
          officeName: office.name || printOffice,
          kind: 'meter',
          stampKind: '',
        });
      });
    }

    closeForm();
  }

  // ============================================================
  // 导出 / 导入 JSON
  // ============================================================
  async function handleExport() {
    const data = MeterStore.getAll();
    if (data.length === 0) { await Dialog.alert('暂无数据可导出'); return; }
    return ExportUtils.downloadJson(`postmark-meter-stamps-${new Date().toISOString().slice(0, 10)}.json`, data);
  }

  /** Excel 导出：与列表业务列一致，按当前筛选和排序导出全部匹配记录（不只当前页） */
  async function handleExportExcel() {
    const data = currentList();
    if (data.length === 0) { await Dialog.alert('暂无数据可导出'); return; }
    if (typeof ExportUtils === 'undefined') { await Dialog.alert('导出组件未加载，请刷新页面'); return; }
    try {
      const headers = ['型号', '编号', '上环', '下环', '表头', '打印日期', '打印网点'];
      // 编号等字段一律以字符串传入，由导出服务写作文本，保留前导零
      const rows = data.map(r => [
        String(r.meterModel || ''), String(r.meterNo || ''),
        String(r.meterUpperRing || ''), String(r.meterLowerRing || ''), String(r.meterHeader || ''),
        fmtPrintDateText(r.printDate), String(r.printOffice || ''),
      ]);
      await ExportUtils.downloadXlsx(
        `邮资机戳-${ExportUtils.fileDate()}.xlsx`,
        '邮资机戳',
        headers,
        rows
      );
    } catch (e) {
      await Dialog.alert('导出 Excel 失败: ' + e.message);
    }
  }

  async function handleImportFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = ''; // 重置 input，便于再次选择同一个文件
    try {
      const list = await ExportUtils.importFile('json', file);
      if (!Array.isArray(list)) throw new Error('格式错误：应为记录数组');
      let imported = 0;
      // 导入后回到第 1 页，新记录不至于落在当前看不到的页码
      pageNo = 1;
      list.forEach(r => {
        if (!r || typeof r !== 'object') return;
        // 至少要有一个能认出来的字段，避免把无关 JSON 灌进来
        if (!MeterStore.FIELDS.some(f => r[f])) return;
        MeterStore.add(r);
        imported++;
      });
      await Dialog.alert(`成功导入 ${imported} 条记录`);
    } catch (err) {
      await Dialog.alert('导入失败: ' + err.message);
    }
  }

  // ============================================================
  // 初始化
  // ============================================================
  function init() {
    cacheEls();
    if (!els.page) return;

    if (typeof Markdown !== 'undefined') Markdown.preview(els.fNotes);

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
    populateProvinces();
    updateCities();
    populateFilterProvinces();

    els.search.addEventListener('input', () => {
      searchTerm = els.search.value;
      pageNo = 1;
      render();
    });
    // 列表的省 → 市 → 县筛选
    if (els.fProvinceFilter) {
      els.fProvinceFilter.addEventListener('change', () => {
        filterProvince = els.fProvinceFilter.value;
        filterCity = '';
        filterDistrict = '';
        populateFilterCities();
        populateFilterDistricts();
        pageNo = 1;
        render();
      });
    }
    if (els.fCityFilter) {
      els.fCityFilter.addEventListener('change', () => {
        filterCity = els.fCityFilter.value;
        filterDistrict = '';
        populateFilterDistricts();
        pageNo = 1;
        render();
      });
    }
    if (els.fDistrictFilter) {
      els.fDistrictFilter.addEventListener('change', () => {
        filterDistrict = els.fDistrictFilter.value;
        pageNo = 1;
        render();
      });
    }
    els.sortSel.addEventListener('change', () => {
      sortKey = els.sortSel.value;
      saveSortPref();
      pageNo = 1;
      render();
    });
    els.sortDirBtn.addEventListener('click', () => {
      sortDir = sortDir === 'asc' ? 'desc' : 'asc';
      saveSortPref();
      renderSortUI();
      pageNo = 1;
      render();
    });

    // 底部分页：上一页 / 下一页
    if (els.pagerPrev) {
      els.pagerPrev.addEventListener('click', () => {
        if (pageNo <= 1) return;
        pageNo--;
        render();
      });
    }
    if (els.pagerNext) {
      els.pagerNext.addEventListener('click', () => {
        const totalPages = Math.max(1, Math.ceil(currentList().length / METER_PAGE_SIZE));
        if (pageNo >= totalPages) return;
        pageNo++;
        render();
      });
    }

    els.addBtn.addEventListener('click', () => openForm(null));
    els.exportBtn.addEventListener('click', handleExport);
    if (els.exportExcelBtn) els.exportExcelBtn.addEventListener('click', handleExportExcel);
    els.importBtn.addEventListener('click', () => els.importFile.click());
    els.importFile.addEventListener('change', handleImportFile);

    els.form.addEventListener('submit', submitForm);
    $('mf-cancel').addEventListener('click', closeForm);
    $('mf-cancel-top').addEventListener('click', closeForm);
    els.overlay.addEventListener('click', (e) => { if (e.target === els.overlay) closeForm(); });

    // 省 → 市 → 县联动
    els.fProvince.addEventListener('change', () => { updateCities(); refreshSuggestionsIfOpen(); });
    els.fCity.addEventListener('change', () => { updateDistricts(); refreshSuggestionsIfOpen(); });

    // 网点名称 → 候选建议（与「录入日戳」同款交互：300ms 防抖 + 失焦延迟收起）
    els.fOffice.addEventListener('input', () => {
      clearTimeout(officeDebounce);
      officeDebounce = setTimeout(refreshSuggestions, 300);
    });
    els.fOffice.addEventListener('focus', refreshSuggestions);
    els.fOffice.addEventListener('blur', () => { setTimeout(hideSuggestions, 200); });
    // 手动改动机构号：清除已选网点 id，保存时按新机构号重新解析关联
    els.fOfficeCode.addEventListener('input', () => { officeId = ''; });

    // 打印日期：日历弹窗（统一组件，含年历切换）
    els.dateInput.addEventListener('click', toggleCalendar);

    // 邮资机戳图片：选择 / 拖拽后直接上传，不进入编辑器
    if (els.photoAddBtn && els.photoInput) {
      els.photoAddBtn.addEventListener('click', () => els.photoInput.click());
      els.photoInput.addEventListener('change', async function () {
        // FileList 是活对象：先拷贝再清空，否则会连拷贝一起清掉
        const files = Array.from(this.files || []);
        this.value = '';
        await handleMeterFilesPicked(files);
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
        await handleMeterFilesPicked(e.dataTransfer.files);
      });
    }

    // 数据变化（含导入 / 别处改动）时刷新列表
    MeterStore.onChange(() => { if (els.page.style.display !== 'none') render(); });

    render();
  }

  /** 切到本页时调用（app.js） */
  function show() {
    if (!els) cacheEls();
    searchTerm = '';
    els.search.value = '';
    // 与搜索框一样，每次进页都从「全部」开始
    filterProvince = '';
    filterCity = '';
    filterDistrict = '';
    populateFilterProvinces();
    pageNo = 1;
    render();
  }

  window.MeterList = {
    show: () => show(),
    render: () => render(),
    openForm: (rec) => openForm(rec || null),
    closeForm: () => closeForm(),
    setSort: (key, dir) => {
      if (key) sortKey = key;
      if (dir) sortDir = dir === 'asc' ? 'asc' : 'desc';
      saveSortPref();
      if (els) { renderSortUI(); render(); }
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
