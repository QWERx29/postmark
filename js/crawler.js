/**
 * 数据抓取页面 — 渲染进程
 * ========================
 * 通过主进程的本地 HTTP 接口驱动爬虫引擎：
 *   ① 爬取数据    POST /api/crawl/start {kind:'crawl', ...}
 *   ② 对比更新    POST /api/crawl/start {kind:'compare'} / {kind:'apply-base'}
 *   ③ 横向对比    POST /api/crawl/start {kind:'cross', ...}
 * 状态与日志通过 GET /api/crawl/status?job=&cursor= 轮询增量拉取。
 *
 * 参考库（PODatabase）**只在「对比」环节刷新**：抓取结束只是把数据写进 output，
 * 不动参考库。对比作业会顺带产出一份「应用后的 base 快照」（data/cache/tmp/_refstage/，
 * 当前库已剔除带（撤销）标记的记录）加 base_old.csv 归档，这里把它们拉回来整份替换
 * 参考库 —— 于是「当前网点 + 历史归档」在确认更新 base 之前就能检索到。
 */

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  /** 轮询间隔（毫秒） */
  const POLL_MS = 400;
  /** 单个日志区保留的最大行数，避免长时间运行后 DOM 膨胀 */
  const MAX_LOG_LINES = 4000;

  /** 邮管局并发数：1~4 的整数，非法值回落到默认 2（与引擎的校验保持一致） */
  const SPB_CONCURRENCY_DEFAULT = 2;
  const SPB_CONCURRENCY_MAX = 4;

  function readSpbConcurrency() {
    const el = $('crawl-spb-concurrency');
    if (!el) return SPB_CONCURRENCY_DEFAULT;
    const n = Number(el.value);
    const v = Number.isFinite(n)
      ? Math.min(SPB_CONCURRENCY_MAX, Math.max(1, Math.floor(n)))
      : SPB_CONCURRENCY_DEFAULT;
    el.value = String(v);
    return v;
  }

  let provincesLoaded = false;
  /** /api/crawl/provinces 的结果 [{name, abbr, code}]，用于把 postbj 之类的前缀译成中文名 */
  let provinceList = [];
  let pollTimer = null;
  let activeJob = null;      // 当前正在轮询的作业
  let lastCrossResult = null; // 上一次横向对比结果，供「查看上次报告」重开弹窗

  // ============================================================
  // 通用：日志区
  // ============================================================

  function appendLog(el, lines) {
    if (!el || !lines || lines.length === 0) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    el.textContent += (el.textContent ? '\n' : '') + lines.join('\n');

    // 超出上限时丢弃最早的行
    const all = el.textContent.split('\n');
    if (all.length > MAX_LOG_LINES) {
      el.textContent = all.slice(all.length - MAX_LOG_LINES).join('\n');
    }
    if (atBottom) el.scrollTop = el.scrollHeight;
    updateLogHint(el, lines);
  }

  function clearLog(el) {
    if (!el) return;
    el.textContent = '';
    const ctl = logPanels.get(el);
    if (ctl && ctl.hint) ctl.hint.textContent = '';
  }

  function setStatus(el, text, color) {
    if (!el) return;
    el.textContent = text || '';
    el.style.color = color || 'var(--text-4)';
  }

  // ============================================================
  // 通用：折叠
  // ============================================================

  /**
   * 让 header 的点击切换 body 的显示，并在尾部加一个 ▸/▾ 指示。
   * 日志区与报告分段共用这一套交互。
   *
   * @param {HTMLElement} headerEl
   * @param {HTMLElement} bodyEl
   * @param {object} [opts]
   * @param {boolean} [opts.open]     初始是否展开
   * @param {string}  [opts.display]  展开时的 display 值（默认 block）
   * @param {Function} [opts.onExpand] 首次展开时回调（用于惰性构建内容）
   */
  function makeCollapsible(headerEl, bodyEl, opts) {
    const o = opts || {};
    const arrow = document.createElement('span');
    arrow.className = 'collapse-arrow';
    headerEl.appendChild(arrow);
    headerEl.classList.add('collapsible');

    let open = !!o.open;
    const apply = () => {
      bodyEl.style.display = open ? (o.display || 'block') : 'none';
      headerEl.classList.toggle('is-open', open);
      arrow.textContent = open ? '▾' : '▸';
    };
    apply();

    headerEl.addEventListener('click', (e) => {
      // 标题行里可能嵌着按钮（如省份的「全选」），点按钮不应触发展开
      if (e.target.closest('button')) return;
      open = !open;
      apply();
      if (open && o.onExpand) o.onExpand();
    });

    return {
      setOpen(v) { open = !!v; apply(); if (open && o.onExpand) o.onExpand(); },
      isOpen: () => open,
      arrow,
    };
  }

  /** 日志区 → 折叠控制器（用于同步标题上的「最新一行」提示） */
  const logPanels = new WeakMap();

  /** 把一段日志折叠起来，标题右侧显示行数与最新一行 */
  function registerLog(logEl) {
    if (!logEl) return;
    const title = logEl.previousElementSibling;
    if (!title || !title.classList.contains('tool-section-title')) return;

    const hint = document.createElement('span');
    hint.className = 'log-hint';
    title.appendChild(hint);

    // 默认收起，且作业开始时不自动展开：日志可能很长，需要明细时点标题
    const ctl = makeCollapsible(title, logEl, { open: false });
    ctl.hint = hint;
    logPanels.set(logEl, ctl);
  }

  /** 把最新一行日志摘要显示在折叠标题上，收起时也能看到进度 */
  function updateLogHint(el, lines) {
    const ctl = logPanels.get(el);
    if (!ctl || !ctl.hint) return;
    for (let i = lines.length - 1; i >= 0; i--) {
      const t = String(lines[i]).trim();
      if (!t) continue;
      ctl.hint.textContent = ' ' + (t.length > 60 ? t.slice(0, 60) + '…' : t);
      return;
    }
  }

  // ============================================================
  // 通用：作业轮询
  // ============================================================

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    activeJob = null;
  }

  /** 日志标题上的作业标签：如「爬取数据 · 运行中」 */
  function setLogJob(label, state) {
    const el = $('crawler-log-job');
    if (!el) return;
    const text = String(label || '').trim();
    el.textContent = text ? (state ? `${text} · ${state}` : text) : '尚未运行';
  }

  /**
   * 启动作业并轮询到结束。
   * @param {object} cfg
   * @param {object} cfg.body         POST /api/crawl/start 的请求体
   * @param {string} cfg.jobLabel     写进日志标题的作业名（三个面板共用一份日志）
   * @param {HTMLElement} cfg.logEl   日志区
   * @param {HTMLElement} cfg.statusEl 状态文字
   * @param {Function} [cfg.onProgress] (progress) => void
   * @param {Function} [cfg.onDone]     (status) => void  作业结束（含失败/取消）
   */
  async function runJob(cfg) {
    stopPolling();
    clearLog(cfg.logEl);
    setLogJob(cfg.jobLabel, '运行中');

    // 日志保持默认收起：进度看状态文字 / 进度条 / 标题上的最新一行，需要明细时点标题展开
    let started;
    try {
      const res = await fetch('/api/crawl/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg.body),
      });
      started = await res.json();
      if (!res.ok) throw new Error(started.error || ('HTTP ' + res.status));
    } catch (e) {
      setStatus(cfg.statusEl, '启动失败: ' + e.message, '#d93025');
      appendLog(cfg.logEl, ['[错误] 启动失败: ' + e.message]);
      setLogJob(cfg.jobLabel, '启动失败');
      if (cfg.onDone) cfg.onDone(null);
      return;
    }

    activeJob = { id: started.jobId, kind: started.kind, cfg };
    setStatus(cfg.statusEl, '运行中…', '#00991A');

    let cursor = 0;

    const tick = async () => {
      // 轮询期间用户可能已切走页面，作业仍在后台跑，这里只是停止刷新 UI
      if (!activeJob || activeJob.id !== started.jobId) return;

      let st;
      try {
        const res = await fetch(
          `/api/crawl/status?job=${encodeURIComponent(started.jobId)}&cursor=${cursor}`
        );
        if (res.status === 404) {
          setStatus(cfg.statusEl, '作业已过期', '#d93025');
          setLogJob(cfg.jobLabel, '作业已过期');
          stopPolling();
          if (cfg.onDone) cfg.onDone(null);
          return;
        }
        st = await res.json();
      } catch (e) {
        // 网络抖动：稍后重试，不中断作业
        pollTimer = setTimeout(tick, POLL_MS * 2);
        return;
      }

      appendLog(cfg.logEl, st.lines);
      cursor = st.cursor;
      if (st.progress && cfg.onProgress) cfg.onProgress(st.progress);

      if (st.state === 'running') {
        pollTimer = setTimeout(tick, POLL_MS);
        return;
      }

      // 作业结束
      stopPolling();
      const elapsed = (st.elapsedMs / 1000).toFixed(1);
      if (st.state === 'done') {
        setStatus(cfg.statusEl, `完成（${elapsed}s）`, '#00991A');
        setLogJob(cfg.jobLabel, '完成');
      } else if (st.state === 'cancelled') {
        setStatus(cfg.statusEl, '已取消', '#fa8c16');
        setLogJob(cfg.jobLabel, '已取消');
      } else {
        setStatus(cfg.statusEl, '失败: ' + (st.error || '未知错误'), '#d93025');
        setLogJob(cfg.jobLabel, '失败');
      }
      if (cfg.onDone) cfg.onDone(st);
    };

    tick();
  }

  async function cancelJob(statusEl) {
    if (!activeJob) return;
    const id = activeJob.id;
    setStatus(statusEl, '正在取消…', '#fa8c16');
    try {
      await fetch('/api/crawl/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job: id }),
      });
    } catch (e) {
      setStatus(statusEl, '取消失败: ' + e.message, '#d93025');
    }
  }

  // ============================================================
  // 省份选择列表
  // ============================================================

  async function loadProvinces() {
    if (provincesLoaded) return;
    let list;
    try {
      const res = await fetch('/api/crawl/provinces');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      list = await res.json();
      provinceList = Array.isArray(list) ? list : [];
    } catch (e) {
      $('crawl-province-list').textContent = '省份列表加载失败: ' + e.message;
      renderSummaries();
      return;
    }

    const crawlBox = $('crawl-province-list');
    const crossBox = $('cross-province-list');
    crawlBox.textContent = '';
    crossBox.textContent = '';

    for (const p of list) {
      // 爬取面板：默认全选
      const label = document.createElement('label');
      label.className = 'crawler-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = p.name;
      cb.checked = true;
      cb.dataset.role = 'crawl-province';
      label.appendChild(cb);
      label.appendChild(document.createTextNode(` ${p.name}`));
      crawlBox.appendChild(label);

      // 横向对比面板：默认全不选（留空=自动检测有数据的省份）
      const label2 = document.createElement('label');
      label2.className = 'crawler-check';
      const cb2 = document.createElement('input');
      cb2.type = 'checkbox';
      cb2.value = p.name;
      cb2.dataset.role = 'cross-province';
      label2.appendChild(cb2);
      label2.appendChild(document.createTextNode(` ${p.name}`));
      crossBox.appendChild(label2);
    }

    [$('crawl-province-list'), $('cross-province-list')].forEach(box => {
      box.addEventListener('change', updateProvinceCount);
    });
    // 省份表到位后才能按名字还原上次的勾选
    ensureSettings();
    syncCrawlForm();
    syncCrossForm();
    renderSummaries();
    provincesLoaded = true;
  }

  function updateProvinceCount() {
    const crawlTotal = $('crawl-province-list').querySelectorAll('input').length;
    const n = getChecked('crawl-province').length;
    $('crawl-prov-count').textContent = `已选 ${n}/${crawlTotal}`;

    const crossN = getChecked('cross-province').length;
    $('cross-prov-count').textContent = crossN
      ? `已限定 ${crossN} 个省`
      : '未限定（自动扫描有数据的省份）';
  }

  function getChecked(role) {
    return Array.from(document.querySelectorAll(`input[data-role="${role}"]:checked`))
      .map(cb => cb.value);
  }

  function setAllProvinces(role, checked) {
    document.querySelectorAll(`input[data-role="${role}"]`).forEach(cb => {
      cb.checked = checked;
    });
    updateProvinceCount();
  }

  // ============================================================
  // 设置：数据来源 / 省份 / 抓取节奏（保存在本机）
  // ============================================================
  // 页面上只留一份只读摘要，具体项都在「设置」弹窗里改；
  // 点「保存」才写 localStorage，下次打开「数据抓取」页自动恢复。

  /** localStorage 键 */
  const SETTINGS_KEY = 'postmark_crawler_settings';

  /** 抓取面板的出厂设置；省份 null = 全选（省份表以后加省份也能自动带上） */
  const CRAWL_DEFAULTS = {
    doPost: true,
    doSpb: true,
    provinces: null,
    delay: 1,
    interDelay: 1,
    spbConcurrency: SPB_CONCURRENCY_DEFAULT,
  };

  /** 横向对比面板的出厂设置；省份空数组 = 不限定，由引擎自动扫描 */
  const CROSS_DEFAULTS = {
    useBase: false,
    provinces: [],
    addressMatch: true,
  };

  /** 数值项的取值范围（与输入框的 min / max 一致），越界时夹到边界 */
  const NUM_RULES = {
    delay: { min: 0, max: 30, def: CRAWL_DEFAULTS.delay },
    interDelay: { min: 0, max: 60, def: CRAWL_DEFAULTS.interDelay },
    spbConcurrency: { min: 1, max: SPB_CONCURRENCY_MAX, def: SPB_CONCURRENCY_DEFAULT, int: true },
  };

  /** 当前设置：内存里的唯一副本，控件与摘要都从它派生 */
  let settings = null;
  /** 两个设置弹窗的开关状态（Esc / 遮罩 / 取消都要把控件还原） */
  const settingsOpen = { crawl: false, cross: false };
  let prevBodyOverflow = '';

  function clampNumber(value, rule) {
    // 空输入框按「没填」处理：Number('') 是 0，不能让它悄悄变成 0 秒
    const text = String(value == null ? '' : value).trim();
    if (text === '') return rule.def;
    let n = Number(text);
    if (!Number.isFinite(n)) return rule.def;
    if (rule.int) n = Math.round(n);
    return Math.min(rule.max, Math.max(rule.min, n));
  }

  function normalizeNameList(value) {
    return Array.isArray(value)
      ? value.map((v) => String(v == null ? '' : v).trim()).filter(Boolean)
      : null;
  }

  /** 把 localStorage 里的内容（可能是旧版本 / 脏数据）规整成完整设置 */
  function normalizeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const crawl = src.crawl && typeof src.crawl === 'object' ? src.crawl : {};
    const cross = src.cross && typeof src.cross === 'object' ? src.cross : {};
    return {
      crawl: {
        doPost: crawl.doPost !== false,
        doSpb: crawl.doSpb !== false,
        provinces: normalizeNameList(crawl.provinces),
        delay: clampNumber(crawl.delay, NUM_RULES.delay),
        interDelay: clampNumber(crawl.interDelay, NUM_RULES.interDelay),
        spbConcurrency: clampNumber(crawl.spbConcurrency, NUM_RULES.spbConcurrency),
      },
      cross: {
        useBase: cross.useBase === true,
        provinces: normalizeNameList(cross.provinces) || [],
        addressMatch: cross.addressMatch !== false,
      },
    };
  }

  function ensureSettings() {
    if (settings) return settings;
    let raw = null;
    try {
      // P0-A：数据库模式下设置存 settings 表（PostmarkDB.getPref 自动区分回退模式）
      raw = JSON.parse(window.PostmarkDB.getPref(SETTINGS_KEY) || 'null');
    } catch (e) { raw = null; }   // 隐私模式 / 脏数据：按出厂设置走
    settings = normalizeSettings(raw);
    return settings;
  }

  function persistSettings() {
    try {
      window.PostmarkDB.setPref(SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) { /* 隐私模式写不进去，本次会话内仍然生效 */ }
  }

  /**
   * 把设置里的省份名对齐到当前省份表。
   * @param {string[]|null} names null = 全选
   * @param {'all'|'none'} fallback 一个都对不上时的兜底（省份表改过名）
   * @returns {string[]}
   */
  function resolveProvinceNames(names, fallback) {
    const all = provinceList.map((p) => p.name);
    if (names === null || names === undefined) return all;
    if (names.length === 0) return [];
    const known = new Set(all);
    const hit = names.filter((n) => known.has(n));
    if (hit.length) return hit;
    return fallback === 'none' ? [] : all;
  }

  /** 按省份名勾选（空数组 = 全不选） */
  function applyProvinceSelection(role, names) {
    const boxes = document.querySelectorAll(`input[data-role="${role}"]`);
    if (!boxes.length) return;
    const wanted = new Set(names);
    boxes.forEach((cb) => { cb.checked = wanted.has(cb.value); });
  }

  /** 并发数只对邮管局生效：没勾邮管局时置灰，避免误以为改了 POST 的节奏 */
  function syncConcurrencyState() {
    const on = Boolean($('crawl-src-spb') && $('crawl-src-spb').checked);
    const el = $('crawl-spb-concurrency');
    const hint = $('crawl-concurrency-hint');
    if (el) el.disabled = !on;
    if (hint) {
      hint.textContent = on
        ? '仅作用于邮管局省份抓取；邮政官网始终串行'
        : '未选择邮管局，本项不生效';
    }
  }

  // ---- 控件 ⇄ 设置 ----

  function syncCrawlForm() {
    const s = ensureSettings().crawl;
    if ($('crawl-src-post')) $('crawl-src-post').checked = s.doPost;
    if ($('crawl-src-spb')) $('crawl-src-spb').checked = s.doSpb;
    if ($('crawl-delay')) $('crawl-delay').value = String(s.delay);
    if ($('crawl-inter-delay')) $('crawl-inter-delay').value = String(s.interDelay);
    if ($('crawl-spb-concurrency')) $('crawl-spb-concurrency').value = String(s.spbConcurrency);
    applyProvinceSelection('crawl-province', resolveProvinceNames(s.provinces, 'all'));
    updateProvinceCount();
    syncConcurrencyState();
  }

  function syncCrossForm() {
    const s = ensureSettings().cross;
    const dir = document.querySelector(
      `input[name="cross-dir"][value="${s.useBase ? 'base' : 'output'}"]`
    );
    if (dir) dir.checked = true;
    if ($('cross-addr-match')) $('cross-addr-match').checked = s.addressMatch;
    applyProvinceSelection('cross-province', resolveProvinceNames(s.provinces, 'none'));
    updateProvinceCount();
  }

  function readCrawlForm() {
    const total = document.querySelectorAll('input[data-role="crawl-province"]').length;
    const picked = getChecked('crawl-province');
    return {
      doPost: $('crawl-src-post').checked,
      doSpb: $('crawl-src-spb').checked,
      // 全选存 null；省份表没加载出来时沿用原值，别把已保存的选择清掉
      provinces: total === 0
        ? ensureSettings().crawl.provinces
        : (picked.length === total ? null : picked),
      delay: clampNumber($('crawl-delay').value, NUM_RULES.delay),
      interDelay: clampNumber($('crawl-inter-delay').value, NUM_RULES.interDelay),
      spbConcurrency: clampNumber($('crawl-spb-concurrency').value, NUM_RULES.spbConcurrency),
    };
  }

  function readCrossForm() {
    const dir = document.querySelector('input[name="cross-dir"]:checked');
    return {
      useBase: dir ? dir.value === 'base' : false,
      provinces: getChecked('cross-province'),
      addressMatch: Boolean($('cross-addr-match') && $('cross-addr-match').checked),
    };
  }

  // ---- 摘要 ----

  function setSummary(el, text, isWarn) {
    if (!el) return;
    el.textContent = text || '';
    el.title = text || '';
    el.classList.toggle('is-warn', Boolean(isWarn));
  }

  function renderCrawlSummary() {
    const s = ensureSettings().crawl;

    const src = s.doPost && s.doSpb ? '邮政官网 + 邮管局'
      : s.doPost ? '仅邮政官网'
        : s.doSpb ? '仅邮管局'
          : '未选择';
    setSummary($('crawl-summary-src'), src, !s.doPost && !s.doSpb);

    const total = provinceList.length;
    const names = resolveProvinceNames(s.provinces, 'all');
    if (!total) {
      setSummary($('crawl-summary-prov'), '省份列表未加载', true);
    } else if (names.length === 0) {
      setSummary($('crawl-summary-prov'), '未选择（点「设置」勾选省份）', true);
    } else if (names.length === total) {
      setSummary($('crawl-summary-prov'), `全部 ${total} 个省份`);
    } else {
      setSummary($('crawl-summary-prov'), `${names.length}/${total} 个省份：${names.join('、')}`);
    }

    const pace = [`源间 ${s.delay} 秒`, `省间 ${s.interDelay} 秒`];
    if (s.doSpb) pace.push(`邮管局并发 ${s.spbConcurrency}`);
    setSummary($('crawl-summary-pace'), pace.join(' · '));
  }

  function renderCrossSummary() {
    const s = ensureSettings().cross;
    setSummary($('cross-summary-dir'), s.useBase ? 'base（参考库）' : 'output（本次抓取结果）');
    setSummary($('cross-summary-addr'), s.addressMatch ? '仅单边开启' : '已关闭');

    const names = resolveProvinceNames(s.provinces, 'none');
    setSummary($('cross-summary-prov'), names.length === 0
      ? '未限定（自动扫描有数据的省份）'
      : `已限定 ${names.length} 个省：${names.join('、')}`);
  }

  function renderSummaries() {
    renderCrawlSummary();
    renderCrossSummary();
  }

  // ---- 弹窗 ----

  function setSettingsHint(el, text, isOk) {
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('is-ok', Boolean(isOk));
  }

  function openSettingsOverlay(id, which) {
    const overlay = $(id);
    if (!overlay || settingsOpen[which]) return;
    prevBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    overlay.classList.add('active');
    settingsOpen[which] = true;
  }

  function closeSettingsOverlay(id, which) {
    const overlay = $(id);
    if (overlay) overlay.classList.remove('active');
    if (settingsOpen[which]) {
      document.body.style.overflow = prevBodyOverflow || '';
      settingsOpen[which] = false;
    }
  }

  function openCrawlSettings() {
    if (settingsOpen.crawl) return;
    ensureSettings();
    syncCrawlForm();
    setSettingsHint($('crawl-settings-hint'), '');
    openSettingsOverlay('crawl-settings-overlay', 'crawl');
  }

  /** @param {boolean} saved 是否由「保存」触发；否则把控件还原成已保存的设置 */
  function closeCrawlSettings(saved) {
    if (!settingsOpen.crawl) return false;
    closeSettingsOverlay('crawl-settings-overlay', 'crawl');
    if (!saved) syncCrawlForm();
    return true;
  }

  function saveCrawlSettings() {
    const form = readCrawlForm();
    if (!form.doPost && !form.doSpb) {
      setSettingsHint($('crawl-settings-hint'), '请至少选择一个数据来源。');
      return;
    }
    if (Array.isArray(form.provinces) && form.provinces.length === 0) {
      setSettingsHint($('crawl-settings-hint'), '请至少选择一个省份。');
      return;
    }
    settings.crawl = form;
    // 把输入框回写成夹取后的值（清空 / 越界时用户能立刻看到实际生效的数字）
    syncCrawlForm();
    persistSettings();
    renderCrawlSummary();
    closeCrawlSettings(true);
  }

  /** 恢复默认：只改控件，点「保存」才生效 */
  function resetCrawlSettings() {
    if ($('crawl-src-post')) $('crawl-src-post').checked = CRAWL_DEFAULTS.doPost;
    if ($('crawl-src-spb')) $('crawl-src-spb').checked = CRAWL_DEFAULTS.doSpb;
    if ($('crawl-delay')) $('crawl-delay').value = String(CRAWL_DEFAULTS.delay);
    if ($('crawl-inter-delay')) $('crawl-inter-delay').value = String(CRAWL_DEFAULTS.interDelay);
    if ($('crawl-spb-concurrency')) $('crawl-spb-concurrency').value = String(CRAWL_DEFAULTS.spbConcurrency);
    applyProvinceSelection('crawl-province', resolveProvinceNames(null, 'all'));
    updateProvinceCount();
    syncConcurrencyState();
    setSettingsHint($('crawl-settings-hint'), '已恢复默认值，点「保存」生效。', true);
  }

  function openCrossSettings() {
    if (settingsOpen.cross) return;
    ensureSettings();
    syncCrossForm();
    setSettingsHint($('cross-settings-hint'), '');
    openSettingsOverlay('cross-settings-overlay', 'cross');
  }

  function closeCrossSettings(saved) {
    if (!settingsOpen.cross) return false;
    closeSettingsOverlay('cross-settings-overlay', 'cross');
    if (!saved) syncCrossForm();
    return true;
  }

  function saveCrossSettings() {
    settings.cross = readCrossForm();
    persistSettings();
    renderCrossSummary();
    closeCrossSettings(true);
  }

  function resetCrossSettings() {
    const dir = document.querySelector(
      `input[name="cross-dir"][value="${CROSS_DEFAULTS.useBase ? 'base' : 'output'}"]`
    );
    if (dir) dir.checked = true;
    if ($('cross-addr-match')) $('cross-addr-match').checked = CROSS_DEFAULTS.addressMatch;
    applyProvinceSelection('cross-province', CROSS_DEFAULTS.provinces);
    updateProvinceCount();
    setSettingsHint($('cross-settings-hint'), '已恢复默认值，点「保存」生效。', true);
  }

  function bindCrawlerSettings() {
    $('btn-crawl-settings').addEventListener('click', openCrawlSettings);
    $('crawl-settings-close').addEventListener('click', () => closeCrawlSettings(false));
    $('crawl-settings-cancel').addEventListener('click', () => closeCrawlSettings(false));
    $('crawl-settings-save').addEventListener('click', saveCrawlSettings);
    $('crawl-settings-reset').addEventListener('click', resetCrawlSettings);
    $('crawl-settings-overlay').addEventListener('click', (e) => {
      if (e.target === $('crawl-settings-overlay')) closeCrawlSettings(false);
    });

    $('btn-cross-settings').addEventListener('click', openCrossSettings);
    $('cross-settings-close').addEventListener('click', () => closeCrossSettings(false));
    $('cross-settings-cancel').addEventListener('click', () => closeCrossSettings(false));
    $('cross-settings-save').addEventListener('click', saveCrossSettings);
    $('cross-settings-reset').addEventListener('click', resetCrossSettings);
    $('cross-settings-overlay').addEventListener('click', (e) => {
      if (e.target === $('cross-settings-overlay')) closeCrossSettings(false);
    });

    // Esc 关闭：捕获阶段拦下，避免同一次按键继续传给 app.js 的「关闭页面」。
    // 上层还压着 Dialog 时让 Dialog 自己处理。
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('#dialog-overlay.active')) return;
      if (settingsOpen.crawl) {
        e.stopPropagation();
        closeCrawlSettings(false);
        return;
      }
      if (settingsOpen.cross) {
        e.stopPropagation();
        closeCrossSettings(false);
      }
    }, true);
  }

  // ============================================================
  // 面板①：爬取数据
  // ============================================================

  function bindCrawlPanel() {
    const logEl = $('crawler-log');
    const statusEl = $('crawl-status');
    const startBtn = $('btn-crawl-start');
    const cancelBtn = $('btn-crawl-cancel');
    const progWrap = $('crawl-progress-wrap');
    const progFill = $('crawl-progress-fill');
    const progText = $('crawl-progress-text');
    const settingsBtn = $('btn-crawl-settings');

    $('crawl-prov-all').addEventListener('click', () => setAllProvinces('crawl-province', true));
    $('crawl-prov-none').addEventListener('click', () => setAllProvinces('crawl-province', false));

    // 并发数只对邮管局生效；勾选状态变了就同步置灰 / 提示
    $('crawl-src-post').addEventListener('change', syncConcurrencyState);
    $('crawl-src-spb').addEventListener('change', syncConcurrencyState);

    cancelBtn.addEventListener('click', () => cancelJob(statusEl));

    startBtn.addEventListener('click', async () => {
      const doPost = $('crawl-src-post').checked;
      const doSpb = $('crawl-src-spb').checked;
      if (!doPost && !doSpb) {
        await Dialog.alert('请至少选择一个数据来源。');
        return;
      }
      const provinces = getChecked('crawl-province');
      if (provinces.length === 0) {
        await Dialog.alert('请至少选择一个省份。');
        return;
      }
      if (activeJob) {
        await Dialog.alert('已有作业正在运行，请先等待其结束或取消。');
        return;
      }

      startBtn.disabled = true;
      cancelBtn.disabled = false;
      settingsBtn.disabled = true;
      progWrap.style.display = 'flex';
      progFill.style.width = '0%';
      progText.textContent = `0 / ${provinces.length}`;

      await runJob({
        body: {
          kind: 'crawl',
          provinces,
          doPost,
          doSpb,
          delay: Number($('crawl-delay').value) || 0,
          interDelay: Number($('crawl-inter-delay').value) || 0,
          spbConcurrency: readSpbConcurrency(),
        },
        jobLabel: '爬取数据',
        logEl,
        statusEl,
        onProgress: (p) => {
          if (!p || !p.total) return;
          const pct = Math.round((p.done / p.total) * 100);
          progFill.style.width = pct + '%';
          progText.textContent = `${p.done} / ${p.total}${p.label ? ' — ' + p.label : ''}`;
        },
        onDone: async (st) => {
          startBtn.disabled = false;
          cancelBtn.disabled = true;
          settingsBtn.disabled = false;
          if (st && st.state === 'done') {
            progFill.style.width = '100%';
            progText.textContent = `完成 — 邮政 ${st.result.totalPost} 条 / 邮管 ${st.result.totalSpb} 条`;
            await afterCrawl(st.result);
          } else {
            progText.textContent = st ? (st.state === 'cancelled' ? '已取消' : '失败') : '已中断';
          }
        },
      });
    });

    // SPB 更新探查：x = 最近一次抓取的全局最大 uuid（后端存设置表），探 uuid=x+1 判断 SPB 有无新数据。
    const probeBtn = $('btn-spb-probe');
    probeBtn.addEventListener('click', async () => {
      if (activeJob) {
        await Dialog.alert('已有作业正在运行，请先等待其结束或取消。');
        return;
      }
      probeBtn.disabled = true;
      setStatus(statusEl, '正在探查 SPB 更新…', '#00991A');
      let data;
      try {
        const res = await fetch('/api/crawl/spb-probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        data = await res.json();
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      } catch (e) {
        probeBtn.disabled = false;
        setStatus(statusEl, '探查失败: ' + e.message, '#d93025');
        return;
      }
      if (!data.updated) {
        probeBtn.disabled = false;
        setStatus(statusEl, `SPB 未更新（最大 uuid = ${data.baseUuid}）`, '#00991A');
        await Dialog.alert(
          `SPB 未更新。\n\n当前最大 uuid = ${data.baseUuid}，探查 uuid = ${data.probeUuid} 无数据。`
        );
        return;
      }
      const rec = data.record || {};
      const where = [rec.province, rec.city, rec.district].filter(Boolean).join(' / ');
      const go = await Dialog.confirm(
        `SPB 已更新！发现新记录（uuid = ${data.probeUuid}）` +
        (where ? `\n${where}${rec.office ? ' · ' + rec.office : ''}` : '') +
        `\n\n是否立即抓取全部 SPB 数据？`
      );
      if (!go) {
        probeBtn.disabled = false;
        setStatus(statusEl, `SPB 已更新（最大 uuid = ${data.baseUuid}）`, '#fa8c16');
        return;
      }
      // 确认抓取：复用爬取流程，只抓 SPB、全部省份（provinces 空数组 = 全部）。
      startBtn.disabled = true;
      cancelBtn.disabled = false;
      settingsBtn.disabled = true;
      progWrap.style.display = 'flex';
      progFill.style.width = '0%';
      progText.textContent = '0 / 全部省份';
      await runJob({
        body: {
          kind: 'crawl',
          provinces: [],
          doPost: false,
          doSpb: true,
          delay: Number($('crawl-delay').value) || 0,
          interDelay: Number($('crawl-inter-delay').value) || 0,
          spbConcurrency: readSpbConcurrency(),
        },
        jobLabel: 'SPB 更新抓取',
        logEl,
        statusEl,
        onProgress: (p) => {
          if (!p || !p.total) return;
          const pct = Math.round((p.done / p.total) * 100);
          progFill.style.width = pct + '%';
          progText.textContent = `${p.done} / ${p.total}${p.label ? ' — ' + p.label : ''}`;
        },
        onDone: async (st) => {
          startBtn.disabled = false;
          cancelBtn.disabled = true;
          settingsBtn.disabled = false;
          probeBtn.disabled = false;
          if (st && st.state === 'done') {
            progFill.style.width = '100%';
            progText.textContent = `完成 — 邮管 ${st.result.totalSpb} 条`;
            await afterCrawl(st.result);
          } else {
            progText.textContent = st ? (st.state === 'cancelled' ? '已取消' : '失败') : '已中断';
          }
        },
      });
    });
  }

  /**
   * 抓取产生了新数据：上一次的对比结果与「确认更新 base」都不再对应当前 output，
   * 参考库也不会再跟着变，所以先把这两个入口关掉，逼用户重新对比一次。
   */
  function invalidateCompareState() {
    const applyBtn = $('btn-compare-apply');
    const viewBtn = $('btn-compare-view-report');
    if (applyBtn) applyBtn.disabled = true;
    if (viewBtn) viewBtn.disabled = true;
  }

  /**
   * 抓取完成的收尾。
   *
   * 参考库**不在这里刷新** —— 抓取只是把数据写进 output/。参考库要等
   * 「对比并更新 base」跑完对比，按更新方案（当前库 + base_old 归档）一并刷新。
   */
  async function afterCrawl(result) {
    if (!result || (!result.totalPost && !result.totalSpb)) {
      await Dialog.alert(
        '本次抓取没有获得任何数据，日志中可能有失败原因。\n' +
        '（提示：网络不通、该省份无备案数据、或被目标站点限流）'
      );
      return;
    }

    invalidateCompareState();
    appendLog($('crawler-log'), [
      '',
      `[提示] 数据已写入 output 目录（邮政 ${result.totalPost} 条 / 邮管 ${result.totalSpb} 条）。`,
      '[提示] 参考库不在这里刷新：请到「对比并更新 base」执行对比，比对时同步刷新。',
    ]);

    await Dialog.alert(
      `抓取完成：邮政官网 ${result.totalPost} 条 / 邮管局 ${result.totalSpb} 条。\n\n` +
      `数据已写入 output 目录，应用内参考库暂未更新。\n\n` +
      `请到「对比并更新 base」执行对比 —— 参考库会在对比完成时按更新方案刷新：\n` +
      `  · 当前库替换为本次 output 的数据（带（撤销）标记的不进当前库）\n` +
      `  · 名称变化前的旧名称 / 撤销 / 疑似撤下的记录转入 base_old 归档\n` +
      `  · 营业状态变化（暂停、装修中…）只覆盖原有内容`
    );
  }

  /**
   * 对比完成后刷新应用内参考库（爬取结束时不再做这一步）。
   *
   * 数据是主进程在对比时算好的：data/cache/tmp/_refstage/ 下是「应用后的 base 快照」
   * （当前库，已剔除带（撤销）标记的记录）+ base_old.csv（历史归档）。
   * 这里把它们拉回渲染进程，整份替换 PODatabase。
   *
   * 失败只记日志、不弹窗：报告弹窗已经打开，不该再压一个模态上去。
   *
   * @param {object|null} refLibrary 作业结果里的 refLibrary
   * @returns {Promise<{current:number, history:number, imported:number}|null>}
   */
  async function refreshReference(refLibrary) {
    const statusEl = $('compare-status');
    const logEl = $('crawler-log');

    // 没有快照就静默跳过：主进程已在作业日志里说明了原因（生成快照失败等），
    // 这里再补一行只会把「最新一行」的提示挤掉。
    if (!refLibrary || !Array.isArray(refLibrary.files) || refLibrary.files.length === 0) {
      return null;
    }

    setStatus(statusEl, '正在刷新参考库…', '#00991A');
    try {
      const buffers = [];
      for (const f of refLibrary.files) {
        try {
          const r = await fetch('/output/_refstage/' + encodeURIComponent(f.name));
          if (!r.ok) continue;
          buffers.push({ buffer: await r.arrayBuffer(), sourceType: f.sourceType, name: f.name });
        } catch (e) {
          appendLog(logEl, [`  [警告] 拉取 ${f.name} 失败: ${e.message}`]);
        }
      }
      if (buffers.length === 0) {
        setStatus(statusEl, '参考库快照拉取失败', '#d93025');
        appendLog(logEl, ['[参考库] 快照文件一个都没拉到，跳过刷新']);
        return null;
      }

      // 归档文件（快照目录里的 base_old.csv）；拉不到就按「没有归档」处理
      let archiveBuffer = null;
      if (refLibrary.archiveRelPath) {
        const url = '/output/' + String(refLibrary.archiveRelPath)
          .split('/').map(encodeURIComponent).join('/');
        try {
          const r = await fetch(url);
          if (r.ok) archiveBuffer = await r.arrayBuffer();
        } catch (e) {
          appendLog(logEl, [`  [警告] 拉取归档文件失败: ${e.message}`]);
        }
      }

      const result = await PODatabase.refreshFromCompare(buffers, archiveBuffer);

      // 参考库变了，刷新依赖它的 UI
      if (typeof Tools !== 'undefined') {
        Tools.refreshPOSearch();
        Tools.refreshRandomPO();
      }
      // 排名表的「总计」取自参考库里的邮政官网网点数，也要跟着重算
      if (typeof StatsView !== 'undefined' && typeof MapView !== 'undefined') {
        const state = MapView.getViewState();
        StatsView.update(
          state.level,
          state.province ? state.province.adcode : null,
          state.city ? state.city.adcode : null,
          {
            districts: state.districts || [],
            sortBy: state.colorMode === 'count' ? 'count' : 'rate',
          }
        );
      }

      const stats = PODatabase.getStats();
      const postCount = stats.provinces.reduce((s, p) => s + p.postCount, 0);
      const spbCount = stats.provinces.reduce((s, p) => s + p.spbCount, 0);
      const history = PODatabase.historyCount();

      appendLog(logEl, [
        '',
        `[参考库] 已按对比结果刷新：当前 ${stats.totalCount} 条（邮政 ${postCount} / 邮管 ${spbCount}）`,
        `[参考库] 历史归档 ${history} 条（base_old，检索时可勾选查看）`,
        `[参考库] 不进当前库的已撤销记录 ${refLibrary.revokedTotal || 0} 条`,
        result.errors.length ? `[参考库] 跳过 ${result.errors.length} 行（数据不完整或省份无法识别）` : '',
      ].filter(Boolean));

      setStatus(statusEl,
        `参考库已刷新（当前 ${stats.totalCount} 条 / 历史 ${history} 条）`, '#00991A');
      return { current: stats.totalCount, history, imported: result.imported };
    } catch (e) {
      setStatus(statusEl, '刷新参考库失败: ' + e.message, '#d93025');
      appendLog(logEl, ['[错误] 刷新参考库失败: ' + e.message]);
      return null;
    }
  }

  // ============================================================
  // 面板②：对比并更新 base
  // ============================================================

  function bindComparePanel() {
    const logEl = $('crawler-log');
    const statusEl = $('compare-status');
    const startBtn = $('btn-compare-start');
    const applyBtn = $('btn-compare-apply');
    const viewReportBtn = $('btn-compare-view-report');
    const cleanupBtn = $('btn-compare-cleanup');
    const summaryEl = $('compare-summary');
    const summaryText = $('compare-summary-text');

    let lastCompareResult = null;

    // 弹窗关掉后仍能重开上一次的报告
    viewReportBtn.addEventListener('click', () => {
      if (lastCompareResult) {
        openReportModal(buildCompareSpec(lastCompareResult,
          lastCompareResult.canApply ? doApply : null));
      }
    });

    startBtn.addEventListener('click', async () => {
      if (activeJob) {
        await Dialog.alert('已有作业正在运行，请先等待其结束或取消。');
        return;
      }
      startBtn.disabled = true;
      applyBtn.disabled = true;
      viewReportBtn.disabled = true;
      summaryEl.style.display = 'none';
      lastCompareResult = null;

      await runJob({
        body: { kind: 'compare' },
        jobLabel: '对比并更新 base',
        logEl,
        statusEl,
        onDone: async (st) => {
          startBtn.disabled = false;
          if (!st || st.state !== 'done') return;

          summaryEl.style.display = 'flex';
          summaryText.textContent =
            `对比 ${st.result.compared} 对 | 新增 ${st.result.added} | 缺失 ${st.result.missing}` +
            archiveSummaryText(st.result);

          // 在刷新参考库之前保存与本人有关的旧值，预览不写入关注历史。
          if (st.result.canApply && Array.isArray(st.result.impactRows)) {
            try {
              st.result.impactBatch = OfficeChanges.preview(st.result);
              delete st.result.impactRows;
            } catch (err) {
              summaryText.textContent += ' | 生成影响报告失败：' + err.message;
            }
          }
          lastCompareResult = st.result;
          applyBtn.disabled = !st.result.canApply;
          viewReportBtn.disabled = false;
          if ($('crawler-page')?.style.display !== 'none') {
            openReportModal(buildCompareSpec(st.result, st.result.canApply ? doApply : null));
          }

          // 参考库在「对比」这一步刷新（爬取结束后不再刷新）。
          // 弹窗先弹出来，刷新在后台继续，完成后把结果补到汇总行上。
          const lib = await refreshReference(st.result.refLibrary);
          if (lib && lastCompareResult === st.result && st.result.canApply) {
            summaryText.textContent +=
              ` | 参考库：当前 ${lib.current} 条 / 历史 ${lib.history} 条`;
          }
        },
      });
    });

    // 「清理过期文件」：先预览，再确认删除。规则与主进程 output-clean.js 一致。
    if (cleanupBtn) {
      cleanupBtn.addEventListener('click', async () => {
        if (activeJob) {
          await Dialog.alert('已有作业正在运行，请先等待其结束或取消。');
          return;
        }
        cleanupBtn.disabled = true;
        try {
          const preview = await requestOutputCleanup(false);
          if (preview.total === 0) {
            await Dialog.alert(
              'data/exports 目录下没有过期文件。\n\n' +
              '当前保留：今天的报告与抓取数据，以及每类、每个来源最新的一份。'
            );
            return;
          }
          const ok = await Dialog.confirm(buildCleanupConfirmText(preview));
          if (!ok) return;
          const result = await requestOutputCleanup(true);
          const failedText = result.failed && result.failed.length
            ? `\n\n有 ${result.failed.length} 个文件删除失败：\n` +
              result.failed.slice(0, 5).map((f) => `  ${f.name}（${f.error}）`).join('\n') +
              (result.failed.length > 5 ? `\n  …等 ${result.failed.length} 个` : '')
            : '';
          appendLog(logEl, [
            '',
            `[清理] 已删除 data/exports 下的 ${result.total} 个过期文件（${fmtBytes(result.bytes)}）。`,
            ...Object.keys(result.categories || {}).map((k) =>
              `[清理] ${result.categories[k].label} ${result.categories[k].count} 个`),
          ]);
          setStatus(statusEl,
            `已清理 ${result.total} 个过期文件（${fmtBytes(result.bytes)}）`, '#00991A');
          await Dialog.alert(
            `已删除 ${result.total} 个过期文件，释放 ${fmtBytes(result.bytes)}。` +
            `\n\n今天的文件与每类最新的文件均已保留。` + failedText
          );
        } catch (e) {
          setStatus(statusEl, '清理失败: ' + e.message, '#d93025');
          await Dialog.alert('清理过期文件失败：' + e.message);
        } finally {
          cleanupBtn.disabled = false;
        }
      });
    }

    applyBtn.addEventListener('click', async () => {
      if (activeJob) {
        await Dialog.alert('已有作业正在运行，请先等待其结束或取消。');
        return;
      }
      if (!(await Dialog.confirm(
        '确定把 output 的内容更新到 base 目录？此操作不可撤销。\n\n' +
        '规则：当前库按 output 覆盖；涉及名称变化 / 撤销 / 疑似撤下的记录' +
        '转入 base/base_old.csv 归档；营业状态变化只覆盖原有内容。'
      ))) return;
      await doApply();
    });

    async function doApply() {
      if (activeJob || !lastCompareResult?.canApply || applyBtn.disabled) return;
      applyBtn.disabled = true;
      startBtn.disabled = true;
      viewReportBtn.disabled = true;
      await runJob({
        body: { kind: 'apply-base' },
        jobLabel: '确认更新 base',
        logEl,
        statusEl,
        onDone: async (st) => {
          if (!st || st.state !== 'done') {
            startBtn.disabled = viewReportBtn.disabled = false;
            applyBtn.disabled = !lastCompareResult.canApply;
            return;
          }
          lastCompareResult.canApply = false;
          if (st.result.updated === 0) {
            delete lastCompareResult.impactBatch;
            startBtn.disabled = viewReportBtn.disabled = false;
            summaryText.textContent = '未找到可应用的采集文件，base 未更新。请重新采集并对比。';
            if ($('crawler-page')?.style.display !== 'none') await Dialog.alert(summaryText.textContent);
            return;
          }
          summaryText.textContent = `base 已更新 ${st.result.updated} 个文件` +
            (st.result.archived ? ` | base_old 归档 ${st.result.archived} 条` : '');
          let impactText = '';
          let failed = false;
          if (Array.isArray(st.result.impactRows)) {
            const report = lastCompareResult;
            let batch;
            const save = async () => {
              if (!batch) {
                batch = OfficeChanges.appliedBatch(st, report.impactBatch);
                delete st.result.impactRows;
              }
              report.impactBatch = await OfficeChanges.saveBatch(batch);
              return '影响我的收藏 · ' + report.impactBatch.rows.length + ' 条变更';
            };
            try {
              impactText = await save();
            } catch (err) {
              failed = true;
              // 此时 base 已经写入，不再把原来的预览显示为待确认。
              delete report.impactBatch;
              impactText = '变更记录和关注提醒未保存，请在对比汇总中重试：' + err.message;
              const retry = document.createElement('button');
              retry.className = 'btn-secondary';
              retry.textContent = '重新保存变更记录 · ' + st.result.impactAt;
              retry.onclick = async () => {
                retry.disabled = true;
                try {
                  const text = await save();
                  retry.remove();
                  if (report === lastCompareResult) summaryText.textContent = summaryText.textContent.replace(impactText, text);
                  window.showToast(text, 'success');
                } catch (e) {
                  await Dialog.alert(e.message);
                  retry.disabled = false;
                }
              };
              summaryEl.after(retry);
            }
            summaryText.textContent += ' | ' + impactText;
          }
          startBtn.disabled = viewReportBtn.disabled = false;
          if ($('crawler-page')?.style.display === 'none') {
            if (failed) window.showToast(impactText, 'error');
            return;
          }
          await Dialog.alert(
            `base 目录已更新：${st.result.updated} 个文件。\n\n` +
            (impactText ? impactText + '\n\n' : '') +
            (st.result.deleted.length ? `删除旧文件：${st.result.deleted.join('、')}\n\n` : '') +
            (st.result.archived
              ? `base_old 归档：${st.result.archived} 条` +
                `（本次新增 ${st.result.archiveAdded}` +
                (st.result.archiveRestored ? ` / 移出 ${st.result.archiveRestored}` : '') + '）\n' +
                `归档文件：${st.result.archivePath}\n\n`
              : '') +
            `参考库已在对比时刷新过；下次启动应用时会从 base 重新加载。`
          );
        },
      });
    }
  }

  /** 对比结果里的归档摘要（没有归档时返回空串） */
  function archiveSummaryText(result) {
    const p = result && result.plan;
    if (!p || !p.archiveTotal) return '';
    return ` | 归档 ${p.archiveTotal} 条（本次新增 ${p.archiveAdded}）`;
  }

  /** 字节数 → 人类可读文本 */
  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + ' B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
    if (v < 1024 * 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
    return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  /**
   * 调用主进程的 output 清理接口。
   * @param {boolean} apply false 只预览，true 真正删除
   */
  async function requestOutputCleanup(apply) {
    const res = await fetch('/api/crawl/output-cleanup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apply: !!apply }),
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* 非 JSON 响应按 HTTP 错误处理 */ }
    if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    return data;
  }

  /** 清理确认框正文：列出将要删除的数量、体积与保留范围 */
  function buildCleanupConfirmText(preview) {
    const order = ['report', 'data', 'log'];
    const cats = preview.categories || {};
    const lines = order
      .filter((k) => cats[k] && cats[k].count)
      .map((k) => `  ${cats[k].label}：${cats[k].count} 个（${fmtBytes(cats[k].bytes)}）`);
    return `data/exports 目录下有 ${preview.total} 个过期文件，共 ${fmtBytes(preview.bytes)}：\n` +
      lines.join('\n') +
      `\n\n将保留：今天（${preview.today}）的全部文件，以及每类、每个来源最新的一份` +
      `（今天 ${preview.keptToday} 个 / 各来源最新 ${preview.keptLatest} 个）。` +
      `\n子目录（如 reference）与其他文件不会动。` +
      `\n\n删除后不可恢复，确定清理？`;
  }

  // ============================================================
  // 面板③：横向对比
  // ============================================================

  function bindCrossPanel() {
    const logEl = $('crawler-log');
    const statusEl = $('cross-status');
    const startBtn = $('btn-cross-start');
    const cancelBtn = $('btn-cross-cancel');
    const viewReportBtn = $('btn-cross-view-report');
    const settingsBtn = $('btn-cross-settings');

    $('cross-prov-all').addEventListener('click', () => setAllProvinces('cross-province', true));
    $('cross-prov-none').addEventListener('click', () => setAllProvinces('cross-province', false));

    cancelBtn.addEventListener('click', () => cancelJob(statusEl));

    // 弹窗关掉后仍能重开上一次的报告
    viewReportBtn.addEventListener('click', () => {
      if (lastCrossResult) openReportModal(buildCrossSpec(lastCrossResult));
    });

    startBtn.addEventListener('click', async () => {
      if (activeJob) {
        await Dialog.alert('已有作业正在运行，请先等待其结束或取消。');
        return;
      }

      const dir = document.querySelector('input[name="cross-dir"]:checked').value;
      const provinces = getChecked('cross-province');
      const useBase = dir === 'base';
      // 地址补配开关只在设置弹窗里改，按已保存的设置走
      const addressMatch = ensureSettings().cross.addressMatch;

      startBtn.disabled = true;
      cancelBtn.disabled = false;
      settingsBtn.disabled = true;

      await runJob({
        body: {
          kind: 'cross',
          useBase,
          provinces,
          addressMatch,
        },
        jobLabel: '横向对比',
        logEl,
        statusEl,
        onDone: async (st) => {
          startBtn.disabled = false;
          cancelBtn.disabled = true;
          settingsBtn.disabled = false;
          if (!st || st.state !== 'done') return;

          const r = st.result;
          if (!r.provinceCount) {
            await Dialog.alert(
              '没有找到同时具备 POST 和 SPB 数据的省份，无法横向对比。\n\n' +
              `数据目录：${r.dataDir}\n` +
              '请先抓取两个数据源的数据，或换用另一个数据目录。'
            );
            return;
          }

          lastCrossResult = r;
          viewReportBtn.disabled = false;
          openReportModal(buildCrossSpec(r));
        },
      });
    });
  }

  /** 报告弹窗里的「多省汇总」表（与面板摘要的 renderCrossSummary 区分开） */
  function renderCrossSummaryTable(container, result) {
    container.textContent = '';
    const table = document.createElement('table');
    table.className = 'crawler-table rm-table data-table';

    const thead = document.createElement('thead');
    const head = document.createElement('tr');
    ['省份', '邮政', '邮管', '确定', '地址', '匹配率', '待确认', '邮政独有', '邮管独有'].forEach((t, i) => {
      const th = document.createElement('th');
      th.textContent = t;
      if (i > 0) th.style.textAlign = 'right';
      head.appendChild(th);
    });
    thead.appendChild(head);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const s of result.summary) {
      const tr = document.createElement('tr');
      const cells = [
        s.province,
        s.postCount, s.spbCount, s.matchCount,
        s.address || 0,
        s.matchRate.toFixed(1) + '%',
        s.pendingCount || 0,
        s.postOnly, s.spbOnly,
      ];
      cells.forEach((v, i) => {
        const td = document.createElement('td');
        td.textContent = v;
        if (i > 0) td.style.textAlign = 'right';
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }

    if (result.summary.length > 1) {
      const tr = document.createElement('tr');
      tr.className = 'crawler-table-total';
      const g = result.grand;
      const rate = g.postTotal ? ((g.match / g.postTotal) * 100).toFixed(1) + '%' : 'N/A';
      ['合计', g.postTotal, g.spbTotal, g.match, g.address || 0, rate, g.pending || 0,
       g.postOnly || 0, g.spbOnly || 0].forEach((v, i) => {
        const td = document.createElement('td');
        td.textContent = v;
        if (i > 0) td.style.textAlign = 'right';
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);

    // 与其它明细表同一套外观：圆角容器 + .data-table 的表头吸顶 / 行悬停 / 分隔线
    const wrap = document.createElement('div');
    wrap.className = 'rm-table-wrap';
    wrap.appendChild(table);
    container.appendChild(wrap);
  }

  // ============================================================
  // 报告弹窗
  // ============================================================
  // 两份报告（智能比较 = output vs base 的 csv-compare 结果；
  // 横向对比 = 同省 POST vs SPB 的多阶匹配）都用同一套弹窗渲染：
  // 顶部汇总数据带 + 可逐段折叠的明细表格。外观见 css/style.css 的
  // 「报告弹窗」一节（语义色 .rm-tone-* 由下面的 makeCards / makeSection 挂上）。

  /** 当前打开的报告弹窗（同时只允许一个） */
  let reportModal = null;

  function closeReportModal() {
    if (!reportModal) return false;
    document.removeEventListener('keydown', reportModal.onKey);
    reportModal.overlay.remove();
    document.body.style.overflow = '';
    reportModal = null;
    return true;
  }

  /**
   * 打开报告弹窗。
   * @param {object} spec
   * @param {string} spec.title
   * @param {string} [spec.subtitle]
   * @param {HTMLElement} spec.body
   * @param {Array<{label:string, primary?:boolean, onClick?:Function}>} [spec.buttons]
   *        按钮点击后默认关闭弹窗
   */
  function openReportModal(spec) {
    closeReportModal();

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay report-modal';

    const box = document.createElement('div');
    box.className = 'modal-container';

    // ── 标题栏 ──
    const head = document.createElement('div');
    head.className = 'rm-head';

    const titleBox = document.createElement('div');
    titleBox.className = 'rm-head-text';
    const h = document.createElement('h3');
    h.textContent = spec.title;
    titleBox.appendChild(h);
    if (spec.subtitle) {
      const sub = document.createElement('p');
      sub.className = 'rm-subtitle';
      sub.textContent = spec.subtitle;
      titleBox.appendChild(sub);
    }
    head.appendChild(titleBox);

    const closeX = document.createElement('button');
    closeX.type = 'button';
    closeX.className = 'rm-close';
    closeX.textContent = '×';
    closeX.title = '关闭 (Esc)';
    closeX.setAttribute('aria-label', '关闭');
    closeX.addEventListener('click', () => closeReportModal());
    head.appendChild(closeX);
    box.appendChild(head);

    // ── 正文 ──
    const bodyEl = document.createElement('div');
    bodyEl.className = 'rm-body';
    bodyEl.appendChild(spec.body);
    box.appendChild(bodyEl);

    // ── 底部按钮 ──
    const foot = document.createElement('div');
    foot.className = 'rm-actions';
    // 「关闭」放最左，业务按钮（确认更新 base）留在最右的主操作位
    const buttons = [{ label: '关闭' }].concat(spec.buttons || []);
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = b.primary ? 'btn-primary' : 'btn-secondary';
      btn.textContent = b.label;
      btn.addEventListener('click', () => {
        closeReportModal();
        if (b.onClick) b.onClick();
      });
      foot.appendChild(btn);
    }
    box.appendChild(foot);

    overlay.appendChild(box);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeReportModal();
    });

    document.body.appendChild(overlay);
    overlay.classList.add('active');
    document.body.style.overflow = 'hidden';

    // Esc 关闭。注意 app.js 也监听 document 的 keydown，
    // 它通过 CrawlerPage.closeReport() 的返回值决定是否继续隐藏页面。
    const onKey = (e) => {
      if (e.key === 'Escape' && !$('dialog-overlay')?.classList.contains('active')) closeReportModal();
    };
    document.addEventListener('keydown', onKey);

    reportModal = { overlay, onKey };
  }

  // ---- 省份下拉框 ----
  // 报告弹窗顶部用下拉框选省份，未选择时只留概览卡片。
  // 详情在 change 时才建 DOM —— 弹窗刚打开时（全国 62 个文件对）不必付出任何渲染成本。

  /** abbr → 中文省名；省份表还没加载回来时退回缩写本身 */
  function provinceName(abbr) {
    const hit = provinceList.find((p) => p.abbr === abbr);
    return hit ? hit.name : abbr;
  }

  /** 数据源的中文名（与索引顺序一致：邮政 vs 邮管） */
  const SOURCE_LABEL = { post: '邮政', spb: '邮管' };

  /** `postbj` → 「北京 · 邮政」，认不出的前缀原样返回 */
  function prefixLabel(prefix) {
    const m = /^(post|spb)(.+)$/.exec(String(prefix || ''));
    if (!m) return String(prefix || '');
    return `${provinceName(m[2])} · ${SOURCE_LABEL[m[1]]}`;
  }

  /**
   * 下拉框 + 详情容器。
   * @param {string} labelText 下拉框左侧的说明文字
   * @param {Array<{value:string, label:string}>} options 首项由本函数补「— 请选择 —」占位
   * @param {(value:string)=>HTMLElement} onPick 选中后生成详情；只在非空选项时调用
   * @param {(value:string)=>void} [onChange] 每次切换都调用（含清空回占位），用来同步顶部计数
   */
  function makeSelector(labelText, options, onPick, onChange) {
    const wrap = document.createElement('div');
    wrap.className = 'rm-selector-wrap';

    const bar = document.createElement('div');
    bar.className = 'rm-selector-bar';

    const label = document.createElement('label');
    label.textContent = labelText;
    bar.appendChild(label);

    const sel = document.createElement('select');
    sel.className = 'form-select';

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '— 请选择 —';
    sel.appendChild(placeholder);

    for (const o of options) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;     // textContent：省份名来自抓取数据
      sel.appendChild(opt);
    }
    bar.appendChild(sel);
    wrap.appendChild(bar);

    const detail = document.createElement('div');
    detail.className = 'rm-selector-detail';
    wrap.appendChild(detail);

    sel.addEventListener('change', () => {
      detail.textContent = '';       // 换省份时先清空上一次的详情
      if (onChange) onChange(sel.value);
      if (!sel.value) return;
      const box = onPick(sel.value);
      if (box) detail.appendChild(box);
    });

    wrap._select = sel;              // 供测试直接取值/触发
    return wrap;
  }

  /** 表格：所有单元格一律 textContent 赋值，抓取来的网点名不会当 HTML 解析 */
  /**
   * @param {string[]} columns 表头
   * @param {Array} rows 单元格可为字符串、{text,cls}、{parts} 或节点
   * @param {string} [footNote] 表下说明
   * @param {(row:Array)=>string} [rowClass] 按行给 <tr> 加类名（整行差异高亮）
   */
  function makeTable(columns, rows, footNote, rowClass) {
    const wrap = document.createElement('div');
    wrap.className = 'rm-table-wrap';

    const table = document.createElement('table');
    table.className = 'crawler-table rm-table data-table';

    const thead = document.createElement('thead');
    const hrow = document.createElement('tr');
    for (const c of columns) {
      const th = document.createElement('th');
      th.textContent = c;
      hrow.appendChild(th);
    }
    thead.appendChild(hrow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const r of rows) {
      const tr = document.createElement('tr');
      const rc = rowClass ? rowClass(r) : '';
      if (rc) tr.className = rc;
      for (const cell of r) {
        const td = document.createElement('td');
        if (cell && typeof cell === 'object' && Array.isArray(cell.parts)) {
          // 分段单元格：差异字符各自包一层 span 上色
          for (const seg of cell.parts) {
            if (seg.cls) {
              const sp = document.createElement('span');
              sp.className = seg.cls;
              sp.textContent = seg.t;
              td.appendChild(sp);
            } else {
              td.appendChild(document.createTextNode(seg.t));
            }
          }
        } else if (cell && typeof cell === 'object' && cell.text !== undefined) {
          td.textContent = cell.text;
          if (cell.cls) td.className = cell.cls;
        } else if (cell && typeof cell === 'object') {
          td.appendChild(cell);
        } else {
          td.textContent = cell;
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);

    if (footNote) {
      const f = document.createElement('p');
      f.className = 'rm-footnote';
      f.textContent = footNote;
      wrap.appendChild(f);
    }
    return wrap;
  }

  // 内联展示的文本上限。整份对比报告可能几十 MB（全国 62 个文件的一对一
  // 差异明细实测 29.5 MB / 40 万行），全量塞进一个文本节点会把渲染进程卡死，
  // 所以只渲染开头，完整内容引导用户去看落盘的报告文件。
  const MAX_PRE_CHARS = 512 * 1024;
  const MAX_PRE_LINES = 3000;

  /**
   * 等宽文本块（csv-compare 输出、报告全文）。
   * @param {string} text
   * @param {object} [opts]
   * @param {string} [opts.path] 完整报告落盘路径，用于截断提示
   */
  function makePre(text, opts) {
    const o = opts || {};
    const raw = String(text == null ? '' : text);

    // 先按字符数粗切再找最后一个换行，避免为了数行号就把几十 MB 切成几十万个数组项
    let body = raw;
    let truncated = false;
    if (raw.length > MAX_PRE_CHARS) {
      body = raw.slice(0, MAX_PRE_CHARS);
      const nl = body.lastIndexOf('\n');
      if (nl > 0) body = body.slice(0, nl);
      truncated = true;
    }

    let shownLines = body ? body.split('\n').length : 0;
    if (shownLines > MAX_PRE_LINES) {
      body = body.split('\n').slice(0, MAX_PRE_LINES).join('\n');
      shownLines = MAX_PRE_LINES;
      truncated = true;
    }

    const wrap = document.createElement('div');
    wrap.className = 'rm-pre-wrap';

    const pre = document.createElement('pre');
    pre.className = 'crawler-log rm-pre';
    pre.textContent = body;
    wrap.appendChild(pre);

    if (truncated) {
      const note = document.createElement('p');
      note.className = 'rm-footnote';
      note.textContent =
        `内容过长（共 ${(raw.length / 1048576).toFixed(1)} MB），此处只显示前 ${shownLines} 行。` +
        (o.path ? `完整报告见 ${o.path}` : '完整报告见上方标题栏里的落盘路径。');
      wrap.appendChild(note);
    }

    return wrap;
  }

  /**
   * 概览卡片的配色 → 语义色。CSS 里 .rm-tone-* 为浅色/深色主题各配一套，
   * 所以卡片不再写死内联颜色；表里没有的颜色才退回内联（保持兼容）。
   */
  const CARD_TONES = {
    '#28a745': 'ok', '#198754': 'ok',
    '#0d6efd': 'info',
    '#17a2b8': 'teal',
    '#0dcaf0': 'cyan',
    '#6f42c1': 'purple',
    '#fa8c16': 'warn',
    '#d93026': 'danger',
    '#6c757d': 'muted',
  };

  /** 顶部数字卡片行 */
  function makeCards(items) {
    const wrap = document.createElement('div');
    wrap.className = 'rm-cards';
    for (const it of items) {
      const card = document.createElement('div');
      card.className = 'rm-card';
      const v = document.createElement('div');
      v.className = 'rm-card-value';
      v.textContent = it.value;
      const l = document.createElement('div');
      l.className = 'rm-card-label';
      l.textContent = it.label;
      const tone = CARD_TONES[String(it.color || '').toLowerCase()];
      if (tone) card.classList.add('rm-tone-' + tone);
      else if (it.color) v.style.color = it.color;
      card.appendChild(v);
      card.appendChild(l);
      wrap.appendChild(card);
    }
    return wrap;
  }

  /** 正文里的小标题 */
  function makeHeading(text) {
    const el = document.createElement('div');
    el.className = 'rm-heading';
    el.textContent = text;
    return el;
  }

  /**
   * 标签页：标签栏 + 内容区。
   *
   * 每个标签的内容惰性构建（报告全文可能几十 MB，一开弹窗就全建出来会卡死），
   * 构建后留在 DOM 里，切换只是显隐 —— 来回切不会丢展开状态、也不会重建表格。
   *
   * @param {Array<{key:string, label:string, build:function():HTMLElement}>} tabs
   * @param {{activeKey?:string, onChange?:function(string):void}} [options]
   *   activeKey：初始选中的标签（不存在时退回第一个）；
   *   onChange：用户点标签切换后调用，参数是选中的 key
   * @returns {HTMLElement} 元素上挂 _select(key) / _active()，供程序与测试切换
   */
  function makeTabs(tabs, options) {
    const opts = options || {};
    const wrap = document.createElement('div');
    wrap.className = 'rm-tabs';

    const bar = document.createElement('div');
    bar.className = 'rm-tab-bar';
    const panels = document.createElement('div');
    panels.className = 'rm-tab-panels';

    const items = tabs.map((t, i) => {
      const key = t.key == null ? String(i) : t.key;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rm-tab';
      btn.textContent = t.label;
      btn.addEventListener('click', () => {
        select(key);
        if (typeof opts.onChange === 'function') opts.onChange(key);
      });
      bar.appendChild(btn);

      const panel = document.createElement('div');
      panel.className = 'rm-tab-panel';
      panels.appendChild(panel);

      return { key, build: t.build, btn, panel, built: false };
    });

    let activeKey = null;

    /** 切到某个标签（不存在则退回第一个），返回它的内容面板 */
    function select(key) {
      const item = items.filter((x) => x.key === key)[0] || items[0];
      if (!item) return null;

      if (!item.built) {
        item.built = true;
        const box = item.build();
        if (box) item.panel.appendChild(box);
      }

      activeKey = item.key;
      for (const x of items) {
        const on = x === item;
        x.panel.style.display = on ? 'block' : 'none';
        x.btn.classList.toggle('is-active', on);
      }
      return item.panel;
    }

    wrap.appendChild(bar);
    wrap.appendChild(panels);
    wrap._select = select;
    wrap._active = () => activeKey;
    const initial = items.some((x) => x.key === opts.activeKey)
      ? opts.activeKey
      : (items.length ? items[0].key : null);
    select(initial);
    return wrap;
  }

  /**
   * 报告里的一段：可折叠标题 + 内容。
   * body 由 build() 惰性生成——多省报告分段极多，一次性建 DOM 会很慢。
   */
  function makeSection(spec) {
    const wrap = document.createElement('div');
    wrap.className = 'rm-section';
    // 把徽标配色同步到分段上：CSS 用它画左侧色条、展开时的浅色底
    if (spec.badgeClass) {
      const m = /^rm-badge-(\w+)/.exec(String(spec.badgeClass));
      if (m) wrap.classList.add('rm-tone-' + m[1]);
    }

    const header = document.createElement('div');
    header.className = 'rm-sec-header';
    if (spec.badge) {
      const b = document.createElement('span');
      b.className = 'rm-badge ' + (spec.badgeClass || '');
      b.textContent = spec.badge;
      header.appendChild(b);
    }
    const strong = document.createElement('strong');
    strong.textContent = spec.title;
    header.appendChild(strong);
    if (spec.count) {
      const c = document.createElement('span');
      c.className = 'rm-count';
      c.textContent = spec.count;
      header.appendChild(c);
    }
    if (spec.desc) {
      const d = document.createElement('small');
      d.className = 'rm-desc';
      d.textContent = spec.desc;
      header.appendChild(d);
    }
    wrap.appendChild(header);

    const body = document.createElement('div');
    body.className = 'rm-sec-body';
    wrap.appendChild(body);

    let built = false;
    const buildOnce = () => {
      if (built) return;
      built = true;
      body.appendChild(spec.build());
    };

    const ctl = makeCollapsible(header, body, {
      open: !!spec.open,
      onExpand: buildOnce,
    });
    if (spec.open) buildOnce();   // 初始展开时 onExpand 不会被触发，这里补上
    wrap._ctl = ctl;

    return wrap;
  }

  // ---- 差异呈现：横向对比与智能比较共用 ----
  /**
   * 字符级差异：返回 [a 侧分段, b 侧分段]，只给对方没有的字符上色。
   * 分段是 { t, cls }，cls 为空表示公共字符。
   * 超过阈值的长文本（如详情链接）不做逐字比对，整段标色即可。
   */
  function textDiffParts(aText, bText) {
    const sa = String(aText == null ? '' : aText);
    const sb = String(bText == null ? '' : bText);
    const A = Array.from(sa);
    const B = Array.from(sb);
    const n = A.length;
    const m = B.length;
    if (n * m > 200000) {
      return [
        sa ? [{ t: sa, cls: 'rm-diff-a' }] : [],
        sb ? [{ t: sb, cls: 'rm-diff-b' }] : [],
      ];
    }
    const dp = [];
    for (let i = 0; i <= n; i++) dp.push(new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = A[i] === B[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const keepA = new Array(n).fill(false);
    const keepB = new Array(m).fill(false);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { keepA[i] = true; keepB[j] = true; i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
    const toParts = (chars, keep, cls) =>
      chars.map((ch, k) => ({ t: ch, cls: keep[k] ? '' : cls }));
    return [toParts(A, keepA, 'rm-diff-a'), toParts(B, keepB, 'rm-diff-b')];
  }

  /** 一对成对文本（名称/邮编/状态/链接等）的单元格：差异字符各自上色 */
  function diffCells(aText, bText) {
    const [a, b] = textDiffParts(aText, bText);
    return [{ parts: a }, { parts: b }];
  }

  /** 区县这类整格差异：不同时整格上色 */
  function diffCell(text, isDiff) {
    return isDiff ? { text: text || '', cls: 'rm-diff-district' } : (text || '');
  }

  /**
   * 每个桶的列定义与取值方式，顺序即展示顺序。
   * 差异靠颜色表达：名称里对方没有的字符标红/蓝，区县不同整格标紫，
   * 仅单边的缺失侧留空并标底色；地址不展示，也不再用「方式/差异/备注」这类文字列。
   */
  const CROSS_BUCKETS = [
    {
      key: 'exact', badge: '精确匹配', cls: 'rm-badge-ok',
      cols: ['POST 名称', 'SPB 名称', '区县', '邮编'],
      row: (r) => diffCells(r.postName, r.spbName).concat([r.district, r.postcode]),
    },
    {
      key: 'normalized', badge: '归一化匹配', cls: 'rm-badge-norm',
      cols: ['POST 名称', 'SPB 名称', '区县', '邮编'],
      row: (r) => diffCells(r.postName, r.spbName).concat([r.district, r.postcode]),
    },
    {
      key: 'sameName', badge: '同名异区', cls: 'rm-badge-norm',
      cols: ['POST 名称', 'SPB 名称', 'POST 区县', 'SPB 区县', '邮编'],
      row: (r) => {
        const m = /【([^↔】]*)↔([^】]*)】/.exec(r.note || '');
        const pd = m ? m[1] : (r.district || '');
        const sd = m ? m[2] : (r.district || '');
        const diff = !!pd && !!sd && pd !== sd;
        return diffCells(r.postName, r.spbName)
          .concat([diffCell(pd, diff), diffCell(sd, diff), r.postcode]);
      },
    },
    {
      key: 'extended', badge: '扩展匹配', cls: 'rm-badge-norm',
      cols: ['POST 名称', 'SPB 名称', '区县', '邮编'],
      row: (r) => diffCells(r.postName, r.spbName).concat([r.district, r.postcode]),
    },
    {
      key: 'address', badge: '地址匹配', cls: 'rm-badge-ok',
      cols: ['POST 名称', 'SPB 名称', '区县'],
      row: (r) => diffCells(r.postName, r.spbName).concat([r.district]),
    },
    {
      key: 'near', badge: '近似匹配', cls: 'rm-badge-suspect',
      cols: ['POST 名称', 'SPB 名称', '区县', '邮编'],
      row: (r) => diffCells(r.postName, r.spbName).concat([r.district, r.postcode]),
    },
    {
      key: 'suspected', badge: '疑似匹配（强）', cls: 'rm-badge-suspect',
      cols: ['POST 名称', 'SPB 名称', '区县', '邮编'],
      row: (r) => diffCells(r.postName, r.spbName).concat([r.district, r.postcode]),
    },
    {
      key: 'weakSuspected', badge: '疑似匹配（弱）', cls: 'rm-badge-suspect',
      cols: ['POST 名称', 'SPB 名称', '区县', '邮编'],
      row: (r) => diffCells(r.postName, r.spbName).concat([r.district, r.postcode]),
    },
    {
      key: 'addressNear', badge: '地址相近', cls: 'rm-badge-suspect',
      cols: ['POST 名称', 'SPB 名称', '区县'],
      row: (r) => diffCells(r.postName, r.spbName).concat([r.district]),
    },
    {
      key: 'crossDistrict', badge: '跨区县匹配', cls: 'rm-badge-cross',
      cols: ['POST 名称', 'SPB 名称', 'POST 区县', 'SPB 区县', '邮编'],
      row: (r) => {
        const dd = !!r.postDistrict && !!r.spbDistrict && r.postDistrict !== r.spbDistrict;
        return diffCells(r.postName, r.spbName)
          .concat([diffCell(r.postDistrict, dd), diffCell(r.spbDistrict, dd), r.postcode]);
      },
    },
  ];

  /**
   * 侧栏里的一行：色点 + 名称 + 右侧计数。
   * 横向对比（省份/桶）与智能比较（省份）共用同一套按钮外观。
   * @param {string} label 主文字
   * @param {string} [countText] 右侧计数，空则不占位
   * @param {string} [cls] 复用徽标类，只为取它的 --tone 变量
   * @param {() => void} onClick
   */
  function makeNavItem(label, countText, cls, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rm-bucket-item';
    if (cls) btn.classList.add(cls);
    const dot = document.createElement('span');
    dot.className = 'rm-bucket-dot';
    const name = document.createElement('span');
    name.className = 'rm-bucket-name';
    name.textContent = label;
    btn.appendChild(dot);
    btn.appendChild(name);
    if (countText) {
      const cnt = document.createElement('span');
      cnt.className = 'rm-bucket-count';
      cnt.textContent = countText;
      btn.appendChild(cnt);
    }
    btn.addEventListener('click', onClick);
    return btn;
  }

  /**
   * 左侧桶列表 + 右侧明细。
   * 桶内容仍用 makeSection 承载（惰性构建 + 缓存），但这里只显示当前桶、隐藏它自己的标题行。
   * @param {Array<{key:string,label:string,countText:string,cls?:string,section:HTMLElement}>} items
   */
  function makeBucketBrowser(items) {
    const wrap = document.createElement('div');
    wrap.className = 'rm-bucket-layout';

    if (!items.length) {
      const none = document.createElement('p');
      none.className = 'rm-footnote';
      none.textContent = '该省没有可展示的匹配明细。';
      wrap.appendChild(none);
      return wrap;
    }

    const nav = document.createElement('div');
    nav.className = 'rm-bucket-nav';
    const pane = document.createElement('div');
    pane.className = 'rm-bucket-pane';

    const head = document.createElement('div');
    head.className = 'rm-bucket-head';
    const title = document.createElement('strong');
    title.className = 'rm-bucket-title';
    const total = document.createElement('span');
    total.className = 'rm-bucket-total';
    head.appendChild(title);
    head.appendChild(total);

    const body = document.createElement('div');
    body.className = 'rm-bucket-body';
    for (const item of items) body.appendChild(item.section);
    pane.appendChild(head);
    pane.appendChild(body);
    wrap.appendChild(nav);
    wrap.appendChild(pane);

    const buttons = [];
    let active = null;

    function select(item) {
      if (item === active) return;
      active = item;
      for (const b of buttons) b.btn.classList.toggle('is-active', b.item === item);
      for (const it of items) it.section.classList.toggle('is-bucket-active', it === item);
      title.textContent = item.label;
      total.textContent = item.countText;
      // setOpen(true) 会触发 makeSection 的惰性构建；重复调用不会重建
      if (item.section._ctl) item.section._ctl.setOpen(true);
    }

    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rm-bucket-item';
      // 复用徽标类只为拿它的 --tone 变量，.rm-badge 的胶囊样式不会跟过来
      if (item.cls) btn.classList.add(item.cls);
      const dot = document.createElement('span');
      dot.className = 'rm-bucket-dot';
      const name = document.createElement('span');
      name.className = 'rm-bucket-name';
      name.textContent = item.label;
      const cnt = document.createElement('span');
      cnt.className = 'rm-bucket-count';
      cnt.textContent = item.countText;
      btn.appendChild(dot);
      btn.appendChild(name);
      btn.appendChild(cnt);
      btn.addEventListener('click', () => select(item));
      nav.appendChild(btn);
      buttons.push({ btn, item });
    }

    select(items[0]);
    return wrap;
  }

  /** 单个省份的逐桶明细：左侧桶列表，右侧当前桶的表格 */
  function buildProvinceDetail(d) {
    const counts = d.counts || {};
    const buckets = d.buckets || {};
    const items = [];

    for (const def of CROSS_BUCKETS) {
      // 精确匹配数量太大、逐条看意义不大：只在上方标题里给总数
      if (def.key === 'exact') continue;
      const total = counts[def.key] || 0;
      if (!total) continue;
      const rows = buckets[def.key] || [];
      items.push({
        key: def.key,
        label: def.badge,
        countText: `${total} 条`,
        cls: def.cls,
        section: makeSection({
          badge: def.badge,
          badgeClass: def.cls,
          title: `${rows.length} 条`,
          open: false,
          build: () => makeTable(
            def.cols,
            rows.map(def.row),
            total > rows.length ? `还有 ${total - rows.length} 条未在此列出，完整内容见「完整报告」。` : ''
          ),
        }),
      });
    }

    // 仅 POST / 仅 SPB：按区县对齐成左右对照
    const nPostOnly = counts.postOnly || 0;
    const nSpbOnly = counts.spbOnly || 0;
    if (nPostOnly || nSpbOnly) {
      items.push({
        key: 'postOnly',
        label: '仅单边',
        countText: `${nPostOnly} / ${nSpbOnly} 条`,
        cls: 'rm-badge-warn',
        section: makeSection({
          badge: '仅单边',
          badgeClass: 'rm-badge-warn',
          title: `${nPostOnly} / ${nSpbOnly} 条`,
          open: false,
          build: () => buildUnmatched(buckets.postOnly || [], buckets.spbOnly || [],
                                     nPostOnly, nSpbOnly),
        }),
      });
    }

    return makeBucketBrowser(items);
  }

  /** 把 postOnly 与 spbOnly 按区县分组后左右并排，便于一眼看出哪边缺 */
  function buildUnmatched(postOnly, spbOnly, totalPost, totalSpb) {
    const groupBy = (list) => {
      const m = new Map();
      for (const r of list) {
        const k = r.district || '(未知区县)';
        if (!m.has(k)) m.set(k, []);
        m.get(k).push(r);
      }
      return m;
    };
    const pm = groupBy(postOnly);
    const sm = groupBy(spbOnly);
    const districts = Array.from(new Set([...pm.keys(), ...sm.keys()])).sort();

    const rows = [];
    for (const dist of districts) {
      const pl = pm.get(dist) || [];
      const sl = sm.get(dist) || [];
      for (let i = 0; i < Math.max(pl.length, sl.length); i++) {
        rows.push([
          dist,
          pl[i] ? pl[i].name : { text: '', cls: 'rm-diff-missing' },
          pl[i] ? pl[i].postcode : { text: '', cls: 'rm-diff-missing' },
          sl[i] ? sl[i].name : { text: '', cls: 'rm-diff-missing' },
        ]);
      }
    }

    const truncated = totalPost > postOnly.length || totalSpb > spbOnly.length;
    return makeTable(
      ['区县', 'POST 名称', '邮编', 'SPB 名称'],
      rows,
      truncated ? '该省单边记录过多，此处仅列出前若干条，完整内容见「完整报告」。' : ''
    );
  }

  /** 横向对比下拉框里「汇总表」选项的取值 —— 省份缩写不会长这样，不会撞 */
  const SUMMARY_KEY = '__summary__';
  /** 左侧省份栏里的「完整报告」入口 */
  const REPORT_KEY = '__report__';

  /** 横向对比报告弹窗 */
  function buildCrossSpec(result) {
    const body = document.createElement('div');
    body.className = 'rm-cross-body';
    const g = result.grand || {};
    const byAbbr = new Map((result.summary || []).map((s) => [s.abbr, s]));
    const details = result.details || [];
    const nProv = Math.max((result.summary || []).length, details.length);

    // 顶部数据带：默认全国合计；选中省份后换成该省的计数，「汇总表」仍看全国
    const cardsHost = document.createElement('div');
    body.appendChild(cardsHost);
    function renderCards(abbr) {
      const s = abbr && abbr !== SUMMARY_KEY ? byAbbr.get(abbr) : null;
      const c = s ? {
        postTotal: s.postCount || 0,
        spbTotal: s.spbCount || 0,
        match: s.matchCount || 0,
        address: s.address || 0,
        pending: s.pendingCount || 0,
        postOnly: s.postOnly || 0,
        spbOnly: s.spbOnly || 0,
      } : g;
      const rate = c.postTotal ? ((c.match / c.postTotal) * 100).toFixed(1) + '%' : 'N/A';
      cardsHost.textContent = '';
      cardsHost.appendChild(makeCards([
        { label: 'POST 记录', value: c.postTotal || 0, color: '#0d6efd' },
        { label: 'SPB 记录', value: c.spbTotal || 0, color: '#198754' },
        { label: '确定匹配', value: c.match || 0, color: '#28a745' },
        { label: '地址匹配', value: c.address || 0, color: '#17a2b8' },
        { label: '匹配率', value: rate, color: '#28a745' },
        { label: '待确认', value: c.pending || 0, color: '#fa8c16' },
        { label: '仅 POST', value: c.postOnly || 0, color: '#fa8c16' },
        { label: '仅 SPB', value: c.spbOnly || 0, color: '#0dcaf0' },
      ]));
    }
    renderCards('');

    // 左栏选省、中栏选桶、右栏看明细；整块高度固定，三栏各自滚动
    const workspace = document.createElement('div');
    workspace.className = 'rm-cross-workspace';
    const provNav = document.createElement('div');
    provNav.className = 'rm-province-nav';
    const main = document.createElement('div');
    main.className = 'rm-cross-main';
    workspace.appendChild(provNav);
    workspace.appendChild(main);
    body.appendChild(workspace);

    let activeBtn = null;
    function markActive(btn) {
      if (activeBtn) activeBtn.classList.remove('is-active');
      activeBtn = btn;
      if (btn) btn.classList.add('is-active');
    }

    function show(value, btn) {
      markActive(btn);
      main.textContent = '';

      if (value === REPORT_KEY) {
        renderCards('');
        main.appendChild(makeHeading('完整报告文本'));
        main.appendChild(makePre(result.reportText || '（报告为空）', { path: result.reportPath }));
        return;
      }

      if (value === SUMMARY_KEY) {
        renderCards('');
        const exact = g.exact || 0;
        main.appendChild(makeHeading('多省汇总' + (exact ? ` · 精确匹配 ${exact} 条` : '')));
        // renderCrossSummaryTable 会先清空容器，所以给它一个独立的子节点
        const host = document.createElement('div');
        host.className = 'rm-summary-host';
        renderCrossSummaryTable(host, result);
        main.appendChild(host);
        return;
      }

      const d = details.find((x) => String(x.abbr) === value);
      if (!d) return;
      renderCards(value);
      const s = byAbbr.get(d.abbr) || {};
      const exact = (d.counts && d.counts.exact) || 0;
      main.appendChild(makeHeading(
        `${d.province} · POST ${s.postCount || 0} 条 / SPB ${s.spbCount || 0} 条` +
        (exact ? ` · 精确匹配 ${exact} 条` : '')));
      main.appendChild(buildProvinceDetail(d));
    }

    const entries = [];
    function addNav(value, label, countText, cls) {
      const btn = makeNavItem(label, countText, cls, () => show(value, btn));
      provNav.appendChild(btn);
      entries.push({ value, btn });
      return btn;
    }

    // 多省时先给「汇总表」，再逐个省份
    if (nProv > 1) addNav(SUMMARY_KEY, '汇总表', '', 'rm-badge-prov');
    for (const d of details) {
      const s = byAbbr.get(d.abbr) || {};
      const btn = addNav(d.abbr, d.province, '', 'rm-badge-prov');
      // 侧栏只留省名，匹配数/记录数收进悬停提示
      btn.title = `${d.province} · 匹配 ${s.matchCount || 0} / 记录 ${s.postCount || 0}`;
    }

    const divider = document.createElement('div');
    divider.className = 'rm-nav-divider';
    provNav.appendChild(divider);
    addNav(REPORT_KEY, '完整报告', '', 'rm-badge-prov');

    // 默认落在第一个省份；没有省份时退回汇总表 / 完整报告
    const firstProv = entries.find((e) => e.value !== SUMMARY_KEY && e.value !== REPORT_KEY);
    const first = firstProv || entries[0];
    if (first) show(first.value, first.btn);

    return {
      title: '横向对比报告',
      subtitle:
        `${result.provinceCount} 个省份 · 数据目录 ${result.dataDir}` +
        (result.reportPath ? ` · 报告已存至 ${result.reportPath}` : ' · 报告未能落盘'),
      body,
      buttons: [],   // 只有「关闭」
    };
  }

  // ---- 智能比较（output vs base）----

  const COMPARE_STATUS = {
    compared: { label: '已对比', cls: 'rm-badge-ok' },
    new: { label: '新增（base 中无）', cls: 'rm-badge-post' },
    missing: { label: '缺失（output 中无）', cls: 'rm-badge-warn' },
    error: { label: '对比失败', cls: 'rm-badge-fuzzy' },
  };

  // ---- 智能判别（对应 crawler.py 的 intelligent_compare）----

  /**
   * 每类字段变化在弹窗里怎么展示。差异只用颜色表达：
   * 旧值独有的字符标红、新值独有的标蓝、区划这类整格不同标紫，
   * 不再保留「匹配方式 / 类型 / 公共字串」这类文字说明列。
   *
   * cats 是「命中就归入本视图」的类别集合；match 可再收窄。
   * 区划变化拆成区县、地市两个视图，同时变时只进区县视图（与原报告一致）。
   *
   * 例外：详情链接变化。原报告只在类别统计里计数、没有明细段，但汇总卡片会显示
   * 「详情链接变化 N」，不给明细用户就没法知道是哪几条，所以这里补了张表。
   */
  const INTELLIGENT_VIEWS = [
    {
      cats: ['名称变化'],
      title: '名称变化',
      columns: ['区县', '旧名称', '新名称', '邮编'],
      row: (c) => [c.rec1.district]
        .concat(diffCells(c.details.name_old, c.details.name_new), [c.rec1.postcode]),
    },
    {
      cats: ['邮编变化'],
      title: '邮编变化',
      columns: ['区县', '网点名称', '旧邮编', '新邮编'],
      row: (c) => [c.rec1.district, c.rec1.name]
        .concat(diffCells(c.details.postcode_old, c.details.postcode_new)),
    },
    {
      cats: ['地址变化'],
      title: '地址变化',
      columns: ['区县', '网点名称', '旧地址', '新地址'],
      row: (c) => [c.rec1.district, c.rec1.name]
        .concat(diffCells(c.details.address_old, c.details.address_new)),
    },
    {
      cats: ['区划变化(区县)'],
      title: '区县变化',
      columns: ['网点名称', '旧区县', '新区县'],
      row: (c) => [
        c.rec1.name,
        diffCell(c.details.district_old, true),
        diffCell(c.details.district_new, true),
      ],
    },
    {
      cats: ['区划变化(市)'],
      title: '地市变化',
      // 同时有区县变化的记录已经进上面的视图，这里不重复出一行
      match: (c) => (c.categories || []).indexOf('区划变化(区县)') < 0,
      noNote: true,
      columns: ['网点名称', '旧地市', '新地市'],
      row: (c) => [
        c.rec1.name,
        diffCell(c.details.city_old, true),
        diffCell(c.details.city_new, true),
      ],
    },
    {
      cats: ['营业状态变化'],
      title: '营业状态变化',
      columns: ['区县', '网点名称', '旧状态', '新状态', '邮编'],
      row: (c) => [c.rec1.district, c.rec1.name]
        .concat(diffCells(c.details.status_old, c.details.status_new), [c.rec1.postcode]),
    },
    {
      cats: ['开办业务变化'],
      title: '开办业务变化',
      columns: ['区县', '网点名称', '旧业务', '新业务'],
      row: (c) => [c.rec1.district, c.rec1.name]
        .concat(diffCells(c.details.services_old, c.details.services_new)),
    },
    {
      cats: ['详情链接变化'],
      title: '详情链接变化',
      columns: ['区县', '网点名称', '旧链接', '新链接'],
      row: (c) => [c.rec1.district, c.rec1.name]
        .concat(diffCells(c.details.link_old, c.details.link_new)),
    },
  ];

  /** 变化类别在弹窗卡片里的呈现顺序与配色 */
  const INTELLIGENT_CARDS = [
    { key: '名称变化', color: '#0d6efd' },
    { key: '邮编变化', color: '#0d6efd' },
    { key: '地址变化', color: '#0d6efd' },
    { key: '区划变化', color: '#6f42c1', merge: ['区划变化(市)', '区划变化(区县)'] },
    { key: '营业状态变化', color: '#fa8c16' },
    { key: '开办业务变化', color: '#0d6efd' },
    { key: '详情链接变化', color: '#6c757d' },
  ];

  /**
   * 汇总卡片的条目：把所有源文件对的各类变化加起来。
   * 一项差异都没有时补「完全一致」的兜底卡片。
   */
  function intelligentCardItems(list) {
    const countCat = (cat) => list.reduce(
      (n, p) => n + (((p.summary || {}).byCategory || {})[cat] || 0), 0);
    const countSum = (key) => list.reduce((n, p) => n + ((p.summary || {})[key] || 0), 0);
    /** 条目顶层的计数字段（如 ignoredNew，不在 summary 里） */
    const countTop = (key) => list.reduce((n, p) => n + (p[key] || 0), 0);

    const items = [];
    for (const c of INTELLIGENT_CARDS) {
      const n = c.merge
        ? c.merge.reduce((sum, k) => sum + countCat(k), 0)
        : countCat(c.key);
      if (n) items.push({ label: c.key, value: n, color: c.color });
    }

    const added = countSum('new');
    const removed = countSum('removed');
    const blocks = countSum('blocks');
    const comprehensive = countSum('comprehensive');
    const ignoredNew = countTop('ignoredNew');
    if (added) items.push({ label: '疑似新增', value: added, color: '#28a745' });
    if (removed) items.push({ label: '疑似撤下', value: removed, color: '#fa8c16' });
    if (blocks) items.push({ label: '连续变化区块', value: blocks, color: '#6c757d' });
    if (comprehensive) items.push({ label: '⚠综合变化', value: comprehensive, color: '#d93026' });
    if (ignoredNew) items.push({ label: '已归档撤销(不计新增)', value: ignoredNew, color: '#6c757d' });

    if (!items.length) {
      items.push({ label: '两份数据完全一致', value: '✓', color: '#28a745' });
    }
    return items;
  }

  /**
   * 某个源文件对的判别明细：各类变化表 + 疑似新增/撤下 + 连续变化区块。
   * 每次调用都新建节点 —— makeSection 的 build 是惰性的，折叠时不建 DOM。
   */
  function buildIntelligentDetail(p) {
    const nodes = [];
    const changes = p.changes || [];

    // 明细被裁剪过时要说清楚，否则用户会以为变化只有这么多
    const note = (shown, total) => (shown < total
      ? `共 ${total} 条，此处只列前 ${shown} 条（完整内容见下方的报告全文）`
      : '');

    for (const view of INTELLIGENT_VIEWS) {
      let hit = changes.filter(
        (c) => (c.categories || []).some((cat) => view.cats.indexOf(cat) >= 0) &&
               (!view.match || view.match(c)));
      let paused = 0;
      let resumed = 0;
      let opened = 0;
      let openRemoved = 0;
      if (view.title === '营业状态变化') {
        // 同时改了地址等字段的网点仍会出现在其他表中。
        hit = hit.filter(({ details: { status_old: from, status_new: to } }) => {
          if ((from === '正常' || from === '假期营业') && to === '假期暂停') paused++;
          else if (from === '假期暂停' && to === '正常') resumed++;
          else if ((from === '正常' || from === '假期暂停') && to === '假期营业') opened++;
          else if (from === '假期营业' && to === '正常') openRemoved++;
          else return true;
          return false;
        });
        // 优先使用裁剪预览前的全量统计。
        paused = p.summary?.holidayPause ?? paused;
        resumed = p.summary?.holidayResume ?? resumed;
        opened = p.summary?.holidayOpen ?? opened;
        openRemoved = p.summary?.holidayOpenRemoved ?? openRemoved;
      }
      const holiday = paused + resumed + opened + openRemoved;
      if (!hit.length && !holiday) continue;

      const total = view.cats.reduce(
        (n, cat) => n + (((p.summary || {}).byCategory || {})[cat] || 0), 0);
      nodes.push(makeHeading(view.title));
      if (holiday) {
        const line = document.createElement('p');
        line.className = 'rm-footnote';
        const parts = [];
        if (paused || resumed) parts.push(`假期暂停 ${paused} · 假期恢复 ${resumed}`);
        if (opened || openRemoved) parts.push(`假期营业 ${opened} · 移除“假期营业”标注 ${openRemoved}`);
        line.textContent = parts.join(' · ');
        nodes.push(line);
      }
      if (!hit.length) continue;
      // noNote：本视图额外做了排除（如地市变化去掉已进区县视图的记录），
      // 行数少于类别总数不是裁剪，不该提示「只列前 N 条」
      nodes.push(makeTable(view.columns, hit.map(view.row),
        view.noNote ? '' : note(hit.length, total - holiday)));
    }

    // 疑似新增 / 疑似撤下。
    // unmatched 里的元素是 [行号, 记录] 二元组（与 crawler.py 的元组一致），取 [1]。
    const unmatchedTable = (title, list, total, rowCls) => {
      if (!list.length) return;
      nodes.push(makeHeading(title));
      nodes.push(makeTable(
        ['区县', '网点名称', '邮编'],
        list.map((u) => {
          const r = u[1] || {};
          return [r.district || r.city || '未知', r.name, r.postcode || ''];
        }),
        note(list.length, total),
        // 整行底色区分「这边多出来」与「这边少了」
        () => rowCls
      ));
    };
    unmatchedTable('疑似新增网点', p.unmatched1 || [], (p.summary || {}).new || 0, 'rm-row-added');
    unmatchedTable('疑似撤下网点', p.unmatched2 || [], (p.summary || {}).removed || 0, 'rm-row-removed');

    // 带「撤销」字样、已在 base_old 历史库里的记录不计入新增，但要把数量说清楚，
    // 否则用户会疑惑「output 里明明有这条，为什么新增里没有」。
    const ignoredNew = p.ignoredNew || 0;
    if (ignoredNew) {
      const noteEl = document.createElement('p');
      noteEl.className = 'rm-footnote';
      noteEl.textContent =
        `另有 ${ignoredNew} 条带「撤销」字样的记录已在 base_old 历史库中，` +
        '不计入新增网点。';
      nodes.push(noteEl);
    }

    // 连续变化区块
    const blocks = p.blocks || [];
    if (blocks.length) {
      nodes.push(makeHeading(`连续变化区块（${blocks.length} 个）`));
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        nodes.push(makeSection({
          badge: `#${i + 1}`,
          badgeClass: 'rm-badge-prov',
          title: `行 ${b.startLine + 2}–${b.endLine + 2}`,
          desc: b.district || '',
          open: false,
          build: () => {
            const inner = [];
            if ((b.fuzzyMatchesInBlock || []).length) {
              inner.push(makeHeading('疑似对应'));
              inner.push(makeTable(['旧名称', '新名称', '旧邮编', '新邮编'],
                b.fuzzyMatchesInBlock.map((f) => {
                  const oldRec = f[1] || {};
                  const newRec = f[0] || {};
                  return diffCells(oldRec.name, newRec.name).concat([
                    oldRec.postcode || '', newRec.postcode || '',
                  ]);
                })));
            }
            const onlyTable = (title, list, rowCls) => {
              if (!list.length) return;
              inner.push(makeHeading(title));
              inner.push(makeTable(['网点名称', '邮编'],
                list.map((u) => [(u[1] || {}).name, (u[1] || {}).postcode || '']),
                '', () => rowCls));
            };
            onlyTable('区块内新版独有', b.onlyIn1 || [], 'rm-row-added');
            onlyTable('区块内旧版独有', b.onlyIn2 || [], 'rm-row-removed');
            if ((b.changesInBlock || []).length) {
              inner.push(makeHeading('区块内已匹配变化'));
              inner.push(makeTable(['旧名称', '新名称'],
                b.changesInBlock.map((c) => diffCells(
                  (c.rec2 || {}).name, (c.rec1 || {}).name))));
            }
            if (!inner.length) {
              const p2 = document.createElement('p');
              p2.className = 'rm-footnote';
              p2.textContent = '该区块内没有可展开的明细。';
              inner.push(p2);
            }
            const box = document.createElement('div');
            for (const n of inner) box.appendChild(n);
            return box;
          },
        }));
      }
    }

    if (!nodes.length) {
      const p2 = document.createElement('p');
      p2.className = 'rm-footnote';
      p2.textContent = changes.length
        ? '本文件有差异，但没有可展示的明细。'
        : '✓ 两份数据完全一致，无任何差异。';
      nodes.push(p2);
    }

    const box = document.createElement('div');
    for (const n of nodes) box.appendChild(n);
    return box;
  }

  /** 一个文件对里总共多少处差异（⚠综合变化单列，区块是它的结果不重复计） */
  function intelligentDiffCount(p) {
    const s = p.summary || {};
    let n = (s.new || 0) + (s.removed || 0) + (s.comprehensive || 0);
    for (const k of Object.keys(s.byCategory || {})) n += s.byCategory[k];
    return n;
  }

  /** 该省的「邮政」「邮管」两个前缀。localeCompare 正好让 post… 排在 spb… 前 */
  function prefixesOfProvince(abbr, result) {
    const out = [];
    const add = (prefix) => {
      const m = /^(post|spb)(.+)$/.exec(String(prefix || ''));
      if (!m || m[2] !== abbr || out.indexOf(prefix) >= 0) return;
      out.push(prefix);
    };
    for (const p of result.pairs || []) add(p.prefix);
    for (const it of result.intelligent || []) add(it.prefix);
    return out.sort((a, b) => a.localeCompare(b));
  }

  /** 侧栏的省份条目，按省份表顺序排；每项带上「有几个文件、有没有差异」 */
  function compareProvinceOptions(result) {
    const abbrs = [];
    for (const p of result.pairs || []) {
      const m = /^(post|spb)(.+)$/.exec(String(p.prefix || ''));
      if (m && abbrs.indexOf(m[2]) < 0) abbrs.push(m[2]);
    }
    for (const it of result.intelligent || []) {
      const m = /^(post|spb)(.+)$/.exec(String(it.prefix || ''));
      if (m && abbrs.indexOf(m[2]) < 0) abbrs.push(m[2]);
    }

    const order = new Map(provinceList.map((p, i) => [p.abbr, i]));
    const rank = (a) => (order.has(a) ? order.get(a) : provinceList.length);
    abbrs.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

    return abbrs.map((abbr) => {
      const prefixes = prefixesOfProvince(abbr, result);
      const diffs = prefixes.reduce((n, prefix) => {
        const it = (result.intelligent || []).find((x) => x.prefix === prefix);
        return n + (it ? intelligentDiffCount(it) : 0);
      }, 0);
      return {
        value: abbr,        // makeSelector 读的是 value，写成 abbr 会让 option.value 变成 "undefined"
        label: `${provinceName(abbr)}（${prefixes.length} 个文件` +
               (diffs ? ` · ${diffs} 处差异` : ' · 一致') + '）',
        countText: diffs ? String(diffs) : '一致',
      };
    });
  }

  /** 单个文件的原始对比输出（csv-compare 的 stdout） */
  function buildCompareRawReport(pair, result) {
    if (pair.status === 'compared') {
      return makePre(pair.report || '（对比器无输出，说明两份文件内容一致）',
                     { path: result.reportPath });
    }
    const lines = [
      `output：${pair.outFile || '（无对应文件）'}`,
      `base  ：${pair.baseFile || '（无对应文件）'}`,
    ];
    if (pair.error) lines.push('', `错误：${pair.error}`);
    return makePre(lines.join('\n'));
  }

  /**
   * 单个文件的详情：智能判别在上、csv-compare 原始对比在下。
   * 先看「变了什么」，需要逐字核对时再往下看原始 diff。
   * @param {{noHead?: boolean}} [opts] noHead：外层已有标签页标出「邮政/邮管」时不再重复标题
   */
  function buildCompareFileDetail(prefix, result, opts) {
    const box = document.createElement('div');
    const intel = (result.intelligent || []).find((p) => p.prefix === prefix) || null;
    const pair = (result.pairs || []).find((p) => p.prefix === prefix) || null;
    const planRow = ((result.plan || {}).byPrefix || []).find((p) => p.prefix === prefix) || null;

    if (!(opts && opts.noHead)) {
      const head = document.createElement('div');
      head.className = 'rm-heading';
      head.textContent = prefixLabel(prefix);
      box.appendChild(head);
    }

    const files = pair ? [pair.outFile, pair.baseFile].filter(Boolean).join('  ⟷  ') : '';
    if (files) {
      const f = document.createElement('p');
      f.className = 'rm-footnote rm-fileline';
      f.textContent = files;
      box.appendChild(f);
    }

    // 这个文件在「确认更新 base」时会怎么变：当前库多少条、归档多少条
    if (planRow) {
      const pl = document.createElement('p');
      pl.className = 'rm-footnote';
      pl.textContent =
        `更新方案：当前库 ${planRow.current} 条` +
        (planRow.revoked ? ` · 已撤销不进库 ${planRow.revoked} 条` : '') +
        ` · 归档 更名 ${planRow.renamed} / 疑似撤下 ${planRow.removed}`;
      box.appendChild(pl);
    }

    if (intel) {
      box.appendChild(makeHeading('智能判别（语义级差异）'));
      box.appendChild(buildIntelligentDetail(intel));
    }
    if (pair) {
      const st = COMPARE_STATUS[pair.status] || { label: pair.status, cls: 'rm-badge-prov' };
      box.appendChild(makeHeading(`原始对比（csv-compare）· ${st.label}`));
      box.appendChild(buildCompareRawReport(pair, result));
    }
    return box;
  }

  /**
   * 选中某个省后的详情：该省的「邮政」「邮管」两个文件用标签页切换，
   * 避免两份长表上下堆叠。只有一个文件时直接展开，不套一层标签页。
   */
  function buildCompareProvinceDetail(abbr, result, opts) {
    const options = opts || {};
    const prefixes = prefixesOfProvince(abbr, result);
    if (!prefixes.length) {
      const none = document.createElement('p');
      none.className = 'rm-footnote';
      none.textContent = '该省没有可展示的文件对。';
      return none;
    }
    if (prefixes.length === 1) return buildCompareFileDetail(prefixes[0], result);

    // 初始标签沿用外部记录的来源选择（邮政 / 邮管），没有时退回第一个
    const activePrefix = options.source
      ? prefixes.filter((prefix) => String(prefix).indexOf(options.source) === 0)[0]
      : '';

    return makeTabs(prefixes.map((prefix) => {
      const m = /^(post|spb)/.exec(String(prefix || ''));
      return {
        key: prefix,
        label: m ? SOURCE_LABEL[m[1]] : prefix,
        build: () => buildCompareFileDetail(prefix, result, { noHead: true }),
      };
    }), {
      activeKey: activePrefix || prefixes[0],
      onChange(key) {
        const m = /^(post|spb)/.exec(String(key || ''));
        if (m && typeof options.onSourceChange === 'function') options.onSourceChange(m[1]);
      },
    });
  }

  /**
   * 「更新方案」标签页：确认更新 base 之后 base 会变成什么样。
   * 逐文件的归档明细来自主进程算好的 plan.byPrefix。
   */
  function buildComparePlanPanel(result) {
    const box = document.createElement('div');
    const plan = result.plan || null;

    if (!plan) {
      box.appendChild(makeHeading('更新方案'));
      const none = document.createElement('p');
      none.className = 'rm-footnote';
      none.textContent = '本次对比没有算出更新方案（主进程未返回 plan），无法预览 base 将怎么变。';
      box.appendChild(none);
      return box;
    }

    const cards = [
      { label: '写入当前库', value: plan.currentTotal, color: '#28a745' },
    ];
    if (plan.revokedTotal) {
      cards.push({ label: '已撤销(不进库)', value: plan.revokedTotal, color: '#d93026' });
    }
    cards.push({ label: 'base_old 归档', value: plan.archiveTotal, color: '#6c757d' });
    cards.push({ label: '本次新归档', value: plan.archiveAdded, color: '#6c757d' });
    box.appendChild(makeCards(cards));

    // ── 归档构成 ──
    box.appendChild(makeHeading('base_old 归档构成'));
    const reasons = Object.keys(plan.archiveByReason || {});
    if (reasons.length) {
      box.appendChild(makeTable(
        ['归档原因', '条数'],
        reasons.map((k) => [k, plan.archiveByReason[k]]),
        `归档文件共 ${plan.archiveTotal} 条，其中本次新增 ${plan.archiveAdded} 条` +
        (plan.archiveRestored ? `、移出 ${plan.archiveRestored} 条` : '') + '。'
      ));
    } else {
      const none = document.createElement('p');
      none.className = 'rm-footnote';
      none.textContent = '本次没有需要归档的记录（base_old 保持为空）。';
      box.appendChild(none);
    }

    // ── 逐文件方案 ──
    const byPrefix = plan.byPrefix || [];
    if (byPrefix.length) {
      box.appendChild(makeHeading('逐文件方案'));
      box.appendChild(makeTable(
        ['文件', '写入当前库', '已撤销', '更名归档', '疑似撤下'],
        byPrefix.map((r) => [
          prefixLabel(r.prefix), r.current, r.revoked, r.renamed, r.removed,
        ]),
        '「写入当前库」是覆盖 base 后的条数；已撤销的记录不进当前库；' +
        '更名归档 = 旧名称那条，疑似撤下 = output 里已消失的旧记录。'
      ));
    }

    return box;
  }

  /**
   * 「对比报告」标签页：左侧省份列表，右侧该省的判别明细；两份报告全文也挂在左栏底部。
   * 与横向对比一样按需构建：点过的省份缓存下来，来回切换不重建表格。
   */
  function buildCompareReportPanel(result) {
    const box = document.createElement('div');
    const intelList = Array.isArray(result.intelligent) ? result.intelligent : [];

    // 只统计「网点记录」层面的变化。文件层面的对比对数 / 新增文件 / 缺失文件
    // 不再占卡片：output、base 各有几个文件、哪边多出来已经在副标题和逐文件明细里，
    // 混在这排数字里会被读成网点数的增减。
    const cardsHost = document.createElement('div');
    box.appendChild(cardsHost);

    // ── 左栏选省、右栏看明细 ──
    const options = compareProvinceOptions(result);
    const workspace = document.createElement('div');
    workspace.className = 'rm-cmp-workspace';
    const nav = document.createElement('div');
    nav.className = 'rm-province-nav';
    const main = document.createElement('div');
    main.className = 'rm-cmp-main';
    workspace.appendChild(nav);
    workspace.appendChild(main);
    box.appendChild(workspace);

    // 报告条目用不会与省份缩写冲突的键
    const INTEL_REPORT = '\u0000intel';
    const FULL_REPORT = '\u0000full';
    const cache = new Map();
    /** 跨省共用的来源选择：切省不改邮政 / 邮管的标签选择 */
    let activeSource = 'post';
    /** 有标签页的省份 → 它的标签页元素，再次显示时用它同步到 activeSource */
    const sourceTabs = new Map();
    let activeBtn = null;

    function buildNode(key) {
      const node = document.createElement('div');
      if (key === INTEL_REPORT) {
        node.appendChild(makeHeading('智能判别报告全文'));
        node.appendChild(makePre(result.intelligentReportText || '（报告为空）',
                                 { path: result.intelligentReportPath }));
      } else if (key === FULL_REPORT) {
        node.appendChild(makeHeading('完整报告文本'));
        node.appendChild(makePre(result.reportText || '（报告为空）',
                                 { path: result.reportPath }));
      } else {
        node.appendChild(makeHeading(provinceName(key)));
        const detail = buildCompareProvinceDetail(key, result, {
          source: activeSource,
          onSourceChange(source) { activeSource = source; },
        });
        if (detail && typeof detail._select === 'function') sourceTabs.set(key, detail);
        node.appendChild(detail);
      }
      return node;
    }

    function show(key, btn) {
      // 与侧栏口径一致，合计本省邮政和邮管。报告全文显示全国合计。
      const scoped = key === INTEL_REPORT || key === FULL_REPORT
        ? intelList
        : intelList.filter((p) => p.prefix === 'post' + key || p.prefix === 'spb' + key);
      cardsHost.textContent = '';
      if (scoped.length) cardsHost.appendChild(makeCards(intelligentCardItems(scoped)));
      if (activeBtn) activeBtn.classList.remove('is-active');
      activeBtn = btn;
      if (btn) btn.classList.add('is-active');
      main.textContent = '';
      let node = cache.get(key);
      if (!node) {
        node = buildNode(key);
        cache.set(key, node);
      }
      main.appendChild(node);
      // 之前看过的省份：按当前来源选择切到对应的标签
      const tabs = sourceTabs.get(key);
      if (tabs) {
        const prefix = prefixesOfProvince(key, result)
          .filter((p) => String(p).indexOf(activeSource) === 0)[0];
        if (prefix && tabs._active() !== prefix) tabs._select(prefix);
      }
      main.scrollTop = 0;
    }

    for (const o of options) {
      const btn = makeNavItem(provinceName(o.value), o.countText, 'rm-badge-prov',
        () => show(o.value, btn));
      btn.title = o.label;
      nav.appendChild(btn);
    }

    // ── 报告全文：与省份之间用分隔线隔开 ──
    if (options.length) {
      const divider = document.createElement('div');
      divider.className = 'rm-nav-divider';
      nav.appendChild(divider);
    }
    if (intelList.length) {
      const btn = makeNavItem('智能判别报告', '', 'rm-badge-prov',
        () => show(INTEL_REPORT, btn));
      nav.appendChild(btn);
    }
    {
      const btn = makeNavItem('完整报告', '', 'rm-badge-prov',
        () => show(FULL_REPORT, btn));
      nav.appendChild(btn);
    }

    // 默认落在第一个省份；没有省份时看完整报告
    const firstBtn = nav.querySelector('.rm-bucket-item');
    if (firstBtn) firstBtn.click();

    return box;
  }

  /**
   * 智能比较报告弹窗。onApply 非空时提供「确认更新 base」按钮。
   *
   * 更新方案、对比报告、个人影响按需构建（见 makeTabs）。
   */
  function buildCompareSpec(result, onApply) {
    const tabs = [
      { key: 'plan', label: '更新方案', build: () => buildComparePlanPanel(result) },
      { key: 'report', label: '对比报告', build: () => buildCompareReportPanel(result) },
    ];
    if (result.impactBatch) {
      tabs.push({ key: 'impact', label: '影响我的收藏 · ' + result.impactBatch.rows.length,
        build: () => OfficeChangeView.report({ batch: result.impactBatch, close: closeReportModal }) });
    }
    const body = makeTabs(tabs);

    const buttons = [];
    if (onApply && result.canApply) {
      buttons.push({ label: '确认更新 base', primary: true, onClick: onApply });
    }

    return {
      title: '智能比较报告',
      subtitle:
        `output ${result.outputFileCount} 个文件 · base ${result.baseFileCount} 个文件` +
        (result.reportPath ? ` · 报告已存至 ${result.reportPath}` : '') +
        (result.intelligentReportPath ? ` · 智能判别报告已存至 ${result.intelligentReportPath}` : ''),
      body,
      buttons,
    };
  }

  // ============================================================
  // 初始化 / 对外接口
  // ============================================================

  // 首页和网点检索在用户首次进入数据抓取前也能打开变更记录。
  function openChanges(filter) {
    openReportModal({ title: '网点关注与变更记录',
      body: OfficeChangeView.report({ filter, close: closeReportModal }) });
  }
  $('btn-office-unread')?.addEventListener('click', () => openChanges('unread'));
  $('btn-office-watches')?.addEventListener('click', () => openChanges('manage'));
  $('btn-compare-impact')?.addEventListener('click', () => openChanges('all'));

  let inited = false;

  function init() {
    if (inited) return;
    inited = true;

    // 三个面板共用页面底部的一份运行日志，默认收起
    registerLog($('crawler-log'));

    bindCrawlPanel();
    bindComparePanel();
    bindCrossPanel();
    bindCrawlerSettings();

    // 设置先还原数值与数据来源；省份勾选等省份表加载回来再还原
    ensureSettings();
    syncCrawlForm();
    syncCrossForm();
  }

  /** 页面显示时调用：首次加载省份列表 */
  function refresh() {
    init();
    loadProvinces();
    if (provincesLoaded) renderSummaries();
  }

  /** 对比和确认仍需接收结果，以便完成参考库刷新和关注提醒。 */
  function suspend() {
    if (pollTimer && !['compare', 'apply-base'].includes(activeJob?.kind)) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    // 切走页面时报告弹窗与设置弹窗都不该留在屏幕上
    closeCrawlSettings(false);
    closeCrossSettings(false);
    closeReportModal();
  }

  window.CrawlerPage = {
    init,
    refresh,
    suspend,
    /** 是否有报告弹窗打开；app.js 的 Esc 处理据此决定是否继续隐藏页面 */
    closeReport: closeReportModal,
    /** 供调试：暴露内部函数 */
    _refreshReference: refreshReference,
    _buildCompareSpec: buildCompareSpec,
    _buildCrossSpec: buildCrossSpec,
  };
})();
