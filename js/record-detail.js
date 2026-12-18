/**
 * 记录详情弹窗（日戳 / 邮资机戳共用）
 * ====================================
 * 依赖: RecordStore / MeterStore / EntryForm / MeterList / Dialog
 *
 * 为什么单独做弹窗而不是直接进编辑表单
 * ------------------------------------
 * 编辑态会把「看」和「改」混在一起：只想核对照片 / 字段 / 备注时，
 * 打开一个满屏表单既慢又容易误改。这里用居中弹窗集中展示：
 *   - 日戳或邮资机戳字段与照片（点击看大图）
 *   - 「编辑记录」后续动作
 *
 * 两种记录的标题 / 字段不同，但照片区、大图查看、弹窗开关与按钮完全一致，
 * 所以放在同一个模块里，按 currentType 分支渲染，避免复制一套弹窗 DOM。
 *
 * 对外接口: window.RecordDetail
 *   open(idOrRecord, options)       日戳记录
 *   openMeter(idOrRecord, options)  邮资机戳记录
 *   close()
 *
 * options.nav：可选，`() => string[]`，返回当前列表（沿用筛选与排序）的记录 id 序列。
 * 给出时详情底部出现「上一条 / 下一条」，← / → 键也在序列里翻；
 * 不给就只是单条查看，键盘不抢方向键。
 */
