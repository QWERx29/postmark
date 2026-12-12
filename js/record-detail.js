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
 *   open(idOrRecord)       日戳记录
 *   openMeter(idOrRecord)  邮资机戳记录
 *   close()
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
  // 开关
  // ============================================================
  function cacheEls() {
    els = {
      overlay: $('record-detail-overlay'),
      closeBtn: $('record-detail-close'),
      okBtn: $('record-detail-ok'),
      editBtn: $('record-detail-edit'),
      coordBtn: $('record-detail-coord'),
      photoOverlay: $('record-photo-overlay'),
      photoClose: $('record-photo-close'),
    };
  }

  function openAs(idOrRecord, type) {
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
    currentType = isMeter ? 'meter' : 'record';
    render(rec);
    els.overlay.classList.add('active');
    document.body.style.overflow = 'hidden';
    return true;
  }

  /** 打开日戳记录详情 */
  function open(idOrRecord) {
    return openAs(idOrRecord, 'record');
  }

  /** 打开邮资机戳详情 */
  function openMeter(idOrRecord) {
    return openAs(idOrRecord, 'meter');
  }

  function close() {
    if (!els || !els.overlay) return false;
    const wasOpen = els.overlay.classList.contains('active');
    closePhoto();
    els.overlay.classList.remove('active');
    document.body.style.overflow = '';
    currentId = '';
    currentType = 'record';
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
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
