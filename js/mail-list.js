/**
 * 邮件管理 · 待发 / 在途 / 妥收 — 共用一张表的列表界面
 * =====================================================
 * 依赖: MailStore（数据）、Dialog（提示）、17TRACK 查询组件（index.html，可选）
 *
 * 三个状态收在同一个页面里，用卡片头部的标签页切换（不再各占一个侧边栏入口）：
 *   - 列表按当前标签的状态过滤；
 *   - **只有「待发」出现「+ 新增」**（业务约定：条目一律先落到待发）；
 *   - 状态流转按钮把条目推向下一个状态标签，也可退回，便于纠错。
 *
 * 对外接口（app.js 使用）: window.MailList
 */
(function () {

  const $ = (id) => document.getElementById(id);

  /** 当前标签状态 */
  let currentStatus = 'pending';
  let formOpen = false;
  /** 只看超期（待发 > 7 天 / 在途 > 30 天） */
  let overdueOnly = false;
  /** 每个状态各自的搜索词（切换模块时互不干扰） */
  const searchTerms = { pending: '', transit: '', delivered: '' };

  /** 超期阈值（天）：待发迟迟没发出、在途迟迟没妥收 */
  const OVERDUE_DAYS = { pending: 7, transit: 30 };

  /** 每页展示的邮件条数（分页渲染，避免一次插入大量行） */
  const MAIL_PAGE_SIZE = 20;

  /** 当前页码（1 起）；切换标签 / 搜索 / 只看超期变化时回到第 1 页 */
  let pageNo = 1;

  let fitRaf = 0;
  let fitObserver = null;
  let els = null;

  function cacheEls() {
    els = {
      card: $('mail-list-card'),
      tabs: Array.from(document.querySelectorAll('#mail-tabs [data-mail-tab]')),
      count: $('mail-list-count'),
      search: $('mail-list-search'),
      addBtn: $('btn-mail-add'),
      tbody: $('mail-tbody'),
      tableWrap: $('mail-table-wrap'),
      tbodyScroll: $('mail-tbody-scroll'),
      empty: $('mail-list-empty'),
      pager: $('mail-pager'),
      pagerInfo: $('mail-pager-info'),
      pagerPrev: $('btn-mail-prev'),
      pagerNext: $('btn-mail-next'),
      overlay: $('mail-form-overlay'),
      form: $('mail-form'),
      formTitle: $('mail-form-title'),
      fId: $('m-id'),
      dateInput: $('m-date-input'),
      dateText: $('m-date-text'),
      calPopup: $('m-cal-popup'),
      calTitle: $('m-cal-title'),
      calGrid: $('m-cal-grid'),
      calPrev: $('m-cal-prev'),
      calNext: $('m-cal-next'),
      fType: $('m-type'),
      fNo: $('m-no'),
      fNoHint: $('m-no-hint'),
      fNoRequired: $('m-no-required'),
      fFrom: $('m-from'),
      fTo: $('m-to'),
      fContent: $('m-content'),
      fWishId: $('m-wish-id'),
      wishHint: $('m-wish-hint'),
      exportJsonBtn: $('btn-mail-export-json'),
      exportExcelBtn: $('btn-mail-export-excel'),
      overdueBtn: $('btn-mail-overdue'),
      batchQueryBtn: $('btn-mail-batch-query'),
    };
  }

  // ============================================================
  // 发出日期：统一日历组件（js/calendar.js）
  // ============================================================
  /** 表单当前值：YYYY-MM-DD，空串表示还没选 */
  let dateValue = '';
  /** 当前选中 / 回填的年月日（空日期时停在今天） */
  let calY = 0, calM = 0, calD = 0;
  let cal = null;

  const pad2 = (n) => String(n).padStart(2, '0');

  function openCalendar() {
    if (!cal) return;
    cal.open({
      year: calY || undefined,
      month: calM || undefined,
      selected: dateValue ? { y: calY, m: calM, d: calD } : null,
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

  /** 写入日期；silent=true 时不关弹窗（用于回填已有记录） */
  function setDate(y, m, d, silent) {
    calY = y; calM = m; calD = d;
    dateValue = `${y}-${pad2(m)}-${pad2(d)}`;
    els.dateText.textContent = `${y}年${pad2(m)}月${pad2(d)}日`;
    els.dateText.style.color = 'var(--text)';
    if (!silent) closeCalendar();
  }

  /** 清空日期，回到「请选择日期」的灰色占位 */
  function clearDate() {
    const n = new Date();
    calY = n.getFullYear(); calM = n.getMonth() + 1; calD = n.getDate();
    dateValue = '';
    els.dateText.textContent = '请选择日期';
    els.dateText.style.color = '';
  }

  function esc(s) {
    const d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }

  /** 属性值转义：esc() 不转引号，塞进 data-* / title 时必须再转一次 */
  function escAttr(s) {
    return esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 距今多少天（按本地日期，忽略时分秒）；日期无效返回 null */
  function daysSince(dateStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
    if (!m) return null;
    const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number.isNaN(start.getTime())) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.floor((today - start) / 86400000);
  }

  /** 超期天数；未超期 / 状态不适用 / 日期无效时返回 0 */
  function overdueDays(rec) {
    const limit = OVERDUE_DAYS[rec && rec.status];
    if (!limit) return 0;
    const days = daysSince(rec.sendDate);
    if (days == null || days <= limit) return 0;
    return days;
  }

  /** 当前状态下所有超期条数（不受搜索 / 只看超期影响） */
  function overdueTotal() {
    return MailStore.getByStatus(currentStatus).filter(r => overdueDays(r) > 0).length;
  }

  /** 按当前模块 + 搜索词 + 超期开关过滤 */
  function currentList() {
    const term = (searchTerms[currentStatus] || '').trim().toLowerCase();
    let list = MailStore.getByStatus(currentStatus);
    if (overdueOnly) list = list.filter(r => overdueDays(r) > 0);
    if (!term) return list;
    return list.filter(r =>
      [r.mailNo, r.mailType, r.fromPlace, r.toPlace, r.content, r.sendDate]
        .some(v => String(v || '').toLowerCase().includes(term))
    );
  }

  /** 打开「查询」页并带上邮件记录（由 app.js 监听该事件） */
  function queryRecord(rec) {
    // 平信无法查询：即使填了号码也不往查询页带（号码只做统计）
    if (!rec || !MailStore.canQuery(rec.mailType) || !rec.mailNo) return;
    window.dispatchEvent(new CustomEvent('postmark-query-mail', {
      detail: { id: rec.id, mailNo: rec.mailNo },
    }));
  }

  /** 批量查询当前列表（只查挂号信；平信号码仅统计） */
  async function batchQuery() {
    const list = currentList().filter(r => MailStore.canQuery(r.mailType) && String(r.mailNo || '').trim());
    if (list.length === 0) {
      await Dialog.alert('当前列表里没有可查询的邮件号码（平信无法查询）。');
      return;
    }
    if (!(await Dialog.confirm(
      `将依次查询 ${list.length} 个挂号信邮件号码。\n\n`
      + '每次查询会覆盖查询页的结果；需要保留结果时请先截图或复制。继续吗？'
    ))) return;

    for (let i = 0; i < list.length; i++) {
      queryRecord(list[i]);
      if (i < list.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 1600));
      }
    }
  }

  // ============================================================
  // 渲染
  // ============================================================
  /** 标签栏：高亮当前状态，并刷新各状态的条数（0 条时不显示角标） */
  function syncTabs() {
    if (!els || !els.tabs) return;
    els.tabs.forEach((tab) => {
      const status = tab.dataset.mailTab;
      const active = status === currentStatus;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      const badge = tab.querySelector('.mail-tab-count');
      if (!badge) return;
      const n = MailStore.count(status);
      badge.textContent = String(n);
      badge.hidden = n === 0;
    });
  }

  function fitRows() {
    if (!els || !els.tableWrap || !els.tbody) return;
    if (typeof PanelTable === 'undefined') return;
    PanelTable.fitRows(els.tableWrap, els.tbody, {
      scroll: els.tbodyScroll,
      pageSize: MAIL_PAGE_SIZE,
    });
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

  function render() {
    if (!els) cacheEls();
    // 每次进入 / 刷新列表前先清理过期妥收邮件（幂等，没有可清理项时不通知）
    MailStore.purgeExpiredDelivered();
    const list = currentList();
    const total = MailStore.count(currentStatus);
    const term = (searchTerms[currentStatus] || '').trim();
    const overdue = overdueTotal();
    const archived = MailStore.archivedCount();

    syncTabs();
    let countText = (term || overdueOnly)
      ? `筛选出 ${list.length} / 共 ${total} 条`
      : `共 ${total} 条`;
    if (overdue > 0) countText += ` · 超期 ${overdue} 条`;
    if (archived > 0) countText += ` · 已自动清理 ${archived} 条`;
    els.count.textContent = countText;
    // 业务约定：只有「待发」能新增
    els.addBtn.style.display = currentStatus === 'pending' ? '' : 'none';

    // 批量查询只针对挂号信：当前列表没有可查询号码时直接隐藏按钮
    if (els.batchQueryBtn) {
      const canBatch = list.some(r => MailStore.canQuery(r.mailType) && String(r.mailNo || '').trim());
      els.batchQueryBtn.style.display = canBatch ? '' : 'none';
      els.batchQueryBtn.title = canBatch
        ? '依次查询当前列表里的挂号信号码'
        : '当前列表没有可查询的挂号信号码（平信无法查询）';
    }

    if (els.overdueBtn) {
      els.overdueBtn.textContent = `超期 ${overdue}`;
      els.overdueBtn.classList.toggle('is-active', overdueOnly);
      els.overdueBtn.disabled = overdue === 0 && !overdueOnly;
      els.overdueBtn.title = `只看超期：待发 > ${OVERDUE_DAYS.pending} 天 / 在途 > ${OVERDUE_DAYS.transit} 天`;
    }

    if (list.length === 0) {
      els.tbody.innerHTML = '';
      if (els.tableWrap) els.tableWrap.hidden = true;
      els.empty.style.display = '';
      els.empty.textContent = total === 0
        ? `暂无${MailStore.STATUS_LABEL[currentStatus]}邮件`
        : (overdueOnly ? '当前没有超期邮件' : '没有匹配的记录');
      renderPager(1, 1, 0);
      scheduleFitRows();
      return;
    }
    if (els.tableWrap) els.tableWrap.hidden = false;
    els.empty.style.display = 'none';

    const totalPages = Math.max(1, Math.ceil(list.length / MAIL_PAGE_SIZE));
    if (pageNo > totalPages) pageNo = totalPages;
    if (pageNo < 1) pageNo = 1;
    const start = (pageNo - 1) * MAIL_PAGE_SIZE;
    const pageRows = list.slice(start, start + MAIL_PAGE_SIZE);

    els.tbody.innerHTML = pageRows.map(r => {
      const days = overdueDays(r);
      const wish = r.wishId && typeof WishStore !== 'undefined' ? WishStore.getById(r.wishId) : null;
      const wishChip = wish
        ? `<button type="button" class="mail-wish-chip" data-wish="${escAttr(wish.id)}" title="查看关联愿望：${escAttr(wish.name || '未命名邮局')} · ${escAttr(WishStore.STATUS_LABEL[wish.status] || wish.status)}">✉ 求戳</button>`
        : '';
      return `
      <tr${days > 0 ? ' class="is-overdue"' : ''}>
        <td>${esc(r.sendDate) || '-'}</td>
        <td>${esc(r.mailType) || '-'}</td>
        <td class="mail-no-cell">${esc(r.mailNo) || '-'}${days > 0 ? `<span class="mail-overdue-badge" title="已超过 ${OVERDUE_DAYS[r.status]} 天">超期 ${days} 天</span>` : ''}</td>
        <td>${esc(r.fromPlace) || '-'}</td>
        <td>${esc(r.toPlace) || '-'}</td>
        <td class="mail-content-cell" title="${escAttr(r.content)}">${wishChip}${esc(r.content) || (wishChip ? '' : '-')}</td>
        <td class="mail-actions">${rowActions(r)}</td>
      </tr>`;
    }).join('');

    bindRowEvents();
    renderPager(pageNo, totalPages, list.length);
    scheduleFitRows();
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

  /** 行内操作按钮：编辑 / 查询 / 状态流转 / 删除 */
  function rowActions(r) {
    const btns = [`<button type="button" class="btn-edit" data-act="edit" data-id="${r.id}">编辑</button>`];
    if (MailStore.canQuery(r.mailType) && String(r.mailNo || '').trim()) {
      btns.push(`<button type="button" class="btn-query" data-act="query" data-id="${r.id}" title="在「查询」页打开 17TRACK">查询</button>`);
    }
    if (r.status === 'pending') {
      btns.push(`<button type="button" class="btn-move" data-act="status" data-id="${r.id}" data-to="transit" title="标记为已发出">发出 →</button>`);
    } else if (r.status === 'transit') {
      btns.push(`<button type="button" class="btn-move" data-act="status" data-id="${r.id}" data-to="delivered" title="标记为已妥收">妥收 ✓</button>`);
      btns.push(`<button type="button" class="btn-back" data-act="status" data-id="${r.id}" data-to="pending" title="退回待发">← 退回</button>`);
    } else if (r.status === 'delivered') {
      btns.push(`<button type="button" class="btn-back" data-act="status" data-id="${r.id}" data-to="transit" title="退回在途">← 退回</button>`);
    }
    btns.push(`<button type="button" class="btn-del" data-act="del" data-id="${r.id}">删除</button>`);
    return btns.join('');
  }

  function bindRowEvents() {
    els.tbody.querySelectorAll('button[data-act]').forEach(btn => {
      btn.addEventListener('click', () => handleAction(btn.dataset.act, btn.dataset.id, btn.dataset.to));
    });
    els.tbody.querySelectorAll('.mail-wish-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('postmark-open-wish', { detail: { id: btn.dataset.wish } }));
      });
    });
  }

  async function handleAction(act, id, to) {
    const rec = MailStore.getById(id);
    if (!rec) return;

    if (act === 'edit') { openForm(rec); return; }
    if (act === 'query') { queryRecord(rec); return; }

    if (act === 'status') {
      const label = MailStore.STATUS_LABEL[to];
      if (to === 'transit' && rec.status === 'pending') {
        if (!(await Dialog.confirm(`把「${rec.mailNo || '该邮件'}」标记为已发出，移入「在途」？`))) return;
      } else if (to === 'delivered') {
        if (!(await Dialog.confirm(`把「${rec.mailNo || '该邮件'}」标记为已妥收，移入「妥收」？`))) return;
      } else {
        if (!(await Dialog.confirm(`把「${rec.mailNo || '该邮件'}」退回「${label}」？`))) return;
      }
      const updated = MailStore.setStatus(id, to);
      // 求戳信进入在途 / 妥收后，把关联愿望从「待寄」推进到「已寄」
      if (updated && typeof WishStore !== 'undefined' && WishStore.applyMailStatus) {
        WishStore.applyMailStatus(updated);
      }
      return;
    }

    if (act === 'del') {
      if (!(await Dialog.confirm(`确定删除「${rec.mailNo || '该邮件'}」？\n\n会先移入回收站，30 天内可在「数据安全 → 回收站」恢复。`))) return;
      if (typeof WishStore !== 'undefined' && WishStore.unlinkMail) WishStore.unlinkMail(id);
      MailStore.remove(id);
    }
  }

  // 单号查询走 17TRACK 自带组件（见 index.html 的 #YQNum / doTrack()）：
  // 行内「查询」与「批量查询」通过 postmark-query-mail 事件交给 app.js 切页并预填单号。

  // ============================================================
  // 新增 / 编辑表单
  // ============================================================

  /**
   * 按当前种类刷新「邮件号码」的必填标记与提示。
   * 平信没有条码 → 不强制填写；挂号信 → 必填。
   */
  function syncTypeUI() {
    const need = MailStore.requiresMailNo(els.fType.value);
    if (els.fNoRequired) els.fNoRequired.style.display = need ? '' : 'none';
    els.fNo.placeholder = need ? '邮件号码' : '邮件号码 (选填)';
    updateMailNoHint();
  }

  // ============================================================
  // 邮件号码：扫码枪输入 + 即时校验
  // ------------------------------------------------------------
  // 扫码枪本质上是一个"打字很快的键盘"，会在末尾补一个回车。
  // 这里做三件事：
  //   1. 去掉空格 / 换行并转大写（扫描结果常带空白）；
  //   2. 用工具箱同一套 13 位信函条码算法即时校验，只提示不阻断；
  //   3. 回车不提交表单，而是把焦点交给「寄出地」，避免扫码后误保存。
  // ============================================================
  function validateMailNo(raw) {
    const text = String(raw == null ? '' : raw);
    if (typeof Tools !== 'undefined' && typeof Tools.validateLetterBarcode === 'function') {
      return Tools.validateLetterBarcode(text);
    }
    // 工具箱没加载时的兜底：只检查长度，不假装校验通过
    const code = text.replace(/\s+/g, '').toUpperCase();
    if (!code) return { ok: false, empty: true, message: '' };
    return {
      ok: code.length === 13,
      message: code.length === 13
        ? '长度为 13 位（未接入校验算法）'
        : `应为 13 位，当前 ${code.length} 位`,
    };
  }

  function updateMailNoHint() {
    if (!els || !els.fNoHint) return;
    // 平信号码只做统计，不按挂号信条码规则提示
    if (!MailStore.requiresMailNo(els.fType.value)) {
      els.fNoHint.style.display = 'none';
      els.fNoHint.textContent = '';
      els.fNoHint.className = 'mail-no-hint';
      return;
    }
    const raw = els.fNo.value.trim();
    if (!raw) {
      els.fNoHint.style.display = 'none';
      els.fNoHint.textContent = '';
      els.fNoHint.className = 'mail-no-hint';
      return;
    }
    const res = validateMailNo(raw);
    els.fNoHint.style.display = 'block';
    els.fNoHint.textContent = (res.ok ? '✓ ' : '⚠ ') + (res.message || '');
    els.fNoHint.className = 'mail-no-hint ' + (res.ok ? 'is-ok' : 'is-warn');
  }

  function normalizeMailNoInput() {
    if (!els || !els.fNo) return;
    const cleaned = els.fNo.value.replace(/\s+/g, '').toUpperCase();
    if (els.fNo.value !== cleaned) els.fNo.value = cleaned;
    updateMailNoHint();
  }

  // ============================================================
  // 导出（当前状态的邮件；与「国际退信」的 JSON 备份口径一致）
  // ============================================================
  function exportHeaders() {
    return ['状态', '发出日期', '邮件种类', '邮件号码', '寄出地', '寄达地', '内容', '录入时间'];
  }

  function exportRows(list) {
    return list.map((r) => [
      MailStore.STATUS_LABEL[r.status] || r.status || '',
      r.sendDate || '',
      r.mailType || '',
      r.mailNo || '',
      r.fromPlace || '',
      r.toPlace || '',
      r.content || '',
      r.createdAt || '',
    ]);
  }

  function exportJson() {
    const list = MailStore.getByStatus(currentStatus);
    if (list.length === 0) { Dialog.alert('当前状态下暂无数据可导出'); return; }
    if (typeof ExportUtils === 'undefined') { Dialog.alert('导出组件未加载，请刷新页面'); return; }
    ExportUtils.downloadJson(
      `邮件-${MailStore.STATUS_LABEL[currentStatus]}-${ExportUtils.fileDate()}.json`,
      list
    );
  }

  function exportExcel() {
    const list = MailStore.getByStatus(currentStatus);
    if (list.length === 0) { Dialog.alert('当前状态下暂无数据可导出'); return; }
    if (typeof ExportUtils === 'undefined') { Dialog.alert('导出组件未加载，请刷新页面'); return; }
    try {
      ExportUtils.downloadXlsx(
        `邮件-${MailStore.STATUS_LABEL[currentStatus]}-${ExportUtils.fileDate()}.xlsx`,
        MailStore.STATUS_LABEL[currentStatus],
        exportHeaders(),
        exportRows(list)
      );
    } catch (e) {
      Dialog.alert('导出 Excel 失败: ' + e.message);
    }
  }

  /**
   * 填充种类下拉。
   * 历史数据里可能有 EMS / 包裹 之类（本功能早期是自由输入），
   * 编辑到这种记录时把原值作为一个选项保留，避免保存时被悄悄改掉。
   */
  function populateTypeOptions(currentType) {
    const types = MailStore.MAIL_TYPES.slice();
    if (currentType && !types.includes(currentType)) types.push(currentType);
    els.fType.innerHTML = types
      .map(t => `<option value="${esc(t)}">${esc(t)}${MailStore.MAIL_TYPES.includes(t) ? '' : '（原有值）'}</option>`)
      .join('');
  }

  /** 表单顶部的「关联愿望」提示（没有关联时隐藏） */
  function syncWishHint() {
    if (!els || !els.wishHint) return;
    const id = els.fWishId ? els.fWishId.value.trim() : '';
    const wish = id && typeof WishStore !== 'undefined' ? WishStore.getById(id) : null;
    if (!wish) {
      els.wishHint.style.display = 'none';
      els.wishHint.textContent = '';
      return;
    }
    els.wishHint.style.display = 'block';
    els.wishHint.textContent = `关联愿望：${wish.name || '未命名邮局'}`
      + ` · ${WishStore.STATUS_LABEL[wish.status] || wish.status}`
      + (wish.address ? ` · ${wish.address}` : '');
  }

  /**
   * 打开新增 / 编辑表单。
   * @param {object|null} rec
   * @param {{wish?:object, wishId?:string}} [options] 从愿望清单生成时预填
   */
  function openForm(rec, options) {
    if (!els) cacheEls();
    const opts = options || {};
    const presetWish = opts.wish
      || (opts.wishId && typeof WishStore !== 'undefined' ? WishStore.getById(opts.wishId) : null);
    const isEdit = !!rec;
    els.formTitle.textContent = isEdit ? '编辑邮件记录' : '新增邮件记录（待发）';
    els.fId.value = isEdit ? rec.id : '';
    // 发出日期：编辑时回填已存值，新增时保持「请选择日期」占位（与录入日戳一致）
    const sd = isEdit ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(rec.sendDate || '') : null;
    if (sd) setDate(+sd[1], +sd[2], +sd[3], true);
    else clearDate();
    populateTypeOptions(isEdit ? rec.mailType : '');
    els.fType.value = isEdit && rec.mailType ? rec.mailType : MailStore.DEFAULT_MAIL_TYPE;
    els.fNo.value = isEdit ? rec.mailNo : '';
    els.fFrom.value = isEdit ? rec.fromPlace : '';
    if (isEdit) {
      els.fTo.value = rec.toPlace;
      els.fContent.value = rec.content;
      els.fWishId.value = rec.wishId || '';
    } else if (presetWish) {
      // 求戳信：寄达地填邮局地址，内容带上网点与求戳要求
      els.fTo.value = presetWish.address || presetWish.name || '';
      const request = WishStore.requestText(presetWish);
      els.fContent.value = request
        ? `求戳：${presetWish.name || ''}｜${request}`
        : `求戳：${presetWish.name || ''}`;
      els.fWishId.value = presetWish.id;
    } else {
      els.fTo.value = '';
      els.fContent.value = '';
      els.fWishId.value = '';
    }
    syncTypeUI();
    syncWishHint();

    formOpen = true;
    els.overlay.classList.add('active');
    document.body.style.overflow = 'hidden';
    // 挂号信先聚焦号码框；平信没有号码可填，落到寄出地
    setTimeout(() => (MailStore.requiresMailNo(els.fType.value) ? els.fNo : els.fFrom).focus(), 50);
  }

  /** 从愿望清单生成待发邮件（app.js 切页后调用） */
  function openFromWish(wish) {
    if (!wish) return;
    openForm(null, { wish });
  }

  /** @returns {boolean} 是否真的关掉了一个打开中的表单（供 Esc 处理判断） */
  function closeForm() {
    if (!formOpen) return false;
    formOpen = false;
    closeCalendar();
    els.overlay.classList.remove('active');
    document.body.style.overflow = '';
    return true;
  }

  async function submitForm(e) {
    if (e) e.preventDefault();
    const sendDate = dateValue;
    const mailType = els.fType.value;
    const mailNo = els.fNo.value.trim();

    if (!sendDate) { await Dialog.alert('请选择发出日期'); return; }
    // 平信没有条码，不强制；挂号信必须填
    if (MailStore.requiresMailNo(mailType) && !mailNo) {
      await Dialog.alert(`${mailType}请填写邮件号码`);
      els.fNo.focus();
      return;
    }

    // 即时校验只是提示：号码格式不对时问一句，仍允许保存（历史数据 / 非标准单号）。
    // 平信号码只做统计，不按挂号信条码规则校验。
    if (mailNo && MailStore.requiresMailNo(mailType)) {
      const check = validateMailNo(mailNo);
      if (!check.ok) {
        const go = await Dialog.confirm(
          `邮件号码「${mailNo}」校验未通过：\n${check.message || '格式不正确'}\n\n仍要保存吗？`
        );
        if (!go) { els.fNo.focus(); return; }
      }
    }

    const data = {
      sendDate,
      mailType,
      mailNo,
      fromPlace: els.fFrom.value.trim(),
      toPlace: els.fTo.value.trim(),
      content: els.fContent.value.trim(),
      wishId: els.fWishId ? els.fWishId.value.trim() : '',
    };
    // 愿望可能已在别处删除：不要写入指向不存在愿望的 id
    if (data.wishId && (typeof WishStore === 'undefined' || !WishStore.getById(data.wishId))) {
      data.wishId = '';
    }

    const id = els.fId.value;
    if (id) {
      const rec = MailStore.getById(id);
      if (!rec) { closeForm(); await Dialog.alert('该记录已不存在，可能已被删除'); return; }
      MailStore.update(id, data);
    } else {
      // 新增一律落到「待发」
      const saved = MailStore.add({ ...data, status: 'pending' });
      // 从愿望生成的邮件：把邮件 id 写回愿望，愿望侧就能显示「邮件」入口
      if (saved && data.wishId && typeof WishStore !== 'undefined'
          && WishStore.getById(data.wishId) && WishStore.linkMail) {
        WishStore.linkMail(data.wishId, saved.id);
        if (typeof window.showToast === 'function') {
          window.showToast('已生成待发邮件并关联愿望', 'success');
        }
      }
    }
    closeForm();
  }

  // ============================================================
  // 初始化
  // ============================================================
  function init() {
    cacheEls();
    if (!els.card) return;
    bindRowFit();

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

    els.addBtn.addEventListener('click', () => openForm(null));
    if (els.tabs && els.tabs.length) {
      els.tabs.forEach((tab) => {
        tab.addEventListener('click', () => show(tab.dataset.mailTab));
      });
    }
    els.search.addEventListener('input', () => {
      searchTerms[currentStatus] = els.search.value;
      pageNo = 1;
      render();
    });
    els.form.addEventListener('submit', submitForm);
    els.fType.addEventListener('change', syncTypeUI);

    // 扫码枪：去掉空白 + 即时校验；回车不提交表单，交给「寄出地」
    if (els.fNo) {
      els.fNo.addEventListener('input', normalizeMailNoInput);
      els.fNo.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        normalizeMailNoInput();
        els.fFrom.focus();
      });
    }

    if (els.exportJsonBtn) els.exportJsonBtn.addEventListener('click', exportJson);
    if (els.exportExcelBtn) els.exportExcelBtn.addEventListener('click', exportExcel);

    if (els.overdueBtn) {
      els.overdueBtn.addEventListener('click', () => {
        overdueOnly = !overdueOnly;
        pageNo = 1;
        render();
      });
    }
    if (els.batchQueryBtn) els.batchQueryBtn.addEventListener('click', batchQuery);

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
        const totalPages = Math.max(1, Math.ceil(currentList().length / MAIL_PAGE_SIZE));
        if (pageNo >= totalPages) return;
        pageNo++;
        render();
      });
    }

    // 发出日期：日历弹窗（统一组件，含年历切换）
    els.dateInput.addEventListener('click', toggleCalendar);

    $('m-cancel').addEventListener('click', closeForm);
    $('m-cancel-top').addEventListener('click', closeForm);
    els.overlay.addEventListener('click', (e) => { if (e.target === els.overlay) closeForm(); });

    // 数据变化（含别处改动）时刷新当前列表
    MailStore.onChange(() => { if (els.card.style.display !== 'none') render(); });

    render();
  }

  /**
   * 切到某个状态标签。
   * @param {'pending'|'transit'|'delivered'} status
   */
  function show(status) {
    if (!els) cacheEls();
    currentStatus = MailStore.STATUSES.includes(status) ? status : 'pending';
    overdueOnly = false;
    pageNo = 1;
    els.search.value = searchTerms[currentStatus] || '';
    render();
  }

  window.MailList = {
    show: (status) => show(status),
    /** 回到本页时沿用上次停留的标签（首次进入即「待发」） */
    showLast: () => show(currentStatus),
    render: () => render(),
    openForm: (rec, options) => openForm(rec || null, options || null),
    openFromWish: (wish) => openFromWish(wish),
    closeForm: () => closeForm(),
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