(function () {

  const $ = (id) => document.getElementById(id);

  const STATUS_LABEL = {
    open: '营业',
    delivery: '投递部',
    closed: '已撤销',
    themed: '主题邮局',
    temporary: '临时邮局',
    fake: '假邮局',
  };

  let els = null;
  let inited = false;
  let currentId = '';
  let currentPhotos = [];
  /** 'record' = 日戳记录，'meter' = 邮资机戳 */
  let currentType = 'record';
  /** 翻页上下文：返回当前列表 id 序列的函数；null = 不在列表里打开，不提供上下条 */
  let navProvider = null;

  // ============================================================
  // 小工具
  // ============================================================
  function esc(s) {
    const d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }

  function escAttr(s) {
    return esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function photoUrl(relPath) {
    return '/images/' + String(relPath == null ? '' : relPath)
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/');
  }

  function fmtDate(val) {
    const s = String(val == null ? '' : val);
    if (/^\d{10}$/.test(s)) {
      return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:00`;
    }
    if (/^\d{4}\.\d{2}\.\d{2}\.\d{2}$/.test(s)) {
      return s.replace(/\./g, '-').replace(/-(\d{2})$/, ' $1:00');
    }
    return s;
  }

  function fmtTime(val) {
    if (!val) return '';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return String(val);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function locOf(rec) {
    return [rec.province, rec.city, rec.district].filter(Boolean).join(' / ');
  }

  function stampText(rec) {
    if (typeof RecordStore !== 'undefined' && typeof RecordStore.formatStamps === 'function') {
      return RecordStore.formatStamps(rec, '、');
    }
    const list = Array.isArray(rec.stampNumbers) ? rec.stampNumbers : [];
    return list.map((n) => n || '无戳号').join('、');
  }

  function photoList(rec) {
    return Array.isArray(rec.photos)
      ? rec.photos.filter((p) => typeof p === 'string' && p.trim())
      : [];
  }

  /** 图片的戳种类（收寄 / 电脑 / 投递 / 风景 / 文化 / 临时） */
  function photoKind(rec, relPath) {
    if (typeof PhotoKind === 'undefined') return null;
    return PhotoKind.of(rec.photoKinds, relPath);
  }

  /** 图片是否标记了「已停用」（备注性质，可与戳种类并存） */
  function photoStopped(rec, relPath) {
    if (typeof RecordStore === 'undefined' || typeof RecordStore.isPhotoStopped !== 'function') {
      return false;
    }
    return RecordStore.isPhotoStopped(rec, relPath);
  }

  // ============================================================
  // 渲染
  // ============================================================
  /**
   * 详情行。
   * opts.md = true 时按 Markdown 渲染（备注），其余字段仍按纯文本转义。
   * 值容器用 div 而不是 span：Markdown 的段落 / 列表是块级元素，塞进 span 会被浏览器拆开。
   */
  function row(label, value, placeholder, opts) {
    const text = value == null ? '' : String(value).trim();
    if (!text && !placeholder) return '';
    const useMd = Boolean(opts && opts.md && text && typeof Markdown !== 'undefined');
    const valueHtml = useMd ? Markdown.render(text) : esc(text || placeholder || '—');
    return `<div class="record-detail-line">
      <span class="record-detail-label">${esc(label)}</span>
      <div class="record-detail-value${text ? '' : ' is-empty'}${useMd ? ' md-body' : ''}">${valueHtml}</div>
    </div>`;
  }

  function renderPhotos(rec) {
    const photos = photoList(rec);
    if (photos.length === 0) {
      return '<div class="record-detail-empty">这条记录还没有图片</div>';
    }
    // 只要有一条带标记，就给所有图片预留标签位，保证同一行图片顶部对齐
    const hasAnyTag = photos.some((p) => Boolean(photoKind(rec, p)) || photoStopped(rec, p));
    // 邮资机戳图片是横向长条（5:2），缩略图按同样比例展示，避免方形裁切掉两端
    const meterClass = currentType === 'meter' ? ' record-detail-photos-meter' : '';
    return `<div class="record-detail-photos${meterClass}">${photos.map((p, i) => {
      const kind = photoKind(rec, p);
      const stopped = photoStopped(rec, p);
      const kindStyle = kind ? ` style="${escAttr(PhotoKind.styleVars(kind))}"` : '';
      const kindClass = kind ? ' has-photo-kind' : '';
      const badge = kind ? `<span class="photo-kind-badge">${esc(kind.label)}</span>` : '';
      const stopBadge = stopped ? '<span class="photo-stopped-badge">已停用</span>' : '';
      const tag = hasAnyTag ? `<span class="record-detail-photo-tag">${badge}${stopBadge}</span>` : '';
      return `
      <div class="record-detail-photo-item"${kindStyle}>
        ${tag}
        <button type="button" class="record-detail-photo${kindClass}" data-photo-idx="${i}" title="点击看大图">
          <img src="${escAttr(photoUrl(p))}" alt="${escAttr(p)}" loading="lazy">
        </button>
      </div>`;
    }).join('')}</div>`;
  }

  function render(rec) {
    const title = $('record-detail-title');
    const sub = $('record-detail-sub');
    const body = $('record-detail-body');
    if (!body) return;

    const isMeter = currentType === 'meter';
    currentId = rec.id;
    currentPhotos = photoList(rec);

    if (title) {
      title.textContent = isMeter
        ? (rec.printOffice || '(无打印网点)')
        : (rec.postOffice || '(无名称)');
    }

    if (sub) {
      const loc = esc(locOf(rec)) || '—';
      if (isMeter) {
        const date = rec.printDate ? fmtDate(rec.printDate) : '';
        sub.innerHTML = loc + (date ? `<span class="record-detail-status">${esc(date)}</span>` : '');
      } else {
        const isFake = rec.status === 'fake';
        const statusText = isFake
          ? '假邮局（不在参考库）'
          : (STATUS_LABEL[rec.status] || rec.status || '—');
        sub.innerHTML = loc
          + `<span class="record-detail-status${isFake ? ' is-fake' : ''}">${esc(statusText)}</span>`;
      }
    }

    if (els && els.editBtn) {
      els.editBtn.textContent = isMeter ? '编辑邮资机戳' : '编辑记录';
    }
    // 「定位」只对日戳记录有意义；坐标本身不在详情里显示
    if (els && els.coordBtn) {
      els.coordBtn.style.display = isMeter ? 'none' : '';
    }
    // 编辑历史目前只覆盖日戳记录（邮资机戳有自己的独立表）
    if (els && els.historyBtn) {
      els.historyBtn.style.display = isMeter ? 'none' : '';
    }

    let rows;
    let sectionTitle;
    if (isMeter) {
      rows = [
        row('型号', rec.meterModel),
        row('编号', rec.meterNo),
        row('上环', rec.meterUpperRing),
        row('下环', rec.meterLowerRing),
        row('表头', rec.meterHeader),
        row('图片', currentPhotos.length ? `${currentPhotos.length} 张` : '', '无'),
        row('录入时间', fmtTime(rec.createdAt)),
        row('备注', rec.notes, '无', { md: true }),
      ].filter(Boolean).join('');
      sectionTitle = '邮资机信息';
    } else {
      const meter = rec.hasPostageMeter
        ? [rec.meterModel, rec.meterNo, rec.meterHeader, rec.meterLowerRing].filter(Boolean).join(' · ')
        : '';
      const scenic = Array.isArray(rec.scenicNames) ? rec.scenicNames.filter(Boolean) : [];
      rows = [
        row('机构号', rec.institutionCode),
        row('邮政编码', rec.postalCode),
        row('盖销日期', fmtDate(rec.cancelDate)),
        row('戳号 / 材质', stampText(rec)),
        rec.hasPostageMeter ? row('邮资机', meter, '（已标记，未填型号 / 编号）') : '',
        rec.hasScenicPostmark ? row('风景 / 文化日戳', scenic.join('、'), '（已标记，未填名称）') : '',
        row('图片', currentPhotos.length ? `${currentPhotos.length} 张` : '', '无'),
        row('录入时间', fmtTime(rec.createdAt)),
        row('备注', rec.notes, '无', { md: true }),
      ].filter(Boolean).join('');
      sectionTitle = '日戳信息';
    }

    body.innerHTML = `
      <section class="record-detail-section">
        <h3>照片</h3>
        ${renderPhotos(rec)}
      </section>
      <section class="record-detail-section">
        <h3>${sectionTitle}</h3>
        <div class="record-detail-lines">${rows}</div>
      </section>
    `;

    body.querySelectorAll('[data-photo-idx]').forEach((btn) => {
      btn.addEventListener('click', () => openPhoto(Number(btn.dataset.photoIdx)));
    });

    updateNav();
  }

  // ============================================================
  // 上下条翻阅（沿用打开时列表的筛选与排序）
  // ============================================================
  /** 取当前列表的 id 序列；上下文是调用方给的函数，每次现算，编辑 / 删除后也不会过期 */
  function navIds() {
    if (typeof navProvider !== 'function') return [];
    try {
      const list = navProvider();
      return Array.isArray(list) ? list.filter((id) => typeof id === 'string' && id) : [];
    } catch (e) {
      return [];
    }
  }

  /** 刷新「上一条 / 下一条」按钮与位置；没有上下文或只有一条时整组隐藏 */
  function updateNav() {
    if (!els || !els.nav) return;
    const ids = navIds();
    const idx = ids.indexOf(currentId);
    const show = ids.length > 1 && idx >= 0;
    els.nav.hidden = !show;
    if (!show) return;
    if (els.navPos) els.navPos.textContent = `第 ${idx + 1} / ${ids.length} 条`;
    if (els.navPrev) els.navPrev.disabled = idx <= 0;
    if (els.navNext) els.navNext.disabled = idx >= ids.length - 1;
  }

  /**
   * 在序列里前后翻一条。
   * @param {number} delta -1 = 上一条，1 = 下一条
   * @returns {boolean} 是否真的翻到了另一条（供键盘处理决定是否 preventDefault）
   */
  function stepRecord(delta) {
    if (!els || !els.overlay || !els.overlay.classList.contains('active')) return false;
    const ids = navIds();
    if (ids.length < 2) return false;

    let idx = ids.indexOf(currentId);
    // 当前记录已不在列表里（刚被删除 / 筛掉）：从序列边界开始，至少还能翻到一条
    if (idx < 0) idx = delta > 0 ? -1 : ids.length;
    const next = idx + delta;
    if (next < 0 || next >= ids.length) return false;

    const store = currentType === 'meter'
      ? (typeof MeterStore !== 'undefined' ? MeterStore : null)
      : (typeof RecordStore !== 'undefined' ? RecordStore : null);
    const rec = store ? store.getById(ids[next]) : null;
    if (!rec) {
      updateNav();
      return false;
    }

    render(rec);
    if (els.body) els.body.scrollTop = 0;
    return true;
  }

  // ============================================================
  // 照片大图
  // ============================================================
  function openPhoto(index) {
    const rel = currentPhotos[index];
    if (!rel) return;
    const overlay = $('record-photo-overlay');
    const img = $('record-photo-img');
    if (!overlay || !img) return;
    img.src = photoUrl(rel);
    img.alt = rel;
    overlay.classList.add('active');
  }

  function closePhoto() {
    const overlay = $('record-photo-overlay');
    const img = $('record-photo-img');
    if (overlay) overlay.classList.remove('active');
    if (img) img.src = '';
  }

  // ============================================================
  // 编辑历史
  // ============================================================
  function historySummary(data) {
    if (!data) return '';
    const parts = [];
    if (data.institutionCode) parts.push(`机构号 ${data.institutionCode}`);
    parts.push(fmtDate(data.cancelDate) || '未填盖销日期');
    parts.push(stampText(data) || '无戳号');
    if (data.postOffice) parts.push(data.postOffice);
    return parts.join(' · ');
  }

  function renderHistory() {
    if (!els || !els.historyList) return;
    let list = [];
    try {
      list = (typeof RecordStore !== 'undefined' && RecordStore.getHistory)
        ? RecordStore.getHistory(currentId)
        : [];
    } catch (e) {
      list = [];
    }

    if (list.length === 0) {
      els.historyList.innerHTML = '<div class="record-history-empty">这条记录还没有历史版本（从下一次编辑开始记录）。</div>';
      if (els.historyClear) els.historyClear.disabled = true;
      return;
    }
    if (els.historyClear) els.historyClear.disabled = false;

    els.historyList.innerHTML = list.map((entry) => {
      const action = entry.action === 'restore' ? '恢复前' : '编辑前';
      return `
        <div class="record-history-row">
          <div class="record-history-main">
            <span class="record-history-time">${esc(fmtTime(entry.at))} · ${esc(action)}</span>
            <span class="record-history-summary">${esc(historySummary(entry.data))}</span>
          </div>
          <button type="button" class="btn-small" data-history-at="${escAttr(entry.at)}">恢复</button>
        </div>`;
    }).join('');
  }

  function openHistory() {
    if (currentType === 'meter') return;
    if (!els || !els.historyOverlay) return;
    if (els.historyTitle) els.historyTitle.textContent = '编辑历史';
    if (els.historyHint) {
      els.historyHint.textContent = '保留最近 5 个版本；恢复前会先把当前状态记一份，恢复后仍可撤回。';
    }
    renderHistory();
    els.historyOverlay.classList.add('active');
  }

  /** @returns {boolean} 是否真的关掉了历史弹窗（供 Esc 处理判断） */
  function closeHistory() {
    if (!els || !els.historyOverlay) return false;
    const wasOpen = els.historyOverlay.classList.contains('active');
    els.historyOverlay.classList.remove('active');
    return wasOpen;
  }

  async function restoreHistory(at) {
    if (!currentId || typeof RecordStore === 'undefined' || !RecordStore.restoreVersion) return;
    const ok = await Dialog.confirm(
      `恢复到 ${fmtTime(at)} 的版本？\n\n`
      + '当前状态会先记入历史，恢复后仍可再撤回。'
    );
    if (!ok) return;
    let updated = null;
    try {
      updated = RecordStore.restoreVersion(currentId, at);
    } catch (e) {
      await Dialog.alert('恢复失败：' + (e && e.message ? e.message : e));
      return;
    }
    if (!updated) {
      await Dialog.alert('该历史版本已不存在，可能已被清理。');
      renderHistory();
      return;
    }
    render(updated);
    renderHistory();
    if (typeof window.showToast === 'function') {
      window.showToast('已恢复到历史版本', 'success');
    }
  }

  async function clearHistory() {
    if (!currentId || typeof RecordStore === 'undefined' || !RecordStore.clearHistory) return;
    if (!(await Dialog.confirm('清空这条记录的编辑历史？此操作不可恢复。'))) return;
    RecordStore.clearHistory(currentId);
    renderHistory();
    if (typeof window.showToast === 'function') window.showToast('已清空编辑历史', 'success');
  }

  // ============================================================
  // 开关
  // ============================================================
  function cacheEls() {
    els = {
      overlay: $('record-detail-overlay'),
      closeBtn: $('record-detail-close'),
      okBtn: $('record-detail-ok'),
      editBtn: $('record-detail-edit'),
      coordBtn: $('record-detail-coord'),
      historyBtn: $('record-detail-history'),
      historyOverlay: $('record-history-overlay'),
      historyList: $('record-history-list'),
      historyTitle: $('record-history-title'),
      historyHint: $('record-history-hint'),
      historyClose: $('record-history-close'),
      historyOk: $('record-history-ok'),
      historyClear: $('record-history-clear'),
      photoOverlay: $('record-photo-overlay'),
      photoClose: $('record-photo-close'),
      body: $('record-detail-body'),
      nav: $('record-detail-nav'),
      navPrev: $('record-detail-prev'),
      navNext: $('record-detail-next'),
      navPos: $('record-detail-pos'),
    };
  }

  function openAs(idOrRecord, type, options) {
    if (!inited) init();
    const isMeter = type === 'meter';
    const store = isMeter
      ? (typeof MeterStore !== 'undefined' ? MeterStore : null)
      : (typeof RecordStore !== 'undefined' ? RecordStore : null);
    const rec = typeof idOrRecord === 'object' && idOrRecord
      ? idOrRecord
      : (store ? store.getById(idOrRecord) : null);
    if (!rec) {
      if (typeof Dialog !== 'undefined') {
        Dialog.alert(isMeter ? '邮资机戳不存在，可能已被删除。' : '记录不存在，可能已被删除。');
      }
      return false;
    }
    if (!els || !els.overlay) return false;
    closeHistory();
    currentType = isMeter ? 'meter' : 'record';
    navProvider = options && typeof options.nav === 'function' ? options.nav : null;
    render(rec);
    els.overlay.classList.add('active');
    document.body.style.overflow = 'hidden';
    return true;
  }

  /** 打开日戳记录详情 */
  function open(idOrRecord, options) {
    return openAs(idOrRecord, 'record', options);
  }

  /** 打开邮资机戳详情 */
  function openMeter(idOrRecord, options) {
    return openAs(idOrRecord, 'meter', options);
  }

  function close() {
    if (!els || !els.overlay) return false;
    const wasOpen = els.overlay.classList.contains('active');
    closePhoto();
    closeHistory();
    els.overlay.classList.remove('active');
    document.body.style.overflow = '';
    currentId = '';
    currentType = 'record';
    navProvider = null;
    return wasOpen;
  }

  function init() {
    if (inited) return;
    inited = true;
    cacheEls();
    if (!els || !els.overlay) return;

    if (els.closeBtn) els.closeBtn.addEventListener('click', close);
    if (els.okBtn) els.okBtn.addEventListener('click', close);
    if (els.overlay) {
      els.overlay.addEventListener('click', (e) => {
        if (e.target === els.overlay) close();
      });
    }
    if (els.photoClose) els.photoClose.addEventListener('click', closePhoto);
    if (els.photoOverlay) {
      els.photoOverlay.addEventListener('click', (e) => {
        if (e.target === els.photoOverlay) closePhoto();
      });
    }

    // 上下条：按钮 + ← / → 键（大图 / 历史弹窗打开时让给它们）
    if (els.navPrev) els.navPrev.addEventListener('click', () => stepRecord(-1));
    if (els.navNext) els.navNext.addEventListener('click', () => stepRecord(1));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!els || !els.overlay || !els.overlay.classList.contains('active')) return;
      // 历史 / 定位 / 确认框叠在详情之上时，方向键不能把底下的记录换掉
      if (document.querySelector('.modal-overlay.active')) return;
      if (els.photoOverlay && els.photoOverlay.classList.contains('active')) return;
      if (stepRecord(e.key === 'ArrowRight' ? 1 : -1)) e.preventDefault();
    });

    // 编辑历史：按钮打开，列表里逐条「恢复」
    if (els.historyBtn) els.historyBtn.addEventListener('click', openHistory);
    if (els.historyClose) els.historyClose.addEventListener('click', closeHistory);
    if (els.historyOk) els.historyOk.addEventListener('click', closeHistory);
    if (els.historyClear) els.historyClear.addEventListener('click', clearHistory);
    if (els.historyOverlay) {
      els.historyOverlay.addEventListener('click', (e) => {
        if (e.target === els.historyOverlay) closeHistory();
      });
    }
    if (els.historyList) {
      els.historyList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-history-at]');
        if (!btn) return;
        restoreHistory(btn.dataset.historyAt);
      });
    }

    if (els.editBtn) {
      els.editBtn.addEventListener('click', () => {
        if (currentType === 'meter') {
          const meter = currentId && typeof MeterStore !== 'undefined' ? MeterStore.getById(currentId) : null;
          if (!meter) { close(); return; }
          close();
          if (typeof MeterList !== 'undefined' && typeof MeterList.openForm === 'function') {
            MeterList.openForm(meter);
          }
          return;
        }

        const rec = currentId && typeof RecordStore !== 'undefined' ? RecordStore.getById(currentId) : null;
        if (!rec) { close(); return; }
        close();
        if (typeof EntryForm !== 'undefined' && typeof EntryForm.open === 'function') {
          EntryForm.open(rec);
        }
      });
    }

    // 地图定位：坐标不在详情里显示，要改就单独开「定位」弹窗
    if (els.coordBtn) {
      els.coordBtn.addEventListener('click', () => {
        if (currentType === 'meter') return;
        const rec = currentId && typeof RecordStore !== 'undefined' ? RecordStore.getById(currentId) : null;
        if (!rec) return;
        if (typeof CoordDialog === 'undefined' || typeof CoordDialog.open !== 'function') return;
        CoordDialog.open(rec, {
          onSaved(updated) {
            if (updated && currentType === 'record') render(updated);
          },
        });
      });
    }
  }

  window.RecordDetail = {
    open,
    openMeter,
    close,
    closeHistory,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
