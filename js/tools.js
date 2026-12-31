/**
 * 工具箱 — 常用小工具集
 * =======================
 * 依赖: RecordStore / PostmarkData / PODatabase / OrgCode
 * 独立初始化，由 app.js 协调页面切换
 */
(function () {

  const $ = (id) => document.getElementById(id);

  // 网点检索 / 随机网点：供 app.js 在进入页面时刷新
  // （网点数据在应用启动后才从 base 导入，初始化时下拉可能还是空的）
  let refreshPOSearch = () => {};
  let refreshRandomPO = () => {};
  // 网点检索高级筛选弹窗的收起函数（initPOSearchTool 里赋值；供 app.js 的 Esc 链与页面切换调用）
  let poSearchCloseFilter = () => false;

  // ============================================================
  // 工具1: 机构号查询
  // ============================================================
  /**
   * 选省 / 市 / 县并输入网点名称，按 11185 网点数据查出真实机构号。
   * 名称候选与「录入日戳」同源（PODatabase 网点参考库）；
   * 查询本身由服务端代发（见 orgcode.js），这里只管交互。
   */
  function initInstCodeTool() {
    const provSel = $('tool-inst-prov');
    const citySel = $('tool-inst-city');
    const distSel = $('tool-inst-district');
    const branchSel = $('tool-inst-branch');
    const nameGroup = $('tool-inst-name-group');
    const nameInput = $('tool-inst-name');
    const btn = $('tool-inst-query');
    const result = $('tool-inst-result');
    const codeEl = $('tool-inst-code');
    const detailEl = $('tool-inst-detail');

    if (!btn || !nameInput) return;

    let suggestTimer = null;
    let suggestEl = null;

    function esc(s) {
      const d = document.createElement('div');
      d.textContent = s == null ? '' : String(s);
      return d.innerHTML;
    }

    // ---- 省 / 市 / 县联动（与录入表单同一套行政区数据） ----
    function populateProvinces() {
      provSel.innerHTML = '<option value="">请选择省份</option>' +
        PostmarkData.getAllProvinces()
          .map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`)
          .join('');
    }

    /** 分公司 = 省级分公司，选项与省份一一对应（港澳台没有对应分公司，不列） */
    function populateBranches() {
      if (!branchSel) return;
      const skip = ['香港特别行政区', '澳门特别行政区', '台湾省'];
      branchSel.innerHTML = '<option value="">按分公司筛选（可选）</option>' +
        PostmarkData.getAllProvinces()
          .filter(p => !skip.includes(p.name))
          .map(p => `<option value="${esc(p.name)}分公司">${esc(p.name)}分公司</option>`)
          .join('');
    }

    /** 分公司选中时，省 / 市 / 县 三级让位（二选一） */
    function setRegionMode(useBranch) {
      const disabled = Boolean(useBranch);
      provSel.disabled = disabled;
      citySel.disabled = disabled || !provSel.value;
      distSel.disabled = disabled || !citySel.value;
    }

    function populateCities() {
      const province = provSel.value;
      citySel.innerHTML = `<option value="">${province ? '全部城市' : '请先选择省份'}</option>`;
      citySel.disabled = Boolean(branchSel && branchSel.value) || !province;
      if (province) {
        PostmarkData.getProvinceCityNames(province)
          .forEach(c => { citySel.innerHTML += `<option value="${esc(c)}">${esc(c)}</option>`; });
      }
    }

    function populateDistricts() {
      const city = citySel.value;
      distSel.innerHTML = `<option value="">${city ? '全部区县' : '请先选择市'}</option>`;
      distSel.disabled = Boolean(branchSel && branchSel.value) || !city;
      if (city) {
        PostmarkData.getDistricts(city)
          .forEach(d => { distSel.innerHTML += `<option value="${esc(d)}">${esc(d)}</option>`; });
      }
    }

    // ---- 网点候选：与「录入日戳」同源（PODatabase），省 / 市 / 县限制候选范围 ----
    function ensureSuggestionsEl() {
      if (!suggestEl && nameGroup) {
        suggestEl = document.createElement('div');
        suggestEl.id = 'tool-inst-suggestions';
        suggestEl.className = 'po-suggestions';
        nameGroup.appendChild(suggestEl);
      }
      return suggestEl;
    }

    function hideSuggestions() {
      if (suggestEl) {
        suggestEl.style.display = 'none';
        suggestEl.innerHTML = '';
      }
    }

    /** 选中的分公司对应的省（未选分公司时返回空串） */
    function branchProvince() {
      if (!branchSel || !branchSel.value) return '';
      return branchSel.value.replace(/分公司$/, '');
    }

    function currentFilter() {
      const branchProv = branchProvince();
      if (branchProv) return { province: branchProv, city: '', district: '' };
      return { province: provSel.value, city: citySel.value, district: distSel.value };
    }

    /**
     * 候选网点：2 字以上按名称匹配（同「录入日戳」），再用省 / 市 / 县收窄；
     * 关键字不足 2 字但已选行政区时，列出该辖区的网点供挑选。
     */
    function findCandidates(keyword) {
      if (typeof PODatabase === 'undefined') return [];
      const filter = currentFilter();
      const kw = String(keyword || '').trim();

      if (kw.length >= 2) {
        const region = {};
        if (filter.province) region.province = filter.province;
        if (filter.city) region.city = filter.city;
        const pool = PODatabase.searchByName(kw, 50, region);
        if (!filter.district) return pool.slice(0, 8);
        const strict = pool.filter(r => r.district === filter.district);
        // 参考库的区县写法未必与行政区划表一致：按区县查空了就放宽到市
        return (strict.length ? strict : pool).slice(0, 8);
      }

      if (!filter.province && !filter.city) return [];
      const base = {
        province: filter.province,
        city: filter.city,
        limit: 8,
        includeHistory: false,
      };
      let found = PODatabase.search({ ...base, district: filter.district });
      if (found.length === 0 && filter.district) found = PODatabase.search(base);
      return found;
    }

    function showSuggestions(list) {
      const container = ensureSuggestionsEl();
      if (!container) return;
      if (!list || list.length === 0) { hideSuggestions(); return; }

      container.innerHTML = '<div class="po-suggestions-header">候选网点（点击选择）：</div>';
      list.forEach((c) => {
        const item = document.createElement('div');
        item.className = 'po-suggestion-item';
        // 直辖市参考库把区县写进「市」，映射后省 / 市 同名的部分只留一次
        const city = PostmarkData.normalizeMunicipalityCity(c.province, c.city);
        const loc = [c.province, city, c.district].filter(Boolean)
          .filter((p, i, arr) => p !== arr[i - 1])
          .join('/');
        item.innerHTML =
          `<span class="po-si-name">${esc(c.name)}</span>` +
          `<span class="po-si-code">${esc(c.postalCode || '')}</span>` +
          `<span class="po-si-loc">${esc(loc)}</span>`;
        // mousedown：抢在 blur 之前处理，否则先收起就没得点了
        item.addEventListener('mousedown', (e) => { e.preventDefault(); applyCandidate(c); });
        container.appendChild(item);
      });
      container.style.display = 'block';
    }

    /** 选中候选：省 / 市 / 县一并补齐（与录入日戳一致）；分公司模式下只填名称 */
    function applyCandidate(c) {
      if (!branchProvince() && c.province) {
        if (provSel.value !== c.province) {
          provSel.value = c.province;
          populateCities();
        }
        const city = PostmarkData.normalizeMunicipalityCity(c.province, c.city);
        if (city && citySel.value !== city) {
          citySel.value = city;
          populateDistricts();
        }
        if (c.district && distSel.value !== c.district) {
          distSel.value = c.district;
        }
      }
      nameInput.value = c.name || '';
      hideSuggestions();
      runQuery();
    }

    function refreshSuggestions() {
      const filter = currentFilter();
      const query = nameInput.value.trim();
      // 关键字太短又没有行政区条件时，全库扫描没有意义
      if (query.length < 2 && !filter.province && !filter.city) { hideSuggestions(); return; }
      showSuggestions(findCandidates(query));
    }

    function showMessage(text, kind) {
      result.style.display = 'none';
      detailEl.style.display = 'block';
      detailEl.innerHTML = `<span class="is-${kind || 'warn'}">${esc(text)}</span>`;
    }

    /** 省 / 市 / 县或名称一变，上一次的查询结果就不再对应，先收起来 */
    function clearResult() {
      result.style.display = 'none';
      detailEl.style.display = 'none';
      detailEl.innerHTML = '';
      detailEl._candidates = [];
    }

    function showResult(res) {
      result.style.display = 'flex';
      result.style.borderColor = 'var(--accent-border-2)';
      result.style.background = 'var(--accent-soft-2)';
      codeEl.style.color = 'var(--accent)';
      codeEl.textContent = res.orgCode;

      detailEl.style.display = 'block';
      detailEl.innerHTML =
        `<strong>${esc(res.orgName)}</strong><br>`
        + `${esc(res.orgAddress)}`;
    }

    function showCandidates(res) {
      result.style.display = 'none';
      detailEl.style.display = 'block';
      const head = `<span class="is-warn">${esc(res.message || '没有找到匹配的网点')}</span>`;
      const candidates = res.candidates || [];
      const list = candidates.map((c, i) =>
        `<button type="button" class="tool-inst-candidate" data-idx="${i}">`
        + `${esc(c.orgCode)} · ${esc(c.orgName)} · ${esc(c.orgAddress)}</button>`
      ).join('');
      detailEl.innerHTML = head + list;
      detailEl._candidates = candidates;
    }

    // 候选点击：直接采用该网点的机构号
    detailEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.tool-inst-candidate');
      if (!btn) return;
      const list = detailEl._candidates || [];
      const picked = list[Number(btn.dataset.idx)];
      if (!picked) return;
      showResult({
        orgCode: picked.orgCode,
        orgName: picked.orgName,
        orgAddress: picked.orgAddress,
        postalCode: String(picked.orgCode || '').slice(0, 6),
      });
    });

    async function runQuery() {
      hideSuggestions();
      const region = currentFilter();
      const name = nameInput.value.trim();

      if (!region.province) { showMessage('请先选择省份，或选择一个分公司'); return; }
      if (name.length < 2) { showMessage('请输入至少 2 个字的网点名称'); return; }

      const payload = {
        province: region.province,
        city: region.city,
        district: region.district,
        name,
      };
      // 只按分公司（省）筛选时，查询半径要放大到覆盖全省
      if (branchProvince()) payload.radius = 600000;

      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = '查询中…';
      try {
        const res = await OrgCode.lookup(payload);
        if (!res || res.ok === false) {
          showMessage((res && (res.message || res.error)) || '查询失败');
          return;
        }
        if (res.matched && res.orgCode) {
          showResult(res);
        } else {
          showCandidates(res);
        }
      } catch (e) {
        showMessage('查询失败：' + (e && e.message ? e.message : '网络异常'));
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    }

    // ---- 事件（候选交互与「录入日戳」同款：300ms 防抖 + 失焦延迟收起） ----
    provSel.addEventListener('change', () => {
      // 选了省 / 市 / 县就不再按分公司筛选
      if (branchSel && branchSel.value) {
        branchSel.value = '';
        setRegionMode(false);
      }
      clearResult();
      populateCities();
      populateDistricts();
      refreshSuggestions();
    });
    citySel.addEventListener('change', () => {
      clearResult();
      populateDistricts();
      refreshSuggestions();
    });
    distSel.addEventListener('change', () => {
      clearResult();
      refreshSuggestions();
    });

    if (branchSel) {
      branchSel.addEventListener('change', () => {
        clearResult();
        if (branchSel.value) {
          // 分公司与省市县二选一：选分公司时清空三级
          provSel.value = '';
          populateCities();
          populateDistricts();
          setRegionMode(true);
        } else {
          setRegionMode(false);
        }
        refreshSuggestions();
      });
    }

    nameInput.addEventListener('input', () => {
      clearResult();
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(refreshSuggestions, 300);
    });
    nameInput.addEventListener('focus', refreshSuggestions);
    nameInput.addEventListener('blur', () => { setTimeout(hideSuggestions, 200); });
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { clearTimeout(suggestTimer); runQuery(); }
    });
    btn.addEventListener('click', runQuery);

    populateProvinces();
    populateBranches();
    populateCities();
    populateDistricts();
    setRegionMode(false);
  }

  // ============================================================
  // 工具1b: 按机构号查网点
  // ============================================================
  /**
   * 输入 8 位机构号，显示网点名称、所属省 / 市 / 区、地址，
   * 以及负责人 / 联系人 / 分公司 / 营业时间与门头照片。
   * 门头照片不缓存：营业状态每次都重新请求，图片地址加时间戳绕开浏览器缓存。
   */
  function initOrgCodeToOfficeTool() {
    const input = $('tool-orgcode-input');
    const btn = $('tool-orgcode-query');
    const result = $('tool-orgcode-result');
    const nameEl = $('tool-orgcode-name');
    const detailEl = $('tool-orgcode-detail');

    if (!input || !btn) return;

    function esc(s) {
      const d = document.createElement('div');
      d.textContent = s == null ? '' : String(s);
      return d.innerHTML;
    }

    function escAttr(s) {
      return esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    /** 门头照片：地址加时间戳，避免浏览器复用旧图 */
    function renderPhotos(urls) {
      const list = (Array.isArray(urls) ? urls : []).filter(Boolean);
      if (list.length === 0) return '';
      const imgs = list.map((url) => {
        const text = String(url);
        const src = text + (text.includes('?') ? '&' : '?') + 't=' + Date.now();
        return `<img src="${escAttr(src)}" alt="门头照片" referrerpolicy="no-referrer">`;
      }).join('');
      return `<div class="tool-office-photos">${imgs}</div>`;
    }

    function showMessage(text) {
      result.style.display = 'none';
      detailEl.style.display = 'block';
      detailEl.innerHTML = `<span class="is-warn">${esc(text)}</span>`;
    }

    /**
     * @param {object} res 网点基本信息（lookupByCode 的返回）
     * @param {object|null} status 营业状态（lookupStatus 的返回）；null = 还没查
     */
    function showOffice(res, status) {
      const region = OrgCode.regionFromAddress(res.provName, res.orgAddress);
      const loc = [region.province, region.city, region.district].filter(Boolean)
        .filter((p, i, arr) => p !== arr[i - 1])
        .join(' / ');

      const lines = [
        `机构号 ${esc(res.orgCode)}`,
        `所属：${esc(loc || '—')}`,
        `地址：${esc(res.orgAddress || '—')}`,
      ];

      if (status && status.hasData) {
        const manager = [status.managerName, status.managerPhone].filter(Boolean).join(' ');
        const contact = [status.contactName, status.contactPhone].filter(Boolean).join(' ');
        const branch = [status.branchProvince, status.branchCity, status.branchCounty]
          .filter(Boolean)
          .filter((v, i, arr) => v !== arr[i - 1])
          .join(' / ');

        if (manager) lines.push(`负责人：${esc(manager)}`);
        if (contact) lines.push(`联系人：${esc(contact)}`);
        if (branch) lines.push(`分公司：${esc(branch)}`);
        if (status.businessHours) lines.push(`营业时间：${esc(status.businessHours)}`);
      } else if (status && status.error) {
        lines.push('<span class="is-warn">负责人 / 营业时间查询失败</span>');
      } else if (status && status.checked) {
        lines.push('<span class="is-warn">该网点没有负责人 / 营业时间数据</span>');
      }

      result.style.display = 'flex';
      nameEl.textContent = res.orgName || '';
      detailEl.style.display = 'block';
      detailEl.innerHTML = lines.join('<br>')
        + renderPhotos(status && status.raw && status.raw.V_JGMTZ);

      // 点缩略图放大 / 还原（不弹浏览器默认窗口）
      detailEl.querySelectorAll('.tool-office-photos img').forEach((img) => {
        img.addEventListener('click', () => img.classList.toggle('is-large'));
      });
    }

    async function run() {
      const code = input.value.trim();
      if (!/^\d{8}$/.test(code)) { showMessage('请输入 8 位数字机构号'); return; }

      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = '查询中…';
      try {
        const res = await OrgCode.lookupByCode(code);
        if (!res || res.ok === false) {
          showMessage((res && (res.message || res.error)) || '查询失败');
          return;
        }
        if (!res.matched || !res.orgName) {
          showMessage(res.message || '没有找到该机构号对应的网点');
          return;
        }

        // 先出基本信息，再补营业状态（负责人 / 营业时间 / 业务范围 / 门头照片）
        showOffice(res, null);
        let status = null;
        try {
          status = await OrgCode.lookupStatus(code);
          if (status && status.ok === false) status = { checked: true, hasData: false, error: true };
        } catch (e) {
          status = { checked: true, hasData: false, error: true };
        }
        showOffice(res, status);
      } catch (e) {
        showMessage('查询失败：' + (e && e.message ? e.message : '网络异常'));
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    }

    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '');
      result.style.display = 'none';
      detailEl.style.display = 'none';
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') run();
    });
    btn.addEventListener('click', run);
  }

  // ============================================================
  // 工具1c: 按邮编查机构列表（支持 * 模糊位）
  // ============================================================
  /**
   * 输入 6 位邮编，可用 * 代表 0-9（最多 2 位），把展开后的每个邮编都试一遍 00~99 后缀。
   * 机构号 = 邮编 + 2 位序号，所以一个邮编要查 100 次；主题邮局不在 orgType 5 里，
   * 每个有命中的邮编再用一次邻近查询补上，避免再扫 100 次。
   */
  function initPostalSweepTool() {
    const input = $('tool-postal-input');
    const btn = $('tool-postal-query');
    const progressEl = $('tool-postal-progress');
    const resultEl = $('tool-postal-result');

    if (!input || !btn || !resultEl) return;

    const MAX_WILDCARDS = 2;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    let runSeq = 0;
    let activeRun = null;

    function esc(s) {
      const d = document.createElement('div');
      d.textContent = s == null ? '' : String(s);
      return d.innerHTML;
    }

    function setProgress(text) {
      if (progressEl) progressEl.textContent = text || '';
    }

    function showNote(text) {
      resultEl.style.display = 'block';
      resultEl.innerHTML = `<p class="tool-postal-summary">${esc(text)}</p>`;
    }

    /**
     * 解析邮编模式：数字、*、[0-2] / [05] / [0-2,5] 各算一位，共 6 位。
     * 返回 { positions, flexible } 或 { error }。
     */
    function parsePattern(pattern) {
      const positions = [];
      let i = 0;

      while (i < pattern.length) {
        const ch = pattern[i];

        if (ch === '[') {
          const end = pattern.indexOf(']', i + 1);
          if (end < 0) return { error: '方括号没有闭合' };

          const body = pattern.slice(i + 1, end);
          const set = new Set();
          for (const part of body.split(',')) {
            const piece = part.trim();
            if (!piece) continue;
            const range = /^(\d)\s*-\s*(\d)$/.exec(piece);
            if (range) {
              const from = Number(range[1]);
              const to = Number(range[2]);
              if (from > to) return { error: `区间「${piece}」的起点大于终点` };
              for (let digit = from; digit <= to; digit++) set.add(digit);
            } else if (/^\d+$/.test(piece)) {
              for (const digit of piece) set.add(Number(digit));
            } else {
              return { error: `无法识别「${piece}」` };
            }
          }
          if (!set.size) return { error: '方括号里没有数字' };

          positions.push([...set].sort((a, b) => a - b));
          i = end + 1;
        } else if (ch === '*') {
          positions.push([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
          i++;
        } else if (/\d/.test(ch)) {
          positions.push([Number(ch)]);
          i++;
        } else {
          return { error: `不支持的字符「${ch}」` };
        }
      }

      if (positions.length !== 6) return { error: '邮编需要 6 位（方括号算一位）' };
      const flexible = positions.filter((set) => set.length > 1).length;
      return { positions, flexible };
    }

    /** 按位展开成所有可能的邮编（升序） */
    function expandPositions(positions) {
      let out = [''];
      for (const set of positions) {
        const next = [];
        for (const prefix of out) {
          for (const digit of set) next.push(prefix + digit);
        }
        out = next;
      }
      return out;
    }

    /** 结果按邮编分组，每组一张表 */
    function renderGrouped(items, note) {
      resultEl.style.display = 'block';
      if (!items.length) {
        resultEl.innerHTML = `<p class="tool-postal-summary">${esc(note || '没有查到机构')}</p>`;
        return;
      }

      const groups = new Map();
      items.forEach((it) => {
        const postalCode = String(it.orgCode || '').slice(0, 6);
        if (!groups.has(postalCode)) groups.set(postalCode, []);
        groups.get(postalCode).push(it);
      });

      const postalCodes = [...groups.keys()].sort();
      let html = `<p class="tool-postal-summary">共 ${items.length} 个机构，覆盖 ${postalCodes.length} 个邮编`
        + `${note ? '，' + esc(note) : ''}</p>`;

      postalCodes.forEach((postalCode) => {
        const rows = groups.get(postalCode).map((it) => `
          <tr>
            <td class="tool-postal-code">${esc(it.orgCode)}</td>
            <td>${esc(it.orgName)}${it.orgType === '9' ? '<span class="tool-postal-tag">主题邮局</span>' : ''}</td>
            <td class="tool-postal-addr">${esc(it.orgAddress)}</td>
          </tr>`).join('');
        html += `<div class="tool-postal-group">
          <p class="tool-postal-group-title">邮编 ${esc(postalCode)} · ${groups.get(postalCode).length} 个</p>
          <table class="tool-postal-table data-table">
            <thead><tr><th style="width:110px;">机构号</th><th style="width:180px;">网点名称</th><th>地址</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`;
      });

      resultEl.innerHTML = html;
    }

    /** 单个后缀查询：被限流时退避重试 */
    async function lookupOne(code) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await OrgCode.lookupByCode(code, { orgTypes: ['5'] });
        if (res && res.ok === false && res.reason === 'throttled') {
          await sleep(700 * (attempt + 1));
          continue;
        }
        return res;
      }
      return { ok: false, matched: false, reason: 'throttled', message: '接口繁忙，未能完成查询' };
    }

    async function run() {
      const pattern = input.value.trim();
      const parsed = parsePattern(pattern);
      if (parsed.error) {
        showNote(parsed.error);
        return;
      }
      if (parsed.flexible > MAX_WILDCARDS) {
        showNote(`最多支持 ${MAX_WILDCARDS} 位模糊（* 或 [0-2] 都算一位）`);
        return;
      }

      const postalCodes = expandPositions(parsed.positions);
      const totalCodes = postalCodes.length * 100;

      // 模糊位多时请求量大，先确认一次
      if (totalCodes > 2000 && typeof Dialog !== 'undefined' && Dialog.confirm) {
        const ok = await Dialog.confirm(
          `${pattern} 会展开成 ${postalCodes.length} 个邮编、共 ${totalCodes} 个机构号，`
          + '预计需要数分钟，期间可点「停止」。是否继续？'
        );
        if (!ok) return;
      }

      if (activeRun) activeRun.cancelled = true;
      const seq = ++runSeq;
      const myRun = { cancelled: false };
      activeRun = myRun;

      btn.textContent = '停止';
      btn.disabled = false;
      resultEl.style.display = 'none';
      setProgress(`0 / ${totalCodes}`);

      const codes = [];
      postalCodes.forEach((postalCode) => {
        for (let i = 0; i < 100; i++) codes.push(postalCode + String(i).padStart(2, '0'));
      });

      // 请求越多越激进：小批量稳一点，大批量多开几路
      const concurrency = totalCodes > 2000 ? 8 : (totalCodes > 200 ? 6 : 4);
      const gap = totalCodes > 2000 ? 0 : 40;

      const found = new Map();
      let next = 0;
      let done = 0;
      let throttled = false;
      let errors = 0;
      let lastPaint = 0;

      async function worker() {
        while (true) {
          if (myRun.cancelled) return;
          const index = next++;
          if (index >= codes.length) return;
          const code = codes[index];

          let res = null;
          try {
            res = await lookupOne(code);
          } catch (e) {
            res = null;
          }
          if (myRun.cancelled) return;

          done++;
          if (res && res.matched) found.set(res.orgCode + '|' + (res.orgType || ''), res);
          else if (res && res.reason === 'throttled') throttled = true;
          else if (!res || res.ok === false) errors++;

          const now = Date.now();
          if (done % 5 === 0 || now - lastPaint > 120) {
            lastPaint = now;
            setProgress(`${done} / ${totalCodes}`);
          }
          if (gap) await sleep(gap);
        }
      }

      await Promise.all(Array.from({ length: concurrency }, worker));
      if (seq !== runSeq) return; // 已被新查询取代

      let stopped = myRun.cancelled;

      // 主题邮局：每个有命中的邮编用一次邻近查询补全
      if (!stopped) {
        const seeds = new Map();
        found.forEach((item) => {
          const postalCode = String(item.orgCode || '').slice(0, 6);
          if (item.latitude && item.longitude && !seeds.has(postalCode)) seeds.set(postalCode, item);
        });

        const seedList = [...seeds.entries()];
        let seedIndex = 0;
        let themeDone = 0;

        async function themeWorker() {
          while (true) {
            if (myRun.cancelled || seq !== runSeq) return;
            const index = seedIndex++;
            if (index >= seedList.length) return;
            const [postalCode, seed] = seedList[index];
            try {
              const theme = await OrgCode.themeByPostal({
                postalCode,
                latitude: seed.latitude,
                longitude: seed.longitude,
              });
              (theme && Array.isArray(theme.items) ? theme.items : []).forEach((item) => {
                // 同一机构号可能同时有营业网点与主题邮局两条记录，按「机构号 + 类型」区分
                const key = item.orgCode + '|' + (item.orgType || '');
                if (!found.has(key)) found.set(key, item);
              });
            } catch (e) {
              // 单个邮编的主题邮局查询失败不影响主列表
            }
            themeDone++;
            setProgress(`主题邮局 ${themeDone} / ${seedList.length}`);
            await sleep(30);
          }
        }

        await Promise.all([themeWorker(), themeWorker(), themeWorker()]);
      }
      if (seq !== runSeq) return;

      stopped = stopped || myRun.cancelled;
      if (activeRun === myRun) activeRun = null;

      const items = [...found.values()].sort((a, b) =>
        a.orgCode.localeCompare(b.orgCode) || String(a.orgType).localeCompare(String(b.orgType))
      );

      btn.textContent = '查询';
      btn.disabled = false;
      setProgress('');

      const notes = [];
      if (stopped) notes.push('已停止，结果不完整');
      if (throttled) notes.push('部分后缀因接口繁忙未查到');
      if (errors) notes.push(`${errors} 次请求失败`);
      renderGrouped(items, notes.join('；'));
    }

    btn.addEventListener('click', () => {
      // 运行中再点一次 = 停止（保留已查到的结果）
      if (activeRun) {
        activeRun.cancelled = true;
        btn.textContent = '停止中…';
        btn.disabled = true;
        return;
      }
      run();
    });

    input.addEventListener('input', () => {
      input.value = input.value.replace(/[^\d*\[\],-]/g, '');
      resultEl.style.display = 'none';
      setProgress('');
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !activeRun) run();
    });
  }

  // ============================================================
  // 工具2: 信函条码校验与生成
  // ============================================================
  /**
   * 计算校验码 — 根据 8 位序列号
   * 算法: 加权和 mod 11, 余数 0 → 5, 余数 10 → 0, 其他 → 11−余数
   */
  function calcCheckDigit(serial) {
    const weights = [8, 6, 4, 2, 3, 5, 9, 7];
    let sum = 0;
    for (let i = 0; i < 8; i++) {
      sum += parseInt(serial[i], 10) * weights[i];
    }
    const remainder = sum % 11;
    if (remainder === 0) return 5;
    const check = 11 - remainder;
    return check === 10 ? 0 : check;
  }

  /** 根据 adcode 前两位查找省级行政区名称 */
  function lookupProvince(prefix) {
    // 从 PROVINCE_DATA 构建映射: "11" → "北京市", "31" → "上海市", ...
    if (!lookupProvince._map) {
      lookupProvince._map = {};
      PROVINCE_DATA.forEach(p => {
        const key = String(p.adcode).slice(0, 2);
        lookupProvince._map[key] = p.name;
      });
    }
    return lookupProvince._map[prefix] || null;
  }

  /** 国家/地区代码映射 */
  const COUNTRY_MAP = {
    'CN': '中国', 'JP': '日本', 'KR': '韩国', 'US': '美国',
    'GB': '英国', 'DE': '德国', 'FR': '法国', 'RU': '俄罗斯',
    'AU': '澳大利亚', 'CA': '加拿大', 'SG': '新加坡', 'TH': '泰国',
    'VN': '越南', 'MY': '马来西亚', 'IN': '印度', 'IT': '意大利',
    'ES': '西班牙', 'NL': '荷兰', 'CH': '瑞士', 'NZ': '新西兰',
    'HK': '中国香港', 'MO': '中国澳门', 'TW': '中国台湾',
  };

  /** 信函种类说明 (第一位) */
  const LETTER_TYPE_MAP = {
    'X': '国内给据信函',
    'S': '国内给据印刷品',
    'R': '国际挂号信刷',
  };

  /**
   * 校验 13 位信函条码（工具页与邮件录入共用同一套算法）。
   * 只做校验与解释，不抛错；调用方决定「提示」还是「阻断」。
   *
   * @param {string} raw 扫描 / 手输的条码
   * @returns {{ok:boolean, empty?:boolean, code:string, message:string,
   *            typeDesc?:string, region?:string}}
   */
  function validateLetterBarcode(raw) {
    const code = String(raw == null ? '' : raw).replace(/\s+/g, '').toUpperCase();
    if (!code) return { ok: false, empty: true, code, message: '' };
    if (code.length !== 13) {
      return { ok: false, code, message: `应为 13 位，当前 ${code.length} 位` };
    }

    const serial = code.slice(2, 10);
    if (!/^\d{8}$/.test(serial)) {
      return { ok: false, code, message: '第 3–10 位序列号必须为 8 位数字' };
    }
    if (!/^\d$/.test(code[10])) {
      return { ok: false, code, message: '第 11 位校验码必须为数字' };
    }

    const expected = calcCheckDigit(serial);
    const actual = parseInt(code[10], 10);
    if (expected !== actual) {
      return { ok: false, code, message: `校验码不匹配（应为 ${expected}，当前 ${actual}）` };
    }

    const typeDesc = LETTER_TYPE_MAP[code[0]] || '未知信函种类';
    let region = code.slice(11, 13);
    if (code[0] === 'X' || code[0] === 'S') {
      region = /^\d{2}$/.test(region) ? (lookupProvince(region) || region) : region;
    } else if (code[0] === 'R') {
      region = /^[A-Z]{2}$/.test(region) ? (COUNTRY_MAP[region] || region) : region;
    }

    return {
      ok: true,
      code,
      message: `校验通过 · ${typeDesc} · ${region}`,
      typeDesc,
      region,
    };
  }

  function initBarcodeTool() {
    // ---- 校验 ----
    const input = $('tool-bc-input');
    const btnCheck = $('tool-bc-check');
    const verifyBox = $('tool-bc-verify');
    const elTypeInfo = $('tool-bc-type-info');
    const elRegionInfo = $('tool-bc-region-info');
    const elVerdict = $('tool-bc-verdict');

    if (!btnCheck) return;

    btnCheck.addEventListener('click', () => {
      const raw = input.value.trim().toUpperCase();
      if (raw.length !== 13) {
        showError('错误：条码必须为 13 位'); return;
      }

      // 第3-10位 (1-indexed) = indices 2-9 为序列号，必须是数字
      const serial = raw.slice(2, 10);
      if (!/^\d{8}$/.test(serial)) {
        showError('错误：第3-10位序列号必须为 8 位数字'); return;
      }

      // 第11位 (index 10) 校验码，必须是数字
      if (!/^\d$/.test(raw[10])) {
        showError('错误：第11位校验码必须为数字'); return;
      }

      // ---- 解析信函种类 ----
      const typeChar = raw[0];
      const subType = raw[1];
      const typeDesc = LETTER_TYPE_MAP[typeChar];
      if (typeDesc) {
        elTypeInfo.textContent = typeChar + ' ( ' + typeDesc + ' )  子类: ' + subType;
        elTypeInfo.style.color = 'var(--text)';
      } else {
        elTypeInfo.textContent = raw.slice(0, 2) + ' — 未知信函种类';
        elTypeInfo.style.color = 'var(--warn-strong)';
      }

      // ---- 解析地区代码 ----
      const regionCode = raw.slice(11, 13);
      if (typeChar === 'X' || typeChar === 'S') {
        // 国内：两位数字对应省级行政区 adcode 前两位
        if (/^\d{2}$/.test(regionCode)) {
          const provName = lookupProvince(regionCode);
          if (provName) {
            elRegionInfo.textContent = regionCode + ' ( ' + provName + ' )';
            elRegionInfo.style.color = 'var(--text)';
          } else {
            elRegionInfo.textContent = regionCode + ' ( 未知省份代码 )';
            elRegionInfo.style.color = 'var(--warn-strong)';
          }
        } else {
          elRegionInfo.textContent = regionCode + ' — 国内条码地区代码应为数字';
          elRegionInfo.style.color = 'var(--danger)';
        }
      } else if (typeChar === 'R') {
        // 国际：字母代表国家/地区
        if (/^[A-Z]{2}$/.test(regionCode)) {
          const countryName = COUNTRY_MAP[regionCode];
          if (countryName) {
            elRegionInfo.textContent = regionCode + ' ( ' + countryName + ' )';
            elRegionInfo.style.color = 'var(--text)';
          } else {
            elRegionInfo.textContent = regionCode + ' ( 未知国家/地区 )';
            elRegionInfo.style.color = 'var(--warn-strong)';
          }
        } else {
          elRegionInfo.textContent = regionCode + ' — 国际条码地区代码应为字母';
          elRegionInfo.style.color = 'var(--danger)';
        }
      } else {
        elRegionInfo.textContent = regionCode + ' ( 无法解析：未知信函种类 )';
        elRegionInfo.style.color = 'var(--text-5)';
      }

      // ---- 校验 ----
      const expectedCheck = calcCheckDigit(serial);
      const actualCheck = parseInt(raw[10], 10);

      verifyBox.style.display = 'block';
      if (expectedCheck === actualCheck) {
        elVerdict.textContent = '✓ 校验通过';
        elVerdict.style.color = 'var(--accent)';
        verifyBox.style.borderColor = 'var(--accent-border-2)';
        verifyBox.style.background = 'var(--accent-soft-2)';
      } else {
        elVerdict.textContent = '✗ 校验失败，期望校验码为 ' + expectedCheck + '，实际为 ' + actualCheck;
        elVerdict.style.color = 'var(--danger)';
        verifyBox.style.borderColor = 'var(--danger)';
        verifyBox.style.background = 'var(--danger-soft-2)';
      }
    });

    /** 显示错误信息 */
    function showError(msg) {
      elTypeInfo.textContent = '-';
      elTypeInfo.style.color = 'var(--text-5)';
      elRegionInfo.textContent = '-';
      elRegionInfo.style.color = 'var(--text-5)';
      verifyBox.style.display = 'block';
      elVerdict.textContent = msg;
      elVerdict.style.color = 'var(--danger)';
      verifyBox.style.borderColor = 'var(--danger)';
      verifyBox.style.background = 'var(--danger-soft-2)';
    }

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') btnCheck.click();
    });

    // ---- 批量生成 ----
    const genKind = $('tool-bc-gen-kind');
    const genRegion = $('tool-bc-gen-region');
    const genStart = $('tool-bc-gen-start');
    const genCount = $('tool-bc-gen-count');
    const btnGen = $('tool-bc-generate');
    const genResult = $('tool-bc-gen-result');
    const genList = $('tool-bc-gen-list');

    // 限制输入为字母和数字（种类、地区）；序列号仅数字
    [genKind, genRegion].forEach(el => {
      el.addEventListener('input', () => {
        el.value = el.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
      });
    });
    genStart.addEventListener('input', () => {
      genStart.value = genStart.value.replace(/\D/g, '');
    });

    btnGen.addEventListener('click', () => {
      const kind = genKind.value.trim();
      const region = genRegion.value.trim();
      const startSerial = genStart.value.trim();
      const count = parseInt(genCount.value, 10) || 5;

      if (kind.length !== 2) { genList.value = '错误：信函种类必须为 2 位（字母或数字）'; genResult.style.display = 'block'; return; }
      if (region.length !== 2) { genList.value = '错误：地区代码必须为 2 位（字母或数字）'; genResult.style.display = 'block'; return; }
      if (!/^\d{8}$/.test(startSerial)) { genList.value = '错误：起始序列号必须为 8 位数字'; genResult.style.display = 'block'; return; }
      if (count < 1 || count > 100) { genList.value = '错误：生成数量需在 1-100 之间'; genResult.style.display = 'block'; return; }

      const start = parseInt(startSerial, 10);
      const codes = [];
      for (let i = 0; i < count; i++) {
        const serial = String(start + i).padStart(8, '0');
        if (serial.length > 8) { genList.value = '错误：起始序列号过大，超出 8 位范围'; genResult.style.display = 'block'; return; }
        const check = calcCheckDigit(serial);
        // 格式: 信函种类(2) + 序列号(8) + 校验码(1) + 地区代码(2) = 13 位
        codes.push(kind + serial + check + region);
      }
      genList.value = codes.join('\n');
      genResult.style.display = 'block';
    });

    // ---- 复制全部 ----
    $('tool-bc-copy-all').addEventListener('click', () => {
      const text = genList.value;
      if (!text) return;
      navigator.clipboard.writeText(text).then(() => {
        const btn = $('tool-bc-copy-all');
        const orig = btn.textContent;
        btn.textContent = '已复制';
        btn.classList.add('copied');
        setTimeout(() => { btn.textContent = orig; btn.classList.remove('copied'); }, 1500);
      }).catch(() => {});
    });
  }

  // ============================================================
  // 工具3: 条码展示
	  // ============================================================
	  function initBarcodeDisplayTool() {
		const input = $('tool-bc-show-input');
		const btnGen = $('tool-bc-show-gen');
		const formatSelect = $('tool-bc-show-format');
		const resultBox = $('tool-bc-show-result');
		const msgEl = $('tool-bc-show-msg');
		const svgEl = $('tool-bc-show-svg');
		const textEl = $('tool-bc-show-text');
		const btnDownload = $('tool-bc-show-download');

		if (!btnGen) return;

		/** 显示错误信息 */
		function showError(msg) {
			msgEl.textContent = msg;
			msgEl.style.display = 'block';
			svgEl.innerHTML = '';
			textEl.textContent = '';
			resultBox.style.display = 'block';
		}

		/** 显示成功条码 */
		function showBarcode(value, format) {
			msgEl.style.display = 'none';
			textEl.textContent = value;
			resultBox.style.display = 'block';

			try {
				// 使用 JsBarcode 渲染到 SVG
				svgEl.innerHTML = '';
				JsBarcode(svgEl, value, {
					format: format,
					width: 2,
					height: 80,
					displayValue: false,
					margin: 10,
					background: '#ffffff',
					lineColor: '#000000',
					valid: function (valid) {
						if (!valid) {
							showError('条码号不符合所选格式 "' + format + '" 的编码规则，请检查输入或更换格式');
						}
					}
				});
			} catch (e) {
				showError('生成条码失败: ' + e.message);
			}
		}

		btnGen.addEventListener('click', () => {
			const value = input.value.trim();
			const format = formatSelect.value;

			if (!value) {
				showError('请输入条码号');
				return;
			}

			// 根据格式进行基本校验
			if (format === 'EAN13' || format === 'EAN8' || format === 'UPC') {
				if (!/^\d+$/.test(value)) {
					showError('错误: ' + format + ' 格式要求纯数字');
					return;
				}
			}

			if (format === 'pharmacode') {
				if (!/^\d+$/.test(value)) {
					showError('错误: Pharmacode 格式要求纯数字');
					return;
				}
			}

			showBarcode(value, format);
		});

		// Enter 键触发
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') btnGen.click();
		});

		// 下载 SVG
		btnDownload.addEventListener('click', () => {
			const svgMarkup = svgEl.innerHTML;
			if (!svgMarkup) return;

			const svgFull = '<?xml version="1.0" standalone="no"?>\n' +
				'<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n' +
				svgEl.outerHTML;

			const blob = new Blob([svgFull], { type: 'image/svg+xml' });
			ExportUtils.downloadBlob(blob, 'barcode-' + (textEl.textContent || 'output') + '.svg');
		});
	}

  // ============================================================
  // 工具: 机戳查询（UPRINS 扫码链接解析）
  // ============================================================
  function initUprinsTool() {
    const input = $('tool-uprins-input');
    const btn = $('tool-uprins-run');
    const clearBtn = $('tool-uprins-clear');
    const statusEl = $('tool-uprins-status');
    const fieldsEl = $('tool-uprins-fields');
    const imageWrap = $('tool-uprins-image-wrap');
    const imageEl = $('tool-uprins-image');
    const resultWrap = $('tool-uprins-result-wrap');
    const resultEl = $('tool-uprins-result');
    const resultLabel = $('tool-uprins-result-label');
    const jsonTableWrap = $('tool-uprins-json-table-wrap');
    const copyFieldsBtn = $('tool-uprins-copy-fields');

    if (!input || !btn || !statusEl || !fieldsEl || !imageWrap || !imageEl || !resultWrap || !resultEl) return;

    let currentFields = [];
    let imageSeq = 0;

    function setStatus(text, color) {
      statusEl.textContent = text || '';
      statusEl.style.color = color || 'var(--text-4)';
    }

    function resetResult() {
      imageSeq += 1;
      currentFields = [];
      fieldsEl.innerHTML = '';
      fieldsEl.style.display = 'none';
      imageEl.removeAttribute('src');
      imageEl.alt = '机戳图片';
      imageWrap.style.display = 'none';
      resultEl.textContent = '';
      resultEl.style.display = '';
      if (jsonTableWrap) {
        jsonTableWrap.innerHTML = '';
        jsonTableWrap.style.display = 'none';
      }
      if (resultLabel) resultLabel.textContent = '原始扫描内容';
      resultWrap.style.display = 'none';
      if (copyFieldsBtn) copyFieldsBtn.style.display = 'none';
    }

    function renderImage(image) {
      const seq = imageSeq + 1;
      imageSeq = seq;
      const src = typeof image === 'string' ? image : '';
      if (!src) {
        imageEl.removeAttribute('src');
        imageWrap.style.display = 'none';
        return false;
      }

      // 每次查询都用新返回的 data URL，不读取浏览器缓存
      imageEl.removeAttribute('src');
      imageEl.alt = '机戳图片';
      imageEl.onerror = () => {
        if (seq !== imageSeq) return;
        imageWrap.style.display = 'none';
        setStatus(
          currentFields.length ? '图片加载失败，已显示解析内容' : '图片加载失败',
          '#d48806'
        );
      };
      imageEl.src = src;
      imageWrap.style.display = 'block';
      return true;
    }

    function renderFields(fields) {
      currentFields = Array.isArray(fields)
        ? fields.filter((field) => field && field.label)
        : [];

      fieldsEl.innerHTML = '';
      if (!currentFields.length) {
        fieldsEl.style.display = 'none';
        if (copyFieldsBtn) copyFieldsBtn.style.display = 'none';
        return;
      }

      currentFields.forEach((field) => {
        const row = document.createElement('div');
        row.className = 'tool-uprins-field';

        const label = document.createElement('span');
        label.className = 'tool-uprins-field-label';
        label.textContent = field.label;

        const value = document.createElement('code');
        value.className = 'tool-uprins-field-value';
        const text = field.value == null ? '' : String(field.value);
        value.textContent = text || '（空）';
        if (!text) value.classList.add('is-empty');

        row.appendChild(label);
        row.appendChild(value);
        fieldsEl.appendChild(row);
      });

      fieldsEl.style.display = 'grid';
      if (copyFieldsBtn) copyFieldsBtn.style.display = '';
    }

    function jsonCellText(value) {
      if (value == null) return '';
      if (typeof value === 'object') {
        try { return JSON.stringify(value); } catch (e) { return String(value); }
      }
      return String(value);
    }

    function appendJsonTable(title, columns, rows) {
      if (!jsonTableWrap) return;

      const section = document.createElement('div');
      section.className = 'tool-uprins-json-table-section';

      const heading = document.createElement('div');
      heading.className = 'tool-uprins-json-table-title';
      heading.textContent = title;

      const scroll = document.createElement('div');
      scroll.className = 'tool-uprins-json-table-scroll';

      const table = document.createElement('table');
      table.className = 'tool-uprins-json-table data-table';

      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      columns.forEach((column) => {
        const th = document.createElement('th');
        th.textContent = column;
        headRow.appendChild(th);
      });
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      rows.forEach((row) => {
        const tr = document.createElement('tr');
        columns.forEach((column, index) => {
          const td = document.createElement('td');
          td.textContent = jsonCellText(row[index]);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);

      scroll.appendChild(table);
      section.appendChild(heading);
      section.appendChild(scroll);
      jsonTableWrap.appendChild(section);
    }

    function appendJsonDataTable(title, items, prefix) {
      if (!items.length) return false;

      const objects = items.filter((item) => item && typeof item === 'object' && !Array.isArray(item));
      const columns = ['字段', ...items.map((item, index) => `${prefix}${index + 1}`)];

      if (objects.length === items.length) {
        const keys = [];
        objects.forEach((item) => {
          Object.keys(item).forEach((key) => {
            if (!keys.includes(key)) keys.push(key);
          });
        });
        if (!keys.length) return false;
        const rows = keys.map((key) => [key, ...objects.map((item) => item[key])]);
        appendJsonTable(title, columns, rows);
        return true;
      }

      appendJsonTable(title, columns, [['值', ...items]]);
      return true;
    }

    function renderJsonTable(text) {
      if (!jsonTableWrap) return false;

      jsonTableWrap.innerHTML = '';
      jsonTableWrap.style.display = 'none';

      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (e) {
        return false;
      }

      let sections = 0;

      if (Array.isArray(parsed)) {
        if (appendJsonDataTable('数据', parsed, '数据')) sections += 1;
      } else if (parsed && typeof parsed === 'object') {
        const scalarRows = Object.entries(parsed)
          .filter(([, value]) => value === null || typeof value !== 'object');
        if (scalarRows.length) {
          appendJsonTable('概要', ['字段', '值'], scalarRows);
          sections += 1;
        }

        Object.entries(parsed).forEach(([key, value]) => {
          if (!Array.isArray(value) || !value.length) return;
          const title = key === 'data' ? '数据' : key;
          const prefix = key === 'data' ? '数据' : key;
          if (appendJsonDataTable(title, value, prefix)) sections += 1;
        });
      }

      if (!sections) return false;
      jsonTableWrap.style.display = 'block';
      return true;
    }

    function fieldsToText() {
      return currentFields
        .map((field) => `${field.label}：${field.value == null ? '' : field.value}`)
        .join('\n');
    }

    async function copyFields() {
      if (!copyFieldsBtn) return;
      const text = fieldsToText();
      if (!text) return;

      try {
        await navigator.clipboard.writeText(text);
        const original = copyFieldsBtn.textContent;
        copyFieldsBtn.textContent = '已复制';
        setTimeout(() => { copyFieldsBtn.textContent = original; }, 1500);
      } catch (e) {
        // 剪贴板 API 不可用时退回临时 textarea
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (err) { /* ignore */ }
        ta.remove();
      }
    }

    async function run() {
      if (btn.disabled) return;
      const url = input.value.trim();
      if (!url) {
        setStatus('请输入扫描得到的链接', '#ff4d4f');
        resetResult();
        input.focus();
        return;
      }

      const originalLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = '查询中…';
      setStatus('正在通过服务器获取页面或图片…', '#888');
      resetResult();

      try {
        const res = await fetch('/api/tools/uprins', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
        });
        let data = {};
        try { data = await res.json(); } catch (e) { /* 非 JSON 响应 */ }

        if (!res.ok || !data.ok) {
          throw new Error(data.error || `查询失败（HTTP ${res.status}）`);
        }

        renderFields(data.fields);
        const hasImage = renderImage(data.image);
        const hasText = Boolean(data.text);
        const hasTable = hasText ? renderJsonTable(data.text) : false;
        resultEl.textContent = data.text || '';

        if (hasTable) {
          resultEl.style.display = 'none';
          resultWrap.style.display = 'block';
          if (resultLabel) resultLabel.textContent = '接口返回数据';
        } else {
          resultEl.style.display = '';
          resultWrap.style.display = hasText ? 'block' : 'none';
          if (resultLabel) resultLabel.textContent = '原始扫描内容';
        }

        if (hasImage && currentFields.length) {
          setStatus('查询完成，已获取机戳信息和图片', '#00991A');
        } else if (hasImage) {
          setStatus('查询完成，已获取机戳图片', '#00991A');
        } else if (currentFields.length) {
          setStatus('查询完成，已识别机戳信息', '#00991A');
        } else if (hasTable) {
          setStatus('查询完成，已显示接口返回数据', '#d48806');
        } else if (hasText) {
          setStatus('查询完成，未识别为机戳格式，已显示原始内容', '#d48806');
        } else {
          setStatus('查询完成，未获取到可展示内容', '#d48806');
        }
      } catch (e) {
        resetResult();
        setStatus(e.message || '查询失败', '#ff4d4f');
      } finally {
        btn.disabled = false;
        btn.textContent = originalLabel;
      }
    }

    btn.addEventListener('click', run);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') run();
    });
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        input.value = '';
        resetResult();
        setStatus('');
        input.focus();
      });
    }
    if (copyFieldsBtn) {
      copyFieldsBtn.addEventListener('click', copyFields);
    }
  }

  // ============================================================
  // 已收集记录索引 — 用于在网点检索结果中标记「已收集」
  // 匹配口径: 属地(省 + 区县) + 名称 + 邮编 全部一致，不计「市」
  // 仅参考 POST 数据源，SPB 不参与匹配
  // ============================================================
  const COLLECTED_SEP = '\u0001';

  function normField(s) {
    return (s == null ? '' : String(s)).trim();
  }

  /**
   * 归一化网点名称: 去掉末尾的状态括注
   * 参考库里有 651 条形如「安大新区邮政所（暂停）」「新何邮政所（撤销）」
   * 括注是状态标注而非名称本身，不参与匹配
   */
  function normName(s) {
    let name = normField(s);
    const trailingParen = /\s*[（(][^（()）]*[）)]\s*$/;
    while (trailingParen.test(name)) name = name.replace(trailingParen, '');
    return name.trim();
  }

  /** 匹配键: 省 + 区县 + 名称(去尾部括注) + 邮编 */
  function collectedKey(r) {
    return [r.province, r.district, normName(r.name), r.postalCode]
      .map(normField).join(COLLECTED_SEP);
  }

  /**
   * 港澳台网点的宽松匹配键: 省 + 局名。
   * 港澳没有真实邮编，台湾录入记录也可能没有区县/邮编；用局名在同一省级
   * 行政区内匹配，避免因为这些字段缺失而漏标绿。
   */
  function regionCollectedKey(r) {
    return [r.province, normName(r.name)].map(normField).join(COLLECTED_SEP);
  }

  /** 参考库记录用哪套键：港澳台用宽松键，大陆 POST/SPB 保持原口径 */
  function matchKey(r) {
    return r.regionOffice ? regionCollectedKey(r) : collectedKey(r);
  }

  let _collectedKeys = null;

  function getCollectedKeys() {
    if (_collectedKeys) return _collectedKeys;
    const keys = new Set();
    if (typeof RecordStore !== 'undefined') {
      for (const rec of RecordStore.getAll()) {
        // 假邮局不在参考库，不能把同名参考库网点标成「已收集」
        if (rec.status === 'fake') continue;
        // 记录里叫 postOffice，参考库里叫 name
        const row = {
          province: rec.province,
          district: rec.district,
          name: rec.postOffice,
          postalCode: rec.postalCode,
        };
        // 两套键都放进去：大陆记录命中 collectedKey，港澳台记录命中 regionCollectedKey
        keys.add(collectedKey(row));
        keys.add(regionCollectedKey(row));
      }
    }
    _collectedKeys = keys;
    return _collectedKeys;
  }

  // 记录增删改后索引失效，下次检索时重建
  if (typeof RecordStore !== 'undefined') {
    RecordStore.onChange(() => { _collectedKeys = null; });
  }

  /** 愿望清单网点键（随机网点「排除愿望网点」用；与已收集同一套键口径） */
  let _wishKeys = null;
  function getWishKeys() {
    if (_wishKeys) return _wishKeys;
    const keys = new Set();
    if (typeof WishStore !== 'undefined' && typeof WishStore.getAll === 'function') {
      WishStore.getAll().forEach((w) => {
        if (!w) return;
        const row = {
          province: w.province,
          district: w.district,
          name: w.name,
          postalCode: w.postalCode,
        };
        keys.add(collectedKey(row));
        keys.add(regionCollectedKey(row));
      });
    }
    _wishKeys = keys;
    return _wishKeys;
  }
  if (typeof WishStore !== 'undefined' && typeof WishStore.onChange === 'function') {
    WishStore.onChange(() => { _wishKeys = null; });
  }

  /** 判断参考库网点是否已被收集（SPB 不参与） */
  function isCollected(rec) {
    if (rec.source !== 'post') return false;
    return getCollectedKeys().has(matchKey(rec));
  }

  // ============================================================
  // 工具4: 网点检索
  // ============================================================
  /** 每页展示的网点数（检索结果分页展示，不再整体截断） */
  const PO_SEARCH_PAGE_SIZE = 25;

  // ---- 网点详情弹窗用的模块级小工具 ----

  /** 文本转义（只转 & < >；要进属性时用 escAttrText 再转引号） */
  function escText(s) {
    const d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }

  function escAttrText(s) {
    return escText(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 盖销日期显示：兼容 10 位整数 YYYYMMDDHH 与旧格式 YYYY.MM.DD.HH */
  function fmtCancelDateText(val) {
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

  /**
   * 找出与参考库网点对应的已收集记录。
   * 匹配口径与表格里的绿色高亮一致（见 collectedKey），且只认 POST、不认历史归档。
   */
  function findCollectedRecords(po) {
    if (!po || po.source !== 'post' || po.historical) return [];
    if (typeof RecordStore === 'undefined') return [];
    const key = matchKey(po);
    return RecordStore.getAll().filter((rec) => rec.status !== 'fake' && matchKey({
      province: rec.province,
      district: rec.district,
      name: rec.postOffice,
      postalCode: rec.postalCode,
      regionOffice: po.regionOffice,
    }) === key);
  }

  let poDetailOpen = false;
  let poDetailRecord = null;
  let poDetailAssocBound = false;

  // ---- P2-03-05 网点级统一关联展示 ----
  // 图片大图沿用记录详情的全局查看器 #record-photo-overlay（z-index 950，低于网点详情 modal 1000），
  // 故从网点详情打开关联详情 / 大图前先关闭网点详情，保证可见；戳类用 RecordDetail 现有详情。
  function assocPhotoUrl(relPath) {
    return '/images/' + String(relPath == null ? '' : relPath)
      .split('/').filter(Boolean).map(encodeURIComponent).join('/');
  }

  function openAssocPhoto(relPath) {
    const overlay = $('record-photo-overlay');
    const img = $('record-photo-img');
    if (!overlay || !img) return;
    img.src = assocPhotoUrl(relPath);
    img.alt = String(relPath == null ? '' : relPath);
    overlay.classList.add('active');
  }

  function handleAssocClick(e) {
    const meterBtn = e.target.closest('[data-assoc-meter]');
    if (meterBtn) {
      const id = meterBtn.getAttribute('data-assoc-meter');
      closePODetail();
      if (window.RecordDetail && window.RecordDetail.openMeter) window.RecordDetail.openMeter(id);
      return;
    }
    const scenicBtn = e.target.closest('[data-assoc-scenic]');
    if (scenicBtn) {
      const id = scenicBtn.getAttribute('data-assoc-scenic');
      closePODetail();
      if (window.RecordDetail && window.RecordDetail.openScenic) window.RecordDetail.openScenic(id);
      return;
    }
    const photoBtn = e.target.closest('[data-assoc-photo]');
    if (photoBtn) {
      closePODetail();
      openAssocPhoto(photoBtn.getAttribute('data-assoc-photo'));
    }
  }

  function assocLine(label, itemsHtml, emptyText, valueClass) {
    const cls = valueClass ? ' ' + valueClass : '';
    const value = (itemsHtml && itemsHtml.length)
      ? itemsHtml.join('')
      : `<span class="po-detail-empty">${escText(emptyText || '暂无')}</span>`;
    return `<div class="po-detail-line">`
      + `<span class="po-detail-label">${escText(label)}</span>`
      + `<span class="po-detail-value${cls}">${value}</span></div>`;
  }

  function renderAssocSections(assoc) {
    if (!assoc) return '';
    const out = ['<div class="po-detail-assoc-head">网点关联内容</div>'];

    const meterChips = assoc.meters.map((m) => {
      const label = [m.meterModel, m.meterNo].filter(Boolean).join(' ') || m.printOffice || m.id;
      const tip = [m.printDate, m.printOffice].filter(Boolean).join(' · ');
      return `<button type="button" class="po-detail-assoc-chip" data-assoc-meter="${escAttrText(m.id)}"`
        + ` title="${escAttrText(tip)}">${escText(label)}</button>`;
    });
    assoc.legacyMeters.forEach((lm) => {
      meterChips.push(`<span class="po-detail-assoc-legacy"`
        + ` title="仅旧字段标记，尚未录入邮资机戳模块">${escText(lm.text)}</span>`);
    });
    out.push(assocLine('邮资机戳', meterChips, '暂无'));

    const scenicChips = assoc.scenics.map((s) => {
      const kindLabel = s.kind === 'culture' ? '文化' : '风景';
      const tip = [kindLabel, s.cancelDate].filter(Boolean).join(' · ');
      return `<button type="button" class="po-detail-assoc-chip" data-assoc-scenic="${escAttrText(s.id)}"`
        + ` title="${escAttrText(tip)}">${escText(s.name || s.id)}</button>`;
    });
    assoc.legacyScenics.forEach((ls) => {
      ls.names.forEach((name) => {
        scenicChips.push(`<span class="po-detail-assoc-legacy"`
          + ` title="仅旧字段标记，尚未录入风景 / 文化日戳模块">${escText(name)}</span>`);
      });
    });
    out.push(assocLine('风景 / 文化日戳', scenicChips, '暂无'));

    // 图片：网点关联图片（ImageLinks）+ 风景 / 文化日戳记录的 photos（P2-03 风景上传，网点派生），按 relPath 去重
    const photoThumbs = [];
    const seenRel = new Set();
    // 风景 / 文化日戳图片角标（任务2）：解析戳种，仅风景 / 文化上角标；颜色与短名沿用 PhotoKind（与画廊、风景列表同一套色值和短名）
    const scenicKindOf = (img) => {
      if (typeof PhotoKind === 'undefined' || !PhotoKind.get) return null;
      const id = (img.stampKind && PhotoKind.get(img.stampKind)) ? img.stampKind
        : ((img.kind && PhotoKind.get(img.kind)) ? img.kind : '');
      const pk = id ? PhotoKind.get(id) : null;
      return (pk && (pk.id === 'scenic' || pk.id === 'culture')) ? pk : null;
    };
    const pushPhotoThumb = (relPath, tip, kind) => {
      if (!relPath || seenRel.has(relPath)) return;
      seenRel.add(relPath);
      const hasPK = kind && typeof PhotoKind !== 'undefined';
      const kindStyle = hasPK ? ` style="${escAttrText(PhotoKind.styleVars(kind))}"` : '';
      const badge = hasPK ? `<span class="photo-kind-badge">${escText(kind.short || kind.label)}</span>` : '';
      photoThumbs.push(`<button type="button" class="po-detail-assoc-thumb"${kindStyle} data-assoc-photo="${escAttrText(relPath)}"`
        + ` title="${escAttrText(tip)}">${badge}<img src="${escAttrText(assocPhotoUrl(relPath))}" alt="" loading="lazy"></button>`);
    };
    assoc.images.forEach((img) => {
      let kindLabel = '';
      if (img.kind === 'meter') {
        kindLabel = '邮资机戳';
      } else if (img.kind === 'scenic') {
        kindLabel = img.stampKind === 'culture' ? '文化日戳' : '风景日戳';
      } else if (img.kind === 'record') {
        const k = (img.stampKind && typeof PhotoKind !== 'undefined' && PhotoKind.get) ? PhotoKind.get(img.stampKind) : null;
        kindLabel = (k && k.label) ? k.label : '日戳图片';
      } else if (img.kind && typeof PhotoKind !== 'undefined' && PhotoKind.get) {
        const k = PhotoKind.get(img.kind);
        if (k && k.label) kindLabel = k.label;
      }
      const tip = [kindLabel, img.stopped ? '已停用' : '', img.relPath].filter(Boolean).join(' · ');
      pushPhotoThumb(img.relPath, tip, scenicKindOf(img));
    });
    assoc.scenics.forEach((s) => {
      const photos = Array.isArray(s.photos) ? s.photos : [];
      const kindLabel = s.kind === 'culture' ? '文化' : '风景';
      const sKind = scenicKindOf({ stampKind: s.kind, kind: '' });
      photos.forEach((relPath, i) => {
        const tip = [kindLabel, s.name, photos.length > 1 ? `第 ${i + 1}/${photos.length} 张` : '', relPath].filter(Boolean).join(' · ');
        pushPhotoThumb(relPath, tip, sKind);
      });
    });
    out.push(assocLine('图片', photoThumbs, '暂无', 'po-detail-assoc-thumbs'));

    return out.join('');
  }

  /** 打开网点详情：地址、开办业务、详情链接、历史归档与收集情况 */
  function openPODetail(rec) {
    const overlay = $('po-detail-overlay');
    if (!overlay || !rec) return;
    poDetailRecord = rec;

    const titleEl = $('po-detail-title');
    const headEl = $('po-detail-head');
    const listEl = $('po-detail-list');

    if (titleEl) titleEl.textContent = '网点详情';

    const sourceLabel = rec.regionOffice
      ? `${rec.regionLabel || '港澳台'} · ${rec.typeLabel || '网点'}`
      : (rec.source === 'post' ? 'POST（邮政官网）' : 'SPB（邮管局）');
    const collected = findCollectedRecords(rec);

    if (headEl) {
      const badges = [`<span class="tpo-src ${rec.source}">${escText(sourceLabel)}</span>`];
      if (rec.historical) {
        const tip = ['历史归档（当前库中已无此网点）'];
        if (rec.archiveReason) tip.push('原因：' + rec.archiveReason);
        if (rec.archiveDate) tip.push('归档于 ' + rec.archiveDate);
        badges.push(`<span class="po-history" title="${escAttrText(tip.join('，'))}">历史归档</span>`);
      }
      if (collected.length) badges.push('<span class="po-detail-badge-ok">已收集</span>');
      headEl.innerHTML = `<div class="po-detail-name">${escText(rec.name) || '(无名称)'}</div>`
        + `<div class="po-detail-badges">${badges.join('')}</div>`;
    }

    if (!listEl) return;

    function row(label, value, placeholder) {
      const text = value == null ? '' : String(value).trim();
      return `<div class="po-detail-line">`
        + `<span class="po-detail-label">${escText(label)}</span>`
        + `<span class="po-detail-value${text ? '' : ' po-detail-empty'}">`
        + `${escText(text || placeholder || '-')}</span></div>`;
    }

    const rows = [];
    rows.push(row('所在地', [rec.province, rec.city, rec.district].filter(Boolean).join(' / ')));
    rows.push(row('邮政编码', rec.postalCode));
    if (rec.code) rows.push(row(rec.codeLabel || '代号', rec.code));
    if (rec.jurisdiction) rows.push(row('管辖邮局', rec.jurisdiction));
    rows.push(row('地址', rec.address,
      rec.source === 'spb'
        ? 'SPB 数据源不含地址，可点下方详情链接查看邮管局备案信息'
        : '参考库未记录该网点的地址'));
    rows.push(row('开办业务', rec.services, '参考库未记录开办业务'));

    if (/^https?:\/\//i.test(String(rec.detailLink || ''))) {
      rows.push(`<div class="po-detail-line">`
        + `<span class="po-detail-label">详情链接</span>`
        + `<span class="po-detail-value"><a class="po-detail-link" href="${escAttrText(rec.detailLink)}"`
        + ` target="_blank" rel="noopener noreferrer">在邮管局网站查看</a></span></div>`);
    }

    if (rec.source === 'post' && !rec.historical) {
      if (collected.length) {
        const first = collected[0];
        const bits = [];
        if (first.institutionCode) bits.push('机构号 ' + first.institutionCode);
        const date = fmtCancelDateText(first.cancelDate);
        if (date) bits.push('盖销 ' + date);
        const stampsText = (typeof RecordStore !== 'undefined' && typeof RecordStore.formatStamps === 'function')
          ? RecordStore.formatStamps(first, '、')
          : '';
        if (stampsText) bits.push('日戳 ' + stampsText);
        const more = collected.length > 1 ? `（共 ${collected.length} 条收集记录）` : '';
        rows.push(row('收集记录', (bits.join(' · ') || '已收集') + more));
      } else {
        rows.push(row('收集记录', '', '尚无收集记录'));
      }
    } else if (rec.source === 'spb') {
      rows.push(row('收集记录', '', 'SPB 网点不参与「已收集」匹配'));
    }

    if (rec.historical) {
      rows.push(row('归档原因', rec.archiveReason, '未记录'));
      rows.push(row('归档时间', rec.archiveDate, '未记录'));
    }

    listEl.innerHTML = rows.join('');
    if (!rec.regionOffice && (rec.source === 'post' || rec.source === 'spb')) {
      listEl.appendChild(OfficeChangeView.watchEditor(rec));
    }

    // P2-03-05：网点级统一关联展示（邮资机戳 / 风景文化日戳 / 图片），重开详情时重新读取最新状态
    if (typeof OfficeLinks !== 'undefined' && OfficeLinks.getByCode && rec.code) {
      const office = OfficeLinks.getByCode(String(rec.code).replace(/\s+/g, ''));
      if (office && typeof OfficeLinks.associations === 'function') {
        const assoc = OfficeLinks.associations({ officeId: office.id, officeCode: office.code });
        if (assoc) listEl.insertAdjacentHTML('beforeend', renderAssocSections(assoc));
      }
    }
    if (!poDetailAssocBound) {
      poDetailAssocBound = true;
      listEl.addEventListener('click', handleAssocClick);
    }

    poDetailOpen = true;
    overlay.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  /** @returns {boolean} 是否真的关掉了一个打开中的网点详情弹窗（供 Esc 处理判断） */
  function closePODetail() {
    if (!poDetailOpen) return false;
    poDetailOpen = false;
    poDetailRecord = null;
    const overlay = $('po-detail-overlay');
    if (overlay) overlay.classList.remove('active');
    document.body.style.overflow = '';
    return true;
  }

  function initPOSearchTool() {
    const provinceSel = $('tool-po-search-province');
    const citySel = $('tool-po-search-city');
    const districtSel = $('tool-po-search-district');
    const sourceSel = $('tool-po-search-source');
    const keywordInput = $('tool-po-search-input');
    const clearBtn = $('tool-po-search-clear');
    const bodyEl = $('tool-po-search-body');
    const metaEl = $('tool-po-search-meta');
    const emptyEl = $('tool-po-search-empty');
    const tableWrap = $('tool-po-search-table-wrap');
    const pagerEl = $('po-search-pager');
    const pagerInfoEl = $('po-search-pager-info');
    const pagerPrev = $('btn-po-search-prev');
    const pagerNext = $('btn-po-search-next');

    if (!provinceSel) return;

    let debounceTimer = null;
    /** 当前检索的全部结果（分页展示）；点击「网点名称」时按 data-idx 取，避免把整条记录塞进 DOM */
    let lastResults = [];
    /** 最近一次检索的汇总数据（总数 / 历史 / 已收集），翻页时复用，不重复统计 */
    let lastSummary = null;
    /** 当前页码（1 起）；筛选条件变化时回到第 1 页 */
    let pageNo = 1;

    function esc(s) {
      const d = document.createElement('div');
      d.textContent = s == null ? '' : String(s);
      return d.innerHTML;
    }

    // ---- 填充筛选下拉 ----
    function populateProvinces() {
      const provs = PODatabase.getDataProvinces();
      provinceSel.innerHTML = '<option value="">全部省份</option>';
      provs.forEach(p => {
        provinceSel.innerHTML += `<option value="${esc(p.name)}">${esc(p.name)}（${p.postCount + p.spbCount}）</option>`;
      });
    }

    function populateCities() {
      const provName = provinceSel.value;
      citySel.innerHTML = '<option value="">全部城市</option>';
      citySel.disabled = !provName;
      if (provName) {
        PODatabase.getDataCities(provName).forEach(c => {
          citySel.innerHTML += `<option value="${esc(c)}">${esc(c)}</option>`;
        });
      }
    }

    function populateDistricts() {
      const provName = provinceSel.value;
      const cityName = citySel.value;
      districtSel.innerHTML = '<option value="">全部区县</option>';
      districtSel.disabled = !cityName;
      if (provName && cityName) {
        PODatabase.getDataDistricts(provName, cityName).forEach(d => {
          districtSel.innerHTML += `<option value="${esc(d)}">${esc(d)}</option>`;
        });
      }
    }

    // ---- 执行检索 ----
    /** 检索并回到第 1 页（筛选条件变化时调用） */
    function runSearch() {
      pageNo = 1;
      const withHistory = poFilterState.history;
      const query = {
        province: provinceSel.value,
        city: citySel.value,
        district: districtSel.value,
        source: sourceSel.value,
        keyword: keywordInput.value.trim(),
        // 历史归档（base_old）默认一起检索；取消勾选就只看当前有效网点
        includeHistory: withHistory,
        // 分页展示：检索结果不再截断，由 renderResults 按 PO_SEARCH_PAGE_SIZE 分页
        limit: Number.MAX_SAFE_INTEGER,
      };
      // 高级筛选·关键字搜索范围：全勾时不传（按全部字段），部分勾选时只传选中的字段
      if (!poScopeIsDefault()) query.scope = PO_SCOPE_KEYS.filter(k => poFilterState.scope[k]);
      let results = PODatabase.search(query);
      // 高级筛选·收集状态：'yes' 只看已收集（非历史且命中收集记录），'no' 只看未收集
      if (poFilterState.collected === 'yes') {
        results = results.filter(r => !r.historical && isCollected(r));
      } else if (poFilterState.collected === 'no') {
        results = results.filter(r => r.historical || !isCollected(r));
      }
      const total = PODatabase.count();
      const historyTotal = PODatabase.historyCount();

      let collectedCount = 0;
      let historyCount = 0;
      results.forEach((r) => {
        if (!r.historical && isCollected(r)) collectedCount++;
        if (r.historical) historyCount++;
      });

      lastResults = results;
      lastSummary = { total, historyTotal, withHistory, collectedCount, historyCount };
      renderResults();
    }

    /** 按当前页码渲染结果表格 + 底部分页 */
    function renderResults() {
      if (!lastSummary) return;
      const { total, historyTotal, withHistory, collectedCount, historyCount } = lastSummary;

      if (lastResults.length === 0) {
        bodyEl.innerHTML = '';
        emptyEl.style.display = 'block';
        emptyEl.textContent = total === 0
          ? '暂无网点数据，请确保 base 目录有数据并重启应用'
          : '没有符合条件的网点';
        metaEl.textContent = `网点总数 ${total} 条` + metaHistoryNote(historyTotal, withHistory);
        if (pagerEl) pagerEl.hidden = true;
        return;
      }

      const totalPages = Math.max(1, Math.ceil(lastResults.length / PO_SEARCH_PAGE_SIZE));
      if (pageNo > totalPages) pageNo = totalPages;
      if (pageNo < 1) pageNo = 1;
      const start = (pageNo - 1) * PO_SEARCH_PAGE_SIZE;
      const pageResults = lastResults.slice(start, start + PO_SEARCH_PAGE_SIZE);

      bodyEl.innerHTML = pageResults.map((r, i) => {
        // data-idx 用全量结果里的下标，详情弹窗仍按 lastResults 取
        const idx = start + i;
        // 省 + 区县 + 名称 + 邮编 与已收集记录一致的 POST 网点，名称标绿
        const hit = !r.historical && isCollected(r);
        // 名称带「暂停」状态标注（如「XX邮政所（暂停）」）：整行高亮提示
        const paused = /暂停/.test(r.name || '');
        const badge = r.historical
          ? `<span class="po-history" title="${esc(historyTitle(r))}">历史</span>`
          : '';
        const rowClasses = [];
        if (r.historical) rowClasses.push('po-history-row');
        if (paused) rowClasses.push('po-paused-row');
        return `
        <tr${rowClasses.length ? ` class="${rowClasses.join(' ')}"` : ''}>
          <td${hit ? ' class="po-collected"' : ''}>
            <div class="po-name-line">
              <button type="button" class="po-name-btn" data-idx="${idx}"
                      title="单击查看该网点的详细信息（地址 / 开办业务 / 归档情况等）">${esc(r.name)}</button>${badge}
            </div>
          </td>
          <td>${esc(r.province)}${r.city ? ' / ' + esc(r.city) : ''}${r.district ? ' / ' + esc(r.district) : ''}</td>
          <td>${r.postalCode ? esc(r.postalCode) : '-'}</td>
          <td><span class="tpo-src ${r.source}">${r.source === 'post' ? 'POST' : 'SPB'}</span></td>
        </tr>`;
      }).join('');

      emptyEl.style.display = 'none';
      metaEl.textContent = `网点总数 ${total} 条，匹配 ${lastResults.length} 条`
        + (historyCount > 0 ? `，其中历史归档 ${historyCount} 条` : '')
        + (collectedCount > 0 ? `，${collectedCount} 条已收集` : '')
        + metaHistoryNote(historyTotal, withHistory);

      if (pagerEl) {
        pagerEl.hidden = false;
        if (pagerInfoEl) pagerInfoEl.textContent = `第 ${pageNo} / ${totalPages} 页 · 共 ${lastResults.length} 条`;
        if (pagerPrev) pagerPrev.disabled = pageNo <= 1;
        if (pagerNext) pagerNext.disabled = pageNo >= totalPages;
      }
      if (tableWrap) tableWrap.scrollTop = 0;
    }

    /** 历史归档的提示语（取消勾选时说明为什么看不到旧网点） */
    function metaHistoryNote(historyTotal, withHistory) {
      if (!historyTotal) return '';
      return withHistory
        ? `（含历史归档共 ${historyTotal} 条）`
        : `（已排除历史归档 ${historyTotal} 条）`;
    }

    /** 历史记录徽标的悬浮说明：归档原因 + 归档时间 */
    function historyTitle(r) {
      const parts = ['历史归档（当前库中已无此网点）'];
      if (r.archiveReason) parts.push('原因：' + r.archiveReason);
      if (r.archiveDate) parts.push('归档于 ' + r.archiveDate);
      return parts.join('，');
    }

    // ---- 事件绑定 ----
    provinceSel.addEventListener('change', () => {
      populateCities();
      populateDistricts();
      runSearch();
    });
    citySel.addEventListener('change', () => {
      populateDistricts();
      runSearch();
    });
    districtSel.addEventListener('change', runSearch);
    sourceSel.addEventListener('change', runSearch);
    keywordInput.addEventListener('input', () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(runSearch, 200);
    });
    keywordInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { clearTimeout(debounceTimer); runSearch(); }
    });
    clearBtn.addEventListener('click', () => {
      provinceSel.value = '';
      citySel.value = '';
      districtSel.value = '';
      sourceSel.value = '';
      keywordInput.value = '';
      populateCities();
      populateDistricts();
      runSearch();
    });

    // 底部分页：上一页 / 下一页
    if (pagerPrev) {
      pagerPrev.addEventListener('click', () => {
        if (pageNo <= 1) return;
        pageNo--;
        renderResults();
      });
    }
    if (pagerNext) {
      pagerNext.addEventListener('click', () => {
        const totalPages = Math.max(1, Math.ceil(lastResults.length / PO_SEARCH_PAGE_SIZE));
        if (pageNo >= totalPages) return;
        pageNo++;
        renderResults();
      });
    }

    // 单击「网点名称」→ 弹出该网点的详细信息
    bodyEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.po-name-btn');
      if (!btn) return;
      const rec = lastResults[Number(btn.dataset.idx)];
      if (rec) openPODetail(rec);
    });

    // 详情弹窗的关闭入口（× / 关闭按钮 / 点遮罩）
    const detailOverlay = $('po-detail-overlay');
    if (detailOverlay) {
      const closeBtn = $('po-detail-close');
      const okBtn = $('po-detail-ok');
      const addRecordBtn = $('po-detail-add-record');
      if (closeBtn) closeBtn.addEventListener('click', closePODetail);
      if (okBtn) okBtn.addEventListener('click', closePODetail);
      if (addRecordBtn) {
        addRecordBtn.addEventListener('click', () => {
          const rec = poDetailRecord;
          if (!rec) return;
          if (typeof EntryForm === 'undefined' || typeof EntryForm.openPrefill !== 'function') {
            Dialog.alert('录入表单尚未加载，请刷新页面后重试。');
            return;
          }
          const prefill = {
            province: rec.province,
            city: rec.city,
            district: rec.district,
            name: rec.name,
            postalCode: rec.postalCode,
          };
          closePODetail();
          EntryForm.openPrefill(prefill);
        });
      }
      detailOverlay.addEventListener('click', (e) => {
        if (e.target === detailOverlay) closePODetail();
      });
    }

    // ---- 高级筛选（收集状态 + 历史归档 + 关键字搜索范围） ----
    // 关键字范围：名称 / 地址 / 邮编；全勾 = 按全部字段搜索（旧行为）
    const PO_SCOPE_KEYS = ['name', 'address', 'postalCode'];
    const PO_SCOPE_INPUT_IDS = {
      name: 'po-scope-name',
      address: 'po-scope-address',
      postalCode: 'po-scope-postal',
    };
    /** 已应用的筛选状态（弹窗「应用筛选」后生效；未应用前不影响检索） */
    const poFilterState = { collected: '', history: true, scope: { name: true, address: true, postalCode: true } };

    function poScopeIsDefault() {
      return PO_SCOPE_KEYS.every(k => poFilterState.scope[k]);
    }

    /** 生效中的高级筛选条数（角标 / 高亮 / 清除按钮用） */
    function poAdvancedFilterCount() {
      let n = 0;
      if (poFilterState.collected) n++;
      if (!poFilterState.history) n++;
      if (!poScopeIsDefault()) n++;
      return n;
    }

    function renderPOFilterUI() {
      const badge = $('po-filter-badge');
      const advBtn = $('po-search-advanced');
      const clearBtn = $('po-filter-clear');
      const n = poAdvancedFilterCount();
      if (badge) { badge.textContent = String(n); badge.hidden = n === 0; }
      if (advBtn) advBtn.classList.toggle('is-active', n > 0);
      if (clearBtn) clearBtn.hidden = n === 0;
    }

    /** 把已应用状态写回弹窗表单（打开弹窗时调用） */
    function syncPOFilterForm() {
      const collectedSel = $('po-filter-collected');
      if (collectedSel) collectedSel.value = poFilterState.collected;
      const histCb = $('po-filter-history');
      if (histCb) histCb.checked = poFilterState.history;
      PO_SCOPE_KEYS.forEach(k => {
        const cb = $(PO_SCOPE_INPUT_IDS[k]);
        if (cb) cb.checked = !!poFilterState.scope[k];
      });
    }

    function openPOFilter() {
      syncPOFilterForm();
      const overlay = $('po-filter-overlay');
      if (overlay) { overlay.classList.add('active'); document.body.style.overflow = 'hidden'; }
    }

    /** 收起弹窗；返回当时是否开着（供 app.js 的 Esc 链判断是否已消费这次 Esc） */
    function closePOFilterImpl() {
      const overlay = $('po-filter-overlay');
      const wasOpen = overlay && overlay.classList.contains('active');
      if (overlay) overlay.classList.remove('active');
      document.body.style.overflow = '';
      return !!wasOpen;
    }

    /** 重置弹窗表单（不应用，只改表单；点「重置」时调用） */
    function resetPOFilterForm() {
      const collectedSel = $('po-filter-collected');
      if (collectedSel) collectedSel.value = '';
      const histCb = $('po-filter-history');
      if (histCb) histCb.checked = true;
      PO_SCOPE_KEYS.forEach(k => {
        const cb = $(PO_SCOPE_INPUT_IDS[k]);
        if (cb) cb.checked = true;
      });
    }

    /** 应用弹窗表单 → 生效 → 收起 → 重新检索 */
    function applyPOFilter() {
      const collectedSel = $('po-filter-collected');
      poFilterState.collected = collectedSel ? collectedSel.value : '';
      const histCb = $('po-filter-history');
      poFilterState.history = histCb ? histCb.checked : true;
      PO_SCOPE_KEYS.forEach(k => {
        const cb = $(PO_SCOPE_INPUT_IDS[k]);
        poFilterState.scope[k] = cb ? cb.checked : true;
      });
      closePOFilterImpl();
      renderPOFilterUI();
      runSearch();
    }

    /** 清除高级筛选（不影响工具栏的地区 / 来源 / 关键字） */
    function clearPOFilter() {
      poFilterState.collected = '';
      poFilterState.history = true;
      PO_SCOPE_KEYS.forEach(k => { poFilterState.scope[k] = true; });
      syncPOFilterForm();
      renderPOFilterUI();
      runSearch();
    }

    // 事件绑定
    const poAdvBtn = $('po-search-advanced');
    if (poAdvBtn) poAdvBtn.addEventListener('click', openPOFilter);
    const poFilterClearBtn = $('po-filter-clear');
    if (poFilterClearBtn) poFilterClearBtn.addEventListener('click', clearPOFilter);
    const poFilterOverlay = $('po-filter-overlay');
    const poFilterClose = $('po-filter-close');
    const poFilterCancel = $('po-filter-cancel');
    const poFilterReset = $('po-filter-reset');
    const poFilterApply = $('po-filter-apply');
    if (poFilterClose) poFilterClose.addEventListener('click', closePOFilterImpl);
    if (poFilterCancel) poFilterCancel.addEventListener('click', closePOFilterImpl);
    if (poFilterReset) poFilterReset.addEventListener('click', resetPOFilterForm);
    if (poFilterApply) poFilterApply.addEventListener('click', applyPOFilter);
    if (poFilterOverlay) {
      poFilterOverlay.addEventListener('click', (e) => {
        if (e.target === poFilterOverlay) closePOFilterImpl();
      });
    }
    renderPOFilterUI();
    // 供 app.js 的 Esc 链与 hidePOSearchPage 收起弹窗
    poSearchCloseFilter = closePOFilterImpl;

    // ---- 刷新（重建筛选下拉，尽量保留当前选择） ----
    function refresh() {
      const keepProvince = provinceSel.value;
      const keepCity = citySel.value;
      const keepDistrict = districtSel.value;

      populateProvinces();
      provinceSel.value = keepProvince;
      populateCities();
      citySel.value = keepCity;
      populateDistricts();
      districtSel.value = keepDistrict;

      runSearch();
    }

    // ---- 初始渲染 ----
    refresh();
    refreshPOSearch = refresh;
  }

  // ============================================================
  // 工具5: JSON 格式化
  // ============================================================
  function initJsonTool() {
    const input = $('tool-json-input');
    const output = $('tool-json-output');
    const btn = $('tool-json-exec');
    const mode = $('tool-json-mode');

    if (!btn) return;

    btn.addEventListener('click', () => {
      const text = input.value.trim();
      if (!text) { output.value = '请输入 JSON'; return; }

      try {
        const parsed = JSON.parse(text);
        if (mode.value === 'format') {
          output.value = JSON.stringify(parsed, null, 2);
        } else {
          output.value = JSON.stringify(parsed);
        }
      } catch (e) {
        output.value = 'JSON 解析错误: ' + e.message;
      }
    });

    input.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') btn.click();
    });
  }

  // ============================================================
  // 全局复制功能
  // ============================================================
  function initCopyButtons() {
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('.tool-copy');
      if (!btn) return;
      const targetId = btn.dataset.target;
      const el = document.getElementById(targetId);
      if (!el) return;

      const text = el.textContent;
      navigator.clipboard.writeText(text).then(() => {
        const orig = btn.textContent;
        btn.textContent = '已复制';
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = orig;
          btn.classList.remove('copied');
        }, 1500);
      }).catch(() => {
        // fallback
        const range = document.createRange();
        range.selectNode(el);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        document.execCommand('copy');
        window.getSelection().removeAllRanges();
      });
    });
  }

  // ============================================================
  // 工具: 邮资计算器
  // ============================================================
  function initPostageTool() {
    const calc = window.PostageCalc;
    const destSel = $('tool-postage-destination');
    const countrySel = $('tool-postage-country');
    const countryGroup = $('tool-postage-country-group');
    const codeSel = $('tool-postage-code');
    const modeSel = $('tool-postage-mode');
    const weightInput = $('tool-postage-weight');
    const hintEl = $('tool-postage-hint');
    const resultEl = $('tool-postage-result');
    const errorEl = $('tool-postage-error');
    const totalEl = $('tool-postage-total');
    const metaEl = $('tool-postage-meta');
    const breakdownEl = $('tool-postage-breakdown');
    const emptyEl = $('tool-postage-empty');

    if (!calc || !destSel || !countrySel || !codeSel || !modeSel || !weightInput) return;

    const $opt = (value, text) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      return option;
    };
    // 国际目的地：复用项目国家参考库，补上表中单独分组的 4 个属地。
    const countries = [];
    if (typeof CountryData !== 'undefined') {
      CountryData.all().forEach((c) => {
        if (['CN', 'HK', 'MO', 'TW'].indexOf(c.code) === -1) countries.push({ code: c.code, zh: c.zh });
      });
    }
    calc.EXTRA_DESTINATIONS.forEach((c) => countries.push(c));
    countries.sort((a, b) => a.zh.localeCompare(b.zh, 'zh-Hans-CN'));
    countries.forEach((c) => countrySel.appendChild($opt(c.code, c.zh)));

    function fillCodes() {
      const scope = calc.scopeFor(destSel.value);
      const previous = codeSel.value;
      codeSel.innerHTML = '';
      if (!scope) {
        codeSel.appendChild($opt('', '请先选择寄达地'));
        codeSel.disabled = true;
        return;
      }
      codeSel.disabled = false;
      codeSel.appendChild($opt('', '请选择业务代码'));
      calc.codesFor(scope).forEach((c) => {
        codeSel.appendChild($opt(c.code, c.code + ' · ' + c.name));
      });
      if (previous && codeSel.querySelector(`option[value="${previous}"]`)) codeSel.value = previous;
    }

    function fillModes() {
      const scope = calc.scopeFor(destSel.value);
      const previous = modeSel.value;
      modeSel.innerHTML = '';
      if (!scope) {
        modeSel.appendChild($opt('', '请先选择寄达地'));
        modeSel.disabled = true;
        return;
      }
      if (scope === 'domestic') {
        modeSel.appendChild($opt('', '国内函件不区分'));
        modeSel.disabled = true;
        return;
      }
      modeSel.disabled = false;
      modeSel.appendChild($opt('', '请选择运输方式'));
      (scope === 'hkmt' ? [['surface', '水陆路'], ['air', '航空']]
        : [['air', '航空'], ['sal', '空运水陆路'], ['surface', '水陆路']]).forEach(([v, t]) => {
        modeSel.appendChild($opt(v, t));
      });
      if (previous && modeSel.querySelector(`option[value="${previous}"]`)) modeSel.value = previous;
    }

    function setWeightRequirement() {
      const scope = calc.scopeFor(destSel.value);
      const code = codeSel.value;
      let required = true;
      let perPiece = false;
      if (scope && code) {
        const entry = calc.codesFor(scope).find((c) => c.code === code);
        if (entry) {
          required = calc.requiresWeight(entry, scope, modeSel.value);
          perPiece = !required;
        }
      }
      weightInput.disabled = perPiece;
      weightInput.placeholder = perPiece ? '按件计费，无需填写' : '例如 20';
      weightInput.title = perPiece ? '该业务按件计费，重量不影响资费' : '请填写邮件重量，单位克';
      if (perPiece) weightInput.value = '';
    }

    function render() {
      resultEl.hidden = true;
      errorEl.hidden = true;
      if (emptyEl) emptyEl.hidden = true;
      errorEl.textContent = '';
      totalEl.textContent = '';
      metaEl.textContent = '';
      breakdownEl.innerHTML = '';

      const destination = destSel.value;
      const scope = calc.scopeFor(destination);
      const code = codeSel.value;
      const mode = modeSel.value;
      const weight = weightInput.value;
      const raw = weight.trim();
      const res = calc.calculate({
        code: code,
        destination: destination,
        country: countrySel.value,
        mode: mode,
        weightG: raw === '' ? null : raw,
      });

      if (res.ok) {
        totalEl.textContent = calc.formatYuan(res.totalCents);
        metaEl.textContent = res.groupLabel;
        res.lines.forEach((line) => {
          const row = document.createElement('div');
          row.className = 'postage-breakdown-row';
          const name = document.createElement('span');
          name.className = 'postage-breakdown-name';
          name.textContent = line.label;
          const detail = document.createElement('span');
          detail.className = 'postage-breakdown-detail';
          detail.textContent = line.detail;
          const amount = document.createElement('span');
          amount.className = 'postage-breakdown-amount';
          amount.textContent = calc.formatYuan(line.cents) + ' 元';
          row.append(name, detail, amount);
          breakdownEl.appendChild(row);
        });
        resultEl.hidden = false;
        hintEl.textContent = '资费随寄达地、业务代码、运输方式和重量自动更新。';
        return;
      }

      // 必填条件未齐时用说明提示；条件齐但输入无效或组合无资费时给出原因。
      const missing = !scope || !code || (scope === 'intl' && !countrySel.value)
        || (scope !== 'domestic' && !mode) || (raw === '' && !weightInput.disabled);
      if (missing) {
        if (emptyEl) emptyEl.hidden = false;
        hintEl.textContent = '先选择寄达地和业务代码，再填写重量；结果会自动更新。';
        return;
      }
      if (!(Number(raw) > 0) && !weightInput.disabled) {
        if (emptyEl) emptyEl.hidden = false;
        hintEl.textContent = '请输入大于 0 的重量（克）。';
        return;
      }
      hintEl.textContent = '';
      errorEl.textContent = res.message;
      errorEl.hidden = false;
    }

    destSel.addEventListener('change', () => {
      const scope = calc.scopeFor(destSel.value);
      countryGroup.hidden = scope !== 'intl';
      countrySel.disabled = scope !== 'intl';
      fillCodes();
      fillModes();
      setWeightRequirement();
      render();
    });
    countrySel.addEventListener('change', render);
    codeSel.addEventListener('change', () => {
      setWeightRequirement();
      render();
    });
    modeSel.addEventListener('change', () => {
      setWeightRequirement();
      render();
    });
    weightInput.addEventListener('input', render);

    fillCodes();
    fillModes();
    setWeightRequirement();
  }

  // ============================================================
  // 工具5: 随机网点
  // ============================================================
  function initRandomPOTool() {
    const sourceSel = $('tool-rnd-source');
    const provinceSel = $('tool-rnd-province');
    const citySel = $('tool-rnd-city');
    const districtSel = $('tool-rnd-district');
    const genBtn = $('tool-rnd-gen');
    const resultEl = $('tool-rnd-result');
    const nameEl = $('tool-rnd-name');
    const locEl = $('tool-rnd-loc');
    const postalEl = $('tool-rnd-postal');
    const srcEl = $('tool-rnd-src');
    const countEl = $('tool-rnd-count');
    const excludeEl = $('tool-rnd-exclude');

    if (!genBtn) return;

    function esc(s) {
      const d = document.createElement('div');
      d.textContent = s == null ? '' : String(s);
      return d.innerHTML;
    }

    // ---- 填充筛选下拉 ----
    function populateProvinces() {
      provinceSel.innerHTML = '<option value="">全部省份</option>';
      PODatabase.getDataProvinces().forEach(p => {
        provinceSel.innerHTML += `<option value="${esc(p.name)}">${esc(p.name)}（${p.postCount + p.spbCount}）</option>`;
      });
    }

    function populateCities() {
      const provName = provinceSel.value;
      citySel.innerHTML = '<option value="">全部城市</option>';
      citySel.disabled = !provName;
      if (provName) {
        PODatabase.getDataCities(provName).forEach(c => {
          citySel.innerHTML += `<option value="${esc(c)}">${esc(c)}</option>`;
        });
      }
    }

    function populateDistricts() {
      const provName = provinceSel.value;
      const cityName = citySel.value;
      districtSel.innerHTML = '<option value="">全部区县</option>';
      districtSel.disabled = !cityName;
      if (provName && cityName) {
        PODatabase.getDataDistricts(provName, cityName).forEach(d => {
          districtSel.innerHTML += `<option value="${esc(d)}">${esc(d)}</option>`;
        });
      }
    }

    // ---- 随机抽取 ----
    function show(record) {
      nameEl.textContent = record.name || '(无名称)';
      locEl.textContent = [record.province, record.city, record.district]
        .filter(Boolean).join(' / ') || '-';
      postalEl.textContent = record.postalCode || '-';
      srcEl.textContent = record.source === 'post' ? 'POST' : 'SPB';
      srcEl.className = 'tpo-src ' + record.source;
      resultEl.style.display = 'flex';
    }

    /** 该参考库网点是否要排除：已有日戳记录，或已在愿望清单里 */
    function isExcluded(po) {
      if (isCollected(po)) return true;
      const keys = getWishKeys();
      return keys.has(collectedKey(po)) || keys.has(regionCollectedKey(po));
    }

    function currentPool() {
      let pool = PODatabase.search({
        source: sourceSel.value,
        province: provinceSel.value,
        city: citySel.value,
        district: districtSel.value,
        // 随机网点只从当前有效网点里抽：归档里的已撤销/旧名称不该被抽中
        includeHistory: false,
        limit: Number.MAX_SAFE_INTEGER,
      });
      if (excludeEl && excludeEl.checked) pool = pool.filter(po => !isExcluded(po));
      return pool;
    }

    /** 更新候选数量提示 */
    function updateCount(pool) {
      const suffix = excludeEl && excludeEl.checked ? '（已排除已收集 / 愿望网点）' : '';
      countEl.textContent = pool.length > 0
        ? `候选 ${pool.length} 个网点${suffix}`
        : (PODatabase.count() === 0
            ? '暂无网点数据，请确保 base 目录有数据并重启应用'
            : `没有符合条件的网点${suffix}`);
    }

    function generate() {
      const pool = currentPool();
      updateCount(pool);
      if (pool.length === 0) { resultEl.style.display = 'none'; return; }
      show(pool[Math.floor(Math.random() * pool.length)]);
    }

    // ---- 事件绑定 ----
    sourceSel.addEventListener('change', generate);
    provinceSel.addEventListener('change', () => {
      populateCities();
      populateDistricts();
      generate();
    });
    citySel.addEventListener('change', () => {
      populateDistricts();
      generate();
    });
    districtSel.addEventListener('change', generate);
    genBtn.addEventListener('click', generate);
    if (excludeEl) excludeEl.addEventListener('change', generate);

    // ---- 刷新（重建筛选下拉，尽量保留当前选择） ----
    function refresh() {
      const keepProvince = provinceSel.value;
      const keepCity = citySel.value;
      const keepDistrict = districtSel.value;

      populateProvinces();
      provinceSel.value = keepProvince;
      populateCities();
      citySel.value = keepCity;
      populateDistricts();
      districtSel.value = keepDistrict;

      // 只更新候选数，不重新抽签，避免每次进入工具箱都换掉已生成的结果
      updateCount(currentPool());
    }

    // ---- 初始渲染 ----
    refresh();
    refreshRandomPO = refresh;
  }
  function init() {
    initInstCodeTool();
    initOrgCodeToOfficeTool();
    initPostalSweepTool();
    initBarcodeTool();
    initBarcodeDisplayTool();
    initUprinsTool();
    initPOSearchTool();
    initJsonTool();
    initPostageTool();
    initRandomPOTool();
    initCopyButtons();
  }

  // 对外接口（app.js / postal-page.js / mail-list.js 使用）
  window.Tools = {
    refreshPOSearch: () => refreshPOSearch(),
    refreshRandomPO: () => refreshRandomPO(),
    closePODetail: () => closePODetail(),
    closePOSearchFilter: () => poSearchCloseFilter(),
    openPODetail: (rec) => openPODetail(rec),
    isCollected: (rec) => isCollected(rec),
    findCollectedRecords: (rec) => findCollectedRecords(rec),
    validateLetterBarcode: (raw) => validateLetterBarcode(raw),
  };

  // DOM 就绪后初始化
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
