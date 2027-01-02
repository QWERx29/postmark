/**
 * 统计页 — 多图表数据看板
 * ==========================
 * 依赖: echarts (index.html 本地加载)
 *       RecordStore / MeterStore / MailStore / ReturnStore / PostmarkData
 *       WishStore / Profile（求戳进度卡片）
 *
 * 页面入口: 侧边栏「统计」(#btn-show-statistics)
 * 页面容器: #statistics-page
 * 由 app.js 在进入 / 离开页面时调用 show() / hide()，数据变化时调用 refresh()。
 *
 * 图表使用 ECharts 5，全部按需初始化；统计页按「总览 / 日戳与机戳 / 邮件与退信 / 分省」
 * 四个维度分页展示，只有进入页面后才创建实例，切换分页时再校正图表尺寸。
 * 分省页用下拉框选择省份，以 4 张省级图表 + 4 张明细表细化展示。
 */

const StatisticsPage = (function () {
  'use strict';

  const charts = {};
  let visible = false;
  let lastData = null;
  let selectedProvince = '';
  let activeStatTab = 'overview';

  /** 直辖市和港澳在参考数据里 cities 存的是区县，其余省份存的是地市 */
  const MUNICIPALITY_SHORT = new Set(['北京', '天津', '上海', '重庆', '香港', '澳门']);

  const PALETTE = [
    '#00991A', '#66bb6a', '#26a69a', '#42a5f5',
    '#ffa726', '#ab47bc', '#ef5350', '#8d6e63',
  ];

  const RECORD_STATUS = [
    { key: 'open',      label: '营业',     color: '#00991A' },
    { key: 'delivery',  label: '投递部',   color: '#5c6bc0' },
    { key: 'themed',    label: '主题邮局', color: '#26a69a' },
    { key: 'temporary', label: '临时邮局', color: '#ffa726' },
    { key: 'fake',      label: '假邮局',   color: '#8e24aa' },
    { key: 'closed',    label: '已撤销',   color: '#b0bec5' },
    { key: 'other',     label: '其他',     color: '#8d6e63' },
  ];
  const RECORD_STATUS_KEYS = new Set(RECORD_STATUS.map(s => s.key));

  const MAIL_STATUS = [
    { key: 'pending',   label: '待发', color: '#ffa726' },
    { key: 'transit',   label: '在途', color: '#42a5f5' },
    { key: 'delivered', label: '妥收', color: '#00991A' },
  ];

  /** 国际退信：按已填写的最远节点归入一个阶段，四段互斥 */
  const RETURN_STAGES = [
    { key: 'sent',     label: '发出', color: '#ffa726' },
    { key: 'arrived',  label: '到达', color: '#42a5f5' },
    { key: 'returned', label: '返回', color: '#ab47bc' },
    { key: 'received', label: '收到', color: '#00991A' },
  ];

  /** 求戳漏斗：顺序与 WishStore.STATUSES 一致，颜色沿用邮件状态那套黄 / 蓝 / 绿 / 灰 */
  const WISH_FUNNEL = [
    { key: 'todo',      label: '待寄', color: '#ffa726' },
    { key: 'sent',      label: '已寄', color: '#42a5f5' },
    { key: 'replied',   label: '已回', color: '#00991A' },
    { key: 'abandoned', label: '放弃', color: '#b0bec5' },
  ];

  // ============================================================
  // 基础工具
  // ============================================================
  function $(id) {
    return document.getElementById(id);
  }

  function clean(value) {
    return String(value == null ? '' : value).trim();
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function fmtNum(value) {
    const n = Number(value);
    if (!isFinite(n)) return '0';
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function setText(id, text) {
    const el = $(id);
    if (el) el.textContent = text;
  }

  function truncate(text, max) {
    const s = clean(text);
    if (s.length <= max) return s;
    return s.slice(0, Math.max(1, max - 1)) + '…';
  }

  /** 图表里用短省名：内蒙古自治区 → 内蒙古，北京市 → 北京 */
  function shortProvince(name) {
    const s = clean(name);
    if (!s || s === '未填写') return s;
    return s
      .replace(/壮族自治区$/, '')
      .replace(/回族自治区$/, '')
      .replace(/维吾尔自治区$/, '')
      .replace(/自治区$/, '')
      .replace(/特别行政区$/, '')
      .replace(/[省市]$/, '');
  }

  /**
   * 解析本应用里出现过的日期写法：
   *   日戳 / 机戳：YYYYMMDDHH、YYYY.MM.DD.HH、YYYY-MM-DD HH
   *   邮件 / 退信：YYYY-MM-DD
   * 无法识别时返回 null，不把脏数据算进时间序列。
   */
  function parseDate(value) {
    const s = clean(value);
    if (!s) return null;

    let y;
    let m;
    let d;
    let h = 0;
    let match = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})?$/);

    if (match) {
      y = Number(match[1]);
      m = Number(match[2]);
      d = Number(match[3]);
      h = match[4] ? Number(match[4]) : 0;
    } else {
      match = s.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[.\- T](\d{1,2}))?/);
      if (!match) return null;
      y = Number(match[1]);
      m = Number(match[2]);
      d = Number(match[3]);
      h = match[4] ? Number(match[4]) : 0;
    }

    if (m < 1 || m > 12 || d < 1 || d > 31 || h < 0 || h > 23) return null;

    const date = new Date(y, m - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
      return null;
    }

    return {
      y, m, d, h,
      dateKey: `${y}-${pad2(m)}-${pad2(d)}`,
      monthKey: `${y}-${pad2(m)}`,
    };
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  /** 一条记录里的日戳明细：{ number, material }；number 为空串表示「无戳号」 */
  function getRecordStampsDetailed(record) {
    if (typeof RecordStore !== 'undefined' && typeof RecordStore.getStamps === 'function') {
      return RecordStore.getStamps(record);
    }
    const raw = record && record.stampNumbers;
    const list = Array.isArray(raw) ? raw : (clean(raw) ? [raw] : []);
    return list
      .map(n => ({ number: clean(n), material: clean(record && record.material) }))
      .filter(s => s.number || s.material);
  }

  /** 一条记录里的戳号：去重；空白计为「无戳号」 */
  function getRecordStamps(record) {
    const labels = getRecordStampsDetailed(record).map(s => clean(s.number) || '无戳号');
    return Array.from(new Set(labels));
  }

  /** 国际退信当前阶段：取已填写的最远节点 */
  function returnStage(record) {
    if (parseDate(record && record.recoverDate)) return 'received';
    if (parseDate(record && record.returnDate)) return 'returned';
    if (parseDate(record && record.arriveDate)) return 'arrived';
    return 'sent';
  }

  function recordStatusKey(record) {
    return RECORD_STATUS_KEYS.has(record && record.status) ? record.status : 'other';
  }

  function recordStatusLabel(record) {
    const key = recordStatusKey(record);
    const item = RECORD_STATUS.find(s => s.key === key);
    return item ? item.label : '其他';
  }

  /** 日戳日期显示成 YYYY-MM-DD，无法解析时返回空串 */
  function dateOnly(value) {
    const dt = parseDate(value);
    return dt ? dt.dateKey : '';
  }

  function tableEmptyRow(colspan, text) {
    return `<tr><td colspan="${colspan}" class="stat-table-empty">${escapeHtml(text)}</td></tr>`;
  }

  /** 从最早的月份补到最晚的月份；超过 maxMonths 时只保留最近一段 */
  /** 从最早的月份补到最晚的月份；超过 maxMonths 时只保留最近一段 */
  function buildMonthRange(keys, maxMonths) {
    if (!keys.length) return [];
    const sorted = keys.slice().sort();
    const first = sorted[0].split('-').map(Number);
    const last = sorted[sorted.length - 1].split('-').map(Number);

    let y = first[0];
    let m = first[1];
    const endY = last[0];
    const endM = last[1];
    const out = [];

    while (y < endY || (y === endY && m <= endM)) {
      out.push(`${y}-${pad2(m)}`);
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    }

    return out.length > maxMonths ? out.slice(out.length - maxMonths) : out;
  }

  /** 固定生成截至当前月份的 count 个月；没有日期数据时返回空数组 */
  function buildCurrentMonthRange(keys, count) {
    if (!keys.length) return [];

    const now = new Date();
    let y = now.getFullYear();
    let m = now.getMonth() + 1 - (count - 1);
    while (m <= 0) {
      m += 12;
      y--;
    }

    const out = [];
    for (let i = 0; i < count; i++) {
      out.push(`${y}-${pad2(m)}`);
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    }
    return out;
  }

  function gradient(x1, y1, x2, y2, from, to) {
    if (typeof echarts === 'undefined' || !echarts.graphic) return to;
    return new echarts.graphic.LinearGradient(x1, y1, x2, y2, [
      { offset: 0, color: from },
      { offset: 1, color: to },
    ]);
  }

  function emptyOption(text) {
    return {
      title: {
        text,
        left: 'center',
        top: 'middle',
        textStyle: { color: ChartTheme.color('text5'), fontSize: 13, fontWeight: 'normal' },
      },
      xAxis: { show: false },
      yAxis: { show: false },
      series: [],
    };
  }

  // ============================================================
  // 读取各数据表（任一模块不可用时按空表处理）
  // ============================================================
  function getRecords() {
    try { return (typeof RecordStore !== 'undefined') ? RecordStore.getAll() : []; }
    catch (e) { return []; }
  }

  function getMeters() {
    try { return (typeof MeterStore !== 'undefined') ? MeterStore.getAll() : []; }
    catch (e) { return []; }
  }

  function getMails() {
    try { return (typeof MailStore !== 'undefined') ? MailStore.getAll() : []; }
    catch (e) { return []; }
  }

  /** 已自动清理的妥收邮件累计条数（只保留计数） */
  function getArchivedMailCount() {
    try {
      return (typeof MailStore !== 'undefined' && typeof MailStore.archivedCount === 'function')
        ? MailStore.archivedCount()
        : 0;
    } catch (e) { return 0; }
  }

  function getReturns() {
    try { return (typeof ReturnStore !== 'undefined') ? ReturnStore.getAll() : []; }
    catch (e) { return []; }
  }

  function getRanking() {
    try {
      return (typeof PostmarkData !== 'undefined' && typeof PostmarkData.getRanking === 'function')
        ? PostmarkData.getRanking()
        : [];
    } catch (e) {
      return [];
    }
  }

  // ============================================================
  // 汇总数据
  // ============================================================
  function collect() {
    const records = getRecords() || [];
    const meters = getMeters() || [];
    const mails = getMails() || [];
    const returns = getReturns() || [];
    const ranking = getRanking() || [];

    const provinceSet = new Set();
    const citySet = new Set();
    const districtSet = new Set();
    const provinceCount = new Map();
    const statusCount = new Map();
    const materialCount = new Map();
    const stampCount = new Map();
    const kindCount = new Map();
    const hourCount = new Array(24).fill(0);
    const dayCount = new Map();
    const monthRecordCount = new Map();
    const monthMeterCount = new Map();

    const meterProvinces = new Set();
    const meterModelCount = new Map();

    const mailStatusCount = new Map();
    const returnCountries = new Set();
    const returnStageCount = new Map();

    let photoTotal = 0;
    let photoRecords = 0;
    let photoUnlabeled = 0;
    let scenicTotal = 0;
    let scenicRecords = 0;
    let datedRecords = 0;
    let openRecords = 0;

    records.forEach((r) => {
      if (!r || typeof r !== 'object') return;

      const province = shortProvince(r.province) || '未填写';
      const city = clean(r.city);
      const district = clean(r.district);

      if (province !== '未填写') provinceSet.add(province);
      provinceCount.set(province, (provinceCount.get(province) || 0) + 1);
      if (city && province !== '未填写') citySet.add(`${province}|${city}`);
      if (district && province !== '未填写') {
        districtSet.add(city ? `${province}|${city}|${district}` : `${province}||${district}`);
      }

      const statusKey = RECORD_STATUS_KEYS.has(r.status) ? r.status : 'other';
      statusCount.set(statusKey, (statusCount.get(statusKey) || 0) + 1);
      // 与首页排名口径一致：完成率只统计状态为「营业」且填了省份的网点；
      // 假邮局虽然营业但不在参考库，不能进分子。
      if (r.status === 'open' && province !== '未填写') openRecords++;

      const photos = Array.isArray(r.photos) ? r.photos.filter(Boolean) : [];
      photoTotal += photos.length;
      if (photos.length) photoRecords++;
      // 戳种构成：按照片上标记的六类戳计数，没标记的单列一项
      photos.forEach((relPath) => {
        let kind = '';
        try {
          if (typeof PhotoKind !== 'undefined' && PhotoKind.idOf) {
            kind = PhotoKind.idOf(r.photoKinds, relPath) || '';
          }
        } catch (e) { kind = ''; }
        if (kind) kindCount.set(kind, (kindCount.get(kind) || 0) + 1);
        else photoUnlabeled++;
      });

      const scenic = Array.isArray(r.scenicNames) ? r.scenicNames.filter(Boolean) : [];
      scenicTotal += scenic.length;
      if (scenic.length) scenicRecords++;
    });

    // 新增按首次盖销归月；日历和小时分布展示实际盖销次数。
    const inventory = RecordStore.stampInventory(records);
    for (const stamp of inventory) {
      const label = stamp.number || '无戳号', material = stamp.material || '未填写';
      stampCount.set(label, (stampCount.get(label) || 0) + 1);
      materialCount.set(material, (materialCount.get(material) || 0) + 1);
      for (const value of stamp.cancelDates) {
        const dt = parseDate(value);
        if (!dt) continue;
        datedRecords++;
        if (value.length === 10) hourCount[dt.h]++;
        dayCount.set(dt.dateKey, (dayCount.get(dt.dateKey) || 0) + 1);
        if (value === stamp.first) monthRecordCount.set(dt.monthKey, (monthRecordCount.get(dt.monthKey) || 0) + 1);
      }
    }

    meters.forEach((m) => {
      if (!m || typeof m !== 'object') return;

      const province = clean(m.province);
      if (province) meterProvinces.add(province);

      const model = clean(m.meterModel) || '未填写';
      meterModelCount.set(model, (meterModelCount.get(model) || 0) + 1);

      const dt = parseDate(m.printDate);
      if (dt) {
        monthMeterCount.set(dt.monthKey, (monthMeterCount.get(dt.monthKey) || 0) + 1);
      }
    });

    mails.forEach((m) => {
      if (!m || typeof m !== 'object') return;
      const status = ['pending', 'transit', 'delivered'].includes(m.status) ? m.status : 'pending';
      mailStatusCount.set(status, (mailStatusCount.get(status) || 0) + 1);
    });

    returns.forEach((r) => {
      if (!r || typeof r !== 'object') return;
      const country = clean(r.countryZh) || clean(r.countryEn) || clean(r.countryCode) || '未填写';
      if (country !== '未填写') returnCountries.add(country);
      const stage = returnStage(r);
      returnStageCount.set(stage, (returnStageCount.get(stage) || 0) + 1);
    });

    const now = new Date();
    const thisMonth = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
    const monthAddedRecords = monthRecordCount.get(thisMonth) || 0;
    const monthAddedMeters = monthMeterCount.get(thisMonth) || 0;

    let totalPostal = 0;
    ranking.forEach((r) => {
      totalPostal += Number(r && r.total) || 0;
    });
    const coveragePct = totalPostal > 0
      ? Math.min(100, Math.round(openRecords / totalPostal * 1000) / 10)
      : 0;

    return {
      records, meters, mails, returns, ranking,
      provinceSet, citySet, districtSet,
      provinceCount, statusCount, materialCount, stampCount, kindCount,
      hourCount, dayCount, monthRecordCount, monthMeterCount,
      meterProvinces, meterModelCount,
      mailStatusCount, returnCountries, returnStageCount,
      photoTotal, photoRecords, photoUnlabeled, scenicTotal, scenicRecords,
      datedRecords, inventory,
      monthAddedRecords, monthAddedMeters,
      collectedOpen: openRecords, totalPostal, coveragePct,
    };
  }

  // ============================================================
  // 收集目标（本机保存）
  // ============================================================
  const GOALS_KEY = 'postmark_stats_goals';
  const goals = { annual: 0, monthly: 0 };

  function loadGoals() {
    try {
      const raw = window.PostmarkDB.getPref(GOALS_KEY);
      if (!raw) return;
      const obj = JSON.parse(raw);
      goals.annual = Math.max(0, Math.floor(Number(obj && obj.annual) || 0));
      goals.monthly = Math.max(0, Math.floor(Number(obj && obj.monthly) || 0));
    } catch (e) {
      goals.annual = 0;
      goals.monthly = 0;
    }
  }

  function saveGoals() {
    try {
      window.PostmarkDB.setPref(GOALS_KEY, JSON.stringify({ annual: goals.annual, monthly: goals.monthly }));
    } catch (e) { /* 隐私模式忽略 */ }
  }

  function yearRecordCount(data) {
    const year = String(new Date().getFullYear());
    let total = 0;
    data.monthRecordCount.forEach((value, key) => {
      if (String(key).slice(0, 4) === year) total += Number(value) || 0;
    });
    return total;
  }

  function currentMonthRecordCount(data) {
    const now = new Date();
    return data.monthRecordCount.get(`${now.getFullYear()}-${pad2(now.getMonth() + 1)}`) || 0;
  }

  function setGoalProgress(barId, textId, value, goal) {
    const pct = goal > 0 ? Math.min(100, Math.round(value / goal * 1000) / 10) : 0;
    const bar = $(barId);
    if (bar) {
      bar.style.width = `${pct}%`;
      bar.classList.toggle('is-full', goal > 0 && value >= goal);
    }
    setText(textId, goal > 0
      ? `${fmtNum(value)} / ${fmtNum(goal)} · ${pct}%`
      : `${fmtNum(value)} 把 · 未设置目标`);
  }

  function renderGoals(data) {
    const annualInput = $('stat-goal-annual');
    const monthlyInput = $('stat-goal-monthly');
    // 用户正在输入时不要抢回焦点 / 覆盖值
    if (annualInput && document.activeElement !== annualInput) {
      annualInput.value = goals.annual > 0 ? String(goals.annual) : '';
    }
    if (monthlyInput && document.activeElement !== monthlyInput) {
      monthlyInput.value = goals.monthly > 0 ? String(goals.monthly) : '';
    }

    setGoalProgress('stat-goal-annual-bar', 'stat-goal-annual-text', yearRecordCount(data), goals.annual);
    setGoalProgress('stat-goal-monthly-bar', 'stat-goal-monthly-text', currentMonthRecordCount(data), goals.monthly);
    setText('stat-goal-note', '按首次盖销统计新增日戳把数 · 目标只保存在本机');
  }

  // 分页 → 图表 key（「导出 PNG」按当前分页逐张取）
  const PANEL_CHART_KEYS = {
    overview: ['province', 'trend', 'calendar'],
    postmark: ['status', 'material', 'kinds', 'stamp', 'hour', 'gauge', 'meter'],
    mail: ['mail', 'return'],
    province: ['prov-district', 'prov-trend', 'prov-status', 'prov-stamp'],
  };

  // ============================================================
  // 图表 PNG 导出
  // ============================================================
  async function exportActiveCharts() {
    const keys = PANEL_CHART_KEYS[activeStatTab] || [];
    const list = keys
      .map((key) => ({ key, chart: charts[key] }))
      .filter((item) => item.chart && !item.chart.isDisposed());

    if (!list.length) {
      if (typeof Dialog !== 'undefined') Dialog.alert('当前分页没有可导出的图表。');
      return;
    }

    const now = new Date();
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
    const destination = await ExportUtils.chooseDestination(list.length + ' 张图表');
    if (!['save', 'download'].includes(destination)) return;
    let saved = 0;
    for (const item of list) {
      try {
        const url = item.chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#fff' });
        const filename = `统计-${activeStatTab}-${stamp}-${item.key}.png`;

        const blob = await (await fetch(url)).blob();
        if (await ExportUtils.downloadBlob(blob, filename, destination)) saved++;
        if (destination === 'download') await new Promise(resolve => setTimeout(resolve, 350));
      } catch (e) {
        console.warn('[Statistics] 导出图表失败:', e);
      }
    }
    if (destination === 'save') await Dialog.alert(`已保存 ${saved}/${list.length} 张图表到数据目录的 exports 文件夹。`);
  }

  // ============================================================
  // 概览卡片
  // ============================================================
  function renderKpi(data) {
    setText('stat-kpi-records', fmtNum(data.records.length));
    setText('stat-kpi-records-sub',
      `共 ${fmtNum(data.inventory.length)} 把 · 本月新增 ${fmtNum(data.monthAddedRecords)} 把 · 日期待补 ${data.inventory.filter(s => !s.first).length} 把`);

    setText('stat-kpi-provinces', fmtNum(data.provinceSet.size));
    setText('stat-kpi-coverage-sub',
      `市 ${fmtNum(data.citySet.size)} · 县 ${fmtNum(data.districtSet.size)}`);

    setText('stat-kpi-rate', `${data.coveragePct}%`);
    setText('stat-kpi-rate-sub', data.totalPostal > 0
      ? `营业中 ${fmtNum(data.collectedOpen)} / 网点 ${fmtNum(data.totalPostal)}`
      : '参考库尚未导入');

    setText('stat-kpi-meters', fmtNum(data.meters.length));
    setText('stat-kpi-meters-sub',
      `覆盖 ${fmtNum(data.meterProvinces.size)} 省 · 本月打印 +${fmtNum(data.monthAddedMeters)}`);

    setText('stat-kpi-photos', fmtNum(data.photoTotal));
    setText('stat-kpi-photos-sub', `来自 ${fmtNum(data.photoRecords)} 条记录`);

    const pending = data.mailStatusCount.get('pending') || 0;
    const transit = data.mailStatusCount.get('transit') || 0;
    const delivered = data.mailStatusCount.get('delivered') || 0;
    const archivedMails = getArchivedMailCount();
    setText('stat-kpi-mails', fmtNum(data.mails.length));
    setText('stat-kpi-mails-sub',
      `待发 ${fmtNum(pending)} · 在途 ${fmtNum(transit)} · 妥收 ${fmtNum(delivered)}`
      + (archivedMails > 0 ? ` · 已清理 ${fmtNum(archivedMails)}` : ''));

    // 寄达 / 返回 / 收到：按「该时间已填」计件 —— 一件寄达过就算寄达，
    // 不因后来又收回而不计（环形图是「当前所处阶段」，两处口径不同，见副标题 title）
    let arrivedReturns = 0;
    let returnedReturns = 0;
    let receivedReturns = 0;
    data.returns.forEach((r) => {
      if (!r || typeof r !== 'object') return;
      if (parseDate(r.arriveDate)) arrivedReturns++;
      if (parseDate(r.returnDate)) returnedReturns++;
      if (parseDate(r.recoverDate)) receivedReturns++;
    });
    setText('stat-kpi-returns', fmtNum(data.returns.length));
    setText('stat-kpi-returns-sub',
      `寄达 ${fmtNum(arrivedReturns)} · 返回 ${fmtNum(returnedReturns)} · 收到 ${fmtNum(receivedReturns)} 件 · 涉及 ${fmtNum(data.returnCountries.size)} 个国家/地区`);
    const returnSub = $('stat-kpi-returns-sub');
    if (returnSub) {
      returnSub.title = '寄达 / 返回 / 收到 按「已填该时间」计件；右侧环形图按「最远已填节点」分段';
    }

    setText('stat-kpi-scenic', fmtNum(data.scenicTotal));
    setText('stat-kpi-scenic-sub', `来自 ${fmtNum(data.scenicRecords)} 条记录`);
  }

  // ============================================================
  // 省份收集排行（横向柱状图）
  // ============================================================
  function renderProvince(data) {
    // 记录里可能混用「北京市 / 北京」，先按短省名合并再排行
    const aggregated = new Map();
    data.provinceCount.forEach((count, name) => {
      const short = shortProvince(name);
      if (!short) return;
      aggregated.set(short, (aggregated.get(short) || 0) + count);
    });

    const entries = Array.from(aggregated.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15);

    setText('stat-province-note', entries.length
      ? `Top ${entries.length} · 共 ${fmtNum(data.records.length)} 条（全部状态）`
      : '');

    if (!entries.length) {
      setChart('province', emptyOption('暂无日戳记录'));
      return;
    }

    const names = entries.map(e => e[0]).reverse();
    const values = entries.map(e => e[1]).reverse();
    const max = Math.max(...values, 1);

    setChart('province', {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        renderMode: 'richText',
        confine: true,
      },
      grid: { left: 96, right: 56, top: 10, bottom: 18 },
      xAxis: {
        type: 'value',
        min: 0,
        max: Math.max(1, Math.ceil(max * 1.18)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: ChartTheme.color('text5'), fontSize: 11 },
        splitLine: { lineStyle: { color: ChartTheme.color('split') } },
      },
      yAxis: {
        type: 'category',
        data: names,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: ChartTheme.color('text2'),
          fontSize: 12,
          formatter: (v) => truncate(v, 8),
        },
      },
      series: [{
        name: '收集数量',
        type: 'bar',
        data: values,
        barMaxWidth: 16,
        itemStyle: {
          borderRadius: [0, 4, 4, 0],
          color: gradient(0, 0, 1, 0, '#66bb6a', '#00991A'),
        },
        label: {
          show: true,
          position: 'right',
          color: ChartTheme.color('text3'),
          fontSize: 11,
        },
      }],
    });
  }

  // ============================================================
  // 采集趋势（折线 / 面积图）
  // ============================================================
  function renderTrend(data) {
    const keys = Array.from(new Set([
      ...data.monthRecordCount.keys(),
      ...data.monthMeterCount.keys(),
    ])).sort();

    if (!keys.length) {
      setText('stat-trend-note', '');
      setChart('trend', emptyOption('暂无可用的日期数据'));
      return;
    }

    const range = buildMonthRange(keys, 36);
    setText('stat-trend-note', `按首次盖销 / 打印月份 · ${range.length} 个月`);

    const labels = range.map(k => k.slice(2).replace('-', '/'));
    const recordSeries = range.map(k => data.monthRecordCount.get(k) || 0);
    const meterSeries = range.map(k => data.monthMeterCount.get(k) || 0);
    const monthlyGoal = Number(goals.monthly) || 0;

    const recordLine = {
      name: '新增日戳',
      type: 'line',
      smooth: true,
      symbol: 'circle',
      symbolSize: 5,
      data: recordSeries,
      lineStyle: { width: 2, color: '#00991A' },
      itemStyle: { color: '#00991A' },
      areaStyle: {
        color: gradient(0, 0, 0, 1, 'rgba(0,153,26,.20)', 'rgba(0,153,26,0)'),
      },
    };
    if (monthlyGoal > 0) {
      recordLine.markLine = {
        silent: true,
        symbol: 'none',
        label: {
          formatter: `月目标 ${monthlyGoal}`,
          position: 'insideEndTop',
          color: '#ef5350',
          fontSize: 10,
        },
        lineStyle: { color: '#ef5350', type: 'dashed', width: 1 },
        data: [{ yAxis: monthlyGoal }],
      };
    }

    setChart('trend', {
      tooltip: { trigger: 'axis', renderMode: 'richText', confine: true },
      legend: {
        data: ['新增日戳', '邮资机戳'],
        right: 4,
        top: 0,
        itemWidth: 12,
        itemHeight: 8,
        textStyle: { color: ChartTheme.color('text3'), fontSize: 11 },
      },
      grid: { left: 42, right: 18, top: 34, bottom: range.length > 18 ? 48 : 30 },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: labels,
        axisLine: { lineStyle: { color: ChartTheme.color('axis') } },
        axisTick: { show: false },
        axisLabel: {
          color: ChartTheme.color('text5'),
          fontSize: 10,
          rotate: range.length > 18 ? 35 : 0,
        },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: ChartTheme.color('text5'), fontSize: 11 },
        splitLine: { lineStyle: { color: ChartTheme.color('split') } },
      },
      series: [
        recordLine,
        {
          name: '邮资机戳',
          type: 'line',
          smooth: true,
          symbol: 'circle',
          symbolSize: 5,
          data: meterSeries,
          lineStyle: { width: 2, color: '#42a5f5' },
          itemStyle: { color: '#42a5f5' },
          areaStyle: {
            color: gradient(0, 0, 0, 1, 'rgba(66,165,245,.18)', 'rgba(66,165,245,0)'),
          },
        },
      ],
    });
  }

  // ============================================================
  // 采集日历（日历热力图）
  // ============================================================
  function renderCalendar(data) {
    const select = $('stat-calendar-year');
    const years = Array.from(new Set(
      Array.from(data.dayCount.keys()).map(key => Number(key.slice(0, 4)))
    )).sort((a, b) => b - a);
    if (!years.length) years.push(new Date().getFullYear());

    const previous = select ? Number(select.value) : 0;
    const year = years.includes(previous) ? previous : years[0];

    if (select) {
      select.innerHTML = years.map(y => `<option value="${y}">${y} 年</option>`).join('');
      select.value = String(year);
    }

    const active = new Set(), prior = new Set();
    let stamps = 0, added = 0;
    for (const item of data.inventory) {
      if (!item.first) continue;
      const named = item.r.province && item.r.postOffice;
      if (named && Number(item.first.slice(0,4)) < year) prior.add(item.office);
      if (!item.cancelDates.some(d => d.startsWith(String(year)))) continue;
      stamps++;
      if (named) active.add(item.office);
      if (item.first.startsWith(String(year))) added++;
    }
    const revisited = [...active].filter(key => prior.has(key)).length;
    setText('stat-calendar-note', '日戳 ' + fmtNum(stamps) + ' 把（新增 ' + fmtNum(added)
      + '） · 网点 ' + fmtNum(active.size) + ' 个（新增 ' + fmtNum(active.size - revisited) + '，重访 ' + fmtNum(revisited) + '）');

    const points = [];
    data.dayCount.forEach((count, key) => {
      if (key.slice(0, 4) === String(year)) points.push([key, count]);
    });
    points.sort((a, b) => a[0].localeCompare(b[0]));

    if (!points.length) {
      setChart('calendar', emptyOption(`${year} 年暂无采集记录`));
      return;
    }

    const max = Math.max(...points.map(p => p[1]), 1);

    setChart('calendar', {
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        confine: true,
        formatter: (p) => `${p.value[0]} 盖销 ${p.value[1]} 次`,
      },
      visualMap: {
        min: 0,
        max,
        calculable: false,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        text: ['多', '少'],
        textStyle: { color: ChartTheme.color('text5'), fontSize: 10 },
        inRange: {
          color: ChartTheme.isDark()
            ? ['#1a2b1f', '#245c33', '#2f8a45', '#35c759', '#63d980']
            : ['#eef7ee', '#c8e6c9', '#81c784', '#4caf50', '#1b5e20'],
        },
      },
      calendar: {
        top: 42,
        left: 44,
        right: 18,
        bottom: 42,
        range: String(year),
        cellSize: ['auto', 13],
        orient: 'horizontal',
        dayLabel: { firstDay: 1, nameMap: 'ZH', color: ChartTheme.color('text5'), fontSize: 10 },
        monthLabel: { nameMap: 'ZH', color: ChartTheme.color('text3'), fontSize: 11 },
        yearLabel: { show: false },
        itemStyle: { color: ChartTheme.color('surface2'), borderWidth: 0 },
        splitLine: { show: false },
      },
      series: [{
        type: 'heatmap',
        coordinateSystem: 'calendar',
        data: points,
        itemStyle: { borderRadius: 2 },
        emphasis: {
          itemStyle: { shadowBlur: 6, shadowColor: 'rgba(0,0,0,.25)' },
        },
      }],
    });
  }

  // ============================================================
  // 邮局类型/状态构成（环形图）
  // ============================================================
  function renderStatus(data) {
    const items = RECORD_STATUS
      .map(s => ({
        name: s.label,
        value: data.statusCount.get(s.key) || 0,
        itemStyle: { color: s.color },
      }))
      .filter(d => d.value > 0);

    setText('stat-status-note', `共 ${fmtNum(data.records.length)} 条`);

    if (!items.length) {
      setChart('status', emptyOption('暂无日戳记录'));
      return;
    }

    const total = items.reduce((sum, d) => sum + d.value, 0);

    setChart('status', {
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        confine: true,
        formatter: '{b}: {c} 条 ({d}%)',
      },
      title: {
        text: fmtNum(total),
        subtext: '条记录',
        left: 'center',
        top: '34%',
        textAlign: 'center',
        textStyle: { fontSize: 22, color: ChartTheme.color('text'), fontWeight: 700 },
        subtextStyle: { fontSize: 11, color: ChartTheme.color('text5') },
      },
      legend: {
        bottom: 0,
        left: 'center',
        type: 'scroll',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: ChartTheme.color('text3'), fontSize: 11 },
      },
      series: [{
        type: 'pie',
        radius: ['44%', '66%'],
        center: ['50%', '44%'],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: ChartTheme.color('border'), borderWidth: 2 },
        label: { color: ChartTheme.color('text3'), fontSize: 11, formatter: '{b}\n{c}' },
        labelLine: { length: 8, length2: 8, lineStyle: { color: ChartTheme.color('axis') } },
        data: items,
      }],
    });
  }

  // ============================================================
  // 材质分布（玫瑰图）
  // ============================================================
  function renderMaterial(data) {
    const entries = Array.from(data.materialCount.entries())
      .sort((a, b) => b[1] - a[1]);

    setText('stat-material-note', entries.length ? `${entries.length} 类 · 按日戳把数` : '');

    if (!entries.length) {
      setChart('material', emptyOption('暂无材质数据'));
      return;
    }

    const items = entries.map(([name, value], index) => ({
      name,
      value,
      itemStyle: { color: PALETTE[index % PALETTE.length] },
    }));

    setChart('material', {
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        confine: true,
        formatter: '{b}: {c} 把 ({d}%)',
      },
      legend: {
        bottom: 0,
        left: 'center',
        type: 'scroll',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: ChartTheme.color('text3'), fontSize: 11 },
      },
      series: [{
        type: 'pie',
        radius: ['20%', '64%'],
        center: ['50%', '44%'],
        roseType: 'radius',
        avoidLabelOverlap: true,
        itemStyle: { borderColor: ChartTheme.color('border'), borderWidth: 2, borderRadius: 4 },
        label: { show: false },
        labelLine: { show: false },
        emphasis: {
          label: { show: true, color: ChartTheme.color('text'), fontSize: 12, fontWeight: 600, formatter: '{b}\n{c}' },
        },
        data: items,
      }],
    });
  }

  // ============================================================
  // 戳种构成（六类戳环形图）
  // ============================================================
  function renderKinds(data) {
    const kinds = (typeof PhotoKind !== 'undefined' && Array.isArray(PhotoKind.KINDS))
      ? PhotoKind.KINDS
      : [];

    const items = kinds
      .map(kind => ({
        name: kind.short,
        value: data.kindCount.get(kind.id) || 0,
        itemStyle: { color: kind.color },
      }))
      .filter(d => d.value > 0);

    if (data.photoUnlabeled > 0) {
      items.push({
        name: '未标记',
        value: data.photoUnlabeled,
        itemStyle: { color: '#b0bec5' },
      });
    }

    const total = items.reduce((sum, d) => sum + d.value, 0);
    setText('stat-kinds-note', total ? `按邮戳图片 · ${fmtNum(total)} 张` : '');

    if (!total) {
      setChart('kinds', emptyOption('还没有邮戳图片'));
      return;
    }

    setChart('kinds', {
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        confine: true,
        formatter: '{b}: {c} 张 ({d}%)',
      },
      title: {
        text: fmtNum(total),
        subtext: '张图片',
        left: 'center',
        top: '34%',
        textAlign: 'center',
        textStyle: { fontSize: 22, color: ChartTheme.color('text'), fontWeight: 700 },
        subtextStyle: { fontSize: 11, color: ChartTheme.color('text5') },
      },
      legend: {
        bottom: 0,
        left: 'center',
        type: 'scroll',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: ChartTheme.color('text3'), fontSize: 11 },
      },
      series: [{
        type: 'pie',
        radius: ['44%', '66%'],
        center: ['50%', '44%'],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: ChartTheme.color('border'), borderWidth: 2 },
        label: { color: ChartTheme.color('text3'), fontSize: 11, formatter: '{b}\n{c}' },
        labelLine: { length: 8, length2: 8, lineStyle: { color: ChartTheme.color('axis') } },
        data: items,
      }],
    });
  }

  // ============================================================
  // 戳号使用频次（横向柱状图）
  // ============================================================
  function renderStamp(data) {
    const entries = Array.from(data.stampCount.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12);

    setText('stat-stamp-note', entries.length
      ? `Top ${entries.length} · 空白计为「无戳号」`
      : '');

    if (!entries.length) {
      setChart('stamp', emptyOption('暂无日戳记录'));
      return;
    }

    const names = entries.map(e => e[0]).reverse();
    const values = entries.map(e => e[1]).reverse();
    const max = Math.max(...values, 1);

    setChart('stamp', {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        renderMode: 'richText',
        confine: true,
      },
      grid: { left: 96, right: 56, top: 10, bottom: 18 },
      xAxis: {
        type: 'value',
        min: 0,
        max: Math.max(1, Math.ceil(max * 1.18)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: ChartTheme.color('text5'), fontSize: 11 },
        splitLine: { lineStyle: { color: ChartTheme.color('split') } },
      },
      yAxis: {
        type: 'category',
        data: names,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: ChartTheme.color('text2'),
          fontSize: 12,
          formatter: (v) => truncate(v, 10),
        },
      },
      series: [{
        name: '记录数',
        type: 'bar',
        data: values,
        barMaxWidth: 14,
        itemStyle: {
          borderRadius: [0, 4, 4, 0],
          color: gradient(0, 0, 1, 0, '#b39ddb', '#6a1b9a'),
        },
        label: { show: true, position: 'right', color: ChartTheme.color('text3'), fontSize: 11 },
      }],
    });
  }

  // ============================================================
  // 采集时段分布（柱状图）
  // ============================================================
  function renderHour(data) {
    const timed = data.hourCount.reduce((n,v) => n+v, 0);
    setText('stat-hour-note', '有小时 ' + fmtNum(timed) + ' 次 · 无小时 ' + fmtNum(data.datedRecords - timed) + ' 次');

    if (!timed) {
      setChart('hour', emptyOption('暂无注明盖销小时的日戳'));
      return;
    }

    setChart('hour', {
      tooltip: {
        trigger: 'axis',
        renderMode: 'richText',
        confine: true,
        formatter: (params) => {
          const p = params && params[0];
          if (!p) return '';
          return `${String(p.axisValue).padStart(2, '0')}:00 盖销 ${p.value} 次`;
        },
      },
      grid: { left: 38, right: 16, top: 16, bottom: 26 },
      xAxis: {
        type: 'category',
        data: Array.from({ length: 24 }, (_, i) => String(i)),
        axisLine: { lineStyle: { color: ChartTheme.color('axis') } },
        axisTick: { show: false },
        axisLabel: { color: ChartTheme.color('text5'), fontSize: 10, interval: 2 },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: ChartTheme.color('text5'), fontSize: 11 },
        splitLine: { lineStyle: { color: ChartTheme.color('split') } },
      },
      series: [{
        name: '采集数量',
        type: 'bar',
        data: data.hourCount,
        barMaxWidth: 18,
        itemStyle: {
          borderRadius: [3, 3, 0, 0],
          color: gradient(0, 0, 0, 1, '#26a69a', '#00991A'),
        },
      }],
    });
  }

  // ============================================================
  // 全国网点覆盖率（仪表盘）
  // ============================================================
  function renderGauge(data) {
    setText('stat-gauge-note', data.totalPostal > 0
      ? `营业中 ${fmtNum(data.collectedOpen)} / ${fmtNum(data.totalPostal)}`
      : '参考库尚未导入');

    setChart('gauge', {
      series: [{
        type: 'gauge',
        startAngle: 210,
        endAngle: -30,
        min: 0,
        max: 100,
        progress: {
          show: true,
          width: 14,
          itemStyle: { color: '#00991A' },
        },
        axisLine: {
          lineStyle: { width: 14, color: [[1, ChartTheme.color('split')]] },
        },
        pointer: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        anchor: { show: false },
        title: {
          show: true,
          offsetCenter: [0, '42%'],
          fontSize: 12,
          color: ChartTheme.color('text5'),
        },
        detail: {
          valueAnimation: true,
          offsetCenter: [0, '6%'],
          fontSize: 30,
          fontWeight: 700,
          color: ChartTheme.color('text'),
          formatter: (value) => `${value}%`,
        },
        data: [{ value: data.coveragePct, name: '全国网点覆盖率' }],
      }],
    });
  }

  // ============================================================
  // 邮件状态（环形图）
  // ============================================================
  function renderMail(data) {
    const total = data.mails.length;
    const archivedMails = getArchivedMailCount();
    setText('stat-mail-note', `共 ${fmtNum(total)} 件`
      + (archivedMails > 0 ? ` · 已自动清理 ${fmtNum(archivedMails)} 件` : ''));

    const items = MAIL_STATUS
      .map(s => ({
        name: s.label,
        value: data.mailStatusCount.get(s.key) || 0,
        itemStyle: { color: s.color },
      }))
      .filter(d => d.value > 0);

    if (!items.length) {
      setChart('mail', emptyOption('暂无邮件记录'));
      return;
    }

    setChart('mail', {
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        confine: true,
        formatter: '{b}: {c} 件 ({d}%)',
      },
      title: {
        text: fmtNum(total),
        subtext: '件邮件',
        left: 'center',
        top: '34%',
        textAlign: 'center',
        textStyle: { fontSize: 22, color: ChartTheme.color('text'), fontWeight: 700 },
        subtextStyle: { fontSize: 11, color: ChartTheme.color('text5') },
      },
      legend: {
        bottom: 0,
        left: 'center',
        type: 'scroll',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: ChartTheme.color('text3'), fontSize: 11 },
      },
      series: [{
        type: 'pie',
        radius: ['44%', '66%'],
        center: ['50%', '44%'],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: ChartTheme.color('border'), borderWidth: 2 },
        label: { color: ChartTheme.color('text3'), fontSize: 11, formatter: '{b}\n{c}' },
        labelLine: { length: 8, length2: 8, lineStyle: { color: ChartTheme.color('axis') } },
        data: items,
      }],
    });
  }

  // ============================================================
  // 国际退信进度（环形图：发出 / 到达 / 返回 / 收到）
  // ============================================================
  function renderReturn(data) {
    const total = data.returns.length;
    setText('stat-return-note', total
      ? `按最远已填节点 · 共 ${fmtNum(total)} 件`
      : '');

    const items = RETURN_STAGES
      .map(s => ({
        name: s.label,
        value: data.returnStageCount.get(s.key) || 0,
        itemStyle: { color: s.color },
      }))
      .filter(d => d.value > 0);
    const stagedTotal = items.reduce((sum, d) => sum + d.value, 0);

    if (!stagedTotal) {
      setChart('return', emptyOption('暂无国际退信记录'));
      return;
    }

    setChart('return', {
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        confine: true,
        formatter: '{b}: {c} 件 ({d}%)',
      },
      title: {
        text: fmtNum(stagedTotal),
        subtext: '件退信',
        left: 'center',
        top: '34%',
        textAlign: 'center',
        textStyle: { fontSize: 22, color: ChartTheme.color('text'), fontWeight: 700 },
        subtextStyle: { fontSize: 11, color: ChartTheme.color('text5') },
      },
      legend: {
        bottom: 0,
        left: 'center',
        type: 'scroll',
        data: RETURN_STAGES.map(s => s.label),
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: ChartTheme.color('text3'), fontSize: 11 },
      },
      series: [{
        type: 'pie',
        radius: ['44%', '66%'],
        center: ['50%', '44%'],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: ChartTheme.color('border'), borderWidth: 2 },
        label: { color: ChartTheme.color('text3'), fontSize: 11, formatter: '{b}\n{c}' },
        labelLine: { length: 8, length2: 8, lineStyle: { color: ChartTheme.color('axis') } },
        data: items,
      }],
    });
  }

  // ============================================================
  // 邮资机型号 Top 10（横向柱状图）
  // ============================================================
  function renderMeter(data) {
    const entries = Array.from(data.meterModelCount.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);

    setText('stat-meter-note', `共 ${fmtNum(data.meters.length)} 条`);

    if (!entries.length) {
      setChart('meter', emptyOption('暂无邮资机戳记录'));
      return;
    }

    const names = entries.map(e => e[0]).reverse();
    const values = entries.map(e => e[1]).reverse();
    const max = Math.max(...values, 1);

    setChart('meter', {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        renderMode: 'richText',
        confine: true,
      },
      grid: { left: 124, right: 46, top: 10, bottom: 18 },
      xAxis: {
        type: 'value',
        min: 0,
        max: Math.max(1, Math.ceil(max * 1.18)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: ChartTheme.color('text5'), fontSize: 11 },
        splitLine: { lineStyle: { color: ChartTheme.color('split') } },
      },
      yAxis: {
        type: 'category',
        data: names,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: ChartTheme.color('text2'),
          fontSize: 12,
          formatter: (v) => truncate(v, 10),
        },
      },
      series: [{
        name: '机戳数量',
        type: 'bar',
        data: values,
        barMaxWidth: 14,
        itemStyle: {
          borderRadius: [0, 4, 4, 0],
          color: gradient(0, 0, 1, 0, '#64b5f6', '#1976d2'),
        },
        label: { show: true, position: 'right', color: ChartTheme.color('text3'), fontSize: 11 },
      }],
    });
  }

  // ============================================================
  // 分省数据（下拉选择省份；图表 + 明细表）
  // ============================================================
  function findProvinceByShort(shortName) {
    try {
      if (typeof PostmarkData !== 'undefined' && typeof PostmarkData.getAllProvinces === 'function') {
        return (PostmarkData.getAllProvinces() || [])
          .find(p => shortProvince(p.name) === shortName) || null;
      }
    } catch (e) { /* 参考数据不可用时按记录里的省名显示 */ }
    return null;
  }

  function recordAreaName(record, isMunicipality) {
    const city = clean(record && record.city);
    const district = clean(record && record.district);
    if (isMunicipality) return district || city || '未填写';
    return city || district || '未填写';
  }

  function recordRegionName(record, isMunicipality) {
    const city = clean(record && record.city);
    const district = clean(record && record.district);
    if (isMunicipality) return district || city || '未填写';
    return [city, district].filter(Boolean).join(' / ') || '未填写';
  }

  function buildProvinceOptions(data) {
    const map = new Map();
    function add(province, key) {
      const short = shortProvince(province);
      if (!short || short === '未填写') return;
      let item = map.get(short);
      if (!item) {
        const full = findProvinceByShort(short);
        item = { short, full: full ? full.name : short, records: 0, meters: 0 };
        map.set(short, item);
      }
      item[key]++;
    }
    (data.records || []).forEach(r => add(r && r.province, 'records'));
    (data.meters || []).forEach(m => add(m && m.province, 'meters'));
    return Array.from(map.values()).sort((a, b) =>
      b.records - a.records
      || b.meters - a.meters
      || a.full.localeCompare(b.full, 'zh-Hans-CN'));
  }

  function renderProvinceEmpty() {
    setText('stat-prov-records', '0');
    setText('stat-prov-areas', '0');
    setText('stat-prov-meters', '0');
    setText('stat-prov-photos', '0');
    setText('stat-prov-note', '暂无分省数据');
    [
      'stat-prov-district-note', 'stat-prov-trend-note',
      'stat-prov-status-note', 'stat-prov-stamp-chart-note',
      'stat-prov-area-note', 'stat-prov-stamp-note',
      'stat-prov-month-note', 'stat-prov-office-note',
    ].forEach(id => setText(id, ''));

    ['prov-district', 'prov-trend', 'prov-status', 'prov-stamp'].forEach((key) => {
      setChart(key, emptyOption('暂无分省数据'));
    });

    const areaBody = $('stat-prov-area-body');
    if (areaBody) areaBody.innerHTML = tableEmptyRow(13, '暂无分省数据');
    const stampBody = $('stat-prov-stamp-body');
    if (stampBody) stampBody.innerHTML = tableEmptyRow(5, '暂无分省数据');
    const monthBody = $('stat-prov-month-body');
    if (monthBody) monthBody.innerHTML = tableEmptyRow(5, '暂无分省数据');
    const officeBody = $('stat-prov-office-body');
    if (officeBody) officeBody.innerHTML = tableEmptyRow(9, '暂无分省数据');
  }

  function renderProvinceDistrictChart(rows) {
    const entries = rows
      .filter(r => r.records > 0)
      .sort((a, b) => b.records - a.records
        || a.name.localeCompare(b.name, 'zh-Hans-CN'))
      .slice(0, 12);

    setText('stat-prov-district-note', entries.length
      ? `按日戳记录 · Top ${entries.length}`
      : '');

    if (!entries.length) {
      setChart('prov-district', emptyOption('暂无日戳记录'));
      return;
    }

    const names = entries.map(e => e.name).reverse();
    const values = entries.map(e => e.records).reverse();
    const max = Math.max(...values, 1);

    setChart('prov-district', {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        renderMode: 'richText',
        confine: true,
      },
      grid: { left: 96, right: 56, top: 10, bottom: 18 },
      xAxis: {
        type: 'value',
        min: 0,
        max: Math.max(1, Math.ceil(max * 1.18)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: ChartTheme.color('text5'), fontSize: 11 },
        splitLine: { lineStyle: { color: ChartTheme.color('split') } },
      },
      yAxis: {
        type: 'category',
        data: names,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: ChartTheme.color('text2'),
          fontSize: 12,
          formatter: (v) => truncate(v, 10),
        },
      },
      series: [{
        name: '日戳记录',
        type: 'bar',
        data: values,
        barMaxWidth: 14,
        itemStyle: {
          borderRadius: [0, 4, 4, 0],
          color: gradient(0, 0, 1, 0, '#66bb6a', '#1b5e20'),
        },
        label: { show: true, position: 'right', color: ChartTheme.color('text3'), fontSize: 11 },
      }],
    });
  }

  function renderProvinceTrendChart(range, monthMap) {
    setText('stat-prov-trend-note', range.length
      ? `最近 ${range.length} 个月`
      : '');

    if (!range.length) {
      setChart('prov-trend', emptyOption('暂无带日期的记录'));
      return;
    }

    const labels = range.map(k => k.slice(2).replace('-', '/'));
    const records = range.map(k => (monthMap.get(k) || {}).records || 0);
    const meters = range.map(k => (monthMap.get(k) || {}).meters || 0);
    const rotate = range.length > 10 ? 35 : 0;

    setChart('prov-trend', {
      tooltip: {
        trigger: 'axis',
        renderMode: 'richText',
        confine: true,
      },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: ChartTheme.color('text3'), fontSize: 11 },
      },
      grid: { left: 40, right: 16, top: 36, bottom: rotate ? 44 : 30 },
      xAxis: {
        type: 'category',
        data: labels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: ChartTheme.color('axis') } },
        axisTick: { show: false },
        axisLabel: {
          color: ChartTheme.color('text5'),
          fontSize: 10,
          interval: range.length > 12 ? 'auto' : 0,
          rotate,
          hideOverlap: true,
        },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: ChartTheme.color('text5'), fontSize: 11 },
        splitLine: { lineStyle: { color: ChartTheme.color('split') } },
      },
      series: [
        {
          name: '新增日戳',
          type: 'line',
          smooth: true,
          showSymbol: range.length <= 24,
          symbol: 'circle',
          symbolSize: 5,
          data: records,
          lineStyle: { color: '#00991A', width: 2 },
          itemStyle: { color: '#00991A' },
          areaStyle: { color: 'rgba(0, 153, 26, .10)' },
        },
        {
          name: '邮资机',
          type: 'line',
          smooth: true,
          showSymbol: range.length <= 24,
          symbol: 'circle',
          symbolSize: 5,
          data: meters,
          lineStyle: { color: '#42a5f5', width: 2 },
          itemStyle: { color: '#42a5f5' },
        },
      ],
    });
  }

  function renderProvinceStatusChart(records) {
    const counts = new Map();
    records.forEach((r) => {
      const key = recordStatusKey(r);
      counts.set(key, (counts.get(key) || 0) + 1);
    });

    const total = records.length;
    const items = RECORD_STATUS
      .map(s => ({
        name: s.label,
        value: counts.get(s.key) || 0,
        itemStyle: { color: s.color },
      }))
      .filter(d => d.value > 0);

    setText('stat-prov-status-note', total ? `共 ${fmtNum(total)} 条` : '');

    if (!items.length) {
      setChart('prov-status', emptyOption('暂无日戳记录'));
      return;
    }

    setChart('prov-status', {
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        confine: true,
        formatter: '{b}: {c} 条 ({d}%)',
      },
      title: {
        text: fmtNum(total),
        subtext: '条记录',
        left: 'center',
        top: '34%',
        textAlign: 'center',
        textStyle: { fontSize: 20, color: ChartTheme.color('text'), fontWeight: 700 },
        subtextStyle: { fontSize: 11, color: ChartTheme.color('text5') },
      },
      legend: {
        bottom: 0,
        left: 'center',
        type: 'scroll',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: ChartTheme.color('text3'), fontSize: 11 },
      },
      series: [{
        type: 'pie',
        radius: ['44%', '66%'],
        center: ['50%', '44%'],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: ChartTheme.color('border'), borderWidth: 2 },
        label: { color: ChartTheme.color('text3'), fontSize: 11, formatter: '{b}\n{c}' },
        labelLine: { length: 8, length2: 8, lineStyle: { color: ChartTheme.color('axis') } },
        data: items,
      }],
    });
  }

  function renderProvinceStampChart(rows) {
    const entries = rows.slice(0, 10);

    setText('stat-prov-stamp-chart-note', entries.length
      ? `Top ${entries.length} · 空白计为「无戳号」`
      : '');

    if (!entries.length) {
      setChart('prov-stamp', emptyOption('暂无日戳记录'));
      return;
    }

    const names = entries.map(e => e.name).reverse();
    const values = entries.map(e => e.records).reverse();
    const max = Math.max(...values, 1);

    setChart('prov-stamp', {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        renderMode: 'richText',
        confine: true,
      },
      grid: { left: 96, right: 56, top: 10, bottom: 18 },
      xAxis: {
        type: 'value',
        min: 0,
        max: Math.max(1, Math.ceil(max * 1.18)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: ChartTheme.color('text5'), fontSize: 11 },
        splitLine: { lineStyle: { color: ChartTheme.color('split') } },
      },
      yAxis: {
        type: 'category',
        data: names,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: ChartTheme.color('text2'),
          fontSize: 12,
          formatter: (v) => truncate(v, 10),
        },
      },
      series: [{
        name: '记录数',
        type: 'bar',
        data: values,
        barMaxWidth: 14,
        itemStyle: {
          borderRadius: [0, 4, 4, 0],
          color: gradient(0, 0, 1, 0, '#b39ddb', '#6a1b9a'),
        },
        label: { show: true, position: 'right', color: ChartTheme.color('text3'), fontSize: 11 },
      }],
    });
  }

  function renderProvinceDetail(data) {
    const options = buildProvinceOptions(data);
    const select = $('stat-province-select');

    if (!options.length) {
      selectedProvince = '';
      if (select) {
        select.disabled = true;
        select.innerHTML = '<option value="">暂无分省数据</option>';
      }
      setText('stat-province-title', '分省数据');
      renderProvinceEmpty();
      return;
    }

    if (!options.some(o => o.short === selectedProvince)) {
      selectedProvince = options.some(o => o.short === '上海') ? '上海' : options[0].short;
    }
    const current = options.find(o => o.short === selectedProvince) || options[0];
    selectedProvince = current.short;

    if (select) {
      select.disabled = false;
      select.innerHTML = options.map(o =>
        `<option value="${escapeHtml(o.short)}">${escapeHtml(o.full)}</option>`
      ).join('');
      select.value = selectedProvince;
    }

    const fullProvince = findProvinceByShort(selectedProvince);
    const provinceName = fullProvince ? fullProvince.name : current.full;
    const isMunicipality = MUNICIPALITY_SHORT.has(selectedProvince);
    const provinceRecords = (data.records || []).filter(r => r && shortProvince(r.province) === selectedProvince);
    const provinceMeters = (data.meters || []).filter(m => m && shortProvince(m.province) === selectedProvince);
    const hasProvinceData = provinceRecords.length > 0 || provinceMeters.length > 0;

    let officialDistricts = [];
    if (fullProvince && Array.isArray(fullProvince.cities)) {
      officialDistricts = fullProvince.cities.map(c => clean(c && c.name)).filter(Boolean);
    }
    if (!officialDistricts.length) {
      officialDistricts = Array.from(new Set(
        provinceRecords.map(r => recordAreaName(r, isMunicipality)).filter(a => a !== '未填写')
      ));
    }
    const districtTotal = officialDistricts.length || 0;

    const districtMap = new Map();
    function ensureDistrict(name) {
      const key = name || '未填写';
      if (!districtMap.has(key)) {
        districtMap.set(key, {
          name: key,
          records: 0,
          open: 0,
          delivery: 0,
          themedTemp: 0,
          closed: 0,
          fake: 0,
          misc: 0,
          meters: 0,
          photos: 0,
          offices: new Set(),
          stamps: new Set(),
          latest: '',
        });
      }
      return districtMap.get(key);
    }
    officialDistricts.forEach(ensureDistrict);

    const stampMap = new Map();
    const monthMap = new Map();
    const officeMap = new Map();

    function ensureMonth(key) {
      if (!monthMap.has(key)) {
        monthMap.set(key, { key, records: 0, meters: 0, photos: 0, offices: new Set() });
      }
      return monthMap.get(key);
    }

    for (const stamp of RecordStore.stampInventory(provinceRecords)) {
      const first = parseDate(stamp.first);
      if (first) ensureMonth(first.monthKey).records++;
    }

    provinceRecords.forEach((r) => {
      const districtName = recordAreaName(r, isMunicipality);
      const regionName = recordRegionName(r, isMunicipality);
      const district = ensureDistrict(districtName);
      const photos = Array.isArray(r.photos) ? r.photos.filter(Boolean) : [];
      const stamps = getRecordStamps(r);
      const dates = RecordStore.getStampDates(r);
      const date = dateOnly(dates.at(-1));
      const officeKey = Profile.officeKey(r.province, r.city, r.district, r.postOffice);
      const status = recordStatusKey(r);

      district.records++;
      if (status === 'open') district.open++;
      else if (status === 'delivery') district.delivery++;
      else if (status === 'closed') district.closed++;
      else if (status === 'fake') district.fake++;
      else if (status === 'themed' || status === 'temporary') district.themedTemp++;
      else district.misc++;
      district.photos += photos.length;
      district.offices.add(officeKey);
      stamps.forEach(s => district.stamps.add(s));
      if (date && date > district.latest) district.latest = date;

      const stampKeys = stamps.length ? stamps : ['无戳号'];
      stampKeys.forEach((key) => {
        let item = stampMap.get(key);
        if (!item) {
          item = { name: key, records: 0, offices: new Set(), districts: new Set(), latest: '' };
          stampMap.set(key, item);
        }
        item.records++;
        item.offices.add(officeKey);
        item.districts.add(districtName);
        const latest = getRecordStampsDetailed(r).filter(s => (s.number || '无戳号') === key)
          .flatMap(s => s.cancelDates).map(dateOnly).sort().at(-1);
        if (latest && latest > item.latest) item.latest = latest;
      });

      const months = new Set(dates.map(d => parseDate(d)?.monthKey).filter(Boolean));
      for (const key of months) {
        const month = ensureMonth(key);
        if (months.size === 1) month.photos += photos.length;
        month.offices.add(officeKey);
      }

      if (!officeMap.has(officeKey)) {
        officeMap.set(officeKey, {
          key: officeKey,
          name: clean(r.postOffice) || '未填写',
          district: regionName,
          postalCode: clean(r.postalCode),
          instCode: clean(r.institutionCode),
          status: recordStatusLabel(r),
          stamps: new Set(),
          latest: '',
          photos: 0,
          records: 0,
        });
      }
      const office = officeMap.get(officeKey);
      office.records++;
      office.photos += photos.length;
      stamps.forEach(s => office.stamps.add(s));
      if (date && date >= office.latest) {
        office.latest = date;
        office.status = recordStatusLabel(r);
        office.name = clean(r.postOffice) || office.name;
        office.district = regionName;
        office.postalCode = clean(r.postalCode) || office.postalCode;
        office.instCode = clean(r.institutionCode) || office.instCode;
      }
    });

    provinceMeters.forEach((m) => {
      const districtName = recordAreaName(m, isMunicipality);
      ensureDistrict(districtName).meters++;
      const dt = parseDate(m.printDate);
      if (dt) ensureMonth(dt.monthKey).meters++;
    });

    let coveredDistricts = 0;
    if (officialDistricts.length) {
      coveredDistricts = officialDistricts.filter((name) => {
        const d = districtMap.get(name);
        return d && (d.records > 0 || d.meters > 0);
      }).length;
    } else {
      coveredDistricts = Array.from(districtMap.values())
        .filter(d => d.name !== '未填写' && (d.records > 0 || d.meters > 0)).length;
    }

    const provincePhotos = provinceRecords.reduce((sum, r) => {
      return sum + (Array.isArray(r.photos) ? r.photos.filter(Boolean).length : 0);
    }, 0);
    const totalPostal = (() => {
      const hit = (data.ranking || []).find(r => shortProvince(r.name) === selectedProvince);
      return hit ? Number(hit.total) || 0 : 0;
    })();

    setText('stat-province-title', `分省数据 · ${provinceName}`);
    setText('stat-prov-records', fmtNum(provinceRecords.length));
    setText('stat-prov-areas', districtTotal
      ? `${fmtNum(coveredDistricts)} / ${fmtNum(districtTotal)}`
      : fmtNum(coveredDistricts));
    setText('stat-prov-meters', fmtNum(provinceMeters.length));
    setText('stat-prov-photos', fmtNum(provincePhotos));
    setText('stat-prov-note', hasProvinceData
      ? `共 ${fmtNum(provinceRecords.length)} 条日戳 · ${fmtNum(provinceMeters.length)} 条邮资机${totalPostal ? ` · 参考库网点 ${fmtNum(totalPostal)} 个` : ''}`
      : '暂无分省数据');

    // ---- 地区收集情况 ----
    const districtRows = Array.from(districtMap.values()).sort((a, b) => {
      const ia = officialDistricts.indexOf(a.name);
      const ib = officialDistricts.indexOf(b.name);
      if (ia !== -1 || ib !== -1) {
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      }
      return b.records - a.records || a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    renderProvinceDistrictChart(districtRows);
    renderProvinceStatusChart(provinceRecords);
    const districtBody = $('stat-prov-area-body');
    if (districtBody) {
      districtBody.innerHTML = !hasProvinceData
        ? tableEmptyRow(13, '暂无分省数据')
        : districtRows.map(d => `
          <tr>
            <td>${escapeHtml(d.name)}</td>
            <td>${fmtNum(d.records)}</td>
            <td>${fmtNum(d.offices.size)}</td>
            <td>${fmtNum(d.stamps.size)}</td>
            <td>${fmtNum(d.open)}</td>
            <td>${fmtNum(d.delivery)}</td>
            <td>${fmtNum(d.themedTemp)}</td>
            <td>${fmtNum(d.closed)}</td>
            <td>${fmtNum(d.fake)}</td>
            <td>${fmtNum(d.misc)}</td>
            <td>${fmtNum(d.meters)}</td>
            <td>${fmtNum(d.photos)}</td>
            <td>${escapeHtml(d.latest || '—')}</td>
          </tr>`).join('');
    }
    setText('stat-prov-area-note', hasProvinceData
      ? (districtTotal
          ? `${fmtNum(coveredDistricts)} / ${fmtNum(districtTotal)} 个地区有数据`
          : `${fmtNum(coveredDistricts)} 个地区有数据`)
      : '');

    // ---- 戳号分布 ----
    const stampRows = Array.from(stampMap.values())
      .sort((a, b) => b.records - a.records
        || b.offices.size - a.offices.size
        || a.name.localeCompare(b.name, 'zh-Hans-CN'))
      .slice(0, 15);
    renderProvinceStampChart(stampRows);
    const stampBody = $('stat-prov-stamp-body');
    if (stampBody) {
      stampBody.innerHTML = !stampRows.length
        ? tableEmptyRow(5, '暂无日戳记录')
        : stampRows.map(s => `
          <tr>
            <td>${escapeHtml(s.name)}</td>
            <td>${fmtNum(s.records)}</td>
            <td>${fmtNum(s.offices.size)}</td>
            <td>${fmtNum(s.districts.size)}</td>
            <td>${escapeHtml(s.latest || '—')}</td>
          </tr>`).join('');
    }
    setText('stat-prov-stamp-note', stampRows.length
      ? `Top ${stampRows.length} · 空白计为「无戳号」`
      : '');

    // ---- 月度采集 ----
    const monthKeys = Array.from(monthMap.keys()).sort();
    const monthRangeAsc = buildCurrentMonthRange(monthKeys, 12);
    renderProvinceTrendChart(monthRangeAsc, monthMap);
    const monthRange = monthRangeAsc.slice().reverse();
    const monthBody = $('stat-prov-month-body');
    if (monthBody) {
      monthBody.innerHTML = !monthRange.length
        ? tableEmptyRow(5, '暂无带日期的记录')
        : monthRange.map((key) => {
          const m = monthMap.get(key) || { records: 0, meters: 0, photos: 0, offices: new Set() };
          return `
            <tr>
              <td>${escapeHtml(key.replace('-', '/'))}</td>
              <td>${fmtNum(m.records)}</td>
              <td>${fmtNum(m.meters)}</td>
              <td>${fmtNum(m.photos)}</td>
              <td>${fmtNum(m.offices.size)}</td>
            </tr>`;
        }).join('');
    }
    setText('stat-prov-month-note', monthRange.length ? `最近 ${monthRange.length} 个月` : '');

    // ---- 网点明细 ----
    const officeRows = Array.from(officeMap.values())
      .sort((a, b) => {
        if (a.latest !== b.latest) {
          if (!a.latest) return 1;
          if (!b.latest) return -1;
          return b.latest.localeCompare(a.latest);
        }
        return b.records - a.records
          || a.name.localeCompare(b.name, 'zh-Hans-CN');
      })
      .slice(0, 30);
    const officeBody = $('stat-prov-office-body');
    if (officeBody) {
      officeBody.innerHTML = !officeRows.length
        ? tableEmptyRow(9, '暂无日戳记录')
        : officeRows.map((o) => {
          const stampsText = Array.from(o.stamps).join(', ') || '无戳号';
          return `
            <tr>
              <td>${escapeHtml(o.name)}</td>
              <td>${escapeHtml(o.district)}</td>
              <td>${escapeHtml(o.postalCode || '—')}</td>
              <td>${escapeHtml(o.instCode || '—')}</td>
              <td>${escapeHtml(o.status)}</td>
              <td>${fmtNum(o.records)}</td>
              <td title="${escapeHtml(stampsText)}">${escapeHtml(truncate(stampsText, 18))}</td>
              <td>${escapeHtml(o.latest || '—')}</td>
              <td>${fmtNum(o.photos)}</td>
            </tr>`;
        }).join('');
    }
    setText('stat-prov-office-note', officeRows.length
      ? `按最近盖销排序 · 前 ${officeRows.length} 个`
      : '');
  }

  // ============================================================
  // 求戳进度（纯 HTML 条状漏斗，不建 ECharts 实例）
  // ------------------------------------------------------------
  // 数据与愿望清单页同源：直接读 WishStore.stats()，不额外跑一次
  // Profile.build()（统计页本身没有 Profile 汇总，避免每次刷新多扫一遍参考库）。
  // 这张卡不参与「导出 PNG」——导出只截 ECharts 容器。
  // ============================================================
  function emptyWishAgg() {
    return {
      total: 0,
      byStatus: { todo: 0, sent: 0, replied: 0, abandoned: 0 },
      todo: 0, sent: 0, replied: 0, abandoned: 0,
      avgReplyDays: null, replyDaysCount: 0,
      overdueTodo: 0, overdueSent: 0, overdueTotal: 0,
    };
  }

  /** 愿望汇总：profile.wishesAgg → WishStore.stats() → 全 0 */
  function wishAggOf(profile) {
    const agg = profile && profile.wishesAgg;
    if (agg && typeof agg === 'object') return agg;

    if (typeof WishStore !== 'undefined' && typeof WishStore.stats === 'function') {
      try {
        const stats = WishStore.stats();
        if (stats && typeof stats === 'object') return stats;
      } catch (e) {
        console.warn('[统计] 求戳汇总读取失败:', e);
      }
    }
    return emptyWishAgg();
  }

  /** 某个状态的数量：优先用汇总里的平铺字段，其次 byStatus */
  function wishCount(agg, key) {
    const byStatus = agg.byStatus || {};
    const raw = agg[key] != null ? agg[key] : byStatus[key];
    const n = Number(raw);
    return isFinite(n) && n > 0 ? Math.round(n) : 0;
  }

  /** 平均回件天数保留 1 位小数；整数不带 .0 */
  function fmtDays(value) {
    const n = Number(value);
    if (!isFinite(n)) return '—';
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
  }

  /** 状态中文名跟 WishStore 保持一致，取不到时用内置兜底 */
  function wishStatusLabel(key, fallback) {
    const labels = (typeof WishStore !== 'undefined' && WishStore.STATUS_LABEL) || null;
    return (labels && labels[key]) || fallback;
  }

  function renderWishStats(profile) {
    const box = $('stat-wish-funnel');
    const note = $('stat-wish-note');
    const kpiValue = $('stat-kpi-wishes');
    const kpiSub = $('stat-kpi-wishes-sub');
    // 统计页尚未打开、或页面结构变动后节点缺失时直接跳过，不抛异常
    if (!box && !note && !kpiValue && !kpiSub) return;

    const agg = wishAggOf(profile);
    const total = wishCount(agg, 'total');
    const replied = wishCount(agg, 'replied');
    const replyDaysCount = Math.max(0, Math.round(Number(agg.replyDaysCount) || 0));
    const avgReplyDays = agg.avgReplyDays == null ? null : Number(agg.avgReplyDays);
    const overdueTodo = Math.max(0, Math.round(Number(agg.overdueTodo) || 0));
    const overdueSent = Math.max(0, Math.round(Number(agg.overdueSent) || 0));
    const overdueTotal = Math.max(0, Math.round(Number(agg.overdueTotal) || (overdueTodo + overdueSent)));

    // ---- KPI ----
    setText('stat-kpi-wishes', fmtNum(total));
    setText('stat-kpi-wishes-sub', total
      ? `已回 ${fmtNum(replied)} · ${replyDaysCount ? `平均 ${fmtDays(avgReplyDays)} 天` : '暂无回件天数'}`
      : '还没有愿望');

    // ---- 卡片标题右侧：回件率 ----
    setText('stat-wish-note', total
      ? `已回 ${fmtNum(replied)} / 共 ${fmtNum(total)} · 回件率 ${Math.round(replied / total * 100)}%`
      : '还没有愿望');

    if (!box) return;

    if (!total) {
      box.innerHTML = '<div style="padding:24px 0;text-align:center;color:var(--text-5);font-size:12px;">愿望清单还没有记录</div>';
      return;
    }

    const items = WISH_FUNNEL.map(item => ({
      key: item.key,
      label: wishStatusLabel(item.key, item.label),
      color: item.color,
      count: wishCount(agg, item.key),
    }));
    // 条宽按「占最大值的百分比」换算，有记录但占比极小时给 2% 保底
    const maxCount = items.reduce((max, item) => Math.max(max, item.count), 0) || 1;

    const rows = items.map((item) => {
      const pct = Math.round(item.count / total * 100);
      const width = item.count > 0 ? Math.max(2, Math.round(item.count / maxCount * 100)) : 0;
      return `
        <div style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-3);">
          <span style="flex:0 0 34px;color:var(--text-4);">${escapeHtml(item.label)}</span>
          <span style="flex:1 1 auto;height:14px;border-radius:7px;background:var(--surface-4);overflow:hidden;">
            <i style="display:block;width:${width}%;height:100%;border-radius:7px;background:${item.color};transition:width .3s ease;"></i>
          </span>
          <span style="flex:0 0 76px;text-align:right;color:var(--text-4);">${fmtNum(item.count)} 条 · ${pct}%</span>
        </div>`;
    }).join('');

    const avgText = replyDaysCount
      ? `${fmtDays(avgReplyDays)} 天（${fmtNum(replyDaysCount)} 条有日期）`
      : '暂无（0 条有日期）';

    box.innerHTML = rows + `
      <div style="margin-top:2px;font-size:11px;line-height:1.6;color:var(--text-5);">
        平均回件 ${avgText} · 超期 ${fmtNum(overdueTotal)} 条（待寄 ${fmtNum(overdueTodo)} / 已寄 ${fmtNum(overdueSent)}）
      </div>`;
  }

  /**
   * 刷新求戳卡片：直接读 WishStore.stats() 同步渲染。
   * 愿望清单页与统计页共用同一套汇总口径，不重复构建 Profile。
   */
  function refreshWishStats() {
    renderWishStats(null);
  }

  // ============================================================
  // ECharts 实例管理
  // ============================================================
  function ensureChart(key) {
    const el = $('stat-chart-' + key);
    if (!el) return null;

    if (typeof echarts === 'undefined') {
      el.textContent = '图表库未加载';
      return null;
    }

    let chart = charts[key];
    if (!chart || chart.isDisposed()) {
      // 隐藏的分页容器宽高为 0，先给一个兜底尺寸；切到该页时会 resize 到真实尺寸
      chart = echarts.init(el, null, {
        width: el.clientWidth || 600,
        height: el.clientHeight || 300,
      });
      charts[key] = chart;
    }
    return chart;
  }

  function setChart(key, option) {
    const chart = ensureChart(key);
    if (!chart) return;
    chart.setOption(option, true);
  }

  function resize() {
    if (!visible) return;
    Object.keys(charts).forEach((key) => {
      const chart = charts[key];
      const el = $('stat-chart-' + key);
      // 只调整当前可见分页里的图表，隐藏图表等切换过去时再算
      if (chart && !chart.isDisposed() && el && el.clientWidth && el.clientHeight) {
        chart.resize({ width: el.clientWidth, height: el.clientHeight });
      }
    });
  }

  // ============================================================
  // 渲染入口
  // ============================================================
  function renderAll() {
    const data = collect();
    lastData = data;

    renderKpi(data);
    renderGoals(data);
    renderProvince(data);
    renderTrend(data);
    renderCalendar(data);
    renderStatus(data);
    renderMaterial(data);
    renderKinds(data);
    renderStamp(data);
    renderHour(data);
    renderGauge(data);
    renderMail(data);
    renderReturn(data);
    renderMeter(data);
    renderProvinceDetail(data);
    // 求戳卡片的数据直接读 WishStore，不走上面的 collect()，单独刷新
    refreshWishStats();
  }

  function selectStatTab(key) {
    const tabs = Array.from(document.querySelectorAll('#statistics-tabs .stat-tab'));
    if (!tabs.length) {
      if (visible) resize();
      return;
    }

    if (!tabs.some(tab => tab.dataset.statTab === key)) {
      key = tabs[0].dataset.statTab;
    }
    activeStatTab = key;

    tabs.forEach((tab) => {
      const on = tab.dataset.statTab === key;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    Array.from(document.querySelectorAll('#statistics-tabs .stat-tab-panel'))
      .forEach((panel) => {
        const on = panel.dataset.statPanel === key;
        panel.classList.toggle('is-active', on);
        panel.setAttribute('aria-hidden', on ? 'false' : 'true');
      });

    if (!visible) return;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resize());
    } else {
      resize();
    }
  }

  // ============================================================
  // 年度总结入口
  // ------------------------------------------------------------
  // 统计页不重复实现一份年度汇总：把当前日历选中的年份带过去，
  // 由 app.js 收起统计页并打开成就页的「年度总结」tab。
  // ============================================================
  function openYearSummary() {
    const select = $('stat-calendar-year');
    const year = select && select.value ? select.value : String(new Date().getFullYear());
    window.dispatchEvent(new CustomEvent('postmark-open-year-summary', {
      detail: { year },
    }));
  }

  function bindEvents() {
    // 收集目标：输入后立即保存；页面可见时同步进度与趋势目标线
    const annualInput = $('stat-goal-annual');
    const monthlyInput = $('stat-goal-monthly');
    [annualInput, monthlyInput].forEach((input) => {
      if (!input || input.dataset.bound) return;
      input.dataset.bound = '1';
      input.addEventListener('change', () => {
        goals.annual = Math.max(0, Math.floor(Number(annualInput ? annualInput.value : 0) || 0));
        goals.monthly = Math.max(0, Math.floor(Number(monthlyInput ? monthlyInput.value : 0) || 0));
        saveGoals();
        if (lastData) {
          renderGoals(lastData);
          renderTrend(lastData);
        }
      });
    });

    const exportBtn = $('btn-statistics-export');
    if (exportBtn && !exportBtn.dataset.bound) {
      exportBtn.dataset.bound = '1';
      exportBtn.addEventListener('click', exportActiveCharts);
    }

    const yearBtn = $('btn-statistics-year');
    if (yearBtn && !yearBtn.dataset.bound) {
      yearBtn.dataset.bound = '1';
      yearBtn.addEventListener('click', openYearSummary);
    }

    const select = $('stat-calendar-year');
    if (select && !select.dataset.bound) {
      select.dataset.bound = '1';
      select.addEventListener('change', () => {
        if (!lastData) return;
        renderCalendar(lastData);
      });
    }

    const provinceSelect = $('stat-province-select');
    if (provinceSelect && !provinceSelect.dataset.bound) {
      provinceSelect.dataset.bound = '1';
      provinceSelect.addEventListener('change', () => {
        selectedProvince = provinceSelect.value;
        if (lastData) renderProvinceDetail(lastData);
      });
    }

    Array.from(document.querySelectorAll('#statistics-tabs .stat-tab')).forEach((tab) => {
      if (tab.dataset.bound) return;
      tab.dataset.bound = '1';
      tab.addEventListener('click', () => selectStatTab(tab.dataset.statTab));
    });
  }

  // 浏览器窗口尺寸变化时按新宽度重算（页面隐藏时跳过，进入页面会统一 resize）
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      if (visible) resize();
    });
  }

  // ============================================================
  // 公开 API
  // ============================================================
  return {
    /** 进入页面：绑定事件、首次渲染，并在下一帧校正图表尺寸 */
    show() {
      visible = true;
      loadGoals();
      bindEvents();
      renderAll();
      selectStatTab(activeStatTab);
    },

    /** 离开页面：停止响应尺寸变化（实例保留，下次进入直接复用） */
    hide() {
      visible = false;
    },

    /** 数据变化 / 手动刷新：只在页面可见时重绘 */
    refresh() {
      if (!visible) return;
      renderAll();
      selectStatTab(activeStatTab);
    },

    /** 侧边栏折叠等容器尺寸变化后调用 */
    resize,

    /** 供 app.js 判断统计页是否处于可见状态 */
    isVisible() {
      return visible;
    },
  };
})();
