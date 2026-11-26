/**
 * 邮戳图片 — 照片画廊
 * ===================
 * 依赖: RecordStore（日戳记录）、MeterStore（邮资机戳记录）
 *
 * 数据来源
 * --------
 *   「录入日戳 → 日戳图片」与「邮资机戳 → 邮资机戳图片」保存的图片都不单独登记，
 *   只把**相对路径**写进记录的 photos: string[]（相对 images/，见 img-export.js）。
 *   所以画廊不需要额外的索引：把两张表的 photos 摊平，就是全部邮戳图片。
 *
 * 版式
 * ----
 *   每个展示区由「图片 + 图片下方独立说明区」两部分组成：
 *   日戳图片 1:1（160px 高），邮资机戳图片 100px 高、250px 宽。
 *   图片 object-fit: cover 裁切填满，文字说明不再压在图片上。
 *   页面分「日戳图片 / 邮资机图片」两个标签页，日戳每页 24 张、邮资机每页 20 张，
 *   避免一次把全部图片节点插进 DOM。
 *   单击展示区打开详情：大图 + 该图片所属记录的字段；← / → 在当前标签的筛选结果里逐张翻阅。
 *
 * 对外接口（app.js 使用）: window.GalleryPage
 */
(function () {

  const $ = (id) => document.getElementById(id);

  /** 排序偏好（界面偏好，不进记录） */
  const SORT_PREF_KEY = 'postmark_gallery_sort';

  const SORT_OPTIONS = [
    { key: 'date-desc', label: '日期（新 → 旧）' },
    { key: 'date-asc', label: '日期（旧 → 新）' },
    { key: 'office-asc', label: '网点名称（A → Z）' },
    { key: 'created-desc', label: '录入时间（新 → 旧）' },
  ];

  const STATUS_LABEL = {
    open: '营业',
    delivery: '投递部',
    closed: '已撤销',
    themed: '主题邮局',
    temporary: '临时邮局',
  };

  /** 每页展示的图片数（日戳 24 张 / 邮资机 20 张，分页加载避免一次插入过多节点） */
  const GALLERY_PAGE_SIZE = 24;
  const GALLERY_METER_PAGE_SIZE = 20;

  /** 当前标签对应的每页图片数 */
  function pageSize() {
    return activeTab === 'meter' ? GALLERY_METER_PAGE_SIZE : GALLERY_PAGE_SIZE;
  }

  let els = null;

  /** 当前标签：record = 日戳图片，meter = 邮资机图片 */
  let activeTab = 'record';

  /** 全部图片（摊平后的 { record, relPath, fileName, photoIndex, photoCount }） */
  let allItems = [];
  /** 当前筛选 + 排序后的结果，详情弹窗按这个数组翻页 */
  let viewItems = [];

  let keyword = '';
  let provinceFilter = '';
  let sortKey = 'date-desc';

  let detailIndex = -1;
  let detailOpen = false;

  /** 当前页码（1 起）；筛选 / 搜索 / 排序变化时回到第 1 页 */
  let pageNo = 1;

  let searchTimer = null;

  // ============================================================
  // 小工具
  // ============================================================
  function esc(s) {
    const d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }

  /** esc() 不转引号，值要塞进 title/src 之类的属性时必须再转一次 */
  function escAttr(s) {
    return esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 图片地址：/images/<相对路径>，逐段编码（文件名里可能有中文 / 空格） */
  function photoUrl(relPath) {
    return '/images/' + String(relPath == null ? '' : relPath)
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/');
  }

  function fileNameOf(relPath) {
    const i = String(relPath).lastIndexOf('/');
    return i >= 0 ? String(relPath).slice(i + 1) : String(relPath);
  }

  /** 盖销日期显示：兼容 10 位整数 YYYYMMDDHH 与旧格式 YYYY.MM.DD.HH */
  function fmtCancelDate(val) {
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

  function isMeterItem(it) {
    return Boolean(it && it.kind === 'meter');
  }

  /** 当前标签下的全部图片（日戳 / 邮资机） */
  function itemsOfTab() {
    const wantMeter = activeTab === 'meter';
    return allItems.filter((it) => isMeterItem(it) === wantMeter);
  }

  /** 日戳记录看 postOffice / cancelDate，邮资机戳看 printOffice / printDate */
  function itemOffice(it) {
    return isMeterItem(it) ? it.record.printOffice : it.record.postOffice;
  }

  function itemDate(it) {
    return isMeterItem(it) ? it.record.printDate : it.record.cancelDate;
  }

  /** 排序用的日期键：统一成 10 位数字，非数字格式就整体剔除 */
  function dateKey(it) {
    const val = itemDate(it);
    return String(val == null ? '' : val).replace(/\D/g, '');
  }

  function locOf(rec) {
    return [rec.province, rec.city, rec.district].filter(Boolean).join(' / ');
  }

  function cacheEls() {
    els = {
      page: $('gallery-page'),
      count: $('gallery-count'),
      tabs: $('gallery-tabs'),
      tabBtns: Array.from(document.querySelectorAll('#gallery-tabs [data-gallery-tab]')),
      tabCountRecord: $('gallery-tab-count-record'),
      tabCountMeter: $('gallery-tab-count-meter'),
      province: $('f-gallery-province'),
      search: $('f-gallery-search'),
      sortSel: $('f-gallery-sort'),
      grid: $('gallery-grid'),
      empty: $('gallery-empty'),
      pager: $('gallery-pager'),
      pagerInfo: $('gallery-pager-info'),
      pagerPrev: $('btn-gallery-prev'),
      pagerNext: $('btn-gallery-next'),
      overlay: $('gallery-detail-overlay'),
      figure: $('gallery-detail-figure'),
      detailTitle: $('gallery-detail-title'),
      detailImg: $('gallery-detail-img'),
      detailPos: $('gallery-detail-pos'),
      detailHead: $('gallery-detail-head'),
      detailList: $('gallery-detail-list'),
      detailPrev: $('gallery-detail-prev'),
      detailNext: $('gallery-detail-next'),
      detailEdit: $('gallery-detail-edit'),
    };
  }

  // ============================================================
  // 数据：把两张记录表里的 photos 摊平成图片列表
  // ============================================================
  function buildItems() {
    const items = [];

    function pushPhotos(kind, rec) {
      const photos = Array.isArray(rec.photos)
        ? rec.photos.filter((p) => typeof p === 'string' && p.trim())
        : [];
      photos.forEach((relPath, i) => {
        items.push({
          kind,
          record: rec,
          relPath,
          fileName: fileNameOf(relPath),
          photoIndex: i + 1,
          photoCount: photos.length,
          photoKindId: kind === 'record' && typeof PhotoKind !== 'undefined'
            ? PhotoKind.idOf(rec.photoKinds, relPath)
            : '',
        });
      });
    }

    if (typeof RecordStore !== 'undefined') {
      RecordStore.getAll().forEach((rec) => pushPhotos('record', rec));
    }
    if (typeof MeterStore !== 'undefined') {
      MeterStore.getAll().forEach((rec) => pushPhotos('meter', rec));
    }
    return items;
  }

  /** 戳号 + 材质：优先走 RecordStore 的统一格式化（兼容旧记录） */
  function stampText(rec, separator) {
    if (typeof RecordStore !== 'undefined' && typeof RecordStore.formatStamps === 'function') {
      return RecordStore.formatStamps(rec, separator);
    }
    const stamps = Array.isArray(rec && rec.stampNumbers) ? rec.stampNumbers : [];
    const material = rec && rec.material ? `（${rec.material}）` : '';
    return stamps.map(s => `${s || '无戳号'}${material}`).join(separator || '、');
  }

  function haystack(it) {
    const rec = it.record;
    const parts = [
      rec.postOffice, rec.printOffice, rec.institutionCode, rec.postalCode,
      rec.notes, rec.province, rec.city, rec.district,
    ];
    const photoKind = photoKindOf(it);
    if (photoKind) parts.push(photoKind.label);
    if (isMeterItem(it)) {
      parts.push(rec.meterModel, rec.meterNo, rec.meterUpperRing, rec.meterLowerRing, rec.meterHeader);
    } else {
      parts.push(stampText(rec, ' '));
      parts.push(Array.isArray(rec.scenicNames) ? rec.scenicNames.join(' ') : '');
    }
    return parts.map((v) => String(v == null ? '' : v)).join(' ').toLowerCase();
  }

  /** 排序：日期类空值一律垫底，同值再按网点名 / 文件名稳定排列 */
  function compareItems(a, b) {
    let result = 0;

    if (sortKey === 'date-desc' || sortKey === 'date-asc') {
      const dx = dateKey(a);
      const dy = dateKey(b);
      if (!dx && !dy) result = 0;
      else if (!dx) result = 1;
      else if (!dy) result = -1;
      else if (dx === dy) result = 0;
      else {
        // dx / dy 都是纯数字串，直接比较大小；cmp < 0 表示 a 的日期更早
        const cmp = dx < dy ? -1 : 1;
        result = sortKey === 'date-desc' ? -cmp : cmp;
      }
    } else if (sortKey === 'office-asc') {
      result = String(itemOffice(a) || '').localeCompare(String(itemOffice(b) || ''), 'zh-Hans-CN');
    } else {
      result = String(b.record.createdAt || '').localeCompare(String(a.record.createdAt || ''));
    }

    if (result !== 0) return result;
    const byName = String(itemOffice(a) || '').localeCompare(String(itemOffice(b) || ''), 'zh-Hans-CN');
    return byName !== 0 ? byName : String(a.relPath).localeCompare(String(b.relPath));
  }

  function currentView() {
    const term = keyword.trim().toLowerCase();
    const list = itemsOfTab().filter((it) => {
      if (provinceFilter && it.record.province !== provinceFilter) return false;
      if (!term) return true;
      return haystack(it).includes(term);
    });
    list.sort(compareItems);
    return list;
  }

  // ============================================================
  // 筛选下拉
  // ============================================================
  function renderProvinceOptions() {
    if (!els || !els.province) return;
    const tabItems = itemsOfTab();
    const present = new Set(tabItems.map((it) => it.record.province).filter(Boolean));

    // 按行政区划顺序排列（取不到 PostmarkData 时退回字典序）
    let names = [];
    if (typeof PostmarkData !== 'undefined' && typeof PostmarkData.getAllProvinces === 'function') {
      names = PostmarkData.getAllProvinces().map((p) => p.name).filter((n) => present.has(n));
      // 记录里可能有参考库没有的省名，补在末尾
      present.forEach((n) => { if (!names.includes(n)) names.push(n); });
    } else {
      names = Array.from(present).sort((a, b) => String(a).localeCompare(String(b), 'zh-Hans-CN'));
    }

    els.province.innerHTML = '<option value="">全部省份</option>'
      + names.map((n) => `<option value="${escAttr(n)}">${esc(n)}</option>`).join('');
    els.province.value = present.has(provinceFilter) ? provinceFilter : '';
    if (!els.province.value) provinceFilter = '';
  }

  // ============================================================
  // 画廊渲染
  // ============================================================
  /** 当前图片的戳种类定义；邮资机图片或未标记时返回 null */
  function photoKindOf(it) {
    if (typeof PhotoKind === 'undefined' || !it || !it.photoKindId) return null;
    return PhotoKind.get(it.photoKindId);
  }

  function tileHtml(it, idx) {
    const r = it.record;
    const meter = isMeterItem(it);
    const office = itemOffice(it);
    const date = fmtCancelDate(itemDate(it));
    const photoKind = photoKindOf(it);
    const extra = meter
      ? [r.meterModel, r.meterNo].filter(Boolean).join(' · ')
      : stampText(r, ',');
    const extraText = extra ? ` · ${extra}` : '';
    const countBadge = it.photoCount > 1
      ? `<span class="gallery-tile-count">${it.photoIndex}/${it.photoCount}</span>`
      : '';
    const kindBadge = photoKind
      ? `<span class="photo-kind-badge">${esc(photoKind.short || photoKind.label)}</span>`
      : '';
    // 已撤销网点没有单独的状态位，在图片左上角加标签区分
    const closedBadge = !meter && (r.status || 'open') === 'closed'
      ? '<span class="gallery-closed-badge">已撤销</span>'
      : '';
    const kindClass = photoKind ? ' has-photo-kind' : '';
    const kindStyle = photoKind ? ` style="${escAttr(PhotoKind.styleVars(photoKind))}"` : '';
    const tip = [
      office || '(无名称)',
      date || (meter ? '未记录打印日期' : '未记录盖销日期'),
      photoKind ? `戳种类：${photoKind.label}` : '',
      locOf(r),
    ].filter(Boolean).join('\n');

    return `
      <button type="button" class="gallery-tile${meter ? ' gallery-tile-meter' : ''}${kindClass}" data-idx="${idx}"${kindStyle} title="${escAttr(tip)}">
        <span class="gallery-tile-media">
          <img src="${escAttr(photoUrl(it.relPath))}" alt="${escAttr(office || '邮戳图片')}" loading="lazy">
          <span class="gallery-tile-fallback">图片缺失</span>
          ${closedBadge}
          ${countBadge}
        </span>
        <span class="gallery-tile-cap">
          <span class="gallery-tile-name-row">
            <span class="gallery-tile-name">${esc(office) || '(无名称)'}</span>
            ${kindBadge}
          </span>
          <span class="gallery-tile-meta">${esc(date) || (meter ? '未记录打印日期' : '未记录盖戳日期')}${esc(extraText)}</span>
        </span>
      </button>`;
  }

  function bindTiles() {
    els.grid.querySelectorAll('.gallery-tile').forEach((btn) => {
      btn.addEventListener('click', () => openDetail(Number(btn.dataset.idx)));

      // 记录的 photos 里可能残留已被删除的文件：图片加载失败时显示占位，不留破图
      const img = btn.querySelector('img');
      if (!img) return;
      const markMissing = () => btn.classList.add('gallery-tile-missing');
      img.addEventListener('error', markMissing);
      // 命中缓存的失败不会触发 error，补一次判断
      if (img.complete && img.naturalWidth === 0) markMissing();
    });
  }

  /**
   * 重画当前页。
   * @param {{reset?: boolean}} [options] reset=true 时回到第 1 页（筛选 / 搜索 / 排序变化时用）
   */
  function render(options) {
    const opts = options || {};
    if (opts.reset) pageNo = 1;
    if (!els) cacheEls();
    if (!els.grid) return;

    // 邮资机图片标签用更高的 5:2 展示区（180px），日戳保持 1:1
    els.grid.classList.toggle('gallery-grid-meter', activeTab === 'meter');

    viewItems = currentView();
    const tabItems = itemsOfTab();
    const totalImages = tabItems.length;
    const totalRecords = new Set(tabItems.map((it) => `${it.kind}:${it.record.id}`)).size;
    updateTabs();

    if (totalImages === 0) {
      els.count.textContent = '共 0 张';
    } else if (viewItems.length === totalImages) {
      els.count.textContent = `共 ${totalImages} 张图片 · ${totalRecords} 条记录`;
    } else {
      els.count.textContent = `筛选出 ${viewItems.length} / 共 ${totalImages} 张`;
    }

    if (viewItems.length === 0) {
      els.grid.innerHTML = '';
      els.empty.style.display = 'block';
      els.empty.textContent = totalImages === 0
        ? (activeTab === 'meter'
          ? '暂无邮资机图片。请先在「邮资机戳 → 邮资机戳图片」里上传图片并保存记录。'
          : '暂无日戳图片。请先在「录入日戳 → 日戳图片」里上传图片并保存记录。')
        : '没有符合条件的图片';
      renderPager(1, 0);
      // 结果变了，原来打开的详情可能已经对不上号
      if (detailOpen) closeDetail();
      return;
    }

    const size = pageSize();
    const totalPages = Math.max(1, Math.ceil(viewItems.length / size));
    if (pageNo > totalPages) pageNo = totalPages;
    if (pageNo < 1) pageNo = 1;
    const start = (pageNo - 1) * size;
    const pageItems = viewItems.slice(start, start + size);

    els.empty.style.display = 'none';
    // data-idx 用全量结果里的下标，详情翻页才能跨页继续
    els.grid.innerHTML = pageItems.map((it, i) => tileHtml(it, start + i)).join('');
    bindTiles();
    renderPager(pageNo, totalPages);

    if (detailOpen) {
      if (detailIndex >= viewItems.length) closeDetail();
      else renderDetail();
    }
  }

  /** 底部分页信息与上一页 / 下一页按钮 */
  function renderPager(page, totalPages) {
    if (!els || !els.pager) return;
    if (!totalPages) {
      els.pager.hidden = true;
      return;
    }
    els.pager.hidden = false;
    if (els.pagerInfo) {
      els.pagerInfo.textContent = `第 ${page} / ${totalPages} 页 · 共 ${viewItems.length} 张`;
    }
    if (els.pagerPrev) els.pagerPrev.disabled = page <= 1;
    if (els.pagerNext) els.pagerNext.disabled = page >= totalPages;
  }

  /** 标签页：高亮当前标签，并更新日戳 / 邮资机图片数量 */
  function updateTabs() {
    if (!els) return;
    let recordCount = 0;
    let meterCount = 0;
    allItems.forEach((it) => {
      if (isMeterItem(it)) meterCount++;
      else recordCount++;
    });
    if (els.tabCountRecord) els.tabCountRecord.textContent = recordCount;
    if (els.tabCountMeter) els.tabCountMeter.textContent = meterCount;
    if (els.tabBtns) {
      els.tabBtns.forEach((btn) => {
        const on = btn.dataset.galleryTab === activeTab;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }
  }

  /** 重新读记录 + 重建筛选下拉 + 重画（记录增删改 / 进入页面时） */
  function refresh() {
    allItems = buildItems();
    renderProvinceOptions();
    render();
  }

  // ============================================================
  // 详情弹窗
  // ============================================================
  function renderDetail() {
    const it = viewItems[detailIndex];
    if (!it || !els.detailList) return;
    const r = it.record;
    const meter = isMeterItem(it);
    const office = itemOffice(it);

    els.detailTitle.textContent = office || '邮戳图片';
    if (els.figure) els.figure.classList.remove('gallery-detail-missing');
    // 日戳图片固定 450px 高；邮资机戳图片仍按容器自适应
    els.detailImg.classList.toggle('gallery-detail-img-stamp', !meter);
    els.detailImg.src = photoUrl(it.relPath);
    els.detailImg.alt = office || '邮戳图片';
    els.detailPos.textContent = `第 ${detailIndex + 1} / ${viewItems.length} 张`
      + (it.photoCount > 1 ? ` · 本条记录第 ${it.photoIndex} / ${it.photoCount} 张` : '');

    // 只有一张时没必要显示左右箭头
    const showNav = viewItems.length > 1;
    if (els.detailPrev) els.detailPrev.style.display = showNav ? '' : 'none';
    if (els.detailNext) els.detailNext.style.display = showNav ? '' : 'none';

    els.detailHead.innerHTML =
      `<div class="gallery-detail-office">${esc(office) || '(无名称)'}</div>`
      + `<div class="gallery-detail-loc">${esc(locOf(r)) || '-'}</div>`;

    /**
     * 值为空且没有占位文案时整行不渲染；有占位文案则显示成灰色说明。
     * opts.md = true 时按 Markdown 渲染（备注）；值容器用 div 承载块级元素。
     */
    function row(label, value, placeholder, opts) {
      const text = value == null ? '' : String(value).trim();
      if (!text && !placeholder) return '';
      const useMd = Boolean(opts && opts.md && text && typeof Markdown !== 'undefined');
      const valueHtml = useMd ? Markdown.render(text) : esc(text || placeholder);
      return `<div class="gallery-detail-line">`
        + `<span class="gallery-detail-label">${esc(label)}</span>`
        + `<div class="gallery-detail-value${text ? '' : ' gallery-detail-empty'}${useMd ? ' md-body' : ''}">`
        + `${valueHtml}</div></div>`;
    }

    const rows = [];
    if (meter) {
      rows.push(row('打印日期', fmtCancelDate(r.printDate), '-'));
      rows.push(row('型号', r.meterModel, '-'));
      rows.push(row('编号', r.meterNo, '-'));
      rows.push(row('上环', r.meterUpperRing, '-'));
      rows.push(row('下环', r.meterLowerRing, '-'));
      rows.push(row('表头', r.meterHeader, '-'));
      rows.push(row('打印网点', r.printOffice, '-'));
      rows.push(row('图片文件', it.fileName));
      rows.push(row('备注', r.notes, '无', { md: true }));
    } else {
      rows.push(row('邮政编码', r.postalCode, '-'));
      rows.push(row('机构号', r.institutionCode, '-'));
      rows.push(row('邮局类型/状态', STATUS_LABEL[r.status] || r.status, '-'));
      rows.push(row('盖销日期', fmtCancelDate(r.cancelDate), '-'));
      rows.push(row('戳号 / 材质', stampText(r, '、')));
      const photoKind = photoKindOf(it);
      rows.push(row('戳种类', photoKind ? photoKind.label : '', '未标记'));
      if (r.hasScenicPostmark) {
        rows.push(row('风景（文化）日戳',
          Array.isArray(r.scenicNames) ? r.scenicNames.join('、') : '', '（已标记，未填名称）'));
      }
      if (r.hasPostageMeter) {
        const meterInfo = [r.meterModel, r.meterNo, r.meterHeader, r.meterLowerRing]
          .filter(Boolean).join(' · ');
        rows.push(row('邮资机', meterInfo, '（已标记，未填型号 / 编号）'));
      }
      rows.push(row('图片文件', it.fileName));
      rows.push(row('备注', r.notes, '无', { md: true }));
    }

    els.detailList.innerHTML = rows.join('');
  }

  function openDetail(idx) {
    if (!els) cacheEls();
    if (!Number.isInteger(idx) || idx < 0 || idx >= viewItems.length) return;
    detailIndex = idx;
    renderDetail();
    detailOpen = true;
    els.overlay.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  /** @returns {boolean} 是否真的关掉了一个打开中的详情弹窗（供 Esc 处理判断） */
  function closeDetail() {
    if (!detailOpen) return false;
    detailOpen = false;
    detailIndex = -1;
    if (els && els.overlay) els.overlay.classList.remove('active');
    document.body.style.overflow = '';
    return true;
  }

  /** 在筛选结果里翻上一张 / 下一张（首尾循环） */
  function stepDetail(delta) {
    if (!detailOpen || viewItems.length === 0) return;
    detailIndex = (detailIndex + delta + viewItems.length) % viewItems.length;
    renderDetail();
  }

  // ============================================================
  // 排序偏好
  // ============================================================
  function loadSortPref() {
    try {
      const raw = localStorage.getItem(SORT_PREF_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && SORT_OPTIONS.some((o) => o.key === saved.key)) sortKey = saved.key;
    } catch (e) { /* 隐私模式 / 脏数据：用默认排序 */ }
  }

  function saveSortPref() {
    try {
      localStorage.setItem(SORT_PREF_KEY, JSON.stringify({ key: sortKey }));
    } catch (e) { /* 隐私模式忽略 */ }
  }

  // ============================================================
  // 初始化 & 对外接口
  // ============================================================
  function init() {
    cacheEls();
    if (!els.page || !els.grid) return;

    // 排序下拉
    if (els.sortSel) {
      els.sortSel.innerHTML = SORT_OPTIONS
        .map((o) => `<option value="${o.key}">${esc(o.label)}</option>`)
        .join('');
      loadSortPref();
      els.sortSel.value = sortKey;
      els.sortSel.addEventListener('change', () => {
        sortKey = els.sortSel.value;
        saveSortPref();
        render({ reset: true });
      });
    }

    if (els.search) {
      els.search.addEventListener('input', () => {
        keyword = els.search.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => render({ reset: true }), 200);
      });
      els.search.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { clearTimeout(searchTimer); render({ reset: true }); }
      });
    }

    if (els.province) {
      els.province.addEventListener('change', () => {
        provinceFilter = els.province.value;
        render({ reset: true });
      });
    }

    // 日戳图片 / 邮资机图片标签切换：回到第 1 页，并收起可能对不上号的详情
    if (els.tabs) {
      els.tabs.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-gallery-tab]');
        if (!btn) return;
        const tab = btn.dataset.galleryTab === 'meter' ? 'meter' : 'record';
        if (tab === activeTab) return;
        activeTab = tab;
        pageNo = 1;
        if (detailOpen) closeDetail();
        // 省份下拉只列当前标签出现过的省；原筛选在新标签里不存在时会自动清空
        renderProvinceOptions();
        render();
      });
    }

    // 底部分页：翻页后回到页面顶部
    if (els.pagerPrev) {
      els.pagerPrev.addEventListener('click', () => {
        if (pageNo <= 1) return;
        pageNo--;
        render();
        const content = $('app-content');
        if (content) content.scrollTop = 0;
      });
    }
    if (els.pagerNext) {
      els.pagerNext.addEventListener('click', () => {
        const totalPages = Math.max(1, Math.ceil(viewItems.length / pageSize()));
        if (pageNo >= totalPages) return;
        pageNo++;
        render();
        const content = $('app-content');
        if (content) content.scrollTop = 0;
      });
    }

    // 详情弹窗：× / 关闭 / 点遮罩 / 左右翻页
    const closeBtn = $('gallery-detail-close');
    const okBtn = $('gallery-detail-ok');
    if (closeBtn) closeBtn.addEventListener('click', closeDetail);
    if (okBtn) okBtn.addEventListener('click', closeDetail);
    if (els.overlay) {
      els.overlay.addEventListener('click', (e) => {
        if (e.target === els.overlay) closeDetail();
      });
    }
    if (els.detailPrev) els.detailPrev.addEventListener('click', () => stepDetail(-1));
    if (els.detailNext) els.detailNext.addEventListener('click', () => stepDetail(1));

    // 图片文件可能已被删除（记录里还留着路径）：失败时给占位，不留破图
    if (els.detailImg) {
      els.detailImg.addEventListener('error', () => {
        if (els.figure) els.figure.classList.add('gallery-detail-missing');
      });
      els.detailImg.addEventListener('load', () => {
        if (els.figure) els.figure.classList.remove('gallery-detail-missing');
      });
    }

    // 「编辑记录」：关掉详情，打开图片所属记录的表单（日戳 / 邮资机戳各走各的）
    if (els.detailEdit) {
      els.detailEdit.addEventListener('click', () => {
        const it = viewItems[detailIndex];
        if (!it) return;
        const id = it.record.id;
        const meter = isMeterItem(it);
        closeDetail();

        if (meter) {
          const rec = (typeof MeterStore !== 'undefined') ? MeterStore.getById(id) : null;
          if (!rec) { refresh(); return; }
          if (typeof MeterList !== 'undefined' && typeof MeterList.openForm === 'function') {
            MeterList.openForm(rec);
          }
          return;
        }

        const rec = (typeof RecordStore !== 'undefined') ? RecordStore.getById(id) : null;
        if (!rec) { refresh(); return; }
        if (typeof EntryForm !== 'undefined' && typeof EntryForm.open === 'function') {
          EntryForm.open(rec);
        }
      });
    }

    // 详情打开时用 ← / → 翻页（Esc 由 app.js 统一处理）
    document.addEventListener('keydown', (e) => {
      if (!detailOpen) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepDetail(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepDetail(1); }
    });

    // 记录变化（新增 / 编辑 / 删除 / 导入）→ 本页可见时立即刷新
    const refreshIfVisible = () => {
      if (!els || !els.page) return;
      // 页面默认 display:none 是写在样式表里的，没有内联样式 —— 必须看计算值
      if (window.getComputedStyle(els.page).display === 'none') return;
      refresh();
    };
    if (typeof RecordStore !== 'undefined' && typeof RecordStore.onChange === 'function') {
      RecordStore.onChange(refreshIfVisible);
    }
    if (typeof MeterStore !== 'undefined' && typeof MeterStore.onChange === 'function') {
      MeterStore.onChange(refreshIfVisible);
    }
  }

  /** 切到本页时调用（app.js）：重置筛选，按最新记录重画 */
  function show() {
    if (!els) cacheEls();
    keyword = '';
    provinceFilter = '';
    pageNo = 1;
    activeTab = 'record';
    if (els.search) els.search.value = '';
    refresh();
  }

  window.GalleryPage = {
    show: () => show(),
    refresh: () => refresh(),
    closeDetail: () => closeDetail(),
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
