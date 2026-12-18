/**
 * 数据录入表单 — 模态框
 * ======================
 * 依赖: PostmarkData (data.js), RecordStore (store.js),
 *       ImageUpload (image-upload.js), ImageCore (image.js)
 *
 * 功能:
 *   1. 省/市/县三级联动下拉框
 *   2. 机构号按网点名称查询（11185 网点数据），查到的网点坐标一并写进记录
 *   3. 戳号动态增删（每把日戳单独选材质且材质必选，戳号留空 = 无戳号）
 *   4. 邮资机条件字段
 *   5. 风景/文化日戳条件字段 + 动态名称增删
 *   6. 日戳图片上传 / 保存（ImageUpload 直接落盘，不进入编辑器；支持 Ctrl+V 粘贴截图）
 *   7. 图片戳种类标记（单击缩略图选择，六类戳按颜色区分；另可勾「已停用」备注）
 *   8. 缩略图拖动排序（顺序即记录 photos 字段的顺序）
 */

const EntryForm = (function () {

  // ============================================================
  // 材质选项
  // ============================================================
  const MATERIAL_OPTIONS = [
    '拨轮', '字钉', '回墨', '储墨', '光敏', '其他'
  ];

  // ============================================================
  // 状态
  // ============================================================
  let isEditMode = false;
  let editId = null;
  /** 机构号是否由用户手填（手填值不被名称查询覆盖） */
  let instCodeManual = false;
  /** 名称查询的请求序号：异步返回时只认最后一次 */
  let instLookupToken = 0;
  /** 最近一次名称查询的结果，用于机构号下方的小字提示 */
  let instLookupState = null;
  /**
   * 本次录入拿到的 11185 网点坐标：{ code, latitude, longitude, checkedAt }。
   * 坐标不在表单里显示（属于内部数据，用「地图定位」维护），
   * 查询成功时静默记下，保存时随记录写入；code 用来确认坐标还对得上这条记录。
   */
  let formCoords = null;
  /**
   * 从愿望清单「建日戳」进来时带上的愿望 id。
   * 保存成功后由 linkWishAfterSave() 关联记录并标记已回；只在本次新建生效。
   */
  let pendingWishId = '';

  // ============================================================
  // DOM 引用 (初始化时设置)
  // ============================================================
  let dom = {};
  let els = {};

  function cacheDoms() {
    const districtContainer = document.getElementById('f-district-container');
    dom = {
      overlay:      document.getElementById('form-overlay'),
      form:         document.getElementById('entry-form'),
      title:        document.getElementById('form-title'),
      province:     document.getElementById('f-province'),
      city:         document.getElementById('f-city'),
      districtContainer,
      district:     districtContainer ? districtContainer.querySelector('#f-district') || districtContainer.querySelector('input, select') : null,
      postOffice:   document.getElementById('f-postoffice'),
      postalCode:   document.getElementById('f-postalcode'),
      postalCodeHint: document.getElementById('f-postalcode-hint'),
      instCode:     document.getElementById('f-instcode'),
      instCodeHint: document.getElementById('f-instcode-hint'),
      status:     document.getElementById('f-status'),
      statusHint: document.getElementById('f-status-hint'),
      dateInput:    document.getElementById('date-input'),
      dateText:     document.getElementById('date-text'),
      calPopup:     document.getElementById('cal-popup'),
      calGrid:      document.getElementById('cal-grid'),
      calTitle:     document.getElementById('cal-title'),
      calPrev:      document.getElementById('cal-prev'),
      calNext:      document.getElementById('cal-next'),
      cancelDateHour: document.getElementById('f-canceldate-hour'),
      stampList:    document.getElementById('f-stamp-list'),
      addStampBtn:  document.getElementById('f-add-stamp'),
      hasMeter:     document.getElementById('f-has-meter'),
      meterFields:  document.getElementById('f-meter-fields'),
      meterModel:   document.getElementById('f-meter-model'),
      meterNo:      document.getElementById('f-meter-no'),
      meterHeader:  document.getElementById('f-meter-header'),
      meterLower:   document.getElementById('f-meter-lower'),
      hasScenic:    document.getElementById('f-has-scenic'),
      scenicFields: document.getElementById('f-scenic-fields'),
      scenicList:   document.getElementById('f-scenic-list'),
      addScenicBtn: document.getElementById('f-add-scenic'),
      notes:        document.getElementById('f-notes'),
      photoArea:    document.getElementById('f-photo-area'),
      photoList:    document.getElementById('f-photo-list'),
      photoAddBtn:  document.getElementById('f-photo-add'),
      photoInput:   document.getElementById('f-photo-input'),
      photoCount:   document.getElementById('f-photo-count'),
      submitBtn:    document.getElementById('f-submit'),
      submitContinueBtn: document.getElementById('f-submit-continue'),
      cancelBtn:    document.getElementById('f-cancel'),
      copyLastBtn:  document.getElementById('f-copy-last'),
      recentBtn:    document.getElementById('f-recent-office'),
      recentList:   document.getElementById('f-recent-list'),
      saveId:       document.getElementById('f-save-id'),
    };
    // 缓存原始的区县 select 元素引用
    dom._originalDistrictSelect = document.querySelector('#f-district-container select');
  }

  /** 备注框的 Markdown 实时预览（编辑回填 / 恢复草稿 / 重置后手动刷新） */
  function refreshNotesPreview() {
    if (typeof Markdown !== 'undefined' && dom.notes) Markdown.refresh(dom.notes);
  }

  // ============================================================
  // 工具函数
  // ============================================================
  function getDistrictValue() {
    const el = dom.districtContainer.querySelector('#f-district, input');
    return el ? el.value : '';
  }

  function setDistrictValue(val) {
    const el = dom.districtContainer.querySelector('#f-district, input');
    if (!el) return;
    // 历史记录中的区县名可能已不在参考表中 (如后来撤销或新设的行政区)，
    // 临时补一个选项，避免编辑保存时被静默清空
    if (el.tagName === 'SELECT' && val && !Array.from(el.options).some(o => o.value === val)) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val;
      el.appendChild(opt);
    }
    el.value = val || '';
  }

  function resetDistrictToSelect() {
    const orig = dom._originalDistrictSelect;
    if (orig) {
      dom.districtContainer.innerHTML = '';
      dom.districtContainer.appendChild(orig.cloneNode(true));
      dom.district = dom.districtContainer.querySelector('select');
    }
  }

  function clearSelect(sel, placeholder) {
    sel.innerHTML = `<option value="">${placeholder}</option>`;
    sel.disabled = false;
  }

  function populateSelect(sel, items, placeholder) {
    sel.innerHTML = `<option value="">${placeholder}</option>`;
    items.forEach(item => {
      const opt = document.createElement('option');
      opt.value = item;
      opt.textContent = item;
      sel.appendChild(opt);
    });
    sel.disabled = false;
  }

  // ============================================================
  // 日历弹窗（统一组件，见 js/calendar.js）
  // ============================================================
  let _selYear = 0, _selMonth = 0, _selDay = 0;
  let cal = null;

  function openCalendar() {
    if (!cal) return;
    cal.open({
      selected: _selYear ? { y: _selYear, m: _selMonth, d: _selDay } : null,
      anchor: dom.dateInput,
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

  function selectDate(y, m, d) {
    _selYear = y; _selMonth = m; _selDay = d;
    dom.dateText.textContent = `${y}年${String(m).padStart(2, '0')}月${String(d).padStart(2, '0')}日`;
    dom.dateText.style.color = 'var(--text)';
  }

  function populateHourSelect(sel, selected) {
    const h = selected || '08';
    sel.innerHTML = '';
    for (let i = 0; i < 24; i++) {
      const v = String(i).padStart(2, '0');
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v + ':00';
      if (v === h) opt.selected = true;
      sel.appendChild(opt);
    }
  }

  /**
   * 解析记录里的盖销日期，返回 { y, m, d, h } 或 null。
   *
   * 记录里的日期并不总是标准的 10 位整数：批量编辑、Excel / JSON 导入、
   * 旧版本都会带进别的写法，所以这里按"能认的都认"处理：
   *   2026102008 / 20261020         纯数字（10 位带小时，8 位只有日期）
   *   2026.10.20.08 / 2026.10.20    点分隔（旧格式，小时可省略）
   *   2026-10-20 08:00 / 2026/10/20 横线 / 斜线，可带时间
   */
  function parseCancelDateValue(val) {
    const s = String(val == null ? '' : val).trim();
    if (!s) return null;

    if (/^\d{10}$/.test(s)) {
      return { y: +s.slice(0, 4), m: +s.slice(4, 6), d: +s.slice(6, 8), h: s.slice(8, 10) };
    }
    if (/^\d{8}$/.test(s)) {
      return { y: +s.slice(0, 4), m: +s.slice(4, 6), d: +s.slice(6, 8), h: '08' };
    }

    const m = s.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[.\- T](\d{1,2}))?/);
    if (!m) return null;
    const h = m[4] == null ? '08' : String(Number(m[4])).padStart(2, '0');
    return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), h };
  }

  /**
   * 年月日时分是否落在合理范围内。
   * 只挡明显拼不出来的值（月份 13、小时 24、位数不够等）；像 2025-02-30 这种
   * 历史脏数据仍然按原样回填 —— 编辑时不该被强制改成别的日期。
   */
  function isPlausibleDateTime(parts) {
    if (!parts) return false;
    const { y, m, d, h } = parts;
    return y >= 1000 && y <= 9999
      && m >= 1 && m <= 12
      && d >= 1 && d <= 31
      && /^([01]\d|2[0-3])$/.test(h);
  }

  /**
   * 把记录里的盖销日期回填到日历。
   *
   * 关键点：**认不出来就清空，绝不沿用上一条记录的日期**。
   * 以前的写法是识别失败直接 return，_selYear/_selMonth/_selDay 还留着上一条
   * 记录（或上一次录入）的值，于是编辑这条记录时：
   *   · 日期框和日历都停在上一条记录的月份 —— 看起来像"日期倒退一个月"；
   *   · 用户不改日期直接保存，盖销日期会被悄悄改成上一条记录的日期。
   */
  function setCancelDateValue(val) {
    const parts = parseCancelDateValue(val);
    if (!isPlausibleDateTime(parts)) { clearDate(); return; }
    _selYear = parts.y; _selMonth = parts.m; _selDay = parts.d;
    dom.dateText.textContent = `${parts.y}年${String(parts.m).padStart(2, '0')}月${String(parts.d).padStart(2, '0')}日`;
    dom.dateText.style.color = 'var(--text)';
    // 小时下拉里只有 00~23；认不出来就落回 08，免得保存时拼出 9 位日期
    dom.cancelDateHour.value = parts.h;
  }

  function clearDate() {
    _selYear = 0; _selMonth = 0; _selDay = 0;
    dom.dateText.textContent = '请选择日期';
    dom.dateText.style.color = 'var(--text-7)';
  }

  /** 合并日历 + 小时为 10 位整数 (YYYYMMDDHH) */
  function getCancelDateValue() {
    if (!_selYear) return '';
    const y = String(_selYear);
    const m = String(_selMonth).padStart(2, '0');
    const d = String(_selDay).padStart(2, '0');
    const h = dom.cancelDateHour.value;
    return y + m + d + h;
  }

  // ============================================================
  // 级联更新
  // ============================================================
  function updateCities() {
    const provName = dom.province.value;
    const cities = PostmarkData.getProvinceCityNames(provName);
    populateSelect(dom.city, cities, '请选择市');
    dom.city.disabled = !provName;

    // 重置区县
    resetDistrictToSelect();
    clearSelect(dom.district, '请先选择市');
    dom.district.disabled = true;

    // 省份变更，隐藏邮政编码提示
    updatePostalCodeHint();
  }

  function updateDistricts() {
    const cityName = dom.city.value;
    const dists = PostmarkData.getDistricts(cityName);

    // 清空容器
    dom.districtContainer.innerHTML = '';

    function onDistrictChange() {
      updatePostalCodeHint();
      // 区县变化会影响「同名网点」的归属判断，名称已填时重新查一次
      scheduleInstLookup();
    }

    if (dists.length > 0) {
      const sel = document.createElement('select');
      sel.id = 'f-district';
      sel.className = 'form-select';
      sel.innerHTML = '<option value="">请选择区/县</option>';
      dists.forEach(d => {
        sel.innerHTML += `<option value="${d}">${d}</option>`;
      });
      sel.disabled = false;
      sel.addEventListener('change', onDistrictChange);
      dom.districtContainer.appendChild(sel);
      dom.district = sel;
    } else {
      const inp = document.createElement('input');
      inp.id = 'f-district';
      inp.type = 'text';
      inp.className = 'form-input';
      inp.placeholder = '直接输入区/县名称';
      inp.addEventListener('input', onDistrictChange);
      dom.districtContainer.appendChild(inp);
      dom.district = inp;
    }

    // 同步邮政编码提示
    updatePostalCodeHint();
  }

  // ============================================================
  // 邮政编码提示
  // ============================================================
  function updatePostalCodeHint() {
    const prov = dom.province.value;
    const city = dom.city.value;
    const dist = getDistrictValue();
    const hint = PostmarkData.getPostalCodeHint(prov, city, dist);
    if (hint) {
      dom.postalCodeHint.textContent = '该地区邮政编码大致为 ' + hint;
      dom.postalCodeHint.style.display = 'block';
    } else {
      dom.postalCodeHint.style.display = 'none';
    }
  }

  // ============================================================
  // ============================================================
  // 机构号：按网点名称查询（不做随机生成）
  // ============================================================
  /** 「假邮局」说明只在选中该状态时显示 */
  function syncFakeStatusUI() {
    const hint = dom.statusHint;
    if (!hint) return;
    hint.hidden = !(dom.status && dom.status.value === 'fake');
  }

  /**
   * 机构号状态：
   *   - 输入框颜色：绿 = 名称匹配到的机构号；橙 = 查过但没对上（或手填值与匹配结果不同）
   *   - 小字只保留「机构号前 6 位与邮编不一致」这一条检查提醒，不拦截保存
   */
  function updateInstCodeHint() {
    syncFakeStatusUI();
    const el = dom.instCodeHint;
    const input = dom.instCode;
    const code = input ? input.value.trim() : '';
    const hasCode = /^\d{8}$/.test(code);
    const matched = Boolean(instLookupState && instLookupState.matched);
    const checked = Boolean(instLookupState && instLookupState.checked);
    const isMatched = hasCode && matched && instLookupState.orgCode === code;
    const isUnmatched = hasCode && ((matched && !isMatched) || (checked && !matched));

    if (input) {
      input.classList.toggle('instcode-matched', isMatched);
      input.classList.toggle('instcode-unmatched', isUnmatched);
    }

    if (!el) return;
    const postal = dom.postalCode.value.trim();
    const mismatch = (typeof OrgCode !== 'undefined' && OrgCode.mismatch)
      ? OrgCode.mismatch(code, postal)
      : null;
    if (mismatch) {
      el.textContent = `机构号前 6 位 ${mismatch.codePrefix} 与邮编 ${mismatch.postalCode} 不一致，请核对`;
      el.className = 'instcode-hint is-warn';
      el.style.display = 'block';
    } else {
      el.textContent = '';
      el.className = 'instcode-hint';
      el.style.display = 'none';
    }
  }

  /**
   * 机构号兜底码：沿用旧算法（邮编前 6 位 + 随机位 + 校验位）。
   *
   * 只在「按网点名称查不到机构号、但用户仍要保存」时使用，写进记录的同时标
   * `instCodePending`，事后可在待核清单里按名称纠正（scripts/fix-instcode.js）。
   * 假邮局本来就不在参考库，按名称查不到，同样走这个兜底码；状态本身已说明原因。
   * 同一个邮编前缀只有 10 种组合，优先挑没被其它网点占用的，避免撞号后又要人工处理。
   *
   * @param {string} postalCode 6 位邮编
   * @param {{province?:string, city?:string, district?:string, postOffice?:string}} record
   * @returns {string} 8 位机构号；邮编不合法时返回空串
   */
  function buildFallbackInstCode(postalCode, record) {
    const prefix = String(postalCode || '').slice(0, 6);
    if (!/^\d{6}$/.test(prefix)) return '';
    const weights = [6, 5, 4, 7, 2, 8, 3];
    const candidates = [];
    for (let rand = 0; rand < 10; rand++) {
      const digits = prefix.split('').map(Number).concat(rand);
      const checkDigit = digits.reduce((sum, d, i) => sum + d * weights[i], 0) % 10;
      candidates.push(`${prefix}${rand}${checkDigit}`);
    }
    const free = candidates.find((code) => {
      const used = RecordStore.getByInstCode(code);
      return !used || isSameOffice(used, record);
    });
    return free || candidates[Math.floor(Math.random() * candidates.length)];
  }

  let instLookupTimer = null;

  /** 延迟触发查询：区县输入框逐字触发时合并请求 */
  function scheduleInstLookup(delay) {
    clearTimeout(instLookupTimer);
    instLookupTimer = setTimeout(lookupInstCode, delay == null ? 400 : delay);
  }

  /** 机构号查询结果里的经纬度 → 待写入记录的坐标；没有坐标返回 null */
  function coordsFromLookup(res) {
    if (!res || !res.matched) return null;
    if (res.latitude == null || res.longitude == null) return null;
    const lat = Number(res.latitude);
    const lng = Number(res.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    if (lat === 0 && lng === 0) return null;
    return {
      code: String(res.orgCode || ''),
      latitude: lat,
      longitude: lng,
      checkedAt: new Date().toISOString(),
      source: 'lookup',
    };
  }

  /** 坐标来源只认这三种；其它值按「未记录来源」处理 */
  function coordSourceOf(value) {
    const source = String(value == null ? '' : value).trim();
    return source === 'manual' || source === 'lookup' || source === 'amap' ? source : '';
  }

  /** 记录里已有的坐标（编辑 / 复制 / 最近网点时沿用） */
  function coordsFromRecord(record) {
    if (!record) return null;
    const coords = (typeof RecordStore !== 'undefined' && typeof RecordStore.getCoords === 'function')
      ? RecordStore.getCoords(record)
      : null;
    if (!coords) return null;
    return {
      code: String(record.institutionCode || ''),
      latitude: coords.latitude,
      longitude: coords.longitude,
      checkedAt: String(record.coordCheckedAt || ''),
      source: coordSourceOf(record.coordSource),
    };
  }

  /** 草稿里恢复的坐标（格式不完整就当作没有） */
  function coordsFromState(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.latitude == null || raw.longitude == null) return null;
    const lat = Number(raw.latitude);
    const lng = Number(raw.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return {
      code: String(raw.code || ''),
      latitude: lat,
      longitude: lng,
      checkedAt: String(raw.checkedAt || ''),
      source: coordSourceOf(raw.source),
    };
  }

  /**
   * 按当前「省 / 市 / 县 + 网点名称」查一次机构号，并记下网点坐标。
   * 查到就写入机构号（手填过的不覆盖）；查不到只改颜色，不动已有内容。
   * 坐标不在表单里显示，只静默记下，保存时随记录写入。
   * 查询由服务端代发（见 orgcode.js），同一网点有缓存。
   */
  async function lookupInstCode() {
    if (typeof OrgCode === 'undefined') return;
    // 假邮局不在参考库，按名称查 11185 只会得到「未匹配」，没有意义；
    // 保存时直接按邮编生成占位号。
    if (dom.status && dom.status.value === 'fake') {
      instLookupState = null;
      updateInstCodeHint();
      return;
    }
    const province = dom.province.value;
    const city = dom.city.value;
    const name = dom.postOffice.value.trim();
    const district = getDistrictValue();
    if (!province || !city || name.length < 2) return;

    const token = ++instLookupToken;
    try {
      const res = await OrgCode.lookup({ province, city, district, name });
      if (token !== instLookupToken) return; // 已有更新的查询，丢弃这次结果
      if (res && res.matched && res.orgCode) {
        instLookupState = res;
        const coords = coordsFromLookup(res);
        if (coords) formCoords = coords;
        if (!instCodeManual) dom.instCode.value = res.orgCode;
      } else {
        instLookupState = { ...(res || {}), checked: true };
      }
      updateInstCodeHint();
    } catch (e) {
      if (token !== instLookupToken) return;
      instLookupState = { matched: false, checked: true, error: e && e.message };
      updateInstCodeHint();
    }
  }

  let instCoordsTimer = null;

  /**
   * 手填 / 改填机构号后静默补一次坐标。
   * 名称查询没对上而手填了机构号时，按号查一次，保存时随记录写入；
   * 查不到不影响录入。
   */
  function scheduleCoordsLookup(delay) {
    clearTimeout(instCoordsTimer);
    instCoordsTimer = setTimeout(async () => {
      if (typeof OrgCode === 'undefined') return;
      const code = dom.instCode.value.trim();
      if (!/^\d{8}$/.test(code)) return;
      if (formCoords && formCoords.code === code) return;
      try {
        const res = await OrgCode.lookupByCode(code);
        if (!res || !res.matched) return;
        if (dom.instCode.value.trim() !== code) return; // 期间又改过
        const coords = coordsFromLookup(res);
        if (coords) formCoords = coords;
      } catch (e) {
        // 拿不到坐标不影响录入
      }
    }, delay == null ? 800 : delay);
  }

  // ============================================================
  // PO 数据库自动填充 (双触发器: 邮编 + 网点名称)
  // ============================================================
  let _poDebounceTimer = null;
  let _poSuggestionsEl = null;

  function poEnsureSuggestionsEl() {
    if (!_poSuggestionsEl) {
      _poSuggestionsEl = document.createElement('div');
      _poSuggestionsEl.id = 'f-po-suggestions';
      _poSuggestionsEl.className = 'po-suggestions';
      dom.postOffice.parentNode.style.position = 'relative';
      dom.postOffice.parentNode.appendChild(_poSuggestionsEl);
    }
    return _poSuggestionsEl;
  }

  function hidePOSuggestions() {
    const el = _poSuggestionsEl;
    if (el) { el.style.display = 'none'; el.innerHTML = ''; }
  }

  /**
   * 建议项里的行政区文本。
   * 参考库的「市」在直辖市存的是区县（北京市 / 东城区 / 东城区），
   * 显示前先映射成记录口径，省 / 市 同名的部分只留一次。
   */
  function poLocationText(record) {
    const province = record.province || '';
    const city = PostmarkData.normalizeMunicipalityCity(province, record.city);
    const parts = [province, city, record.district].filter(Boolean);
    return parts.filter((p, i) => p !== parts[i - 1]).join('/');
  }

  function showPOSuggestions(matches) {
    const container = poEnsureSuggestionsEl();
    if (matches.length === 0) { hidePOSuggestions(); return; }

    container.innerHTML = '<div class="po-suggestions-header">匹配的网点（点击选择）：</div>';
    matches.slice(0, 8).forEach((m, i) => {
      const item = document.createElement('div');
      item.className = 'po-suggestion-item';
      item.innerHTML = `<span class="po-si-name">${escHtml(m.name)}</span>` +
        `<span class="po-si-code">${m.postalCode || ''}</span>` +
        `<span class="po-si-loc">${escHtml(poLocationText(m))}</span>`;
      item.addEventListener('mousedown', (e) => {
        e.preventDefault(); // 阻止 blur 先触发
        applyPOFill(m, true);
        hidePOSuggestions();
      });
      container.appendChild(item);
    });
    container.style.display = 'block';
  }

  /** 构建当前已选行政区划过滤条件 */
  function poGetFilter() {
    const filter = {};
    if (dom.province.value) filter.province = dom.province.value;
    if (dom.city.value)     filter.city     = dom.city.value;
    return filter;
  }

  function applyPOFill(record, forceName) {
    // 省 — 未选择时自动补齐
    if (record.province && !dom.province.value) {
      dom.province.value = record.province;
      updateCities();
    }
    // 市 — 未选择时自动补齐；直辖市的参考库把区县写进「市」，这里映射回直辖市名
    if (record.city && !dom.city.value) {
      dom.city.value = PostmarkData.normalizeMunicipalityCity(record.province, record.city);
      updateDistricts();
    }
    // 区 — 未选择时自动补齐
    if (record.district && !getDistrictValue()) {
      setTimeout(() => setDistrictValue(record.district), 50);
    }
    // 邮局名称 — 点击建议强制填入，邮编触发仅空时填入
    if (record.name && (forceName || !dom.postOffice.value.trim())) {
      dom.postOffice.value = record.name;
    }
    // 邮编 — 仅空时填充
    if (record.postalCode && !dom.postalCode.value.trim()) {
      dom.postalCode.value = record.postalCode;
    }
    updatePostalCodeHint();
    // 名称已就位：按名称查一次机构号（异步）
    if (dom.postOffice.value.trim().length >= 2) lookupInstCode();
  }

  /** 触发器 A: 邮编精确匹配（限定已选行政区） */
  function poAutoFillByCode(code) {
    if (typeof PODatabase === 'undefined') return;
    const filter = poGetFilter();
    const matches = PODatabase.searchByPostalCode(code, filter);
    if (matches.length === 0) return;
    applyPOFill(matches[0], false);
    if (matches.length > 1) {
      showPOSuggestions(matches);
    }
  }

  /** 触发器 B: 网点名称模糊搜索（限定已选行政区） */
  function poSearchByName(query) {
    if (typeof PODatabase === 'undefined') { hidePOSuggestions(); return; }
    if (!query || query.length < 2) { hidePOSuggestions(); return; }
    const filter = poGetFilter();
    const matches = PODatabase.searchByName(query, 8, filter);
    if (matches.length === 0) { hidePOSuggestions(); return; }
    showPOSuggestions(matches);
  }

  function escHtml(s) {
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
  }

  /** 属性值转义：escHtml 不转引号，值要塞进 value="..." 时必须再处理一次 */
  function escAttr(s) {
    return escHtml(String(s == null ? '' : s))
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ============================================================
  // 动态列表: 戳号 + 材质（一把日戳一行）
  // ============================================================
  function addStampRow(value, material, isDefault) {
    const row = document.createElement('div');
    row.className = 'dynamic-row stamp-row';
    // 新建表单默认带一行：用户没填它、却另外填了别的戳号时，这一行不应变成多余的「无戳号」
    if (isDefault) row.dataset.defaultRow = '1';
    const number = value == null ? '' : String(value);
    const selectedMaterial = material || '';
    // 旧记录 / 导入数据里可能有不在固定选项里的材质，编辑时保留原值
    const materialOptions = MATERIAL_OPTIONS.slice();
    if (selectedMaterial && !materialOptions.includes(selectedMaterial)) {
      materialOptions.push(selectedMaterial);
    }
    row.innerHTML = `
      <input type="text" class="form-input stamp-input" value="${escAttr(number)}" placeholder="戳号（留空=无戳号）">
      <select class="form-select stamp-material" title="这把日戳的材质（必选）" aria-required="true">
        <option value="">材质（必选）</option>
        ${materialOptions.map(m => `<option value="${escAttr(m)}"${m === selectedMaterial ? ' selected' : ''}>${escHtml(m)}</option>`).join('')}
      </select>
      <button type="button" class="btn-remove" title="删除">×</button>
    `;
    row.querySelector('.btn-remove').addEventListener('click', () => removeStampRow(row));
    dom.stampList.appendChild(row);
    syncStampRowControls();
    return row;
  }

  /** 删除一行；只剩一行时不允许删除（按钮会置灰，这里再兜一层） */
  function removeStampRow(row) {
    if (!row || !row.parentNode) return;
    if (dom.stampList.querySelectorAll('.stamp-row').length <= 1) return;
    row.remove();
    syncStampRowControls();
  }

  /**
   * 把「新增戳号」按钮放到最后一行，和戳号 / 材质同一行；
   * 同时控制删除按钮：只剩一行时置灰，不能把列表减到 0。
   */
  function syncStampRowControls() {
    const rows = Array.from(dom.stampList.querySelectorAll('.stamp-row'));
    const onlyOne = rows.length <= 1;

    rows.forEach((row) => {
      const removeBtn = row.querySelector('.btn-remove');
      if (!removeBtn) return;
      removeBtn.disabled = onlyOne;
      removeBtn.title = onlyOne ? '至少保留一把日戳' : '删除';
    });

    if (dom.addStampBtn && rows.length > 0) {
      const lastRow = rows[rows.length - 1];
      // 放在最后一行的末尾：前面各行的删除按钮仍能对齐
      lastRow.appendChild(dom.addStampBtn);
    }
  }

  /**
   * 表单里实际会保存的日戳行（带 DOM 引用，校验时能定位到具体哪一行）。
   * 戳号留空不是「没填」，而是「无戳号」；完全相同的行只保留一条。
   */
  function collectStampRows() {
    const rows = Array.from(dom.stampList.querySelectorAll('.stamp-row')).map((row) => {
      const rawNumber = row.querySelector('.stamp-input').value.trim();
      return {
        row,
        number: rawNumber === '无戳号' ? '' : rawNumber,
        material: row.querySelector('.stamp-material').value,
        isDefault: row.dataset.defaultRow === '1',
      };
    });

    // 默认空行只有在「别的行也没填」时才作为「无戳号」保留
    const hasOtherContent = rows.some(r => !r.isDefault && (r.number || r.material));
    const kept = rows.filter(r => !(r.isDefault && !r.number && !r.material && hasOtherContent));

    const seen = new Set();
    const out = [];
    kept.forEach((r) => {
      const key = `${r.number}\u0000${r.material}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(r);
    });
    return out;
  }

  /** 提交 / 草稿用的日戳列表（去掉 DOM 引用） */
  function getStampValues() {
    return collectStampRows().map(r => ({ number: r.number, material: r.material }));
  }

  // ============================================================
  // 动态列表: 风景/文化日戳名称
  // ============================================================
  function addScenicRow(value) {
    const row = document.createElement('div');
    row.className = 'dynamic-row';
    row.innerHTML = `
      <input type="text" class="form-input scenic-input" value="${value || ''}" placeholder="风景/文化日戳名称">
      <button type="button" class="btn-remove" title="删除">×</button>
    `;
    row.querySelector('.btn-remove').addEventListener('click', () => row.remove());
    dom.scenicList.appendChild(row);
    return row;
  }

  function getScenicValues() {
    return Array.from(dom.scenicList.querySelectorAll('.scenic-input'))
      .map(inp => inp.value.trim())
      .filter(Boolean);
  }

  // ============================================================
  // 条件字段切换
  // ============================================================
  function toggleMeterFields() {
    dom.meterFields.style.display = dom.hasMeter.checked ? 'block' : 'none';
  }

  function toggleScenicFields() {
    dom.scenicFields.style.display = dom.hasScenic.checked ? 'block' : 'none';
  }

  // ============================================================
  // 日戳图片
  // ============================================================
  // 图片本身由服务端写到 images/<记录ID>/（默认在项目根，见 img-export.js），记录里只存相对路径
  // （设计稿第 14 / 15 节：目录由服务端管，渲染层不碰文件系统）。
  //
  // 上传后立即落盘：photoSaved 里是相对路径，缩略图直接走 /images/<relPath>；
  // 记录只在点「保存」时把这些路径写进 photos 字段。

  let photoSaved = [];                 // 已保存的相对路径
  let photoKinds = {};                 // 相对路径 → 戳种类 id（见 photo-kind.js）
  let photoStopped = {};               // 相对路径 → true：该张图片的戳已停用（备注，可与种类并存）
  let imagesDir = '';                  // 服务端图片根目录（用于提示里显示完整路径）
  let kindPopover = null;              // 戳种类选择浮层
  let kindPopoverCleanup = null;       // 浮层的全局事件解绑函数
  const PHOTO_DRAG_TYPE = 'application/x-postmark-photo';
  let photoDragEl = null;              // 正在拖动排序的缩略图
  let photoDragMoved = false;          // 本次拖动是否真的换了位置
  let photoClickSuppressUntil = 0;     // 拖动结束后短暂屏蔽 click，避免顺手打开戳种类浮层

  function imagesBase() {
    return '/images/';
  }

  function savedFileName(relPath) {
    const i = String(relPath).lastIndexOf('/');
    return i >= 0 ? relPath.slice(i + 1) : relPath;
  }

  /** 未关联记录时服务端会把它放进 _unfiled/，界面上提示一下 */
  function isUnfiled(relPath) {
    const unfiled = (typeof ImgNaming !== 'undefined') ? ImgNaming.UNFILED_DIR : '_unfiled';
    return String(relPath).startsWith(unfiled + '/');
  }

  function updatePhotoCount() {
    if (!dom.photoCount) return;
    dom.photoCount.textContent = photoSaved.length
      ? `已保存 ${photoSaved.length} 张`
      : '';
    dom.photoCount.classList.remove('has-pending');
  }

  /** 取一张图片的戳种类定义；模块未加载或未标记时返回 null */
  function photoKindOf(relPath) {
    if (typeof PhotoKind === 'undefined') return null;
    return PhotoKind.of(photoKinds, relPath);
  }

  function closeKindPopover() {
    if (kindPopover && kindPopover.parentNode) kindPopover.parentNode.removeChild(kindPopover);
    kindPopover = null;
    if (kindPopoverCleanup) {
      const cleanup = kindPopoverCleanup;
      kindPopoverCleanup = null;
      cleanup();
    }
  }

  function setPhotoKind(relPath, kindId) {
    if (!relPath) return;
    if (kindId && typeof PhotoKind !== 'undefined' && PhotoKind.get(kindId)) {
      photoKinds[relPath] = kindId;
    } else {
      delete photoKinds[relPath];
    }
    renderPhotos();
  }

  /** 该图片是否标记了「已停用」 */
  function isPhotoStopped(relPath) {
    const key = String(relPath == null ? '' : relPath);
    return Boolean(key) && Boolean(photoStopped[key]);
  }

  /** 设置 / 取消「已停用」。停用只是备注，不动戳种类 */
  function setPhotoStopped(relPath, on) {
    if (!relPath) return;
    if (on) photoStopped[relPath] = true;
    else delete photoStopped[relPath];
  }

  /** 浮层里的一行：kind 传 null 表示「清除种类」 */
  function makeKindOption(kind, active, onPick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'photo-kind-option'
      + (active ? ' is-active' : '')
      + (kind ? '' : ' photo-kind-clear');
    if (kind && typeof PhotoKind !== 'undefined') btn.setAttribute('style', PhotoKind.styleVars(kind));
    btn.setAttribute('role', 'menuitemradio');
    btn.setAttribute('aria-checked', active ? 'true' : 'false');

    const dot = document.createElement('span');
    dot.className = 'photo-kind-dot';

    const label = document.createElement('span');
    label.className = 'photo-kind-option-label';
    label.textContent = kind ? kind.label : '清除种类';

    btn.append(dot, label);

    if (active && kind) {
      const check = document.createElement('span');
      check.className = 'photo-kind-check';
      check.textContent = '✓';
      btn.appendChild(check);
    }

    btn.addEventListener('click', onPick);
    return btn;
  }

  /**
   * 浮层里的「已停用」勾选项。
   * 与戳种类互不干扰：勾上不改变当前种类，选种类也不会清掉勾。
   * 勾选后就地更新缩略图，浮层保持打开，方便接着改种类。
   */
  function makeStopOption(relPath, anchor) {
    const on = isPhotoStopped(relPath);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'photo-kind-option photo-kind-stop' + (on ? ' is-active' : '');
    btn.setAttribute('role', 'menuitemcheckbox');
    btn.setAttribute('aria-checked', on ? 'true' : 'false');

    const box = document.createElement('span');
    box.className = 'photo-kind-box';
    box.textContent = on ? '✓' : '';

    const label = document.createElement('span');
    label.className = 'photo-kind-option-label';
    label.textContent = '已停用（备注）';

    btn.append(box, label);

    btn.addEventListener('click', () => {
      const next = !isPhotoStopped(relPath);
      setPhotoStopped(relPath, next);
      btn.classList.toggle('is-active', next);
      btn.setAttribute('aria-checked', next ? 'true' : 'false');
      box.textContent = next ? '✓' : '';
      syncThumbStopped(anchor, relPath);
    });

    return btn;
  }

  /** 缩略图上的「已停用」标签与 aria 文案（不动种类，避免整块重绘） */
  function syncThumbStopped(thumb, relPath) {
    if (!thumb) return;
    const on = isPhotoStopped(relPath);
    const bar = thumb.querySelector('.photo-thumb-bar');
    if (!bar) return;

    let tag = bar.querySelector('.photo-stopped-tag');
    if (on && !tag) {
      tag = document.createElement('span');
      tag.className = 'photo-stopped-tag';
      tag.textContent = '已停用';
      bar.appendChild(tag);
    } else if (!on && tag) {
      tag.remove();
    }

    const kind = photoKindOf(relPath);
    thumb.setAttribute('aria-label',
      `${savedFileName(relPath)}，${kind ? kind.label : '未选择戳种类'}`
      + `${on ? '，已停用' : ''}，单击选择戳种类`);
  }

  /**
   * 在缩略图旁边打开戳种类选择浮层。
   * 浮层挂到 body 上并用 fixed 定位，避免被表单容器的 overflow 裁掉。
   */
  function openKindPopover(relPath, anchor) {
    if (typeof PhotoKind === 'undefined' || !anchor) return;
    closeKindPopover();

    const currentId = PhotoKind.idOf(photoKinds, relPath);
    const pop = document.createElement('div');
    pop.className = 'photo-kind-popover';
    pop.setAttribute('role', 'menu');
    pop.setAttribute('aria-label', '选择戳种类');

    const title = document.createElement('div');
    title.className = 'photo-kind-popover-title';
    title.textContent = '选择戳种类';
    pop.appendChild(title);

    PhotoKind.KINDS.forEach((kind) => {
      pop.appendChild(makeKindOption(kind, kind.id === currentId, () => {
        closeKindPopover();
        setPhotoKind(relPath, kind.id);
      }));
    });

    // 「已停用」不是第七类戳，而是与种类并存的备注标记：单独一行勾选，不互斥
    const stopSep = document.createElement('div');
    stopSep.className = 'photo-kind-sep';
    pop.appendChild(stopSep);
    pop.appendChild(makeStopOption(relPath, anchor));

    if (currentId) {
      const sep = document.createElement('div');
      sep.className = 'photo-kind-sep';
      pop.appendChild(sep);
      pop.appendChild(makeKindOption(null, false, () => {
        closeKindPopover();
        setPhotoKind(relPath, '');
      }));
    }

    // 先挂上去量尺寸，再决定往上还是往下弹
    pop.style.visibility = 'hidden';
    document.body.appendChild(pop);

    const rect = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - pw - margin);
    const left = Math.min(Math.max(margin, rect.left), maxLeft);
    let top = rect.bottom + 6;
    if (top + ph > window.innerHeight - margin) {
      top = Math.max(margin, rect.top - ph - 6);
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.style.visibility = '';

    const onPointerDown = (e) => {
      if (pop.contains(e.target) || anchor.contains(e.target)) return;
      closeKindPopover();
    };
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      // 先关浮层，别让 Esc 继续把整个录入表单关掉
      e.preventDefault();
      e.stopPropagation();
      closeKindPopover();
    };
    const onScroll = (e) => {
      if (pop.contains(e.target)) return;
      closeKindPopover();
    };
    const onResize = () => closeKindPopover();
    const onFocusIn = (e) => {
      // 键盘 Tab 走到浮层外时顺手收起，避免菜单留在屏幕上
      if (pop.contains(e.target) || anchor.contains(e.target)) return;
      closeKindPopover();
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);

    kindPopover = pop;
    kindPopoverCleanup = () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }

  function makePhotoThumb(entry) {
    const kind = photoKindOf(entry.relPath);
    const stopped = isPhotoStopped(entry.relPath);
    const thumb = document.createElement('div');
    thumb.className = 'photo-thumb photo-thumb-kindable' + (kind ? ' has-photo-kind' : '');
    if (kind && typeof PhotoKind !== 'undefined') thumb.setAttribute('style', PhotoKind.styleVars(kind));
    thumb.draggable = true;
    thumb.dataset.relPath = entry.relPath;
    thumb.tabIndex = 0;
    thumb.title = '单击选择戳种类，拖动可调整顺序';
    thumb.setAttribute('role', 'button');
    thumb.setAttribute('aria-haspopup', 'menu');
    thumb.setAttribute('aria-label',
      `${entry.name}，${kind ? kind.label : '未选择戳种类'}`
      + `${stopped ? '，已停用' : ''}，单击选择戳种类，拖动可调整顺序`);

    const img = document.createElement('img');
    img.alt = entry.name;
    img.loading = 'lazy';
    // 让整张缩略图（而不是里面的 <img>）成为拖拽源，拖动排序时拖影和落点一致
    img.draggable = false;
    img.src = imagesBase() + String(entry.relPath).split('/').map(encodeURIComponent).join('/');
    img.title = `${entry.name}\n单击选择戳种类，拖动可调整顺序`;

    const bar = document.createElement('div');
    bar.className = 'photo-thumb-bar';
    const nameEl = document.createElement('span');
    nameEl.className = 'photo-thumb-name';
    nameEl.textContent = entry.name;
    bar.appendChild(nameEl);

    // 「已停用」是备注标记，放在文件名后面，不占戳种类标签的位置
    if (stopped) {
      const stopTag = document.createElement('span');
      stopTag.className = 'photo-stopped-tag';
      stopTag.textContent = '已停用';
      bar.appendChild(stopTag);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'photo-thumb-del';
    btn.textContent = '×';
    btn.title = '从记录中移除';
    // 删除按钮自己吃掉拖拽：否则从 × 上起拖会被当成拖动排序
    btn.draggable = true;
    btn.addEventListener('dragstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('click', () => {
      if (Date.now() < photoClickSuppressUntil) return;
      removeSavedPhoto(entry.relPath);
    });

    thumb.append(img, bar, btn);

    if (kind) {
      const badge = document.createElement('span');
      badge.className = 'photo-kind-badge';
      badge.textContent = kind.label;
      thumb.appendChild(badge);
    }

    // 拖动排序：整张缩略图都可以拖，松手时按 DOM 顺序写回 photoSaved
    thumb.addEventListener('dragstart', (e) => {
      photoDragEl = thumb;
      photoDragMoved = false;
      closeKindPopover();
      if (dom.photoArea) dom.photoArea.classList.remove('photo-dragover');
      thumb.classList.add('photo-thumb-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        // 自定义类型用来和「从桌面拖文件进来」区分开
        e.dataTransfer.setData(PHOTO_DRAG_TYPE, entry.relPath);
        e.dataTransfer.setData('text/plain', entry.name);
      }
    });
    thumb.addEventListener('dragend', () => finishPhotoDrag());

    thumb.addEventListener('click', (e) => {
      if (Date.now() < photoClickSuppressUntil) return;
      if (e.target && e.target.closest && e.target.closest('.photo-thumb-del')) return;
      openKindPopover(entry.relPath, thumb);
    });
    thumb.addEventListener('keydown', (e) => {
      if (e.target !== thumb) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      openKindPopover(entry.relPath, thumb);
    });

    return thumb;
  }

  function renderPhotos() {
    closeKindPopover();
    if (!dom.photoList) return;
    // 重绘会让正在拖动的元素脱离文档：先把拖动状态收掉，避免留下幽灵引用
    if (photoDragEl) {
      photoDragEl.classList.remove('photo-thumb-dragging');
      photoDragEl = null;
      photoDragMoved = false;
      photoClickSuppressUntil = Date.now() + 300;
    }
    dom.photoList.innerHTML = '';

    photoSaved.forEach((relPath, i) => {
      dom.photoList.appendChild(makePhotoThumb({
        relPath,
        name: savedFileName(relPath),
        index: i + 1,
      }));
    });

    updatePhotoCount();
  }

  // ---- 粘贴上传：从剪贴板里取图片文件 ----
  /**
   * 剪贴板里的图片文件（截图工具 / 网页右键复制图片 / 资源管理器复制图片）。
   * 只认 image/*；纯文本粘贴原样留给输入框。
   */
  function clipboardImageFiles(clipboardData) {
    if (!clipboardData) return [];
    const files = [];
    const items = clipboardData.items ? Array.from(clipboardData.items) : [];
    items.forEach((item) => {
      if (!item || item.kind !== 'file') return;
      if (!/^image\//i.test(item.type || '')) return;
      const file = item.getAsFile ? item.getAsFile() : null;
      if (file) files.push(file);
    });
    if (files.length > 0) return files;

    // 少数环境只给 files、不给 items（例如从资源管理器复制图片文件）
    return Array.from(clipboardData.files || []).filter(
      (file) => file && /^image\//i.test(file.type || '')
    );
  }

  // ---- 拖动排序 ----
  /**
   * 拖动时应该插到哪张缩略图前面；返回 null 表示放到末尾。
   * 按缩略图的实际排版逐行判断：指针在行上方就插到该行首，
   * 在同一行则看落在左半边还是右半边。
   */
  function photoDropReference(x, y) {
    if (!dom.photoList) return null;
    const thumbs = Array.from(dom.photoList.querySelectorAll('.photo-thumb'));
    for (const thumb of thumbs) {
      if (thumb === photoDragEl) continue;
      const box = thumb.getBoundingClientRect();
      if (y < box.top) return thumb;
      if (y <= box.bottom && x < box.left + box.width / 2) return thumb;
    }
    return null;
  }

  /** 把正在拖动的缩略图实时移到指针位置（松手时再提交顺序） */
  function movePhotoDragTo(x, y) {
    if (!photoDragEl || !dom.photoList) return;
    const ref = photoDropReference(x, y);
    const currentNext = photoDragEl.nextElementSibling;
    // 已经在该位置就不要反复搬 DOM，避免拖动时闪动
    if (ref ? currentNext === ref : !currentNext) return;
    dom.photoList.insertBefore(photoDragEl, ref);
    photoDragMoved = true;
  }

  /**
   * 结束拖动：把 DOM 顺序写回 photoSaved 并重绘。
   * drop 和 dragend 都会调用，靠 photoDragEl 判重。
   */
  function finishPhotoDrag() {
    if (!photoDragEl) return;
    if (!dom.photoList) {
      photoDragEl.classList.remove('photo-thumb-dragging');
      photoDragEl = null;
      photoDragMoved = false;
      return;
    }

    const order = Array.from(dom.photoList.querySelectorAll('.photo-thumb'))
      .map((el) => el.dataset.relPath)
      .filter((relPath) => typeof relPath === 'string' && photoSaved.includes(relPath));
    const moved = photoDragMoved;

    photoDragEl.classList.remove('photo-thumb-dragging');
    photoDragEl = null;
    photoDragMoved = false;

    if (!moved) return;
    // 拖动结束时浏览器偶尔还会补一次 click，别让它顺手打开戳种类浮层
    photoClickSuppressUntil = Date.now() + 300;
    if (order.length === photoSaved.length) photoSaved = order;
    renderPhotos();
  }

  function removeSavedPhoto(relPath) {
    const i = photoSaved.indexOf(relPath);
    if (i >= 0) {
      photoSaved.splice(i, 1);
      delete photoKinds[relPath];
      delete photoStopped[relPath];
    }
    // 服务端文件不在这里删：记录还没保存，删了文件反而会让"取消"无法回退。
    // 文件清理交给记录删除流程（或在编辑保存时按 photos 差集处理）。
    renderPhotos();
  }

  /** 当前表单里的记录快照 —— 图片命名要用到机构号/盖销时间/邮局名 */
  function currentRecordDraft() {
    return {
      institutionCode: dom.instCode ? dom.instCode.value.trim() : '',
      cancelDate: getCancelDateValue(),
      postOffice: dom.postOffice ? dom.postOffice.value.trim() : '',
    };
  }

  /** 图片子目录 = 记录 ID；记录还没保存过时服务端会落到 _unfiled/ */
  function photoSubdir() {
    return dom.saveId.value || '';
  }

  /** 读取服务端图片目录，用于界面提示 */
  async function loadImagesDir() {
    if (imagesDir) return imagesDir;
    try {
      const res = await fetch('/api/images/config');
      if (res.ok) {
        const data = await res.json();
        imagesDir = data.imagesDir || '';
      }
    } catch (e) { /* 拿不到就只显示文件名 */ }
    return imagesDir;
  }

  async function handleFilesPicked(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    for (const file of files) {
      const result = await uploadPhoto(file);
      // 上传期间表单可能已被关闭：不要再把路径塞进下一次录入
      if (!dom.overlay || !dom.overlay.classList.contains('active')) return;
      if (!result) continue;         // 上传失败已提示，继续处理下一张
      photoSaved.push(result.relPath);
      renderPhotos();
      await notifyUnfiledOnce(result.relPath);
    }
  }

  /** 记录还没保存过时图片会落到 _unfiled/，提示一次让用户心里有数 */
  async function notifyUnfiledOnce(relPath) {
    if (photoSubdir() || !isUnfiled(relPath)) return;
    if (sessionStorage.getItem('postmark_unfiled_hint')) return;
    sessionStorage.setItem('postmark_unfiled_hint', '1');
    const dir = await loadImagesDir();
    await Dialog.alert(
      '图片已保存到临时目录（因为这条记录还没保存过）。\n\n' +
      (dir ? `目录：${dir}\n\n` : '') +
      '保存记录后，新上传的图片会自动按机构号归档。'
    );
  }

  /**
   * 直接保存一张图片：不再进入编辑器，选好文件就按原始画面落盘。
   * @returns {Promise<object|null>} 保存结果；失败返回 null（已提示）
   */
  async function uploadPhoto(file) {
    if (typeof ImageUpload === 'undefined') {
      await Dialog.alert('图片上传模块未加载，请刷新页面后重试。');
      return null;
    }
    try {
      return await ImageUpload.save(file, {
        record: currentRecordDraft(),
        subdir: photoSubdir(),
        // 序号接在已保存的图片之后，文件名不会互相顶掉
        index: photoSaved.length + 1,
      });
    } catch (err) {
      await Dialog.alert((err && err.message) || '图片上传失败。');
      return null;
    }
  }

  function resetPhotos() {
    photoSaved = [];
    photoKinds = {};
    photoStopped = {};
    renderPhotos();
  }

  /**
   * 回填图片列表。
   * @param {string[]} list 图片相对路径
   * @param {object} [kinds] 相对路径 → 戳种类 id
   * @param {object} [stopped] 相对路径 → true（戳已停用）
   */
  function setPhotos(list, kinds, stopped) {
    photoSaved = Array.isArray(list)
      ? list.filter(p => typeof p === 'string' && p.trim())
      : [];
    photoKinds = {};
    photoStopped = {};

    if (kinds && typeof kinds === 'object' && !Array.isArray(kinds)) {
      photoSaved.forEach((relPath) => {
        const value = kinds[relPath];
        if (typeof value === 'string' && value.trim()) photoKinds[relPath] = value.trim();
      });
    }

    if (stopped && typeof stopped === 'object' && !Array.isArray(stopped)) {
      photoSaved.forEach((relPath) => {
        if (stopped[relPath]) photoStopped[relPath] = true;
      });
    }

    renderPhotos();
  }

  function getPhotoPaths() {
    return photoSaved.slice();
  }

  /** 只返回仍被当前图片列表引用的种类标记 */
  function getPhotoKinds() {
    if (typeof PhotoKind === 'undefined') return {};
    const out = {};
    photoSaved.forEach((relPath) => {
      const kind = PhotoKind.of(photoKinds, relPath);
      if (kind) out[relPath] = kind.id;
    });
    return out;
  }

  /** 只返回仍被当前图片列表引用的「已停用」标记 */
  function getPhotoStopped() {
    const out = {};
    photoSaved.forEach((relPath) => {
      if (photoStopped[relPath]) out[relPath] = true;
    });
    return out;
  }

  // ============================================================
  // 草稿（关闭表单 / 刷新页面后仍可恢复）
  // ============================================================
  const DRAFT_KEY = 'postmark_entry_draft';

  /** 表单快照：只存可序列化的文本字段，图片文件本身已落盘，不重复存 */
  function captureFormState() {
    return {
      province: dom.province.value,
      city: dom.city.value,
      district: getDistrictValue(),
      postOffice: dom.postOffice.value,
      postalCode: dom.postalCode.value,
      instCode: dom.instCode.value,
      status: dom.status.value,
      cancelDate: getCancelDateValue(),
      stamps: getStampValues().map(s => ({ number: s.number, material: s.material })),
      hasMeter: dom.hasMeter.checked,
      meterModel: dom.meterModel.value,
      meterNo: dom.meterNo.value,
      meterHeader: dom.meterHeader.value,
      meterLowerRing: dom.meterLower.value,
      hasScenic: dom.hasScenic.checked,
      scenicNames: getScenicValues(),
      notes: dom.notes.value,
      coords: formCoords,
      savedAt: new Date().toISOString(),
    };
  }

  /** 有没有值得保存的内容（只有区划 / 邮编 / 日期不算，避免无意义的恢复提示） */
  function hasDraftContent(state) {
    if (!state) return false;
    if (state.postOffice || state.notes) return true;
    if (Array.isArray(state.stamps) && state.stamps.some(s => s && (s.number || s.material))) return true;
    if (state.hasMeter || state.meterModel || state.meterNo || state.meterHeader || state.meterLowerRing) return true;
    if (state.hasScenic || (Array.isArray(state.scenicNames) && state.scenicNames.length > 0)) return true;
    return false;
  }

  function saveDraft() {
    try {
      const state = captureFormState();
      if (!hasDraftContent(state)) {
        localStorage.removeItem(DRAFT_KEY);
        return;
      }
      localStorage.setItem(DRAFT_KEY, JSON.stringify(state));
    } catch (e) {
      // 隐私模式 / 配额满：草稿失败不影响正常录入
    }
  }

  function loadDraft() {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return null;
      const state = JSON.parse(raw);
      return state && typeof state === 'object' ? state : null;
    } catch (e) {
      return null;
    }
  }

  function clearDraft() {
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
  }

  function draftTimeText(savedAt) {
    const d = new Date(savedAt || '');
    if (Number.isNaN(d.getTime())) return '未知时间';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  /** 把草稿写回表单（新建模式） */
  function applyFormState(state) {
    if (!state) return;
    isEditMode = false;
    editId = null;
    dom.saveId.value = '';
    dom.title.textContent = '录入日戳记录';

    dom.province.value = state.province || '';
    updateCities();
    dom.city.value = PostmarkData.normalizeMunicipalityCity(state.province, state.city);
    updateDistricts();
    setDistrictValue(state.district || '');

    dom.postOffice.value = state.postOffice || '';
    dom.postalCode.value = state.postalCode || '';
    dom.instCode.value = state.instCode || '';
    dom.status.value = state.status || 'open';
    if (state.cancelDate) setCancelDateValue(state.cancelDate);

    dom.stampList.innerHTML = '';
    const stamps = Array.isArray(state.stamps) && state.stamps.length
      ? state.stamps
      : [{ number: '', material: '' }];
    stamps.forEach((s, i) => {
      addStampRow(s.number || '', s.material || '', i === 0 && !s.number && !s.material);
    });

    dom.hasMeter.checked = Boolean(state.hasMeter);
    dom.meterModel.value = state.meterModel || '';
    dom.meterNo.value = state.meterNo || '';
    dom.meterHeader.value = state.meterHeader || '';
    dom.meterLower.value = state.meterLowerRing || '';
    toggleMeterFields();

    dom.hasScenic.checked = Boolean(state.hasScenic);
    dom.scenicList.innerHTML = '';
    (Array.isArray(state.scenicNames) ? state.scenicNames : []).forEach(n => addScenicRow(n));
    toggleScenicFields();

    dom.notes.value = state.notes || '';
    refreshNotesPreview();

    instCodeManual = false;
    instLookupState = null;
    formCoords = coordsFromState(state.coords);

    updatePostalCodeHint();
    updateInstCodeHint();
  }

  // ============================================================
  // 保存并继续：保留省 / 市 / 日期，区/县回到「请选择」，
  // 清掉网点名称、邮编、机构号等录入字段
  // ============================================================
  function resetForNextRecord() {
    const keep = {
      province: dom.province.value,
      city: dom.city.value,
      status: dom.status.value,
      cancelDate: getCancelDateValue(),
    };

    isEditMode = false;
    editId = null;
    dom.saveId.value = '';
    dom.title.textContent = '录入日戳记录';

    dom.postOffice.value = '';
    dom.postalCode.value = '';
    dom.instCode.value = '';
    instCodeManual = false;
    instLookupState = null;
    formCoords = null;
    updateInstCodeHint();
    dom.stampList.innerHTML = '';
    addStampRow('', '', true);

    dom.hasMeter.checked = false;
    dom.meterModel.value = '';
    dom.meterNo.value = '';
    dom.meterHeader.value = '';
    dom.meterLower.value = '';
    toggleMeterFields();

    dom.hasScenic.checked = false;
    dom.scenicList.innerHTML = '';
    toggleScenicFields();

    dom.notes.value = '';
    refreshNotesPreview();
    resetPhotos();

    // 恢复省 / 市 / 日期；区/县每次重新选，邮编与机构号留空由下一张填写
    // （填 6 位邮编时会自动生成机构号）
    dom.province.value = keep.province;
    updateCities();
    dom.city.value = keep.city;
    updateDistricts();
    setDistrictValue('');
    dom.status.value = keep.status;
    updateInstCodeHint();
    if (keep.cancelDate) setCancelDateValue(keep.cancelDate);
    updatePostalCodeHint();

    dom.postOffice.focus();
  }

  // ============================================================
  // 复制上一条
  // ============================================================
  function copyLastRecord() {
    const records = RecordStore.getAll();
    if (records.length === 0) {
      Dialog.alert('还没有已保存的记录。');
      return;
    }
    const last = records.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
    populateForm(last);

    // 复制出来的是一张新记录：清掉 id 与图片引用，机构号沿用该网点的值
    isEditMode = false;
    editId = null;
    dom.saveId.value = '';
    dom.title.textContent = '录入日戳记录（复制自上一条）';
    setPhotos([]);

    dom.postOffice.focus();
    dom.postOffice.select();
  }

  // ============================================================
  // 最近网点
  // ============================================================
  function recentOffices(limit) {
    const seen = new Set();
    const out = [];
    const records = RecordStore.getAll()
      .slice()
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    for (const r of records) {
      const name = String(r.postOffice || '').trim();
      if (!name) continue;
      const key = [r.province || '', r.city || '', r.district || '', name].join('\u0000');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
      if (out.length >= (limit || 20)) break;
    }
    return out;
  }

  function renderRecentList() {
    if (!dom.recentList) return;
    const list = recentOffices(20);
    if (list.length === 0) {
      dom.recentList.hidden = true;
      Dialog.alert('还没有已保存的记录。');
      return;
    }

    dom.recentList.innerHTML = list.map((r, i) => `
      <button type="button" class="recent-office-item" data-idx="${i}">
        <span class="recent-office-name">${escHtml(r.postOffice)}</span>
        <span class="recent-office-meta">${escHtml([r.province, r.city, r.district].filter(Boolean).join(' / '))}
          · 机构号 ${escHtml(r.institutionCode || '—')}</span>
      </button>
    `).join('');

    dom.recentList.querySelectorAll('[data-idx]').forEach(btn => {
      btn.addEventListener('click', () => applyRecentOffice(list[Number(btn.dataset.idx)]));
    });
    dom.recentList.hidden = false;
  }

  function applyRecentOffice(record) {
    if (!record) return;
    dom.province.value = record.province || '';
    updateCities();
    dom.city.value = PostmarkData.normalizeMunicipalityCity(record.province, record.city);
    updateDistricts();
    setDistrictValue(record.district || '');
    dom.postOffice.value = record.postOffice || '';
    dom.postalCode.value = record.postalCode || '';
    dom.instCode.value = record.institutionCode || '';
    instCodeManual = false;
    instLookupState = null;
    formCoords = coordsFromRecord(record);
    dom.status.value = record.status || 'open';
    updatePostalCodeHint();
    updateInstCodeHint();
    if (dom.recentList) dom.recentList.hidden = true;
    dom.postOffice.focus();
  }

  function toggleRecentList() {
    if (!dom.recentList) return;
    if (!dom.recentList.hidden) { dom.recentList.hidden = true; return; }
    renderRecentList();
  }

  // ============================================================
  // 同网点：把本次日戳追加到已有记录
  // ============================================================
  async function appendStampsToRecord(existing, incoming) {
    const merged = RecordStore.getStamps(existing).slice();
    let added = 0;

    (incoming.stamps || []).forEach((s) => {
      const number = String(s.number || '').trim();
      const material = String(s.material || '').trim();
      if (!number && !material) return;
      if (merged.some(m => m.number === number && m.material === material)) return;
      merged.push({ number, material });
      added++;
    });

    const photos = Array.isArray(existing.photos) ? existing.photos.slice() : [];
    let photoAdded = 0;
    (incoming.photos || []).forEach((p) => {
      if (p && !photos.includes(p)) { photos.push(p); photoAdded++; }
    });

    // 同网点追加时把新图片的戳种类一起带过去；已有图片的种类不覆盖
    const mergedKinds = (existing.photoKinds && typeof existing.photoKinds === 'object')
      ? { ...existing.photoKinds }
      : {};
    if (incoming.photoKinds && typeof incoming.photoKinds === 'object') {
      Object.keys(incoming.photoKinds).forEach((relPath) => {
        if (photos.includes(relPath) && incoming.photoKinds[relPath]) {
          mergedKinds[relPath] = incoming.photoKinds[relPath];
        }
      });
    }

    // 「已停用」标记同样跟着新图片带过去
    const mergedStopped = (existing.photoStopped && typeof existing.photoStopped === 'object')
      ? { ...existing.photoStopped }
      : {};
    if (incoming.photoStopped && typeof incoming.photoStopped === 'object') {
      Object.keys(incoming.photoStopped).forEach((relPath) => {
        if (photos.includes(relPath) && incoming.photoStopped[relPath]) {
          mergedStopped[relPath] = true;
        }
      });
    }

    // 已有记录没有坐标时，把这次查询到的带过去（不覆盖已有值）
    const patch = { stamps: merged, photos, photoKinds: mergedKinds, photoStopped: mergedStopped };
    const existingCoords = RecordStore.getCoords(existing);
    const incomingCoords = RecordStore.getCoords(incoming);
    if (!existingCoords && incomingCoords) {
      patch.latitude = incomingCoords.latitude;
      patch.longitude = incomingCoords.longitude;
      patch.coordCheckedAt = incoming.coordCheckedAt;
      patch.coordSource = incoming.coordSource;
    }

    RecordStore.update(existing.id, patch);

    const head = added > 0
      ? `已把 ${added} 把日戳追加到「${existing.postOffice}」。`
      : `「${existing.postOffice}」已有相同的戳号 / 材质，未新增日戳。`;
    const photoNote = photoAdded > 0 ? `\n同时追加了 ${photoAdded} 张图片。` : '';
    await Dialog.alert(
      `${head}${photoNote}\n\n原记录保留盖销日期 ${existing.cancelDate || '—'}；如需改日期请编辑该记录。`
    );
  }

  // ============================================================
  // 表单填充 (编辑模式)
  // ============================================================
  function populateForm(record) {
    isEditMode = true;
    editId = record.id;
    dom.title.textContent = '编辑记录';
    dom.saveId.value = record.id;

    // 填充省份并触发城市更新
    dom.province.value = record.province;
    updateCities();
    // 直辖市旧记录 / 参考库口径可能把区县写进「市」，回填时统一成直辖市名
    dom.city.value = PostmarkData.normalizeMunicipalityCity(record.province, record.city);
    updateDistricts();

    // 区县 (可能是 input 或 select)
    setDistrictValue(record.district);
    updatePostalCodeHint();

    dom.postOffice.value = record.postOffice || '';
    dom.status.value = record.status || 'open';
    dom.postalCode.value = record.postalCode || '';
    dom.instCode.value = record.institutionCode || '';
    instCodeManual = false;
    instLookupState = null;
    formCoords = coordsFromRecord(record);
    updateInstCodeHint();
    // 兼容新旧日期格式
    setCancelDateValue(record.cancelDate);

    // 戳号 / 材质：旧记录的 stampNumbers + material 由 RecordStore 归一化
    dom.stampList.innerHTML = '';
    const stamps = RecordStore.getStamps(record);
    if (stamps.length > 0) {
      stamps.forEach(s => addStampRow(s.number, s.material));
    } else {
      addStampRow('', '', true);
    }

    // 邮资机
    dom.hasMeter.checked = record.hasPostageMeter || false;
    dom.meterModel.value = record.meterModel || '';
    dom.meterNo.value = record.meterNo || '';
    dom.meterHeader.value = record.meterHeader || '';
    dom.meterLower.value = record.meterLowerRing || '';
    toggleMeterFields();

    // 风景戳
    dom.hasScenic.checked = record.hasScenicPostmark || false;
    dom.scenicList.innerHTML = '';
    if (record.scenicNames && record.scenicNames.length > 0) {
      record.scenicNames.forEach(s => addScenicRow(s));
    }
    toggleScenicFields();

    // 图片：记录里只存相对路径，界面按路径从 /images/ 取缩略图
    setPhotos(record.photos, record.photoKinds, record.photoStopped);

    dom.notes.value = record.notes || '';
    refreshNotesPreview();
  }

  /** 两条记录是否指同一个网点（省 + 市 + 县 + 邮局名） */
  function isSameOffice(a, b) {
    const norm = (v) => String(v == null ? '' : v).trim();
    if (!a || !b) return false;
    return norm(a.province) === norm(b.province)
      && norm(a.city) === norm(b.city)
      && norm(a.district) === norm(b.district)
      && norm(a.postOffice) === norm(b.postOffice);
  }

  // ============================================================
  // 表单提交
  // ============================================================
  async function handleSubmit(e) {
    e.preventDefault();
    await saveEntry(false);
  }

  /**
   * 新建记录保存成功后，处理与愿望清单的关联：
   *   1) 从愿望点「建日戳」进来（pendingWishId）→ 直接关联并标记已回；
   *   2) 普通新建但命中愿望网点 → 问一句再关联（不打断已保存的记录）。
   * 只关联没有 recordId 的愿望，避免覆盖已有的回件记录。
   */
  async function linkWishAfterSave(record) {
    if (!record || !record.id || typeof WishStore === 'undefined') return;
    const explicitId = pendingWishId;
    pendingWishId = '';
    if (record.wishId) return;

    let wish = explicitId ? WishStore.getById(explicitId) : null;
    const explicit = Boolean(wish);
    if (!wish) {
      wish = WishStore.findMatch(record);
      if (!wish || wish.recordId) return;
    }

    if (!explicit) {
      const statusLabel = WishStore.STATUS_LABEL[wish.status] || wish.status;
      const ok = await Dialog.confirm(
        `该网点在愿望清单中（${statusLabel}）。\n\n`
        + `要把这条记录关联到愿望「${wish.name || '未命名邮局'}」并标记为「已回」吗？`
      );
      if (!ok) return;
    }

    try {
      RecordStore.update(record.id, { wishId: wish.id });
      WishStore.linkRecord(wish.id, record.id, { markReplied: true });
      if (typeof showToast === 'function') {
        showToast(`已关联愿望「${wish.name || '未命名邮局'}」并标记为已回`, 'success');
      }
    } catch (e) {
      console.warn('[EntryForm] 关联愿望失败:', e);
    }
  }

  /**
   * 保存一条记录。
   * @param {boolean} continueNext true = 保存并继续（保留省 / 市 / 日期，区/县回到「请选择」，
   *        清空网点名称、邮编、机构号与戳号）
   */
  async function saveEntry(continueNext) {
    if (dom.recentList) dom.recentList.hidden = true;

    // 基础验证
    const prov = dom.province.value;
    const city = dom.city.value;
    const po = dom.postOffice.value.trim();
    const pc = dom.postalCode.value.trim();
    let ic = dom.instCode.value.trim();
    const cd = getCancelDateValue();
    const stampRows = collectStampRows();
    const stampValues = stampRows.map(r => ({ number: r.number, material: r.material }));
    const isFake = dom.status.value === 'fake';

    if (!prov) { await Dialog.alert('请选择省份'); return; }
    if (!city) { await Dialog.alert('请选择城市'); return; }
    if (!po)   { await Dialog.alert('请输入邮局名称'); return; }
    if (!pc || !/^\d{6}$/.test(pc)) { await Dialog.alert('请输入有效的6位邮政编码'); return; }

    // 机构号还空着：保存前按名称补查一次，避免填完名称直接点保存时漏掉。
    // 假邮局不在参考库，跳过查询，直接用下面的兜底码。
    if (!ic && po.length >= 2 && !isFake) {
      await lookupInstCode();
      ic = dom.instCode.value.trim();
    }

    // 手填了但位数不对：仍然拦一下，避免把 7 位数当机构号存进去
    if (ic && !/^\d{8}$/.test(ic)) { await Dialog.alert('机构号必须为8位数字'); return; }

    // 查不到机构号不再拦截保存：用邮编生成一个兜底码，记录上标「待核」，
    // 事后可在待核清单里按名称纠正（scripts/fix-instcode.js）。
    const instCodeGenerated = !ic;
    if (instCodeGenerated) {
      ic = buildFallbackInstCode(pc, { province: prov, city, district: getDistrictValue(), postOffice: po });
      if (!ic) { await Dialog.alert('请输入有效的6位邮政编码'); return; }
    }

    if (!cd || !/^\d{10}$/.test(cd)) { await Dialog.alert('请选择完整的盖销日期和时间'); return; }

    // 材质必选：每把日戳（包括无戳号的那把）都要选材质
    const missingMaterial = stampRows.filter(r => !r.material);
    if (missingMaterial.length > 0) {
      const names = missingMaterial.map(r => (r.number ? `戳号 ${r.number}` : '无戳号')).join('、');
      await Dialog.alert(`请为每把日戳选择材质。\n\n未选：${names}`);
      const first = missingMaterial[0].row.querySelector('.stamp-material');
      if (first) {
        if (typeof first.scrollIntoView === 'function') first.scrollIntoView({ block: 'center' });
        first.focus();
      }
      return;
    }

    if (stampValues.length === 0) { await Dialog.alert('请至少保留一把日戳'); return; }

    // 坐标不在表单里显示，也不在编辑时改：只给新建记录写入本次查询到的坐标。
    // 已有记录要改坐标，走记录详情 / 网点分布页的「定位」。
    const coords = (!isEditMode && formCoords && formCoords.code === ic) ? formCoords : null;

    // 获取区县值 (select 或 input)
    const dist = getDistrictValue();

    // 构建记录对象
    const record = {
      province: prov,
      city,
      district: dist,
      postOffice: po,
      postalCode: pc,
      institutionCode: ic,
      status: dom.status.value,
      cancelDate: cd,
      stamps: stampValues,
      hasPostageMeter: dom.hasMeter.checked,
      meterModel: dom.hasMeter.checked ? dom.meterModel.value.trim() : '',
      meterNo: dom.hasMeter.checked ? dom.meterNo.value.trim() : '',
      meterHeader: dom.hasMeter.checked ? dom.meterHeader.value.trim() : '',
      meterLowerRing: dom.hasMeter.checked ? dom.meterLower.value.trim() : '',
      hasScenicPostmark: dom.hasScenic.checked,
      scenicNames: dom.hasScenic.checked ? getScenicValues() : [],
      photos: getPhotoPaths(),
      photoKinds: getPhotoKinds(),
      photoStopped: getPhotoStopped(),
      notes: dom.notes.value.trim(),
    };

    // 兜底码标待核；查询命中或用户自己填了 8 位码时，清掉记录上原有的待核标记
    if (instCodeGenerated) {
      record.instCodePending = true;
    } else if (!isEditMode
      || String((RecordStore.getById(editId) || {}).institutionCode || '') !== ic) {
      record.instCodePending = undefined;
    }

    if (coords) {
      record.latitude = coords.latitude;
      record.longitude = coords.longitude;
      record.coordCheckedAt = coords.checkedAt || new Date().toISOString();
      record.coordSource = coords.source || undefined;
    } else if (isEditMode) {
      // 机构号改成了别的网点：原坐标不再对应，清掉（之后用「定位」重新设置）
      const original = RecordStore.getById(editId);
      if (original && String(original.institutionCode || '') !== ic) {
        record.latitude = undefined;
        record.longitude = undefined;
        record.coordCheckedAt = undefined;
        record.coordSource = undefined;
      }
    }

    // 同网点识别：省 + 市 + 县 + 邮局名完全相同
    if (!isEditMode) {
      const sameOffice = RecordStore.findSameOffice(record);
      if (sameOffice.length > 0) {
        const existing = sameOffice
          .slice()
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
        const loc = [record.province, record.city, record.district].filter(Boolean).join(' / ');
        const choice = await Dialog.choice(
          `「${loc} / ${record.postOffice}」已有 ${sameOffice.length} 条记录。\n\n`
          + `现有：机构号 ${existing.institutionCode || '—'}，`
          + `盖销 ${existing.cancelDate || '—'}，`
          + `${RecordStore.formatStamps(existing) || '无戳号'}\n\n`
          + '请选择处理方式：\n'
          + '· 追加戳号：把本次填写的日戳并入已有记录（保留原盖销日期）\n'
          + '· 编辑已有记录：打开已有记录，并把本次戳号带过去\n'
          + '· 仍然新建：另存为一条新记录',
          [
            { value: 'append', label: '追加戳号', primary: true },
            { value: 'edit', label: '编辑已有记录' },
            { value: 'new', label: '仍然新建' },
            { value: 'cancel', label: '取消' },
          ]
        );
        if (!choice || choice === 'cancel') return;

        if (choice === 'append') {
          await appendStampsToRecord(existing, record);
          clearDraft();
          if (continueNext) resetForNextRecord();
          else closeForm({ skipDraft: true });
          return;
        }
        if (choice === 'edit') {
          clearDraft();
          openForm(existing, {
            extraStamps: record.stamps,
            extraPhotos: record.photos,
            extraPhotoKinds: record.photoKinds,
            extraPhotoStopped: record.photoStopped,
          });
          return;
        }

        // 仍然新建：机构号是网点本身的编码，同一网点就该同号，不再换值
      }
    }

    // 重复机构号校验：同一网点的多条记录允许同号（机构号标识网点，不标识记录）；
    // 不同网点撞号才提示，多半是邮编或手填的机构号有误。
    // 兜底码已经避开了其它网点占用的号，不再拦截（否则查不到机构号的网点就存不进去）。
    if (!isEditMode && !instCodeGenerated) {
      const existing = RecordStore.getByInstCode(record.institutionCode);
      if (existing && !isSameOffice(existing, record)) {
        await Dialog.alert(
          `机构号 "${record.institutionCode}" 已被「${existing.postOffice || '其它网点'}」使用，请核对`
        );
        return;
      }
    }

    // 保存
    try {
      if (isEditMode) {
        RecordStore.update(editId, record);
      } else {
        const saved = RecordStore.add(record);
        await linkWishAfterSave(saved || record);
      }
    } catch (e) {
      // 多为 localStorage 配额已满，或记录数据损坏时的写入保护
      await Dialog.alert('保存失败：' + (e && e.message ? e.message : e));
      return;
    }

    clearDraft();

    // 兜底码要让人知道是造出来的，不然会被当成真实机构号
    if (instCodeGenerated && typeof showToast === 'function') {
      showToast(
        isFake
          ? `假邮局：已生成占位机构号 ${ic}`
          : `机构号未匹配，已生成待核码 ${ic}`,
        'info'
      );
    }

    if (continueNext) {
      resetForNextRecord();
    } else {
      closeForm({ skipDraft: true });
    }
  }

  // ============================================================
  // 辅助: 当前时间格式化为 YYYY.MM.DD.HH
  // ============================================================
  function nowFormatted() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}`;
  }

  // ============================================================
  // 开关
  // ============================================================
  /** 编辑模式打开时，把「同网点」流程里当前表单的戳号 / 图片一起带过去 */
  function applyExtraToForm(options) {
    const opts = options || {};

    if (Array.isArray(opts.extraStamps) && opts.extraStamps.length > 0) {
      let merged = getStampValues()
        .filter(s => s.number || s.material)
        .map(s => ({ number: s.number, material: s.material }));
      opts.extraStamps.forEach((s) => {
        const number = String(s.number || '').trim();
        const material = String(s.material || '').trim();
        if (!number && !material) return;
        if (!merged.some(m => m.number === number && m.material === material)) {
          merged.push({ number, material });
        }
      });
      if (merged.length === 0) merged = [{ number: '', material: '' }];
      dom.stampList.innerHTML = '';
      merged.forEach(s => addStampRow(s.number, s.material, false));
    }

    if (Array.isArray(opts.extraPhotos) && opts.extraPhotos.length > 0) {
      const photos = Array.from(new Set([...(photoSaved || []), ...opts.extraPhotos.filter(Boolean)]));
      // 带过来的图片可能已经选过种类：已有的标记优先，缺的才补
      const mergedKinds = { ...photoKinds };
      if (opts.extraPhotoKinds && typeof opts.extraPhotoKinds === 'object') {
        Object.keys(opts.extraPhotoKinds).forEach((relPath) => {
          if (photos.includes(relPath) && !mergedKinds[relPath] && opts.extraPhotoKinds[relPath]) {
            mergedKinds[relPath] = opts.extraPhotoKinds[relPath];
          }
        });
      }
      const mergedStopped = { ...photoStopped };
      if (opts.extraPhotoStopped && typeof opts.extraPhotoStopped === 'object') {
        Object.keys(opts.extraPhotoStopped).forEach((relPath) => {
          if (photos.includes(relPath) && opts.extraPhotoStopped[relPath]) {
            mergedStopped[relPath] = true;
          }
        });
      }
      setPhotos(photos, mergedKinds, mergedStopped);
    }
  }

  /** 下拉框里没有该值时补一个（港澳台 / 参考库改名后的旧网点名） */
  function ensureSelectOption(sel, value) {
    const text = String(value == null ? '' : value).trim();
    if (!sel || !sel.options || !text) return;
    if (Array.from(sel.options).some(o => o.value === text)) return;
    const opt = document.createElement('option');
    opt.value = text;
    opt.textContent = text;
    sel.appendChild(opt);
  }

  /**
   * 用网点查询结果预填新建表单（省 / 市 / 县 / 邮局名 / 邮编）。
   * 不写草稿、不弹草稿恢复提示，避免覆盖刚选中的网点。
   * @param {{province?:string, city?:string, district?:string, name?:string,
   *          postOffice?:string, postalCode?:string}} prefill
   */
  function openPrefill(prefill) {
    openForm(null, { skipDraftPrompt: true });
    if (!prefill) return;

    const province = String(prefill.province || '').trim();
    const city = String(prefill.city || '').trim();
    const district = String(prefill.district || '').trim();
    const name = String(prefill.name || prefill.postOffice || '').trim();
    const postalCode = String(prefill.postalCode || '').trim();
    pendingWishId = String(prefill.wishId || '').trim();

    if (province) {
      ensureSelectOption(dom.province, province);
      dom.province.value = province;
      updateCities();
    }
    if (city) {
      // 直辖市的参考库把区县写进「市」，预填时映射回直辖市名
      const cityValue = PostmarkData.normalizeMunicipalityCity(province, city);
      ensureSelectOption(dom.city, cityValue);
      dom.city.value = cityValue;
      updateDistricts();
    }
    if (district) {
      ensureSelectOption(dom.district, district);
      setDistrictValue(district);
    }
    if (name) dom.postOffice.value = name;
    if (postalCode) {
      dom.postalCode.value = postalCode;
    }
    updatePostalCodeHint();
    updateInstCodeHint();
    // 名称与行政区都来自网点参考库：进表单后直接按名称查一次真机构号
    if (name && name.length >= 2 && province && city) lookupInstCode();
    dom.postOffice.focus();
    dom.postOffice.select();
  }

  function openForm(record, options) {
    if (dom.recentList) dom.recentList.hidden = true;
    // 换记录前先收起日历：上一次打开留下的弹窗不能再停在旧月份
    closeCalendar();
    pendingWishId = '';
    dom.overlay.classList.add('active');
    document.body.style.overflow = 'hidden';

    if (record) {
      populateForm(record);
      applyExtraToForm(options);
    } else {
      // 新建模式：重置表单
      isEditMode = false;
      editId = null;
      dom.title.textContent = '录入日戳记录';
      dom.saveId.value = '';
      dom.form.reset();
      dom.meterFields.style.display = 'none';
      dom.scenicFields.style.display = 'none';
      dom.stampList.innerHTML = '';
      addStampRow('', '', true);
      dom.instCode.value = '';
      instCodeManual = false;
      instLookupState = null;
      updateInstCodeHint();
      resetPhotos();
      // 默认日期为今天，时间为当前小时
      const now = new Date();
      const pad = n => String(n).padStart(2, '0');
      _selYear = now.getFullYear(); _selMonth = now.getMonth() + 1; _selDay = now.getDate();
      dom.dateText.textContent = `${_selYear}年${String(_selMonth).padStart(2,'0')}月${String(_selDay).padStart(2,'0')}日`;
      dom.dateText.style.color = 'var(--text)';
      dom.cancelDateHour.value = pad(now.getHours());
      clearSelect(dom.city, '请先选择省份');
      dom.city.disabled = true;
      // 重置区县下拉框
      resetDistrictToSelect();
      clearSelect(dom.district, '请先选择市');
      dom.district.disabled = true;

      // 上次关闭时留下的草稿：问一次要不要恢复（从网点查询预填时跳过）
      const draft = (options && options.skipDraftPrompt) ? null : loadDraft();
      if (draft && hasDraftContent(draft)) {
        setTimeout(async () => {
          if (!dom.overlay.classList.contains('active')) return;
          const ok = await Dialog.confirm(
            `发现上次未保存的草稿（保存于 ${draftTimeText(draft.savedAt)}），是否恢复？\n\n`
            + '选择「取消」会丢弃这份草稿。'
          );
          if (ok) applyFormState(draft);
          else clearDraft();
        }, 60);
      }
    }

    // 新建时 form.reset() 清空了备注框，但不会触发 input 事件：手动刷新预览
    refreshNotesPreview();
  }

  /** 某个独立模态层（图片编辑器 / Dialog）当前是否打开 */
  function isModalLayerOpen(id) {
    const el = document.getElementById(id);
    return Boolean(el && el.classList.contains('active'));
  }

  function closeForm(options) {
    const skipDraft = Boolean(options && options.skipDraft);
    pendingWishId = '';
    // 新建模式下关闭表单 = 用户可能只是暂时离开：留一份草稿，下次打开可恢复
    if (!isEditMode && !skipDraft && dom.overlay.classList.contains('active')) {
      saveDraft();
    }
    closeCalendar();
    // 清空本表单的图片路径，避免串到下一次录入
    resetPhotos();
    if (dom.recentList) dom.recentList.hidden = true;
    dom.overlay.classList.remove('active');
    document.body.style.overflow = '';
  }

  // ============================================================
  // 初始化
  // ============================================================
  function init() {
    cacheDoms();

    if (typeof Markdown !== 'undefined' && dom.notes) Markdown.preview(dom.notes);

    // 填充省份下拉
    const provs = PostmarkData.getAllProvinces();
    populateSelect(dom.province, provs.map(p => p.name), '请选择省份');

    // 日历默认今天 + 小时下拉
    const now = new Date();
    _selYear = now.getFullYear(); _selMonth = now.getMonth() + 1; _selDay = now.getDate();
    dom.dateText.textContent = `${_selYear}年${String(_selMonth).padStart(2,'0')}月${String(_selDay).padStart(2,'0')}日`;
    dom.dateText.style.color = 'var(--text)';
    populateHourSelect(dom.cancelDateHour, String(now.getHours()).padStart(2, '0'));

    // 日历组件（独立测试页可能没有加载 calendar.js，此时只保留日期默认值）
    if (typeof CalendarPopup !== 'undefined' && CalendarPopup && CalendarPopup.create) {
      cal = CalendarPopup.create({
        popup: dom.calPopup,
        title: dom.calTitle,
        grid: dom.calGrid,
        prev: dom.calPrev,
        next: dom.calNext,
        onPick: selectDate,
      });
    }

    // 默认添加一行戳号（留空即「无戳号」）
    addStampRow('', '', true);

    // ---- 事件绑定 ----

    // 省 → 市 联动
    dom.province.addEventListener('change', updateCities);

    // 市 → 县 联动
    dom.city.addEventListener('change', updateDistricts);

    // 省 / 市 变化后，名称已填则重新按名称查机构号
    dom.province.addEventListener('change', () => { if (dom.postOffice.value.trim().length >= 2) scheduleInstLookup(); });
    dom.city.addEventListener('change', () => { if (dom.postOffice.value.trim().length >= 2) scheduleInstLookup(); });

    // 邮局类型/状态：切到「假邮局」时清掉自动匹配到的真机构号并停查 11185；
    // 切回其它状态时，名称已填则重新查一次。
    dom.status.addEventListener('change', () => {
      if (dom.status.value === 'fake') {
        if (!instCodeManual && instLookupState && instLookupState.matched) {
          dom.instCode.value = '';
        }
        instLookupState = null;
        updateInstCodeHint();
        return;
      }
      updateInstCodeHint();
      if (dom.postOffice.value.trim().length >= 2) scheduleInstLookup(0);
    });

    // 邮政编码 → PO 自动填充（机构号只由网点名称查询，不再按邮编生成）
    dom.postalCode.addEventListener('input', function () {
      updateInstCodeHint();
      const code = this.value.trim();
      if (code.length === 6 && /^\d{6}$/.test(code)) {
        poAutoFillByCode(code);
      } else {
        hidePOSuggestions();
      }
    });

    // 机构号手改：记下手填状态，避免被名称查询覆盖；改完顺手补一次坐标（不显示）
    dom.instCode.addEventListener('input', () => {
      instCodeManual = true;
      updateInstCodeHint();
      scheduleCoordsLookup();
    });

    // 网点名称 → PO 模糊搜索
    dom.postOffice.addEventListener('input', function () {
      clearTimeout(_poDebounceTimer);
      const query = this.value.trim();
      if (query.length >= 2) {
        _poDebounceTimer = setTimeout(() => poSearchByName(query), 300);
      } else {
        hidePOSuggestions();
      }
    });
    // 网点名称失焦时隐藏建议 (延迟以允许点击)，并按名称查一次机构号
    dom.postOffice.addEventListener('blur', () => {
      setTimeout(hidePOSuggestions, 200);
      lookupInstCode();
    });
    dom.postOffice.addEventListener('focus', function () {
      const query = this.value.trim();
      if (query.length >= 2) poSearchByName(query);
    });

    // 日历弹窗：点击输入框切换（翻月 / 年历切换由组件内部处理）
    dom.dateInput.addEventListener('click', toggleCalendar);

    // 添加戳号
    dom.addStampBtn.addEventListener('click', () => addStampRow('', ''));

    // 邮资机条件切换
    dom.hasMeter.addEventListener('change', toggleMeterFields);

    // 风景戳条件切换
    dom.hasScenic.addEventListener('change', toggleScenicFields);

    // 添加风景戳名称
    dom.addScenicBtn.addEventListener('click', () => addScenicRow(''));

    // ---- 图片上传 ----
    if (dom.photoAddBtn) {
      dom.photoAddBtn.addEventListener('click', () => dom.photoInput.click());
    }
    if (dom.photoInput) {
      dom.photoInput.addEventListener('change', async function () {
        // 先把 FileList 拷成真数组，再清空 input.value。
        // FileList 是**活对象**：直接 this.value = '' 会把它一并清空，
        // 于是"选了文件却什么都没发生"，而且不报任何错。
        const files = Array.from(this.files || []);
        this.value = '';
        await handleFilesPicked(files);
      });
    }
    if (dom.photoArea) {
      // 拖拽上传（设计稿 3.1：作为"后续功能"，这里顺手支持，不额外增加界面）
      dom.photoArea.addEventListener('dragover', (e) => {
        // 正在拖动缩略图排序时，不要把这张图当成新文件再上传一次
        if (photoDragEl) { e.preventDefault(); return; }
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
        e.preventDefault();
        dom.photoArea.classList.add('photo-dragover');
      });
      dom.photoArea.addEventListener('dragleave', (e) => {
        if (e.target === dom.photoArea) dom.photoArea.classList.remove('photo-dragover');
      });
      dom.photoArea.addEventListener('drop', async (e) => {
        if (photoDragEl) { e.preventDefault(); return; }
        if (!e.dataTransfer || !e.dataTransfer.files || e.dataTransfer.files.length === 0) return;
        e.preventDefault();
        dom.photoArea.classList.remove('photo-dragover');
        await handleFilesPicked(e.dataTransfer.files);
      });
    }
    if (dom.photoList) {
      // 缩略图拖动排序：拖动中实时移动，松手（drop / dragend）时提交顺序
      dom.photoList.addEventListener('dragover', (e) => {
        if (!photoDragEl) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        movePhotoDragTo(e.clientX, e.clientY);
      });
      dom.photoList.addEventListener('drop', (e) => {
        if (!photoDragEl) return;
        e.preventDefault();
        e.stopPropagation();
        finishPhotoDrag();
      });
    }
    // 拖动缩略图时，别让 dataTransfer 里的 text/plain 落进备注框等输入控件
    dom.overlay.addEventListener('drop', (e) => {
      if (!photoDragEl) return;
      e.preventDefault();
    });
    // 拖到一半切走窗口（Alt+Tab 等）时可能收不到 dragend：失焦时把顺序落下来
    window.addEventListener('blur', () => {
      if (photoDragEl) finishPhotoDrag();
    });

    // Ctrl/Cmd+V 粘贴截图上传：只处理剪贴板里的图片，文本粘贴照常走输入框
    document.addEventListener('paste', async (e) => {
      if (!dom.overlay.classList.contains('active')) return;
      // 确认框 / 图片编辑器打开时，粘贴留给它
      if (isModalLayerOpen('dialog-overlay') || isModalLayerOpen('image-editor-overlay')) return;

      const files = clipboardImageFiles(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      closeKindPopover();
      await handleFilesPicked(files);
    });

    // 提交 / 保存并继续
    dom.form.addEventListener('submit', handleSubmit);
    if (dom.submitContinueBtn) {
      dom.submitContinueBtn.addEventListener('click', () => saveEntry(true));
    }

    // 取消
    dom.cancelBtn.addEventListener('click', closeForm);

    // 快捷：复制上一条 / 最近网点
    if (dom.copyLastBtn) dom.copyLastBtn.addEventListener('click', copyLastRecord);
    if (dom.recentBtn) {
      dom.recentBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleRecentList();
      });
    }
    document.addEventListener('click', (e) => {
      if (!dom.recentList || dom.recentList.hidden) return;
      if (dom.recentList.contains(e.target) || (dom.recentBtn && dom.recentBtn.contains(e.target))) return;
      dom.recentList.hidden = true;
    });

    // 点击遮罩关闭
    dom.overlay.addEventListener('click', (e) => {
      if (e.target === dom.overlay) closeForm();
    });

    // 页面刷新 / 关闭窗口前留一份草稿
    window.addEventListener('beforeunload', () => {
      if (!isEditMode && dom.overlay && dom.overlay.classList.contains('active')) saveDraft();
    });

    // 快捷键：Ctrl/Cmd+S 保存；Esc 关闭（对话框优先）
    document.addEventListener('keydown', (e) => {
      if (!dom.overlay.classList.contains('active')) return;
      if (isModalLayerOpen('image-editor-overlay') || isModalLayerOpen('dialog-overlay')) return;

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && String(e.key).toLowerCase() === 's') {
        e.preventDefault();
        saveEntry(false);
        return;
      }

      if (e.key !== 'Escape') return;

      // 最近网点列表展开时，Esc 先收起它
      if (dom.recentList && !dom.recentList.hidden) {
        dom.recentList.hidden = true;
        return;
      }

      closeForm();
    });
  }

  // ============================================================
  // 公开 API
  // ============================================================
  return { init, open: openForm, openPrefill, close: closeForm };

})();
