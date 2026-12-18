/**
 * 数据体检 — 只读检查，不改动任何数据
 * =====================================
 * 依赖: RecordStore / MeterStore / MailStore / ReturnStore / WishStore
 *       PODatabase（参考库，名称核对用；未就绪时跳过该项）
 *       RecordDetail（点「查看」打开记录详情）
 *       服务端 /api/images/all（照片缺失 / 未引用图片）
 *
 * 入口: 「数据安全 → 体检」标签页（maintenance.js 调 DataHealth.render）。
 * 结果按检查项分组，每项列出受影响的记录；「导出 CSV」把全部问题平铺成一张表。
 *
 * 检查项
 * ------
 *   重复机构号 / 机构号待补 / 机构号前缀≠邮编 / 邮编格式 / 盖销日期
 *   同网点戳号材质冲突 / 机戳字段不全 / 照片文件缺失 / 未引用图片
 *   愿望关联悬空 / 回收站超期 / 名称未匹配参考库
 *
 * 结果会缓存，数据有改动（任一 store onChange）后下次打开才重算，
 * 避免每次切标签都重新扫一遍参考库。
 */
(function () {

  const $ = (id) => document.getElementById(id);

  const RETENTION_DAYS = 30;
  const DAY_MS = 24 * 60 * 60 * 1000;
  /** 单项最多列出的条目数，避免一次渲染几千行 */
  const MAX_ITEMS = 200;

  /**
   * 这些型号的邮资机本身没有编号，体检时不查编号。
   * 按型号全名匹配（不分大小写）：YFM118E 有编号，不能当成 YFM118。
   */
  const METER_MODELS_WITHOUT_NO = new Set(['neopost', '湘邮科技', '制签机', 'yfm118']);

  function meterModelHasNoNumber(model) {
    return METER_MODELS_WITHOUT_NO.has(norm(model).toLowerCase());
  }

  const state = {
    container: null,
    results: null,   // { at, groups, images, baseReady }
    dirty: true,
    running: false,
  };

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

  function norm(v) {
    return String(v == null ? '' : v).trim();
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function fmtTime(ts) {
    const d = new Date(Number(ts) || Date.now());
    if (Number.isNaN(d.getTime())) return '—';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function locOf(rec) {
    return [rec.province, rec.city, rec.district].filter(Boolean).join(' / ');
  }

  function officeKey(rec) {
    return [rec.province, rec.city, rec.district, rec.postOffice]
      .map(v => norm(v)).join('|');
  }

  function safe(fn, fallback) {
    try { return fn(); } catch (e) { return fallback; }
  }

  /** 盖销日期：规范写法是 YYYYMMDDHH，也认 YYYY.MM.DD.HH / YYYY-MM-DD 等旧格式 */
  function parseCancelDate(value) {
    const s = norm(value);
    if (!s) return null;
    let m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})$/);
    if (!m) m = s.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[.\- T](\d{1,2}))?$/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const h = m[4] == null ? 8 : Number(m[4]);
    if (!(y >= 1000 && y <= 9999)) return null;
    if (!(mo >= 1 && mo <= 12)) return null;
    if (!(d >= 1 && d <= 31)) return null;
    if (!(h >= 0 && h <= 23)) return null;
    return { y, mo, d, h };
  }

  // ============================================================
  // 数据读取
  // ============================================================
  function gather() {
    return {
      records: safe(() => RecordStore.getAll(), []),
      meters: safe(() => MeterStore.getAll(), []),
      mails: safe(() => MailStore.getAll(), []),
      returns: safe(() => ReturnStore.getAll(), []),
      wishes: safe(() => WishStore.getAll(), []),
      trashRecords: safe(() => RecordStore.getTrash(), []),
      trashMeters: safe(() => MeterStore.getTrash(), []),
      trashMails: safe(() => MailStore.getTrash(), []),
      trashReturns: safe(() => ReturnStore.getTrash(), []),
      trashWishes: safe(() => WishStore.getTrash(), []),
    };
  }

  /** 图片清单（服务端不可用时返回 null，相关检查跳过并说明原因） */
  async function loadImages() {
    try {
      const res = await fetch('/api/images/all');
      if (!res.ok) return null;
      const data = await res.json();
      return data && Array.isArray(data.files) ? data.files : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * 参考库名称索引。参考库没就绪 / 加载失败时返回 null。
   * 只建集合，不逐条调 searchByName —— 十万条参考数据逐条扫会卡住界面。
   * 只取当前库（不含 base_old 历史归档），并剔除带「（暂停）」「（撤销）」等状态括注的行：
   * 这些网点已经不是营业状态，不能用来给营业记录作名称匹配。
   */
  async function loadBaseNames() {
    if (typeof PODatabase === 'undefined' || !PODatabase) return null;
    if (typeof PODatabase.ready !== 'function' || typeof PODatabase.search !== 'function') return null;
    try {
      await PODatabase.ready();
    } catch (e) {
      return null;
    }
    try {
      const all = PODatabase.search({ includeHistory: false, limit: 1000000 });
      if (!Array.isArray(all) || all.length === 0) return null;
      const byProvince = new Set();
      const anywhere = new Set();
      all.forEach((r) => {
        const name = norm(r && r.name);
        if (!name) return;
        // 与 office-refs.isRetired / postodb._archiveName 同口径：状态括注是标注，不是网点名称的一部分
        if (/[（(]\s*(?:已?撤销|假期暂停|暂停|停用|歇业|装修中|临时停业)\s*[）)]\s*$/.test(name)) return;
        anywhere.add(name);
        byProvince.add(`${norm(r.province)}|${name}`);
      });
      return { byProvince, anywhere };
    } catch (e) {
      return null;
    }
  }

  /** 被记录 / 机戳（含回收站）引用到的图片相对路径 */
  function referencedImages(ctx) {
    const set = new Set();
    const add = (rec) => {
      if (!rec || !Array.isArray(rec.photos)) return;
      rec.photos.forEach((p) => { if (typeof p === 'string' && p.trim()) set.add(p); });
    };
    ctx.records.forEach(add);
    ctx.trashRecords.forEach(add);
    ctx.meters.forEach(add);
    ctx.trashMeters.forEach(add);
    return set;
  }

  // ============================================================
  // 检查项
  // ============================================================
  function makeItem(source, title, meta, refType, refId) {
    return {
      source: source || null,
      title: title || '',
      meta: meta || '',
      refType: refType || '',
      refId: refId || (source && source.id) || '',
    };
  }

  /** 同一个机构号对应了不同网点 */
  function checkDupInst(ctx) {
    const items = [];
    const byCode = new Map();
    ctx.records.forEach((r) => {
      const code = norm(r.institutionCode);
      if (!/^\d{8}$/.test(code)) return;
      if (!byCode.has(code)) byCode.set(code, []);
      byCode.get(code).push(r);
    });
    byCode.forEach((list, code) => {
      if (list.length < 2) return;
      const offices = new Set(list.map(officeKey));
      if (offices.size < 2) return;   // 同网点多次盖销是正常的
      list.forEach((r) => {
        const others = list
          .filter(o => o !== r)
          .map(o => `${o.postOffice || '(无名称)'}（${locOf(o) || '—'}）`)
          .join('；');
        items.push(makeItem(r, r.postOffice || '(无名称)',
          `机构号 ${code} 同时对应：${others}`, 'record'));
      });
    });
    return { items, note: '' };
  }

  /** 机构号缺失或标了待核 */
  function checkPendingInst(ctx) {
    const items = [];
    ctx.records.forEach((r) => {
      const code = norm(r.institutionCode);
      if (/^\d{8}$/.test(code) && r.instCodePending !== true) return;
      items.push(makeItem(r, r.postOffice || '(无名称)',
        code ? `机构号 ${code}，标记为待核` : '机构号为空', 'record'));
    });
    return { items, note: '' };
  }

  /** 机构号前 6 位应当等于邮编 */
  function checkPrefixMismatch(ctx) {
    const items = [];
    ctx.records.forEach((r) => {
      const code = norm(r.institutionCode);
      const postal = norm(r.postalCode);
      if (!/^\d{8}$/.test(code) || !/^\d{6}$/.test(postal)) return;
      if (code.slice(0, 6) === postal) return;
      items.push(makeItem(r, r.postOffice || '(无名称)',
        `机构号 ${code} 前 6 位 ${code.slice(0, 6)} ≠ 邮编 ${postal}`, 'record'));
    });
    return { items, note: '' };
  }

  /** 邮编不是 6 位数字 */
  function checkBadPostal(ctx) {
    const items = [];
    ctx.records.forEach((r) => {
      const postal = norm(r.postalCode);
      if (!postal || /^\d{6}$/.test(postal)) return;
      items.push(makeItem(r, r.postOffice || '(无名称)',
        `邮编「${postal}」不是 6 位数字`, 'record'));
    });
    return { items, note: '' };
  }

  /** 盖销日期填了但认不出来 */
  function checkBadDate(ctx) {
    const items = [];
    ctx.records.forEach((r) => {
      const raw = norm(r.cancelDate);
      if (!raw || parseCancelDate(raw)) return;
      items.push(makeItem(r, r.postOffice || '(无名称)',
        `盖销日期「${raw}」无法识别`, 'record'));
    });
    return { items, note: '' };
  }

  /** 没有填盖销日期 */
  function checkNoDate(ctx) {
    const items = [];
    ctx.records.forEach((r) => {
      if (norm(r.cancelDate)) return;
      items.push(makeItem(r, r.postOffice || '(无名称)', '盖销日期为空', 'record'));
    });
    return { items, note: '' };
  }

  /** 同网点同戳号，材质却写得不一样 */
  function checkStampConflict(ctx) {
    const items = [];
    const map = new Map();
    ctx.records.forEach((r) => {
      const name = norm(r.postOffice);
      if (!name) return;
      const office = [r.province, r.city, r.district, name].map(v => norm(v)).join('|');
      const stamps = [];
      if (Array.isArray(r.stamps) && r.stamps.length > 0) {
        r.stamps.forEach((s) => {
          const number = norm(s && s.number);
          if (number) stamps.push({ number, material: norm(s && s.material) });
        });
      } else {
        (Array.isArray(r.stampNumbers) ? r.stampNumbers : []).forEach((n) => {
          const number = norm(n);
          if (number) stamps.push({ number, material: norm(r.material) });
        });
      }
      stamps.forEach((s) => {
        const key = `${office}#${s.number}`;
        if (!map.has(key)) map.set(key, { number: s.number, materials: new Map(), records: [] });
        const entry = map.get(key);
        entry.records.push(r);
        if (s.material) entry.materials.set(s.material, (entry.materials.get(s.material) || 0) + 1);
      });
    });
    map.forEach((entry) => {
      if (entry.materials.size < 2) return;
      const desc = Array.from(entry.materials.keys()).join(' / ');
      entry.records.forEach((r) => {
        items.push(makeItem(r, r.postOffice || '(无名称)',
          `戳号 ${entry.number} 的材质不一致：${desc}`, 'record'));
      });
    });
    return { items, note: '' };
  }

  /** 勾了「有邮资机」但型号 / 编号没填；部分型号本身没有编号，不查编号 */
  function checkMeterIncomplete(ctx) {
    const items = [];
    ctx.records.forEach((r) => {
      if (!r.hasPostageMeter) return;
      const model = norm(r.meterModel);
      const missing = [];
      if (!model) missing.push('型号');
      if (!meterModelHasNoNumber(model) && !norm(r.meterNo)) missing.push('编号');
      if (missing.length === 0) return;
      items.push(makeItem(r, r.postOffice || '(无名称)',
        `有邮资机，缺 ${missing.join(' / ')}`, 'record'));
    });
    return { items, note: '' };
  }

  /** 记录引用的图片在磁盘上找不到 */
  function checkPhotoMissing(ctx, env) {
    if (!env.imageSet) {
      return { items: [], note: '服务端不可用，本次跳过照片文件检查。' };
    }
    const items = [];
    ctx.records.forEach((r) => {
      const photos = Array.isArray(r.photos) ? r.photos : [];
      const missing = photos.filter(p => typeof p === 'string' && p.trim() && !env.imageSet.has(p));
      if (missing.length === 0) return;
      const shown = missing.slice(0, 3).join('、');
      const more = missing.length > 3 ? ` 等 ${missing.length} 张` : '';
      items.push(makeItem(r, r.postOffice || '(无名称)',
        `图片文件缺失：${shown}${more}`, 'record'));
    });
    return { items, note: '' };
  }

  /** 磁盘上有、但没有任何记录引用的图片 */
  function checkOrphanImages(ctx, env) {
    if (!env.images) {
      return { items: [], note: '服务端不可用，本次跳过未引用图片检查。' };
    }
    const refs = referencedImages(ctx);
    const orphans = env.images.filter(f => f && f.relPath && !refs.has(f.relPath));
    const items = orphans.slice(0, MAX_ITEMS).map(f => ({
      source: null,
      title: f.relPath,
      meta: `未被引用${f.size ? ` · ${f.size} 字节` : ''}，可在「图片管理」里清理`,
      refType: '',
      refId: '',
    }));
    return {
      items,
      note: orphans.length > MAX_ITEMS ? `共 ${orphans.length} 张，这里只列前 ${MAX_ITEMS} 张。` : '',
    };
  }

  /** 愿望 / 邮件之间的关联指向了不存在的 id */
  function checkDanglingWish(ctx) {
    const items = [];
    const mailIds = new Set(ctx.mails.map(m => m.id));
    const recordIds = new Set(ctx.records.map(r => r.id));
    const wishIds = new Set(ctx.wishes.map(w => w.id));

    ctx.wishes.forEach((w) => {
      if (norm(w.mailId) && !mailIds.has(w.mailId)) {
        items.push(makeItem(w, w.name || '(未命名愿望)',
          `关联的邮件 ${w.mailId} 不存在`, 'wish', w.id));
      }
      if (norm(w.recordId) && !recordIds.has(w.recordId)) {
        items.push(makeItem(w, w.name || '(未命名愿望)',
          `关联的日戳记录 ${w.recordId} 不存在`, 'wish', w.id));
      }
    });
    ctx.mails.forEach((m) => {
      if (norm(m.wishId) && !wishIds.has(m.wishId)) {
        items.push(makeItem(m, m.mailNo || '(无号码邮件)',
          `关联的愿望 ${m.wishId} 不存在`, 'mail', m.id));
      }
    });
    return { items, note: '' };
  }

  /** 回收站里超过保留期的条目（正常情况下读取时就会清掉） */
  function checkTrashExpired(ctx) {
    const items = [];
    const cutoff = Date.now() - RETENTION_DAYS * DAY_MS;
    const groups = [
      ['日戳记录', ctx.trashRecords, 'record'],
      ['邮资机戳', ctx.trashMeters, 'meter'],
      ['邮件', ctx.trashMails, 'mail'],
      ['国际退信', ctx.trashReturns, 'return'],
      ['愿望清单', ctx.trashWishes, 'wish'],
    ];
    groups.forEach(([label, list, refType]) => {
      list.forEach((r) => {
        const t = Date.parse(r.deletedAt || '');
        if (!Number.isFinite(t) || t >= cutoff) return;
        items.push(makeItem(r, `${label}：${r.postOffice || r.printOffice || r.mailNo || r.name || r.id}`,
          `删除于 ${fmtTime(t)}，已超过 ${RETENTION_DAYS} 天`, refType, r.id));
      });
    });
    return { items, note: '' };
  }

  /** 网点名称在本省参考库里查不到（只核对营业状态的记录） */
  function checkNameNotInBase(ctx, env) {
    if (!env.baseNames) {
      return { items: [], note: '参考库尚未就绪，本次跳过名称核对。' };
    }
    const items = [];
    ctx.records.forEach((r) => {
      const name = norm(r.postOffice);
      if (!name) return;
      // 参考库里只有营业邮局：未填状态按营业；投递部 / 已撤销 / 主题邮局 / 临时邮局 / 假邮局都不找
      const status = norm(r.status) || 'open';
      if (status !== 'open') return;
      if (env.baseNames.byProvince.has(`${norm(r.province)}|${name}`)) return;
      const nationwide = env.baseNames.anywhere.has(name);
      items.push(makeItem(r, name,
        nationwide
          ? '本省参考库没有该名称，但全国有同名网点，请核对省市'
          : '参考库中查不到该名称',
        'record'));
    });
    return { items, note: '' };
  }

  const CHECKS = [
    { key: 'dupInst', label: '重复机构号', hint: '同一个机构号对应了不同网点，至少有一条填错了。', run: checkDupInst },
    { key: 'pendingInst', label: '机构号待补', hint: '机构号为空或标了待核，需要按 11185 补齐。', run: checkPendingInst },
    { key: 'prefixMismatch', label: '机构号前缀 ≠ 邮编', hint: '机构号前 6 位一般就是邮编，两边对不上时多半有一条错。', run: checkPrefixMismatch },
    { key: 'badPostal', label: '邮编格式异常', hint: '邮编应为 6 位数字。', run: checkBadPostal },
    { key: 'badDate', label: '盖销日期无法识别', hint: '日期应为 YYYYMMDDHH 或 YYYY.MM.DD 等可识别写法。', run: checkBadDate },
    { key: 'noDate', label: '缺盖销日期', hint: '这些记录没有填盖销日期。', run: checkNoDate },
    { key: 'stampConflict', label: '戳号材质冲突', hint: '同一网点同一戳号在不同记录里材质不同。', run: checkStampConflict },
    { key: 'meterIncomplete', label: '机戳字段不全', hint: '勾了「有邮资机」但型号 / 编号为空（Neopost、湘邮科技、制签机、YFM118 没有编号，不查编号）。', run: checkMeterIncomplete },
    { key: 'photoMissing', label: '照片文件缺失', hint: '记录引用的图片在图片目录里找不到。', run: checkPhotoMissing },
    { key: 'orphanImages', label: '未引用图片', hint: '磁盘上存在、但没有记录引用的图片。', run: checkOrphanImages },
    { key: 'danglingWish', label: '愿望关联悬空', hint: '愿望 / 邮件互相引用的 id 已经不存在。', run: checkDanglingWish },
    { key: 'trashExpired', label: '回收站超期', hint: '超过 30 天仍未清掉的回收站条目。', run: checkTrashExpired },
    { key: 'nameNotInBase', label: '名称未匹配参考库', hint: '营业记录的网点名称在本省当前参考库里找不到，可能是笔误或省市填错（参考库里只有营业邮局，其它状态不查）。', run: checkNameNotInBase },
  ];

  // ============================================================
  // 执行
  // ============================================================
  async function run() {
    if (state.running) return;
    state.running = true;
    const container = state.container;
    if (container) container.innerHTML = '<div class="maint-empty">正在体检…</div>';

    try {
      const ctx = gather();
      const images = await loadImages();
      const baseNames = await loadBaseNames();
      const env = {
        images,
        imageSet: images ? new Set(images.map(f => f && f.relPath).filter(Boolean)) : null,
        baseNames,
      };

      const groups = CHECKS.map((check) => {
        let result;
        try {
          result = check.run(ctx, env);
        } catch (e) {
          console.warn(`[DataHealth] 检查项「${check.label}」出错:`, e);
          result = { items: [], note: `检查出错：${e && e.message ? e.message : e}` };
        }
        const items = Array.isArray(result && result.items) ? result.items : [];
        return {
          key: check.key,
          label: check.label,
          hint: check.hint,
          note: (result && result.note) || '',
          items,
        };
      });

      state.results = { at: Date.now(), groups };
      state.dirty = false;
      paint();
    } catch (e) {
      console.error('[DataHealth] 体检失败:', e);
      if (container && container.isConnected) {
        container.innerHTML = `<div class="maint-empty">体检失败：${esc(e && e.message ? e.message : e)}</div>`;
      }
    } finally {
      state.running = false;
    }
  }

  // ============================================================
  // 渲染
  // ============================================================
  function totalOf(groups) {
    return groups.reduce((sum, g) => sum + g.items.length, 0);
  }

  function uniqueRefCount(groups) {
    const set = new Set();
    groups.forEach((g) => g.items.forEach((it) => {
      if (it.refId) set.add(`${it.refType || 'x'}:${it.refId}`);
    }));
    return set.size;
  }

  function itemHtml(it) {
    const canOpen = (it.refType === 'record' || it.refType === 'meter') && it.refId;
    return `
      <div class="maint-row">
        <span class="maint-row-main">
          <span class="maint-row-name">${esc(it.title) || '(无名称)'}</span>
          <span class="maint-row-meta">${esc(it.meta)}</span>
        </span>
        ${canOpen ? `<span class="maint-row-actions">
          <button type="button" data-health-open="${escAttr(it.refId)}" data-health-type="${escAttr(it.refType)}">查看</button>
        </span>` : ''}
      </div>`;
  }

  function groupHtml(g) {
    const n = g.items.length;
    const open = n > 0 ? ' open' : '';
    return `
      <details class="maint-card health-check"${open}>
        <summary>
          <span class="health-check-label">${esc(g.label)}</span>
          <span class="health-check-count ${n > 0 ? 'is-bad' : 'is-ok'}">${n > 0 ? `${n} 项` : '通过'}</span>
        </summary>
        <div class="health-check-body">
          ${g.note ? `<p class="maint-hint">${esc(g.note)}</p>` : ''}
          ${n > 0 ? `<p class="maint-hint">${esc(g.hint)}</p>` : ''}
          ${n > 0 ? `<div class="maint-list">${g.items.map(itemHtml).join('')}</div>` : ''}
        </div>
      </details>`;
  }

  function paint() {
    const r = state.results;
    const container = state.container;
    if (!r || !container || !container.isConnected) return;

    const total = totalOf(r.groups);
    const badge = $('health-tab-badge');
    if (badge) {
      badge.hidden = total === 0;
      badge.textContent = total;
    }

    const cards = [
      { label: '问题总数', value: total },
      { label: '受影响记录', value: uniqueRefCount(r.groups) },
      { label: '检查项', value: r.groups.length },
      { label: '体检时间', value: fmtTime(r.at), small: true },
    ];

    container.innerHTML = `
      <div class="maint-cards health-summary">
        ${cards.map(c => `
          <div class="maint-stat">
            <span class="maint-stat-label">${esc(c.label)}</span>
            <span class="maint-stat-value${c.small ? ' is-small' : ''}">${esc(c.value)}</span>
          </div>`).join('')}
      </div>
      <div class="health-groups">
        ${r.groups.map(groupHtml).join('')}
      </div>
    `;

    container.querySelectorAll('[data-health-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof RecordDetail === 'undefined' || !RecordDetail) return;
        const id = btn.dataset.healthOpen;
        if (!id) return;
        if (btn.dataset.healthType === 'meter') RecordDetail.openMeter(id);
        else RecordDetail.open(id);
      });
    });
  }

  // ============================================================
  // 导出
  // ============================================================
  function exportCsv() {
    const r = state.results;
    if (!r) return;
    const rows = [];
    r.groups.forEach((g) => {
      g.items.forEach((it) => {
        const s = it.source || {};
        rows.push([
          g.label,
          it.meta || it.title || '',
          s.province || '',
          s.city || '',
          s.district || '',
          s.postOffice || s.printOffice || s.name || it.title || '',
          s.institutionCode || '',
          s.postalCode || '',
          s.cancelDate || '',
          it.refId || '',
        ]);
      });
    });

    if (rows.length === 0) {
      if (typeof Dialog !== 'undefined' && Dialog.alert) Dialog.alert('本次体检没有发现问题，无需导出。');
      return;
    }

    const headers = ['分类', '问题', '省', '市', '区', '网点/名称', '机构号', '邮编', '盖销日期', '记录id'];
    const stamp = fmtTime(r.at).replace(/[-: ]/g, '').slice(0, 12);
    const filename = `数据体检-${stamp}.csv`;

    if (typeof ExportUtils !== 'undefined' && ExportUtils && typeof ExportUtils.downloadCsv === 'function') {
      ExportUtils.downloadCsv(filename, headers, rows);
      return;
    }
    // 兜底：手工拼 CSV
    const csv = [headers].concat(rows).map(row => row.map((cell) => {
      const s = String(cell == null ? '' : cell);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',')).join('\r\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ============================================================
  // 对外接口
  // ============================================================
  function bindToolbar() {
    const refresh = $('btn-health-refresh');
    if (refresh) {
      refresh.onclick = () => {
        state.dirty = true;
        run();
      };
    }
    const exportBtn = $('btn-health-export');
    if (exportBtn) exportBtn.onclick = exportCsv;
  }

  function render(container) {
    if (!container) return;
    state.container = container;
    bindToolbar();
    if (state.results && !state.dirty) {
      paint();
      return;
    }
    run();
  }

  /** 数据变了：下次打开体检页重新算 */
  function markDirty() {
    state.dirty = true;
  }

  function init() {
    [RecordStore, MeterStore, MailStore, ReturnStore, WishStore].forEach((store) => {
      if (store && typeof store.onChange === 'function') {
        try { store.onChange(markDirty); } catch (e) { /* 忽略 */ }
      }
    });
  }

  window.DataHealth = { render, markDirty };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
