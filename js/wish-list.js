/**
 * 愿望清单 — 页面、列表与录入界面
 * ================================
 * 依赖: WishStore（数据）、Dialog（index.html 内联）、CalendarPopup、Markdown、
 *       MailStore / RecordStore（关联对象查询）、ExportUtils（地址标签）、EntryForm（建日戳）
 *
 * 记录打算去信求戳的邮局：名称、地址、邮编、求戳内容、状态、
 * 寄出 / 收到日期与备注。列表可按状态筛选、按要素排序、关键字搜索；
 * 行内可直接标记「已寄 / 已回」，日期为空时自动补当天。
 *
 * 求戳闭环（与 mailstore / store 通过 id 关联，不复制内容）：
 *   - 行内「寄信」→ app.js 切到「待发」并预填邮件表单，保存后回写 mailId；
 *   - 行内「建日戳」→ 预填录入表单，保存后回写 recordId 并标记已回；
 *   - 勾选后批量改状态 / 删除；待寄 >30 天、已寄 >60 天计入超期；
 *   - 可按当前筛选或勾选项导出 CSV / Excel 地址标签。
 *
 * 对外接口（app.js 使用）: window.WishList
 */
(function () {

  const $ = (id) => document.getElementById(id);
  const pad2 = (n) => String(n).padStart(2, '0');

  /** 排序偏好的存储键（界面偏好，不进记录） */
  const SORT_PREF_KEY = 'postmark_wish_sort';

  const DATE_LABELS = {
    sendDate: '寄出日期',
    replyDate: '收到日期',
  };

  let els = null;
  let formOpen = false;
  let detailOpen = false;
  let searchTerm = '';
  let statusFilter = '';
  let detailId = '';

  /** 只看超期（待寄 > 30 天 / 已寄 > 60 天） */
  let overdueOnly = false;
  /** 批量操作勾选的愿望 id（跨筛选保留，删除 / 批量改状态后清空） */
  let selected = new Set();

  /** 每页展示的愿望条数 */
  const WISH_PAGE_SIZE = 20;
  /** 当前页码（1 起）；搜索 / 筛选 / 排序变化时回到第 1 页 */
  let pageNo = 1;
  let fitRaf = 0;
  let fitObserver = null;

  /** 排序要素与方向（默认：录入时间新的在前） */
  let sortKey = 'createdAt';
  let sortDir = 'desc';

  /** 两个日期字段的当前值（''=未填），提交时一并入库 */
  let dates = { sendDate: '', replyDate: '' };
  /** 日历面板正在编辑的字段（key） */
  let activeDateKey = 'sendDate';
  /** 统一日历组件实例 */
  let cal = null;

  /** 本地网点库候选：防抖计时器 / 当前候选 / 打开表单时抑制一次 focus 搜索 */
  let poDebounceTimer = null;
  let poBlurTimer = null;
  let poMatches = [];
  let poSuppressFocusSearch = false;

  function cacheEls() {
    els = {
      page: $('wishlist-page'),
      count: $('wish-count'),
      search: $('f-wish-search'),
      statusFilter: $('f-wish-status-filter'),
      sortSel: $('f-wish-sort'),
      sortDirBtn: $('btn-wish-sort-dir'),
      addBtn: $('btn-wish-add'),
      exportBtn: $('btn-wish-export'),
      overdueBtn: $('btn-wish-overdue'),
      checkAll: $('wish-check-all'),
      batchBar: $('wish-batch-bar'),
      batchCount: $('wish-batch-count'),
      tbody: $('wish-tbody'),
      tableWrap: $('wish-table-wrap'),
      empty: $('wish-empty'),
      pager: $('wish-pager'),
      pagerInfo: $('wish-pager-info'),
      pagerPrev: $('btn-wish-prev'),
      pagerNext: $('btn-wish-next'),
      overlay: $('wish-form-overlay'),
      form: $('wish-form'),
      formTitle: $('wish-form-title'),
      fId: $('wish-id'),
      fProvince: $('wish-province'),
      fCity: $('wish-city'),
      fDistrict: $('wish-district'),
      fName: $('wish-name'),
      fPostal: $('wish-postal-code'),
      fAddress: $('wish-address'),
      poSuggestions: $('wish-po-suggestions'),
      matchHint: $('wish-match-hint'),
      fStatus: $('wish-status'),
      fContent: $('wish-content'),
      fNotes: $('wish-notes'),
      calPopup: $('wish-cal-popup'),
      calLabel: $('wish-cal-label'),
      calTitle: $('wish-cal-title'),
      calGrid: $('wish-cal-grid'),
      calPrev: $('wish-cal-prev'),
      calNext: $('wish-cal-next'),
      calToday: $('wish-cal-today'),
      calClear: $('wish-cal-clear'),
      detailOverlay: $('wish-detail-overlay'),
      detailTitle: $('wish-detail-title'),
      detailName: $('wish-detail-name'),
      detailStatus: $('wish-detail-status'),
      detailRegion: $('wish-detail-region'),
      detailAddress: $('wish-detail-address'),
      detailPostal: $('wish-detail-postal'),
      detailSend: $('wish-detail-send'),
      detailReply: $('wish-detail-reply'),
      detailContent: $('wish-detail-content'),
      detailNotes: $('wish-detail-notes'),
      detailMail: $('wish-detail-mail'),
      detailRecord: $('wish-detail-record'),
      detailMailBtn: $('wish-detail-mail-btn'),
      detailRecordBtn: $('wish-detail-record-btn'),
      detailMeta: $('wish-detail-meta'),
    };
    els.dateInputs = Array.from(document.querySelectorAll('#wish-form .wish-date-input'));
    els.dateTexts = {};
    els.dateInputs.forEach(d => { els.dateTexts[d.dataset.field] = d.querySelector('.date-text'); });
  }

  function esc(s) {
    const d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }

  /**
   * 属性值转义。
   * esc() 走的是 textContent → innerHTML，只转 & < >，**不转引号**；
   * 值要塞进 value="..." / title="..." 时必须再转一次，
   * 否则备注里的一个引号就能把属性截断、把后面的内容变成新属性（注入）。
   */
  function escAttr(s) {
    return esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 日期显示：只认 YYYY-MM-DD，其余原样显示（脏数据不至于显示成空白） */
  function fmtDate(v) {
    const s = String(v == null ? '' : v).trim();
    return s || '-';
  }

  /** ISO 时间戳 → 本地 YYYY-MM-DD HH:mm（详情底部的小字） */
  function fmtDateTime(v) {
    if (!v) return '-';
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return String(v);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} `
      + `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function statusBadge(status) {
    const key = WishStore.STATUSES.includes(status) ? status : WishStore.DEFAULT_STATUS;
    return `<span class="wish-status wish-status-${key}">${esc(WishStore.STATUS_LABEL[key])}</span>`;
  }

  // ============================================================
  // 本地网点库匹配（与「录入日戳」共用 PODatabase 的查询）
  // ============================================================

  /** 省 / 市 / 县三级下拉：先填省，再按省填市，再按市填县 */
  function populateSelect(sel, items, placeholder) {
    if (!sel) return;
    sel.innerHTML = '';
    const first = document.createElement('option');
    first.value = '';
    first.textContent = placeholder;
    sel.appendChild(first);
    (Array.isArray(items) ? items : []).forEach((item) => {
      const opt = document.createElement('option');
      opt.value = item;
      opt.textContent = item;
      sel.appendChild(opt);
    });
  }

  /** 给下拉赋值；历史数据里的旧行政区名不在参考表时临时补一个选项，避免编辑时被清空 */
  function setSelectValue(sel, value) {
    if (!sel) return;
    const v = String(value || '');
    if (v && !Array.from(sel.options).some(o => o.value === v)) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      sel.appendChild(opt);
    }
    sel.value = v;
  }

  function ensureProvinceOptions(force) {
    if (!els || !els.fProvince) return;
    if (!force && els.fProvince.options.length > 1) return;
    const provinces = (typeof PostmarkData !== 'undefined' && PostmarkData.getAllProvinces)
      ? PostmarkData.getAllProvinces().map(p => p && p.name).filter(Boolean)
      : [];
    populateSelect(els.fProvince, provinces, '全部省份');
  }

  function updateCities(selectedCity) {
    const province = els.fProvince.value;
    const cities = (province && typeof PostmarkData !== 'undefined' && PostmarkData.getProvinceCityNames)
      ? PostmarkData.getProvinceCityNames(province)
      : [];
    populateSelect(els.fCity, cities, '全部城市');
    els.fCity.disabled = !province;
    if (selectedCity) setSelectValue(els.fCity, selectedCity);
    else els.fCity.value = '';
    updateDistricts('');
  }

  function updateDistricts(selectedDistrict) {
    const city = els.fCity.value;
    const districts = (city && typeof PostmarkData !== 'undefined' && PostmarkData.getDistricts)
      ? PostmarkData.getDistricts(city)
      : [];
    populateSelect(els.fDistrict, districts, '全部区县');
    els.fDistrict.disabled = !city;
    if (selectedDistrict) setSelectValue(els.fDistrict, selectedDistrict);
    else els.fDistrict.value = '';
  }

  /** 按记录回填三级下拉；省 / 市 / 县缺失时对应下级保持「全部」 */
  function setRegion(province, city, district) {
    if (!els || !els.fProvince) return;
    setSelectValue(els.fProvince, province || '');
    updateCities(city || '');
    updateDistricts(district || '');
  }

  function poGetFilter() {
    const filter = {};
    if (els.fProvince.value) filter.province = els.fProvince.value;
    if (els.fCity.value) filter.city = els.fCity.value;
    return filter;
  }

  function poGetDistrict() {
    return els.fDistrict.value || '';
  }

  /** 省市县变化后，按当前名称 / 邮编重新查一次候选 */
  function rerunPOSearch() {
    clearTimeout(poDebounceTimer);
    clearTimeout(poBlurTimer);
    clearMatchHint();
    const q = els.fName.value.trim();
    if (q.length >= 2) {
      poSearchByName(q);
      return;
    }
    const code = els.fPostal.value.trim();
    if (/^\d{6}$/.test(code)) {
      poAutoFillByCode(code);
    } else {
      hidePOSuggestions();
    }
  }

  /** 建议项里的行政区文本（直辖市的「市」存的是区县，显示前映射成记录口径） */
  function poLocationText(record) {
    if (!record) return '';
    const province = record.province || '';
    const city = (typeof PostmarkData !== 'undefined' && PostmarkData.normalizeMunicipalityCity)
      ? PostmarkData.normalizeMunicipalityCity(province, record.city)
      : (record.city || '');
    const parts = [province, city, record.district]
      .map(v => String(v || '').trim())
      .filter(Boolean);
    return parts.filter((p, i) => p !== parts[i - 1]).join(' / ');
  }

  /** 参考库地址；SPB 没有地址时退到「省 + 市 + 区」 */
  function poAddressText(record) {
    if (!record) return '';
    const direct = String(record.address || '').trim();
    if (direct) return direct;
    const parts = [record.province, record.city, record.district]
      .map(v => String(v || '').trim())
      .filter(Boolean);
    return parts.filter((p, i) => p !== parts[i - 1]).join('');
  }

  function showMatchHint(text, kind) {
    if (!els || !els.matchHint) return;
    if (!text) {
      els.matchHint.textContent = '';
      els.matchHint.style.display = 'none';
      return;
    }
    els.matchHint.textContent = text;
    els.matchHint.className = 'form-group-hint wish-match-hint' + (kind ? ` is-${kind}` : '');
    els.matchHint.style.display = 'block';
  }

  function clearMatchHint() {
    showMatchHint('', '');
  }

  function hidePOSuggestions() {
    clearTimeout(poDebounceTimer);
    clearTimeout(poBlurTimer);
    poMatches = [];
    if (els && els.poSuggestions) {
      els.poSuggestions.style.display = 'none';
      els.poSuggestions.innerHTML = '';
    }
  }

  /**
   * POST / SPB 两源可能有同名同邮编的重复网点。
   * 合并同一条，优先保留带详细地址的那条（SPB 通常没有地址）。
   */
  function dedupePOMatches(matches) {
    const map = new Map();
    (Array.isArray(matches) ? matches : []).forEach((m) => {
      if (!m) return;
      const city = (typeof PostmarkData !== 'undefined' && PostmarkData.normalizeMunicipalityCity)
        ? PostmarkData.normalizeMunicipalityCity(m.province, m.city)
        : m.city;
      const key = [m.province, city, m.district, m.name, m.postalCode]
        .map(v => String(v || '').trim())
        .join('|');
      const prev = map.get(key);
      const hasAddress = Boolean(String(m.address || '').trim());
      const prevHasAddress = Boolean(prev && String(prev.address || '').trim());
      if (!prev || (!prevHasAddress && hasAddress)) map.set(key, m);
    });
    return Array.from(map.values());
  }

  /** 展示 / 填入用的干净网点名：剥掉状态括注；PODatabase 不可用时原样返回 */
  function poCleanOfficeName(name) {
    return (typeof PODatabase !== 'undefined' && typeof PODatabase.cleanOfficeName === 'function')
      ? PODatabase.cleanOfficeName(name)
      : String(name == null ? '' : name);
  }

  /** 候选面板：名称 / 邮编 / 行政区，mousedown 选中（避免 blur 先收起） */
  function showPOSuggestions(matches, headerText) {
    if (!els || !els.poSuggestions) return;
    clearTimeout(poBlurTimer);
    poMatches = (Array.isArray(matches) ? matches : []).slice(0, 8);
    if (poMatches.length === 0) { hidePOSuggestions(); return; }

    els.poSuggestions.innerHTML = `<div class="po-suggestions-header">${esc(headerText || '本地网点库匹配（点击选择并填入地址 / 邮编）：')}</div>`
      + poMatches.map((m, i) => `
        <div class="po-suggestion-item" data-index="${i}">
          <span class="po-si-name">${esc(poCleanOfficeName(m.name))}</span>
          <span class="po-si-code">${esc(m.postalCode || '')}</span>
          <span class="po-si-loc">${esc(poLocationText(m))}</span>
        </div>`).join('');
    els.poSuggestions.style.display = 'block';
  }

  /**
   * 把网点记录填进表单。
   * 默认只补空字段；点击候选时 force 三项，明确选择就以参考库为准。
   * @returns {boolean} 是否发生了填充（用于决定要不要提示）
   */
  function applyPOFill(record, options) {
    if (!record || !els) return false;
    const opts = options || {};
    const forceName = opts.forceName === true;
    const forceAddress = opts.forceAddress === true;
    const forcePostal = opts.forcePostal === true;
    let changed = false;

    if (record.name && (forceName || !els.fName.value.trim())) {
      els.fName.value = poCleanOfficeName(record.name);
      changed = true;
    }

    const hasDetailAddress = Boolean(String(record.address || '').trim());
    const address = poAddressText(record);
    let addressFallback = false;
    if (address && ((hasDetailAddress && forceAddress) || !els.fAddress.value.trim())) {
      els.fAddress.value = address;
      changed = true;
      addressFallback = !hasDetailAddress;
    }

    if (record.postalCode && (forcePostal || !els.fPostal.value.trim())) {
      els.fPostal.value = record.postalCode;
      changed = true;
    }

    // 省 / 市 / 县：点候选时以记录为准；邮编触发时只在三级都为空的情况下回填
    const regionEmpty = !els.fProvince.value && !els.fCity.value && !els.fDistrict.value;
    const forceRegion = opts.forceRegion === true;
    if ((forceRegion || regionEmpty) && (record.province || record.city || record.district)) {
      const city = (typeof PostmarkData !== 'undefined' && PostmarkData.normalizeMunicipalityCity)
        ? PostmarkData.normalizeMunicipalityCity(record.province, record.city)
        : (record.city || '');
      setRegion(record.province || '', city || '', record.district || '');
      changed = true;
    }

    if (forceName || forceAddress || forcePostal) changed = true;

    if (changed) {
      const where = [poLocationText(record), record.postalCode || ''].filter(Boolean).join(' · ')
        || '已选网点';
      if (hasDetailAddress) {
        showMatchHint(`已匹配本地网点库：${where}`, 'ok');
      } else if (addressFallback) {
        showMatchHint(`已匹配本地网点库：${where}；参考库没有详细地址，已填入所在地区，请补充街道门牌`, 'warn');
      } else if (els.fAddress.value.trim()) {
        showMatchHint(`已匹配本地网点库：${where}；参考库没有详细地址，请核对已填地址与邮编`, 'warn');
      } else {
        showMatchHint(`已匹配本地网点库：${where}；参考库没有详细地址，请手动填写街道门牌`, 'warn');
      }
    }
    return changed;
  }

  /** 按名称模糊搜索（与录入日戳同一套 PODatabase.searchByName） */
  function poSearchByName(query) {
    if (typeof PODatabase === 'undefined') { hidePOSuggestions(); return; }
    const q = String(query || '').trim();
    if (q.length < 2) { hidePOSuggestions(); return; }
    if (typeof PODatabase.count === 'function' && PODatabase.count() === 0) {
      hidePOSuggestions();
      showMatchHint('本地网点库尚未加载，请稍后再试或手动填写。', 'warn');
      return;
    }

    const filter = poGetFilter();
    const district = poGetDistrict();
    let matches = [];
    try {
      // search() 支持县/区精确过滤；先按行政区划取出候选，再按名称收窄，
      // 避免 searchByName 的条数上限把所选区县的结果截掉。
      matches = PODatabase.search({
        province: filter.province,
        city: filter.city,
        district,
        limit: 200000,
        includeHistory: false,
      }) || [];
      const qLower = poCleanOfficeName(q).toLowerCase();
      matches = matches.filter(m => String(m.name || '').toLowerCase().includes(qLower));
    } catch (e) {
      matches = [];
    }
    matches = dedupePOMatches(matches);
    if (matches.length === 0) {
      hidePOSuggestions();
      showMatchHint('本地网点库没有匹配项（或不在所选区县），可手动补全地址与邮编。', 'warn');
      return;
    }
    clearMatchHint();
    showPOSuggestions(matches, '本地网点库匹配（点击选择并填入地址 / 邮编）：');
  }

  /** 6 位邮编反查网点（与录入日戳的邮编触发同一套查询） */
  function poAutoFillByCode(code) {
    clearTimeout(poDebounceTimer);
    if (typeof PODatabase === 'undefined') return;
    if (typeof PODatabase.count === 'function' && PODatabase.count() === 0) {
      showMatchHint('本地网点库尚未加载，请稍后再试或手动填写。', 'warn');
      return;
    }
    const c = String(code || '').trim();
    if (!/^\d{6}$/.test(c)) return;

    const filter = poGetFilter();
    const district = poGetDistrict();
    let matches = [];
    try { matches = PODatabase.searchByPostalCode(c, filter) || []; } catch (e) { matches = []; }
    if (district) matches = matches.filter(m => String(m.district || '').trim() === district);
    matches = dedupePOMatches(matches);
    if (matches.length === 0) {
      hidePOSuggestions();
      showMatchHint('本地网点库没有匹配该邮编的网点（或不在所选区县），可手动填写地址。', 'warn');
      return;
    }

    // 名称已经填了别的网点时，不用邮编结果覆盖；只给候选 / 提示核对
    const typedName = els.fName.value.trim();
    const matchedName = poCleanOfficeName(matches[0].name).trim() || '未命名网点';
    if (typedName && typedName !== matchedName) {
      if (matches.length > 1) {
        showPOSuggestions(matches, `邮编 ${c} 对应多个网点（点击选择）：`);
      } else {
        hidePOSuggestions();
        showMatchHint(`该邮编对应「${matchedName}」，与当前名称不一致，请核对。`, 'warn');
      }
      return;
    }

    const changed = applyPOFill(matches[0], { forceName: false, forceAddress: false, forcePostal: false });
    if (matches.length > 1) {
      // 多个网点时以候选为准，避免提示让人以为第一个已经定选
      if (changed) clearMatchHint();
      showPOSuggestions(matches, `邮编 ${c} 对应多个网点（点击选择）：`);
    } else {
      hidePOSuggestions();
    }
  }

  // ============================================================
  // 列表
  // ============================================================

  /** 按搜索词 + 状态 + 超期过滤 */
  function currentList() {
    let list = WishStore.getSorted(sortKey, sortDir);
    if (statusFilter) list = list.filter(r => r.status === statusFilter);
    if (overdueOnly) list = list.filter(r => WishStore.overdueInfo(r));

    const term = searchTerm.trim().toLowerCase();
    if (!term) return list;
    return list.filter(r => [
      r.province, r.city, r.district,
      r.name, r.address, r.postalCode, WishStore.requestText(r), r.notes,
      WishStore.STATUS_LABEL[r.status],
      r.sendDate, r.replyDate,
    ].some(v => String(v || '').toLowerCase().includes(term)));
  }

  /** 关联状态小标签（邮件 / 日戳；关联对象已删时给灰字提示） */
  function linkChips(r) {
    const parts = [];
    if (r.mailId) {
      const mail = WishStore.getLinkedMail(r);
      parts.push(mail
        ? `<span class="wish-link-chip is-mail" title="关联邮件：${escAttr(mail.mailNo || '无号码')} · ${escAttr(MailStore.STATUS_LABEL[mail.status] || mail.status)}">✉ ${esc(MailStore.STATUS_LABEL[mail.status] || mail.status)}</span>`
        : '<span class="wish-link-chip is-stale" title="关联的邮件记录已删除">✉ 已删</span>');
    }
    if (r.recordId) {
      const rec = WishStore.getLinkedRecord(r);
      parts.push(rec
        ? `<span class="wish-link-chip is-record" title="关联日戳记录：${escAttr(rec.cancelDate || '未填盖销日期')}">◉ ${esc(rec.cancelDate || '日戳')}</span>`
        : '<span class="wish-link-chip is-stale" title="关联的日戳记录已删除">◉ 已删</span>');
    }
    return parts.length ? `<div class="wish-link-chips">${parts.join('')}</div>` : '';
  }

  /** 批量选择条：已选条数 / 全选状态 */
  function updateBatchBar() {
    if (!els) return;
    const n = selected.size;
    if (els.batchBar) els.batchBar.hidden = n === 0;
    if (els.batchCount) els.batchCount.textContent = `已选 ${n} 条`;
  }

  function fitRows() {
    if (!els || !els.tableWrap || !els.tbody) return;
    if (typeof PanelTable === 'undefined') return;
    PanelTable.fitRows(els.tableWrap, els.tbody, { pageSize: WISH_PAGE_SIZE });
  }

  function scheduleFitRows() {
    if (fitRaf) return;
    fitRaf = requestAnimationFrame(() => {
      fitRaf = 0;
      fitRows();
    });
  }

  function bindRowFit() {
    window.addEventListener('resize', scheduleFitRows);
    if (typeof ResizeObserver !== 'undefined' && els.tableWrap && !fitObserver) {
      fitObserver = new ResizeObserver(scheduleFitRows);
      fitObserver.observe(els.tableWrap);
    }
  }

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

  function render() {
    if (!els) cacheEls();
    if (!els.page) return;

    // 选中项可能已被别处删除：先剔掉不存在的 id
    const allIds = new Set(WishStore.getAll().map(r => r.id));
    Array.from(selected).forEach((id) => { if (!allIds.has(id)) selected.delete(id); });

    const list = currentList();
    const total = WishStore.count();
    const counts = WishStore.countByStatus();
    const stats = WishStore.stats();
    const overdue = stats.overdueTotal;

    if (searchTerm.trim() || statusFilter || overdueOnly) {
      els.count.textContent = `筛选出 ${list.length} / 共 ${total} 条`;
    } else {
      let text = `共 ${total} 条 · 待寄 ${counts.todo} · 已寄 ${counts.sent} · 已回 ${counts.replied}`;
      if (counts.abandoned > 0) text += ` · 放弃 ${counts.abandoned}`;
      els.count.textContent = text;
    }
    if (overdue > 0) els.count.textContent += ` · 超期 ${overdue} 条`;

    if (els.overdueBtn) {
      els.overdueBtn.textContent = `超期 ${overdue}`;
      els.overdueBtn.classList.toggle('is-active', overdueOnly);
      els.overdueBtn.disabled = overdue === 0 && !overdueOnly;
      els.overdueBtn.title = `只看超期：待寄 > ${WishStore.OVERDUE_DAYS.todo} 天 / 已寄 > ${WishStore.OVERDUE_DAYS.sent} 天`;
    }

    if (els.checkAll) {
      els.checkAll.checked = list.length > 0 && list.every(r => selected.has(r.id));
      els.checkAll.indeterminate = list.some(r => selected.has(r.id)) && !els.checkAll.checked;
      els.checkAll.disabled = list.length === 0;
    }

    if (list.length === 0) {
      els.tbody.innerHTML = '';
      if (els.tableWrap) els.tableWrap.hidden = true;
      els.empty.style.display = '';
      els.empty.textContent = total === 0
        ? '暂无愿望清单记录，点「+ 新增」记录要去信求戳的邮局。'
        : (overdueOnly ? '当前没有超期的愿望' : '没有匹配的记录');
      renderPager(1, 1, 0);
      updateBatchBar();
      scheduleFitRows();
      return;
    }
    if (els.tableWrap) els.tableWrap.hidden = false;
    els.empty.style.display = 'none';

    const totalPages = Math.max(1, Math.ceil(list.length / WISH_PAGE_SIZE));
    if (pageNo > totalPages) pageNo = totalPages;
    if (pageNo < 1) pageNo = 1;
    const start = (pageNo - 1) * WISH_PAGE_SIZE;
    const pageRows = list.slice(start, start + WISH_PAGE_SIZE);

    els.tbody.innerHTML = pageRows.map(r => `
      <tr${selected.has(r.id) ? ' class="is-selected"' : ''}>
        <td class="wish-check-col"><input type="checkbox" class="wish-row-check" data-id="${escAttr(r.id)}"${selected.has(r.id) ? ' checked' : ''} title="勾选后可批量改状态 / 删除 / 导出"></td>
        <td class="wish-name-cell">
          <button type="button" class="wish-name-btn" data-detail="${escAttr(r.id)}"
                  title="单击查看完整求戳内容与备注">
            <span class="wish-name-text">${esc(r.name) || '-'}</span>
          </button>
          ${linkChips(r)}
        </td>
        <td class="wish-address-cell" title="${escAttr(r.address)}">${esc(r.address) || '-'}</td>
        <td class="wish-postal">${esc(r.postalCode) || '-'}</td>
        <td class="wish-content-cell" title="${escAttr(WishStore.requestText(r))}">${esc(WishStore.requestText(r)) || '-'}</td>
        <td>${statusBadge(r.status)}${WishStore.overdueInfo(r) ? `<span class="wish-overdue-badge" title="超过 ${WishStore.overdueInfo(r).limit} 天">超期 ${WishStore.overdueInfo(r).days} 天</span>` : ''}</td>
        <td class="wish-date">${esc(fmtDate(r.sendDate))}</td>
        <td class="wish-date">${esc(fmtDate(r.replyDate))}</td>
        <td class="mail-actions">${rowActions(r)}</td>
      </tr>`).join('');

    bindRowEvents();
    renderPager(pageNo, totalPages, list.length);
    updateBatchBar();
    scheduleFitRows();
  }

  /** 行内操作：编辑 / 状态流转 / 邮件 / 日戳 / 删除 */
  function rowActions(r) {
    const btns = [`<button type="button" class="btn-edit" data-act="edit" data-id="${escAttr(r.id)}">编辑</button>`];
    if (r.status === 'todo') {
      btns.push(`<button type="button" class="btn-move" data-act="sent" data-id="${escAttr(r.id)}" title="标记为已寄出">标记已寄</button>`);
    } else if (r.status === 'sent') {
      btns.push(`<button type="button" class="btn-move" data-act="replied" data-id="${escAttr(r.id)}" title="标记为已收到回件">标记已回</button>`);
    }
    const mail = WishStore.getLinkedMail(r);
    btns.push(mail
      ? `<button type="button" class="btn-link" data-act="mail-open" data-id="${escAttr(r.id)}" title="打开关联邮件">邮件</button>`
      : `<button type="button" class="btn-link" data-act="mail-create" data-id="${escAttr(r.id)}" title="按这条愿望生成待发邮件">寄信</button>`);
    const rec = WishStore.getLinkedRecord(r);
    btns.push(rec
      ? `<button type="button" class="btn-link" data-act="record-open" data-id="${escAttr(r.id)}" title="查看关联日戳记录">日戳</button>`
      : `<button type="button" class="btn-link" data-act="record-create" data-id="${escAttr(r.id)}" title="按这条愿望录入日戳（保存后标记已回）">建日戳</button>`);
    btns.push(`<button type="button" class="btn-del" data-act="del" data-id="${escAttr(r.id)}">删除</button>`);
    return btns.join('');
  }

  function bindRowEvents() {
    els.tbody.querySelectorAll('button[data-act]').forEach(btn => {
      btn.addEventListener('click', () => handleAction(btn.dataset.act, btn.dataset.id));
    });
    els.tbody.querySelectorAll('.wish-name-btn').forEach(btn => {
      btn.addEventListener('click', () => openDetail(btn.dataset.detail));
    });
    els.tbody.querySelectorAll('.wish-row-check').forEach(box => {
      box.addEventListener('change', () => {
        const id = box.dataset.id;
        if (box.checked) selected.add(id);
        else selected.delete(id);
        const tr = box.closest('tr');
        if (tr) tr.classList.toggle('is-selected', box.checked);
        if (els.checkAll) {
          const list = currentList();
          const chosen = list.filter(r => selected.has(r.id)).length;
          els.checkAll.checked = list.length > 0 && chosen === list.length;
          els.checkAll.indeterminate = chosen > 0 && chosen < list.length;
        }
        updateBatchBar();
      });
    });
  }

  /** 按愿望生成待发邮件：交给 app.js 切到「待发」并预填 */
  function composeMail(wish) {
    if (!wish) return;
    window.dispatchEvent(new CustomEvent('postmark-compose-mail', { detail: { wishId: wish.id } }));
  }

  /** 按愿望录入日戳：预填网点信息，保存后由 form.js 关联并标记已回 */
  function createRecord(wish) {
    if (!wish) return;
    if (typeof EntryForm === 'undefined' || typeof EntryForm.openPrefill !== 'function') {
      Dialog.alert('录入表单未加载，请刷新页面后重试。');
      return;
    }
    closeDetail();
    EntryForm.openPrefill({
      province: wish.province,
      city: wish.city,
      district: wish.district,
      name: wish.name,
      postalCode: wish.postalCode,
      wishId: wish.id,
    });
  }

  async function handleAction(act, id) {
    const rec = WishStore.getById(id);
    if (!rec) { render(); return; }

    if (act === 'edit') { openForm(rec); return; }
    if (act === 'sent') { markStatus(rec, 'sent'); return; }
    if (act === 'replied') { markStatus(rec, 'replied'); return; }

    if (act === 'mail-create') { composeMail(rec); return; }
    if (act === 'record-create') { createRecord(rec); return; }
    if (act === 'mail-open') {
      const mail = WishStore.getLinkedMail(rec);
      if (!mail) { render(); return; }
      window.dispatchEvent(new CustomEvent('postmark-open-mail', { detail: { id: mail.id } }));
      return;
    }
    if (act === 'record-open') {
      const linked = WishStore.getLinkedRecord(rec);
      if (!linked) { render(); return; }
      if (typeof RecordDetail !== 'undefined' && RecordDetail.open) RecordDetail.open(linked.id);
      return;
    }

    if (act === 'del') {
      const who = rec.name || '该记录';
      if (!(await Dialog.confirm(`确定删除「${who}」？\n\n会先移入回收站，30 天内可在「数据安全 → 回收站」恢复。`))) return;
      WishStore.remove(id);
      selected.delete(id);
    }
  }

  /** 标记已寄 / 已回：日期为空时补当天，已有日期不覆盖 */
  function markStatus(rec, status) {
    const patch = { status };
    if (status === 'sent' && !rec.sendDate) patch.sendDate = todayStr();
    if (status === 'replied' && !rec.replyDate) patch.replyDate = todayStr();
    const updated = WishStore.update(rec.id, patch);
    if (!updated) { render(); return; }
    if (typeof window.showToast === 'function') {
      const label = WishStore.STATUS_LABEL[status] || status;
      window.showToast(`已标记「${rec.name || '该邮局'}」为${label}`, 'success');
    }
  }

  // ============================================================
  // 批量状态 / 导出地址标签
  // ============================================================
  async function applyBatchStatus(status) {
    const ids = Array.from(selected);
    if (ids.length === 0) return;

    if (status === 'delete') {
      if (!(await Dialog.confirm(`确定删除已选的 ${ids.length} 条愿望？\n\n会先移入回收站，30 天内可在「数据安全 → 回收站」恢复。`))) return;
      ids.forEach(id => WishStore.remove(id));
      selected.clear();
      render();
      if (typeof window.showToast === 'function') window.showToast(`已删除 ${ids.length} 条愿望`, 'success');
      return;
    }
    if (!WishStore.STATUSES.includes(status)) return;

    const label = WishStore.STATUS_LABEL[status] || status;
    const n = WishStore.updateMany(ids, (r) => {
      const patch = { status };
      if (status === 'sent' && !r.sendDate) patch.sendDate = todayStr();
      if (status === 'replied' && !r.replyDate) patch.replyDate = todayStr();
      return patch;
    });
    selected.clear();
    render();
    if (typeof window.showToast === 'function') {
      window.showToast(`已把 ${n} 条愿望标记为「${label}」`, 'success');
    }
  }

  /** 导出地址标签：有勾选就导出勾选项，否则导出当前筛选结果 */
  async function exportWishes() {
    if (typeof ExportUtils === 'undefined') {
      Dialog.alert('导出组件未加载，请刷新页面');
      return;
    }
    const all = WishStore.getAll();
    const list = selected.size > 0
      ? all.filter(r => selected.has(r.id))
      : currentList();
    if (list.length === 0) {
      await Dialog.alert('当前没有可导出的愿望');
      return;
    }

    const scope = selected.size > 0 ? `已勾选 ${list.length} 条` : `当前筛选 ${list.length} 条`;
    const choice = await Dialog.choice(
      `把${scope}愿望导出为地址标签（邮编 / 收件邮局 / 地址 / 求戳内容）：`,
      [
        { value: 'xlsx', label: 'Excel (.xlsx)', primary: true },
        { value: 'csv', label: 'CSV (.csv)' },
        { value: 'cancel', label: '取消' },
      ]
    );
    if (!choice || choice === 'cancel') return;

    const headers = ['邮政编码', '收件邮局', '地址', '求戳内容', '状态', '寄出日期', '收到日期', '关联邮件', '关联日戳', '备注'];
    const rows = list.map((r) => {
      const mail = WishStore.getLinkedMail(r);
      const linkedRecord = WishStore.getLinkedRecord(r);
      return [
        r.postalCode || '',
        r.name || '',
        r.address || '',
        WishStore.requestText(r),
        WishStore.STATUS_LABEL[r.status] || r.status || '',
        r.sendDate || '',
        r.replyDate || '',
        mail ? `${mail.mailNo || '无号码'}（${MailStore.STATUS_LABEL[mail.status] || mail.status}）` : '',
        linkedRecord ? `${linkedRecord.cancelDate || '未填日期'} · ${linkedRecord.postOffice || ''}` : '',
        r.notes || '',
      ];
    });

    const name = `求戳地址标签-${ExportUtils.fileDate()}`;
    try {
      if (choice === 'csv') {
        ExportUtils.downloadCsv(`${name}.csv`, headers, rows);
      } else {
        ExportUtils.downloadXlsx(`${name}.xlsx`, '求戳地址标签', headers, rows);
      }
    } catch (e) {
      Dialog.alert('导出失败：' + (e && e.message ? e.message : e));
    }
  }

  // ============================================================
  // 详情弹窗：完整求戳内容 + 备注（列表里只显示摘要）
  // ============================================================
  function openDetail(id) {
    const rec = WishStore.getById(id);
    if (!rec) { render(); return; }

    detailId = rec.id;
    els.detailTitle.textContent = '愿望详情';
    els.detailName.textContent = rec.name || '未命名邮局';
    els.detailStatus.innerHTML = statusBadge(rec.status);
    els.detailRegion.textContent = poLocationText(rec) || '-';
    els.detailAddress.textContent = rec.address || '-';
    els.detailPostal.textContent = rec.postalCode || '-';
    els.detailSend.textContent = fmtDate(rec.sendDate);
    els.detailReply.textContent = fmtDate(rec.replyDate);
    els.detailMeta.textContent = `录入于 ${fmtDateTime(rec.createdAt)} · 最近更新 ${fmtDateTime(rec.updatedAt)}`;

    const mail = WishStore.getLinkedMail(rec);
    const linkedRecord = WishStore.getLinkedRecord(rec);
    els.detailMail.textContent = mail
      ? `${mail.mailNo || '无号码'} · ${MailStore.STATUS_LABEL[mail.status] || mail.status}${mail.sendDate ? ` · ${mail.sendDate}` : ''}`
      : (rec.mailId ? '关联的邮件记录已删除' : '— 还没有生成待发邮件');
    els.detailRecord.textContent = linkedRecord
      ? `盖销 ${linkedRecord.cancelDate || '未填'} · ${linkedRecord.postOffice || '未填名称'}`
      : (rec.recordId ? '关联的日戳记录已删除' : '— 还没有录入回件日戳');
    els.detailMailBtn.textContent = mail ? '查看邮件' : '生成待发邮件';
    els.detailRecordBtn.textContent = linkedRecord ? '查看日戳' : '录入日戳';

    const content = WishStore.requestText(rec);
    els.detailContent.textContent = content || '（未填写求戳内容）';
    els.detailContent.classList.toggle('is-empty', !content);

    const notes = String(rec.notes || '').trim();
    if (notes && typeof Markdown !== 'undefined') {
      els.detailNotes.innerHTML = Markdown.render(notes);
      els.detailNotes.classList.add('md-body');
      els.detailNotes.classList.remove('is-empty');
    } else {
      els.detailNotes.textContent = notes || '（无备注）';
      els.detailNotes.classList.remove('md-body');
      els.detailNotes.classList.toggle('is-empty', !notes);
    }

    detailOpen = true;
    els.detailOverlay.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  /** @returns {boolean} 是否真的关掉了一个打开中的详情弹窗（供 Esc 处理判断） */
  function closeDetail() {
    if (!detailOpen) return false;
    detailOpen = false;
    els.detailOverlay.classList.remove('active');
    if (!formOpen) document.body.style.overflow = '';
    return true;
  }

  // ============================================================
  // 排序
  // ============================================================
  function loadSortPref() {
    try {
      const raw = window.PostmarkDB.getPref(SORT_PREF_KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (p && WishStore.SORT_OPTIONS.some(o => o.key === p.key)) sortKey = p.key;
      if (p && (p.dir === 'asc' || p.dir === 'desc')) sortDir = p.dir;
    } catch (e) { /* 隐私模式 / 脏数据：用默认值 */ }
  }

  function saveSortPref() {
    try { window.PostmarkDB.setPref(SORT_PREF_KEY, JSON.stringify({ key: sortKey, dir: sortDir })); }
    catch (e) { /* 隐私模式忽略 */ }
  }

  function renderSortUI() {
    els.sortSel.innerHTML = WishStore.SORT_OPTIONS
      .map(o => `<option value="${escAttr(o.key)}">${esc(o.label)}</option>`).join('');
    els.sortSel.value = sortKey;
    els.sortDirBtn.textContent = sortDir === 'asc' ? '↑ 升序' : '↓ 降序';
  }

  // ============================================================
  // 日期字段：统一日历组件（js/calendar.js），一个面板服务两个字段
  // ============================================================
  function openCalendar(field, inputEl) {
    activeDateKey = field;
    if (!cal) return;
    const cur = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dates[field] || '');
    cal.open({
      selected: cur ? { y: +cur[1], m: +cur[2], d: +cur[3] } : null,
      anchor: inputEl,
    });
  }

  function closeCalendar() {
    if (cal) cal.close();
  }

  /** 写入某个日期字段（''=清空） */
  function setDate(field, value) {
    dates[field] = value;
    const textEl = els.dateTexts[field];
    if (!textEl) return;
    if (value) {
      textEl.textContent = value;
      textEl.style.color = 'var(--text)';
    } else {
      textEl.textContent = '请选择日期';
      textEl.style.color = '';
    }
  }

  function resetDates(rec) {
    Object.keys(DATE_LABELS).forEach(f => setDate(f, rec && rec[f] ? String(rec[f]) : ''));
  }

  // ============================================================
  // 新增 / 编辑表单
  // ============================================================
  function openForm(rec) {
    if (!els) cacheEls();
    clearTimeout(poDebounceTimer);
    hidePOSuggestions();
    clearMatchHint();

    const isEdit = !!rec;
    ensureProvinceOptions(true);
    els.formTitle.textContent = isEdit ? '编辑愿望' : '新增愿望';
    els.fId.value = isEdit ? rec.id : '';

    const city = isEdit && typeof PostmarkData !== 'undefined' && PostmarkData.normalizeMunicipalityCity
      ? PostmarkData.normalizeMunicipalityCity(rec.province, rec.city)
      : (isEdit ? rec.city : '');
    setRegion(isEdit ? rec.province : '', city, isEdit ? rec.district : '');

    els.fName.value = isEdit ? rec.name : '';
    els.fPostal.value = isEdit ? rec.postalCode : '';
    els.fAddress.value = isEdit ? rec.address : '';
    els.fStatus.value = isEdit && WishStore.STATUSES.includes(rec.status)
      ? rec.status : WishStore.DEFAULT_STATUS;
    els.fContent.value = isEdit ? rec.content : '';
    $('wish-targets').querySelectorAll('input').forEach(box => {
      box.checked = Boolean(rec && rec.targetKinds?.includes(box.value));
    });
    els.fNotes.value = isEdit ? rec.notes : '';
    if (typeof Markdown !== 'undefined') Markdown.refresh(els.fNotes);

    resetDates(isEdit ? rec : null);
    closeCalendar();

    formOpen = true;
    els.overlay.classList.add('active');
    document.body.style.overflow = 'hidden';
    // 打开表单时自动聚焦名称，但不要让这次 focus 立刻弹出候选面板
    poSuppressFocusSearch = true;
    setTimeout(() => {
      if (formOpen) els.fName.focus();
      poSuppressFocusSearch = false;
    }, 50);
  }

  /** @returns {boolean} 是否真的关掉了一个打开中的表单（供 Esc 处理判断） */
  function closeForm() {
    if (!formOpen) return false;
    formOpen = false;
    clearTimeout(poDebounceTimer);
    hidePOSuggestions();
    clearMatchHint();
    poSuppressFocusSearch = false;
    closeCalendar();
    els.overlay.classList.remove('active');
    if (!detailOpen) document.body.style.overflow = '';
    return true;
  }

  /** 校验并落库 */
  async function submitForm(e) {
    if (e) e.preventDefault();

    const id = els.fId.value;
    const name = els.fName.value.trim();
    const address = els.fAddress.value.trim();
    const postalCode = els.fPostal.value.trim();
    const content = els.fContent.value.trim();
    const notes = els.fNotes.value.trim();
    const status = els.fStatus.value;

    if (!name) {
      await Dialog.alert('请填写邮局名称');
      els.fName.focus();
      return;
    }
    if (!address) {
      await Dialog.alert('请填写邮局地址');
      els.fAddress.focus();
      return;
    }

    // 日期先后只提醒，不挡保存（可能是先收到回件、后补录寄出日期）
    if (dates.sendDate && dates.replyDate && dates.replyDate < dates.sendDate) {
      const ok = await Dialog.confirm(
        `收到日期（${dates.replyDate}）早于寄出日期（${dates.sendDate}），仍要保存吗？`
      );
      if (!ok) return;
    }

    const data = {
      province: els.fProvince.value,
      city: els.fCity.value,
      district: els.fDistrict.value,
      name,
      address,
      postalCode,
      content,
      targetKinds: Array.from($('wish-targets').querySelectorAll('input:checked'), box => box.value),
      status,
      sendDate: dates.sendDate,
      replyDate: dates.replyDate,
      notes,
    };

    // 同一网点允许补求另一种戳。仅核对新指定的目标，不阻拦旧愿望修改状态或备注。
    const previous = id && WishStore.getById(id);
    const kept = previous && WishStore.officeKey(previous) === WishStore.officeKey(data)
      ? WishStore.targets(previous) : [];
    const requested = WishStore.targets(data).filter(k => !kept.includes(k));
    if (requested.length) {
      const others = WishStore.officeIndex().find(data).filter(w => w.id !== id);
      const remaining = WishStore.remainingTargets(others, requested);
      const duplicate = requested.filter(k => !remaining.includes(k));
      if (duplicate.length) {
        const labels = duplicate.map(k => WishStore.TARGET_LABEL[k]).join('、');
        await Dialog.alert(`「${name}」已有求取${labels}的愿望，请核对网点和戳种。`);
        return;
      }
    }

    if (id) {
      if (!previous) {
        closeForm();
        await Dialog.alert('该记录已不存在，可能已被删除');
        return;
      }
      WishStore.update(id, data);
    } else {
      WishStore.add(data);
    }
    closeForm();
    if (typeof window.showToast === 'function') window.showToast('已保存愿望', 'success');
  }

  // ============================================================
  // 初始化
  // ============================================================
  function init() {
    cacheEls();
    if (!els.page) return;
    bindRowFit();

    if (typeof Markdown !== 'undefined') Markdown.preview(els.fNotes);

    if (typeof CalendarPopup !== 'undefined' && CalendarPopup && CalendarPopup.create) {
      cal = CalendarPopup.create({
        popup: els.calPopup,
        title: els.calTitle,
        grid: els.calGrid,
        prev: els.calPrev,
        next: els.calNext,
        onOpen: () => {
          els.calLabel.textContent = DATE_LABELS[activeDateKey] || '';
        },
        onPick: (y, m, d) => {
          setDate(activeDateKey, `${y}-${pad2(m)}-${pad2(d)}`);
        },
      });
    }

    ensureProvinceOptions();
    setRegion('', '', '');

    loadSortPref();
    renderSortUI();

    els.search.addEventListener('input', () => {
      searchTerm = els.search.value;
      pageNo = 1;
      render();
    });
    els.statusFilter.addEventListener('change', () => {
      statusFilter = els.statusFilter.value;
      pageNo = 1;
      render();
    });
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

    if (els.overdueBtn) {
      els.overdueBtn.addEventListener('click', () => {
        overdueOnly = !overdueOnly;
        pageNo = 1;
        render();
      });
    }

    if (els.pagerPrev) {
      els.pagerPrev.addEventListener('click', () => {
        if (pageNo <= 1) return;
        pageNo--;
        render();
      });
    }
    if (els.pagerNext) {
      els.pagerNext.addEventListener('click', () => {
        const totalPages = Math.max(1, Math.ceil(currentList().length / WISH_PAGE_SIZE));
        if (pageNo >= totalPages) return;
        pageNo++;
        render();
      });
    }
    $('wish-targets').innerHTML = Object.entries(WishStore.TARGET_LABEL).map(([kind, label]) =>
      `<label class="crawler-check"><input type="checkbox" value="${kind}"> ${label}</label>`).join('');
    $('btn-wish-pick').addEventListener('click', () => WishPicker.open('office'));
    $('btn-wish-gaps').addEventListener('click', () => WishPicker.open('all'));
    if (els.exportBtn) els.exportBtn.addEventListener('click', exportWishes);
    if (els.checkAll) {
      els.checkAll.addEventListener('change', () => {
        if (els.checkAll.checked) currentList().forEach(r => selected.add(r.id));
        else selected.clear();
        render();
      });
    }
    if (els.batchBar) {
      els.batchBar.querySelectorAll('[data-wish-batch]').forEach((btn) => {
        btn.addEventListener('click', () => applyBatchStatus(btn.dataset.wishBatch));
      });
    }
    const batchClear = $('wish-batch-clear');
    if (batchClear) {
      batchClear.addEventListener('click', () => {
        selected.clear();
        render();
      });
    }

    els.addBtn.addEventListener('click', () => openForm(null));

    // 省 / 市 / 县变化：刷新下级下拉，并按当前名称 / 邮编重查候选
    els.fProvince.addEventListener('change', () => {
      updateCities('');
      rerunPOSearch();
    });
    els.fCity.addEventListener('change', () => {
      updateDistricts('');
      rerunPOSearch();
    });
    els.fDistrict.addEventListener('change', rerunPOSearch);

    // 本地网点库匹配：名称模糊搜索 + 6 位邮编反查
    els.fName.addEventListener('input', () => {
      clearTimeout(poDebounceTimer);
      clearMatchHint();
      const q = els.fName.value.trim();
      if (q.length >= 2) {
        poDebounceTimer = setTimeout(() => poSearchByName(q), 280);
      } else {
        hidePOSuggestions();
      }
    });
    els.fName.addEventListener('focus', () => {
      clearTimeout(poBlurTimer);
      if (poSuppressFocusSearch) return;
      const q = els.fName.value.trim();
      if (q.length >= 2) poSearchByName(q);
    });
    els.fName.addEventListener('blur', () => {
      // 延迟收起，给候选面板的 mousedown 留出时间
      clearTimeout(poBlurTimer);
      poBlurTimer = setTimeout(hidePOSuggestions, 200);
    });
    els.fPostal.addEventListener('input', () => {
      clearMatchHint();
      const code = els.fPostal.value.trim();
      if (/^\d{6}$/.test(code)) {
        poAutoFillByCode(code);
      } else {
        hidePOSuggestions();
      }
    });
    els.fAddress.addEventListener('input', clearMatchHint);
    if (els.poSuggestions) {
      els.poSuggestions.addEventListener('mousedown', (e) => {
        const item = e.target.closest('.po-suggestion-item');
        if (!item) return;
        e.preventDefault();   // 别让输入框先失焦，否则候选项会被收起
        const rec = poMatches[Number(item.dataset.index)];
        if (!rec) return;
        applyPOFill(rec, { forceName: true, forceAddress: true, forcePostal: true, forceRegion: true });
        hidePOSuggestions();
      });
    }
    // 邮编触发时候选面板挂在名称框下方，而焦点在邮编框：点其它地方也要收起
    document.addEventListener('mousedown', (e) => {
      if (!els || !els.poSuggestions || els.poSuggestions.style.display !== 'block') return;
      if (els.poSuggestions.contains(e.target)) return;
      if (els.fName.contains(e.target)) return;
      hidePOSuggestions();
    });

    els.form.addEventListener('submit', submitForm);
    $('wish-cancel').addEventListener('click', closeForm);
    $('wish-cancel-top').addEventListener('click', closeForm);
    els.overlay.addEventListener('click', (e) => { if (e.target === els.overlay) closeForm(); });

    // 详情弹窗
    $('wish-detail-close').addEventListener('click', closeDetail);
    $('wish-detail-ok').addEventListener('click', closeDetail);
    if (els.detailMailBtn) {
      els.detailMailBtn.addEventListener('click', () => {
        const rec = WishStore.getById(detailId);
        if (!rec) { closeDetail(); render(); return; }
        const mail = WishStore.getLinkedMail(rec);
        if (mail) window.dispatchEvent(new CustomEvent('postmark-open-mail', { detail: { id: mail.id } }));
        else composeMail(rec);
      });
    }
    if (els.detailRecordBtn) {
      els.detailRecordBtn.addEventListener('click', () => {
        const rec = WishStore.getById(detailId);
        if (!rec) { closeDetail(); render(); return; }
        const linked = WishStore.getLinkedRecord(rec);
        if (linked) {
          closeDetail();
          if (typeof RecordDetail !== 'undefined' && RecordDetail.open) RecordDetail.open(linked.id);
        } else {
          createRecord(rec);
        }
      });
    }
    $('wish-detail-edit').addEventListener('click', () => {
      const rec = WishStore.getById(detailId);
      if (!rec) { closeDetail(); render(); return; }
      closeDetail();
      openForm(rec);
    });
    els.detailOverlay.addEventListener('click', (e) => {
      if (e.target === els.detailOverlay) closeDetail();
    });

    // 日期字段：点哪个框，日历就编辑哪个字段
    els.dateInputs.forEach(d => {
      d.addEventListener('click', () => openCalendar(d.dataset.field, d));
    });
    els.calToday.addEventListener('click', (e) => {
      e.stopPropagation();
      setDate(activeDateKey, todayStr());
      closeCalendar();
    });
    els.calClear.addEventListener('click', (e) => {
      e.stopPropagation();
      setDate(activeDateKey, '');
      closeCalendar();
    });

    // 数据变化（含行内状态流转）时刷新列表
    WishStore.onChange(() => {
      if (els.page && els.page.style.display !== 'none') render();
    });

    render();
  }

  /** 切到本页时调用（app.js） */
  function show() {
    if (!els) cacheEls();
    if (!els.page) return;
    closeDetail();
    // 恢复备份 / 手工改过 localStorage 后，先清掉指向已删邮件或记录的悬空关联
    try { WishStore.reconcile(); } catch (e) { console.warn('[WishList] 关联清理失败:', e); }
    els.search.value = searchTerm;
    els.statusFilter.value = statusFilter;
    render();
  }

  window.WishList = {
    show: () => show(),
    render: () => render(),
    openForm: (rec) => openForm(rec || null),
    closeForm: () => closeForm(),
    closeDetail: () => closeDetail(),
    // 全局搜索命中某条愿望时直接打开详情（按 id 取最新数据）
    openDetail: (id) => openDetail(id),
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
