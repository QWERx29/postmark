/**
 * 全局搜索（Ctrl+K）— 统一入口 + 智能检索
 * ==========================================
 * 依赖（运行时按需取用；缺失的模块只是少一组结果）：
 *   RecordStore / MeterStore / MailStore / ReturnStore / WishStore
 *   PODatabase / CountryData
 *   Tools / RecordDetail / ReturnList / WishList
 *   AppNav（js/app.js）
 *
 * 入口：
 *   - 顶栏「搜索 Ctrl K」按钮
 *   - 任意页面按 Ctrl+K / Cmd+K
 *
 * 搜索范围：
 *   日戳记录、网点参考库、邮件、国际退信、愿望清单、邮资机戳、国家（地区）、页面与功能。
 *
 * 「智能」体现在四层：
 *   1. 形态识别：8 位机构号、13 位邮件号、6 位邮编、2 位国家代码、日期；
 *   2. 自然语言筛选：北京 / 主题邮局 / 有照片 / 2024 / 待发 / 美国 等词直接变成筛选条件；
 *   3. 容错匹配：包含 → 前缀 → 子序列（漏字）→ 编辑距离（错字）→ 中文双字覆盖率；
 *   4. 结果组织：字段权重 + 意图加权 + 分组置顶 + 最近搜索 + 无结果近似建议。
 *
 * 设计约定：
 *   - 只读业务数据，不写入任何记录；最近搜索单独存 localStorage；
 *   - 索引在第一次打开时构建，数据表变更后置空重建；网点参考库约 11 万条，
 *     只在需要时构建一次名称索引，不随每次按键重建；
 *   - 打开详情前先关闭搜索面板，避免两层遮罩叠在一起。
 *
 * 对外接口：window.GlobalSearch
 *   open(query)  打开（可带初始关键词）
 *   close()      关闭
 *   toggle()     开关
 *   isOpen()     是否打开
 *   refresh()    数据变化后强制重建索引
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const RECENT_KEY = 'postmark_global_search_recent';
  const RECENT_MAX = 8;
  const SEARCH_DEBOUNCE = 140;
  const PO_SCAN_TOP = 60;
  const GROUP_CAP = {
    command: 5, record: 6, po: 6, mail: 5, return: 4, wish: 4, meter: 4, country: 4,
  };
  const TYPE_ORDER = ['command', 'record', 'po', 'mail', 'return', 'wish', 'meter', 'country'];
  const TYPE_META = {
    command: { label: '页面与功能', badge: '页面' },
    record:  { label: '日戳记录',   badge: '日戳' },
    po:      { label: '网点参考库', badge: '网点' },
    mail:    { label: '邮件',       badge: '邮件' },
    return:  { label: '国际退信',   badge: '退信' },
    wish:    { label: '愿望清单',   badge: '愿望' },
    meter:   { label: '邮资机戳',   badge: '机戳' },
    country: { label: '国家 / 地区', badge: '国家' },
  };

  const RECORD_STATUS_LABEL = {
    open: '营业', delivery: '投递部', closed: '已撤销', themed: '主题邮局', temporary: '临时邮局',
    fake: '假邮局',
  };
  const MAIL_STATUS_LABEL = { pending: '待发', transit: '在途', delivered: '妥收' };
  const WISH_STATUS_LABEL = { todo: '待寄', sent: '已寄', replied: '已回', abandoned: '放弃' };

  // ============================================================
  // 文本工具
  // ============================================================

  /** 全角 ASCII → 半角，全角空格 → 半角空格 */
  function toHalfWidth(value) {
    return String(value == null ? '' : value)
      .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/\u3000/g, ' ');
  }

  /** 检索用的归一化文本：半角、小写、压缩空白 */
  function norm(value) {
    return toHalfWidth(value).toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function escHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escAttr(value) {
    return escHtml(value);
  }

  function digits(value) {
    return String(value == null ? '' : value).replace(/\D/g, '');
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function isAscii(text) {
    return /^[\x00-\x7f]+$/.test(text);
  }

  function hasCjk(text) {
    return /[\u3400-\u9fff]/.test(text);
  }

  function fmtDigitsDate(d) {
    const s = String(d == null ? '' : d);
    if (s.length >= 8) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    return s;
  }

  function fmtCount(n) {
    const num = Number(n) || 0;
    if (num >= 10000) {
      const v = num / 10000;
      return (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10) + ' 万';
    }
    return num.toLocaleString('zh-CN');
  }

  /** 省 / 市 / 县拼接；连续重复（直辖市的省与市同名）只保留一次 */
  function locText(province, city, district) {
    const parts = [];
    [province, city, district].forEach((part) => {
      const text = String(part == null ? '' : part).trim();
      if (text && text !== parts[parts.length - 1]) parts.push(text);
    });
    return parts.join(' / ');
  }

  /** 去掉行政区划后缀，便于「北京」匹配「北京市」、「东城」匹配「东城区」 */
  function stripAdminSuffix(value) {
    return String(value == null ? '' : value).trim()
      .replace(/(壮族自治区|回族自治区|维吾尔自治区|特别行政区|自治区|省|市|区|县|旗)$/, '');
  }

  function sameAdmin(a, b) {
    const x = String(a == null ? '' : a).trim();
    const y = String(b == null ? '' : b).trim();
    if (!x || !y) return !x && !y;
    return x === y || stripAdminSuffix(x) === stripAdminSuffix(y);
  }

  /** 一条记录可能出现在多个日期字段里（退信的四个时间），这里收集所有年月 */
  function dateParts(values) {
    const years = new Set();
    const ym = [];
    (values || []).forEach((value) => {
      const d = digits(value);
      if (d.length < 6) return;
      const y = Number(d.slice(0, 4));
      const m = Number(d.slice(4, 6));
      if (!y) return;
      years.add(y);
      if (m >= 1 && m <= 12) ym.push([y, m]);
    });
    return { years: Array.from(years), ym };
  }

  // ============================================================
  // 匹配：包含 → 前缀 → 子序列 → 编辑距离 → 中文双字覆盖率
  // ============================================================

  function prepareTerm(term) {
    const raw = norm(term);
    const compact = raw.replace(/\s+/g, '');
    const p = {
      raw,
      compact,
      ascii: isAscii(compact),
      useFuzzy: false,
      chars: [],
      grams: [],
    };
    if (hasCjk(compact) && compact.length >= 3) {
      p.useFuzzy = true;
      p.chars = Array.from(new Set(Array.from(compact)));
      for (let i = 0; i + 1 < compact.length; i++) p.grams.push(compact.slice(i, i + 2));
    }
    return p;
  }

  /** 子序列得分（用于漏字，例如 3500447 命中 35000447）；跨度太大视为不匹配 */
  function subsequenceScore(text, needle) {
    let ti = 0;
    let first = -1;
    let last = -1;
    for (let i = 0; i < text.length && ti < needle.length; i++) {
      if (text.charCodeAt(i) === needle.charCodeAt(ti)) {
        if (first < 0) first = i;
        last = i;
        ti++;
      }
    }
    if (ti < needle.length) return -1;
    const span = last - first + 1;
    if (span > needle.length * 3 + 6) return -1;
    return Math.max(180, 420 - (span - needle.length) * 8);
  }

  /** 带上限的编辑距离（只用于短串：号码、代码、名称） */
  function boundedLevenshtein(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;

    let prev = new Array(n + 1);
    let cur = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;

    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      let rowMin = cur[0];
      for (let j = 1; j <= n; j++) {
        const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (cur[j] < rowMin) rowMin = cur[j];
      }
      if (rowMin > max) return max + 1;
      const swap = prev;
      prev = cur;
      cur = swap;
    }
    return prev[n];
  }

  /**
   * 中文错字容错：字符覆盖率 + 相邻双字覆盖率都要过线。
   * 只看单字容易把「北京西站」误配到分别含「北京」「西站」的长备注里，双字覆盖率能压住这类误配。
   */
  function fuzzyMatchProfile(text, p) {
    if (!text || !p || !p.useFuzzy) return -1;

    let hit = 0;
    for (let i = 0; i < p.chars.length; i++) {
      if (text.indexOf(p.chars[i]) >= 0) hit++;
    }
    const charRatio = hit / p.chars.length;
    if (charRatio < 0.66) return -1;

    let gramHit = 0;
    for (let i = 0; i < p.grams.length; i++) {
      if (text.indexOf(p.grams[i]) >= 0) gramHit++;
    }
    const gramRatio = p.grams.length ? gramHit / p.grams.length : 1;
    const need = p.compact.length <= 3 ? 0.5 : (p.compact.length <= 5 ? 0.6 : 0.7);
    if (gramRatio < need) return -1;

    return Math.round(300 * (charRatio * 0.4 + gramRatio * 0.6));
  }

  /** 单字段匹配得分；-1 表示不匹配 */
  function matchField(text, p) {
    if (!text || !p || !p.raw) return -1;
    const term = p.raw;

    if (text === term) return 1000;

    const idx = text.indexOf(term);
    if (idx === 0) return 900 - Math.min(80, (text.length - term.length) * 2);
    if (idx > 0) return 780 - Math.min(80, idx * 2) - Math.min(40, text.length - term.length);

    // 漏字 / 顺序不完全一致：只对短小的 ASCII 编码类字段做子序列匹配。
    // 不限长度会把日期串里的数字也拼出来（例如 100005 命中一串日期），
    // 所以要求字段不超过 20 字符且不含空格。
    if (p.ascii && p.compact.length >= 4 && text.length <= 20 && text.indexOf(' ') < 0) {
      const sub = subsequenceScore(text, p.compact);
      if (sub > 0) return sub;
    }

    // 错字：长度接近时才比较编辑距离。
    // 6 位邮编 / 4 位年份只容 1 个字符差异；8 位机构号、13 位邮件号才容 2 个，
    // 否则 100005 会把 210000 这样的另一个邮编也当成「错字」带出来。
    if (term.length >= 4 && term.length <= 24 && Math.abs(text.length - term.length) <= 2) {
      const maxDist = term.length >= 7 ? 2 : 1;
      const d = boundedLevenshtein(text, term, maxDist);
      if (d === 1) return 430;
      if (d === 2 && maxDist >= 2) return 300;
    }

    if (p.useFuzzy) {
      const cov = fuzzyMatchProfile(text, p);
      if (cov > 0) return cov;
    }
    return -1;
  }

  /** 快速匹配（网点参考库扫描用，不做容错，保证 11 万条也能即时出结果） */
  function quickScore(text, term) {
    if (!text || !term) return -1;
    if (text === term) return 1000;
    if (text.startsWith(term)) return 900 - Math.min(80, (text.length - term.length) * 2);
    const idx = text.indexOf(term);
    if (idx > 0) return 780 - Math.min(80, idx * 2);
    return -1;
  }

  // ============================================================
  // 高亮 / 摘要
  // ============================================================

  /** 把命中的关键词包成 <mark>；没有命中就只转义 */
  function markHtml(text, terms) {
    const raw = String(text == null ? '' : text);
    if (!raw) return '';
    const lower = raw.toLowerCase();
    const ranges = [];

    (terms || []).forEach((term) => {
      if (!term) return;
      let from = 0;
      while (from < lower.length) {
        const i = lower.indexOf(term, from);
        if (i < 0) break;
        ranges.push([i, i + term.length]);
        from = i + Math.max(1, term.length);
      }
    });

    if (ranges.length === 0) return escHtml(raw);

    ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = [];
    ranges.forEach((range) => {
      const last = merged[merged.length - 1];
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push([range[0], range[1]]);
    });

    let out = '';
    let pos = 0;
    merged.forEach(([start, end]) => {
      if (start > pos) out += escHtml(raw.slice(pos, start));
      out += '<mark>' + escHtml(raw.slice(start, end)) + '</mark>';
      pos = end;
    });
    if (pos < raw.length) out += escHtml(raw.slice(pos));
    return out;
  }

  /** 备注 / 内容命中时截一小段上下文，让用户知道为什么命中 */
  function snippet(text, terms, radius) {
    const raw = String(text == null ? '' : text);
    if (!raw) return '';
    const lower = raw.toLowerCase();
    let idx = -1;
    (terms || []).forEach((term) => {
      if (!term) return;
      const i = lower.indexOf(term);
      if (i >= 0 && (idx < 0 || i < idx)) idx = i;
    });
    if (idx < 0) return '';

    const r = radius || 18;
    const start = Math.max(0, idx - r);
    const end = Math.min(raw.length, idx + r + 20);
    // 返回纯文本：由调用方统一交给 markHtml 高亮，避免这里先生成 <mark> 再被转义
    return (start > 0 ? '…' : '') + raw.slice(start, end) + (end < raw.length ? '…' : '');
  }

  // ============================================================
  // 查询解析：把自然语言拆成「关键词 + 筛选条件 + 范围 + 意图」
  // ============================================================

  const STOP_WORDS = new Set(['的', '了', '和', '与', '及', '在', '是', '找', '查', '搜', '一下']);

  const STATUS_WORDS = {
    '营业': 'open', '在营': 'open', '营业中': 'open', '正常': 'open',
    '投递': 'delivery', '投递部': 'delivery', '投递局': 'delivery',
    '撤销': 'closed', '已撤销': 'closed', '撤消': 'closed', '停用': 'closed',
    '主题': 'themed', '主题邮局': 'themed',
    '临时': 'temporary', '临时邮局': 'temporary',
    '假邮局': 'fake', '假局': 'fake',
  };
  const MAIL_STATUS_WORDS = { '待发': 'pending', '在途': 'transit', '妥收': 'delivered', '已收': 'delivered' };
  const MAIL_TYPE_WORDS = { '平信': '平信', '挂号': '挂号信', '挂号信': '挂号信' };
  const WISH_STATUS_WORDS = { '待寄': 'todo', '已寄': 'sent', '已回': 'replied', '放弃': 'abandoned' };
  const SEND_METHOD_WORDS = { '航空': '航空', 'sal': 'SAL', '水陆路': '水陆路', '水路': '水陆路' };
  const FEATURE_WORDS = {
    '有照片': 'hasPhotos', '带图': 'hasPhotos', '有图': 'hasPhotos', '照片': 'hasPhotos',
    '有邮资机': 'hasMeter', '有邮资机戳': 'hasMeter', '有机器戳': 'hasMeter',
    '风景戳': 'hasScenic', '风景日戳': 'hasScenic', '文化戳': 'hasScenic',
    '无戳号': 'noStampNumber', '没有戳号': 'noStampNumber',
    '待核': 'instPending', '待核验': 'instPending', '机构号待核': 'instPending',
    '有坐标': 'hasCoords', '已定位': 'hasCoords',
    '未定位': 'noCoords', '无坐标': 'noCoords',
  };
  const SCOPE_WORDS = {
    '日戳': ['record'], '邮戳': ['record'], '戳': ['record', 'meter'], '收藏': ['record'], '记录': ['record'],
    '邮资机': ['meter'], '邮资机戳': ['meter'], '机戳': ['meter'],
    '邮件': ['mail'], '邮件号': ['mail'], '单号': ['mail'],
    '退信': ['return'], '退回': ['return'], '国际退信': ['return'],
    '愿望': ['wish'], '求戳': ['wish'], '清单': ['wish'],
    '网点': ['record', 'po'], '邮局': ['record', 'po'], '支局': ['record', 'po'], '代办所': ['record', 'po'],
    '国家': ['country'], '地区': ['country'], '国名': ['country'],
  };

  let _provinceList = null;
  let _cityIndex = null;

  function provinces() {
    if (_provinceList) return _provinceList;
    _provinceList = (typeof PostmarkData !== 'undefined' && typeof PostmarkData.getAllProvinces === 'function')
      ? (PostmarkData.getAllProvinces() || [])
      : [];
    return _provinceList;
  }

  /** 市名 → [{ province, city }]，只用于把「南京」这样的词识别成筛选条件 */
  function cityIndex() {
    if (_cityIndex) return _cityIndex;
    _cityIndex = new Map();
    provinces().forEach((p) => {
      let names = [];
      try {
        names = (typeof PostmarkData !== 'undefined' && typeof PostmarkData.getProvinceCityNames === 'function')
          ? (PostmarkData.getProvinceCityNames(p.name) || [])
          : [];
      } catch (e) {
        names = [];
      }
      names.forEach((city) => {
        const key = stripAdminSuffix(city);
        if (!key) return;
        if (!_cityIndex.has(key)) _cityIndex.set(key, []);
        _cityIndex.get(key).push({ province: p.name, city });
      });
    });
    return _cityIndex;
  }

  function matchProvince(token) {
    const raw = String(token == null ? '' : token).trim();
    if (!raw) return '';
    const list = provinces();
    for (let i = 0; i < list.length; i++) {
      if (list[i].name === raw) return list[i].name;
    }
    const key = stripAdminSuffix(raw);
    if (!key) return '';
    for (let i = 0; i < list.length; i++) {
      if (stripAdminSuffix(list[i].name) === key) return list[i].name;
    }
    return '';
  }

  function matchCity(token, provinceName) {
    const key = stripAdminSuffix(token);
    if (!key) return null;
    const hits = cityIndex().get(key);
    if (!hits || hits.length === 0) return null;
    if (provinceName) {
      const hit = hits.find((item) => item.province === provinceName);
      if (hit) return hit;
    }
    return hits.length === 1 ? hits[0] : null;
  }

  /**
   * 没打空格时拆出地名前缀：「上海长寿路」→ 省 上海市 + 关键词 长寿路。
   * 只拆「地名 + 至少 2 个字」且前两个字里没有街道字样（路 / 街 / 道 / 巷 / 弄 / 号），
   * 避免把「北京路邮政所」「南京东路」这类街名误当成城市筛选。
   */
  function splitLocationPrefix(token, provinceName) {
    const t = norm(token);
    if (t.length < 4) return null;

    let best = null;
    const consider = (kind, name, value, rest) => {
      // 去掉紧跟在地名后的行政后缀：「吉林市船营」→ 吉林 + 船营
      const cleaned = rest.replace(/^(壮族自治区|回族自治区|维吾尔自治区|特别行政区|自治区|市|省|区|县)/, '');
      if (!cleaned || cleaned.length < 2) return;
      if (/[路街道巷弄号]/.test(cleaned.slice(0, 2))) return;
      if (!best || name.length > best.name.length) best = { kind, name, value, rest: cleaned };
    };

    provinces().forEach((p) => {
      const full = p.name;
      const short = stripAdminSuffix(full);
      [full, short].forEach((name) => {
        if (name && name.length >= 2 && t.startsWith(name)) {
          consider('province', name, full, t.slice(name.length));
        }
      });
    });

    cityIndex().forEach((hits, key) => {
      if (!key || key.length < 2 || !t.startsWith(key)) return;
      const hit = matchCity(key, provinceName);
      if (hit) consider('city', key, hit, t.slice(key.length));
    });

    return best;
  }

  function matchCountryToken(token) {
    if (typeof CountryData === 'undefined') return null;
    const t = norm(token);
    if (!t) return null;
    if (/^[a-z]{2}$/.test(t) && typeof CountryData.findByCode === 'function') {
      const byCode = CountryData.findByCode(t.toUpperCase());
      if (byCode) return byCode;
    }
    if (typeof CountryData.findByZh === 'function') {
      const byZh = CountryData.findByZh(t);
      if (byZh) return byZh;
    }
    if (typeof CountryData.findByEn === 'function') {
      const byEn = CountryData.findByEn(t);
      if (byEn) return byEn;
    }
    return null;
  }

  function mergeScope(scope, types) {
    const next = scope ? new Set(scope) : new Set();
    (types || []).forEach((type) => next.add(type));
    return next;
  }

  function scopeLabel(scope) {
    if (!scope) return '';
    return TYPE_ORDER.filter((type) => scope.has(type)).map((type) => TYPE_META[type].label).join(' / ');
  }

  function addLocationTerm(q, value) {
    const t = norm(value);
    if (!t) return;
    q.locationTerms.add(t);
    if (q.terms.indexOf(t) < 0) q.terms.push(t);
  }

  function buildHints(q) {
    const out = [];
    const add = (key, value) => {
      if (value) out.push([key, String(value)]);
    };

    if (q.intent === 'inst') add('机构号', q.codes.inst);
    else if (q.intent === 'mail') add('邮件号', q.codes.mailNo);
    else if (q.intent === 'postal') add('邮编', q.codes.postalCode);
    else if (q.intent === 'country') {
      if (q.countryHit) add('国家', `${q.countryHit.zh}（${q.countryHit.code}）`);
      else add('国家代码', q.codes.countryCode);
    } else if (q.intent === 'date') add('日期', q.dateHint);

    if (q.scope) add('范围', scopeLabel(q.scope));
    if (q.filters.province) add('省', q.filters.province);
    if (q.filters.city) add('市', q.filters.city);
    if (q.filters.district) add('区县', q.filters.district);
    if (q.filters.status) add('状态', RECORD_STATUS_LABEL[q.filters.status] || q.filters.status);
    if (q.filters.hasPhotos) add('筛选', '有照片');
    if (q.filters.hasMeter) add('筛选', '有邮资机');
    if (q.filters.hasScenic) add('筛选', '有风景戳');
    if (q.filters.instPending) add('筛选', '机构号待核');
    if (q.filters.noStampNumber) add('筛选', '无戳号');
    if (q.filters.hasCoords) add('筛选', '有坐标');
    if (q.filters.noCoords) add('筛选', '未定位');
    if (q.filters.mailStatus) add('邮件状态', MAIL_STATUS_LABEL[q.filters.mailStatus] || q.filters.mailStatus);
    if (q.filters.mailType) add('邮件种类', q.filters.mailType);
    if (q.filters.sendMethod) add('寄出方式', q.filters.sendMethod);
    if (q.filters.wishStatus) add('愿望状态', WISH_STATUS_LABEL[q.filters.wishStatus] || q.filters.wishStatus);
    if (q.filters.year) {
      add('时间', q.filters.month ? `${q.filters.year} 年 ${q.filters.month} 月` : `${q.filters.year} 年`);
    }

    const keywords = q.terms.filter((t) => !q.locationTerms.has(t));
    if (keywords.length) add('关键词', keywords.join(' '));
    return out;
  }

  /**
   * 解析一次查询。
   * 返回 { raw, terms, prepared, filters, codes, scope, intent, countryHit, hints, locationTerms }
   */
  function parseQuery(raw) {
    const text = String(raw == null ? '' : raw).trim();
    const q = {
      raw: text,
      terms: [],
      prepared: [],
      filters: {},
      codes: {},
      scope: null,
      intent: '',
      countryHit: null,
      dateHint: '',
      locationTerms: new Set(),
      hints: [],
    };
    if (!text) return q;

    const compact = text.replace(/\s+/g, '');

    // ---- 整体形态优先：一串号码 / 日期不再拆词 ----
    if (/^\d{8}$/.test(compact)) {
      q.codes.inst = compact;
      q.intent = 'inst';
    } else if (/^[A-Za-z]{2}\d{9}[A-Za-z]{2}$/.test(compact)) {
      q.codes.mailNo = compact.toUpperCase();
      q.intent = 'mail';
    } else if (/^\d{6}$/.test(compact)) {
      q.codes.postalCode = compact;
      q.intent = 'postal';
    } else if (/^[A-Za-z]{2}$/.test(compact)) {
      q.codes.countryCode = compact.toUpperCase();
      q.intent = 'country';
    } else {
      const dm = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/.exec(compact);
      if (dm) {
        q.filters.year = Number(dm[1]);
        q.filters.month = Number(dm[2]);
        q.dateHint = `${dm[1]}-${pad2(dm[2])}-${pad2(dm[3])}`;
        q.intent = 'date';
      }
    }

    const tokens = text.split(/[\s,，、;；]+/).filter(Boolean);
    const now = new Date();
    let provinceFilter = q.filters.province || '';

    tokens.forEach((token) => {
      const t = norm(token);

      // ---- 显式字段：省:北京 / 状态:营业 / 年:2024 ----
      const em = /^(省|市|区|县|状态|类型|年|月|机构号|邮编|邮件号|单号)\s*[:：]\s*(.+)$/.exec(token);
      if (em) {
        const key = em[1];
        const value = em[2].trim();
        if (key === '省') {
          const p = matchProvince(value);
          if (p) {
            q.filters.province = p;
            provinceFilter = p;
            addLocationTerm(q, value);
          } else {
            q.terms.push(norm(value));
          }
          return;
        }
        if (key === '市') {
          const c = matchCity(value, provinceFilter);
          if (c) {
            q.filters.city = c.city;
            addLocationTerm(q, value);
            if (!provinceFilter) provinceFilter = c.province;
          } else {
            q.terms.push(norm(value));
          }
          return;
        }
        if (key === '区' || key === '县') {
          q.filters.district = value;
          addLocationTerm(q, value);
          return;
        }
        if (key === '状态') {
          const s = STATUS_WORDS[norm(value)] || '';
          if (s) q.filters.status = s;
          else q.terms.push(norm(value));
          return;
        }
        if (key === '类型') {
          const mt = MAIL_TYPE_WORDS[norm(value)] || '';
          if (mt) {
            q.filters.mailType = mt;
            q.scope = mergeScope(q.scope, ['mail']);
            return;
          }
          const s = STATUS_WORDS[norm(value)] || '';
          if (s) q.filters.status = s;
          else q.terms.push(norm(value));
          return;
        }
        if (key === '年') {
          const y = Number(value);
          if (y >= 1900 && y <= 2100) q.filters.year = y;
          else q.terms.push(norm(value));
          return;
        }
        if (key === '月') {
          const m = Number(value);
          if (m >= 1 && m <= 12) q.filters.month = m;
          else q.terms.push(norm(value));
          return;
        }
        if (key === '机构号') {
          if (/^\d{8}$/.test(value)) q.codes.inst = value;
          else q.terms.push(norm(value));
          return;
        }
        if (key === '邮编') {
          const pc = value.replace(/\D/g, '');
          if (pc.length === 6) q.codes.postalCode = pc;
          else q.terms.push(norm(value));
          return;
        }
        if (key === '邮件号' || key === '单号') {
          const no = value.replace(/\s+/g, '').toUpperCase();
          if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(no)) q.codes.mailNo = no;
          else q.terms.push(norm(no));
          return;
        }
      }

      // ---- 日期 / 年份 ----
      if (t === '今年') { q.filters.year = now.getFullYear(); return; }
      if (t === '去年') { q.filters.year = now.getFullYear() - 1; return; }
      if (t === '前年') { q.filters.year = now.getFullYear() - 2; return; }
      if (t === '本月') {
        q.filters.year = now.getFullYear();
        q.filters.month = now.getMonth() + 1;
        return;
      }
      if (t === '上月' || t === '上个月') {
        const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        q.filters.year = prev.getFullYear();
        q.filters.month = prev.getMonth() + 1;
        return;
      }
      const cnYm = /^(\d{4})年(?:(\d{1,2})月)?$/.exec(t);
      if (cnYm) {
        const y = Number(cnYm[1]);
        if (y >= 1900 && y <= 2100) {
          q.filters.year = y;
          if (cnYm[2]) q.filters.month = Number(cnYm[2]);
          return;
        }
      }
      const numYm = /^(\d{4})[-./](\d{1,2})$/.exec(t);
      if (numYm) {
        const y = Number(numYm[1]);
        const m = Number(numYm[2]);
        if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12) {
          q.filters.year = y;
          q.filters.month = m;
          return;
        }
      }
      const numYmd = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/.exec(t);
      if (numYmd) {
        const y = Number(numYmd[1]);
        const m = Number(numYmd[2]);
        if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12) {
          q.filters.year = y;
          q.filters.month = m;
          q.dateHint = `${numYmd[1]}-${pad2(m)}-${pad2(Number(numYmd[3]))}`;
          return;
        }
      }

      // 只有月份：跨年份按月份找
      const monthOnly = /^(\d{1,2})月$/.exec(t);
      if (monthOnly) {
        const m = Number(monthOnly[1]);
        if (m >= 1 && m <= 12) {
          q.filters.month = m;
          return;
        }
      }

      // ---- 邮件 / 愿望 / 退信的专用词 ----
      if (MAIL_STATUS_WORDS[t]) {
        q.filters.mailStatus = MAIL_STATUS_WORDS[t];
        q.scope = mergeScope(q.scope, ['mail']);
        return;
      }
      if (MAIL_TYPE_WORDS[t]) {
        q.filters.mailType = MAIL_TYPE_WORDS[t];
        q.scope = mergeScope(q.scope, ['mail']);
        return;
      }
      if (WISH_STATUS_WORDS[t]) {
        q.filters.wishStatus = WISH_STATUS_WORDS[t];
        q.scope = mergeScope(q.scope, ['wish']);
        return;
      }
      if (SEND_METHOD_WORDS[t]) {
        q.filters.sendMethod = SEND_METHOD_WORDS[t];
        q.scope = mergeScope(q.scope, ['return']);
        return;
      }

      // ---- 日戳状态 / 特征 ----
      if (STATUS_WORDS[t]) {
        q.filters.status = STATUS_WORDS[t];
        return;
      }
      if (FEATURE_WORDS[t]) {
        q.filters[FEATURE_WORDS[t]] = true;
        return;
      }

      // ---- 搜索范围 ----
      if (SCOPE_WORDS[t]) {
        q.scope = mergeScope(q.scope, SCOPE_WORDS[t]);
        return;
      }

      // ---- 省 / 市 ----
      const prov = matchProvince(t);
      if (prov) {
        q.filters.province = prov;
        provinceFilter = prov;
        addLocationTerm(q, t);
        return;
      }
      const city = matchCity(t, provinceFilter);
      if (city) {
        q.filters.city = city.city;
        addLocationTerm(q, t);
        if (!provinceFilter) provinceFilter = city.province;
        return;
      }

      // ---- 没打空格的地名 + 网点名：上海长寿路 ----
      const split = splitLocationPrefix(t, provinceFilter);
      if (split) {
        if (split.kind === 'province') {
          q.filters.province = split.value;
          provinceFilter = split.value;
        } else {
          q.filters.city = split.value.city;
          if (!provinceFilter) provinceFilter = split.value.province;
        }
        addLocationTerm(q, split.name);
        if (split.rest) q.terms.push(split.rest);
        return;
      }

      // ---- 编码类 token ----
      if (/^\d{8}$/.test(t)) {
        if (!q.codes.inst) q.codes.inst = t;
        q.terms.push(t);
        return;
      }
      if (/^[a-z]{2}\d{9}[a-z]{2}$/.test(t)) {
        if (!q.codes.mailNo) q.codes.mailNo = t.toUpperCase();
        q.terms.push(t);
        return;
      }
      if (/^\d{6}$/.test(t)) {
        if (!q.codes.postalCode) q.codes.postalCode = t;
        q.terms.push(t);
        return;
      }

      // ---- 国家（地区）名称 / 代码：只做意图加权，词本身仍参与匹配 ----
      const country = matchCountryToken(t);
      if (country) {
        if (!q.intent) q.intent = 'country';
        if (!q.countryHit) q.countryHit = country;
      }

      q.terms.push(t);
    });

    // ---- 收尾：编码也作为关键词，便于跨表命中 ----
    if (q.codes.inst && q.terms.indexOf(q.codes.inst) < 0) q.terms.push(q.codes.inst);
    if (q.codes.mailNo) {
      const no = q.codes.mailNo.toLowerCase();
      if (q.terms.indexOf(no) < 0) q.terms.push(no);
    }
    if (q.codes.postalCode && q.terms.indexOf(q.codes.postalCode) < 0) q.terms.push(q.codes.postalCode);
    if (q.codes.countryCode) {
      const code = q.codes.countryCode.toLowerCase();
      if (q.terms.indexOf(code) < 0) q.terms.push(code);
    }

    // 停用词只在还有别的关键词时丢弃，避免整句被清空
    if (q.terms.length > 1) {
      const kept = q.terms.filter((term) => !STOP_WORDS.has(term));
      if (kept.length) q.terms = kept;
    }
    q.terms = Array.from(new Set(q.terms));
    q.prepared = q.terms.map(prepareTerm);

    if (q.filters.month != null) {
      const m = Number(q.filters.month);
      if (!(m >= 1 && m <= 12)) delete q.filters.month;
      else q.filters.month = m;
    }
    if (q.filters.year != null) {
      const y = Number(q.filters.year);
      if (!(y >= 1900 && y <= 2100)) delete q.filters.year;
      else q.filters.year = y;
    }

    q.hints = buildHints(q);
    return q;
  }

  // ============================================================
  // 页面与功能命令
  // ============================================================

  const COMMANDS = [
    { id: 'records', label: '日戳记录', desc: '浏览、筛选与批量编辑日戳记录', keys: 'jilu records riqi liebiao', run: () => click('btn-show-records') },
    { id: 'add-record', label: '录入日戳', desc: '新增一条日戳记录', keys: 'luru xinzeng add new', run: () => click('btn-add-record') },
    { id: 'wishlist', label: '愿望清单', desc: '要去信求戳的邮局', keys: 'yuanwang wish qiuci', run: () => click('btn-show-wishlist') },
    { id: 'po-search', label: '网点检索', desc: '在参考库中按名称 / 行政区划找网点', keys: 'wangdian jiansuo po search', run: () => click('btn-show-po-search') },
    { id: 'meter', label: '邮资机戳', desc: '邮资机戳记录与图片', keys: 'youziji meter', run: () => click('btn-show-meter') },
    { id: 'gallery', label: '邮戳图片', desc: '按图片浏览日戳与机戳', keys: 'youchuo tupian gallery', run: () => click('btn-show-gallery') },
    { id: 'maintenance', label: '数据安全', desc: '备份 / 恢复 / 图片管理 / 回收站', keys: 'shuju anquan backup', run: () => click('btn-show-maintenance') },
    { id: 'statistics', label: '统计', desc: '收集数据看板', keys: 'tongji statistics stats', run: () => click('btn-show-statistics') },
    { id: 'achievements', label: '成就', desc: '徽章墙、点亮地图与年度总结', keys: 'chengjiu achievements badges', run: () => click('btn-show-achievements') },
    { id: 'office-map', label: '网点分布', desc: '在地图上查看已收集网点', keys: 'fenbu map', run: () => click('btn-show-office-map') },
    { id: 'tools', label: '工具箱', desc: '机构号、条码、随机网点等', keys: 'gongjuxiang tools', run: () => click('btn-show-tools') },
    { id: 'mail', label: '收发邮件', desc: '待发 / 在途 / 妥收 同一页，标签切换', keys: 'shoufa youjian mail', run: () => showMail('mail') },
    { id: 'mail-pending', label: '待发邮件', desc: '还没发出的邮件', keys: 'daifa pending', run: () => showMail('mail-pending') },
    { id: 'mail-transit', label: '在途邮件', desc: '已发出、等待妥收', keys: 'zaitu transit', run: () => showMail('mail-transit') },
    { id: 'mail-delivered', label: '妥收邮件', desc: '已经收到的邮件', keys: 'tuoshou delivered', run: () => showMail('mail-delivered') },
    { id: 'mail-return', label: '国际退信', desc: '寄往境外被退回的邮件', keys: 'guoji tuixin return', run: () => clickPage('mail-return') },
    { id: 'mail-query', label: '邮件查询', desc: '17TRACK 单号查询', keys: 'youjian chaxun track', run: () => clickPage('mail-query') },
    { id: 'crawler', label: '数据抓取', desc: '抓取 / 对比网点数据', keys: 'zhuashu crawler', run: () => click('btn-show-crawler') },
    { id: 'postal-search', label: '港澳台网点查询', desc: '香港 / 澳门 / 台湾网点', keys: 'gangaotai postal', run: () => click('btn-show-postal-search') },
    { id: 'postal-crawler', label: '港澳台数据抓取', desc: '抓取港澳台网点数据', keys: 'gangaotai zhuashu', run: () => click('btn-show-postal-crawler') },
    { id: 'theme', label: '切换外观', desc: '跟随系统 / 浅色 / 深色', keys: 'zhuti theme dark light', run: () => click('btn-theme-toggle') },
    { id: 'refresh', label: '刷新数据', desc: '重新汇总地图与统计', keys: 'shuaxin refresh', run: () => click('btn-refresh') },
    { id: 'about', label: '关于', desc: '版本、运行环境与外观', keys: 'guanyu about', run: () => click('btn-show-about') },
  ];

  const HOME_COMMANDS = ['records', 'add-record', 'po-search', 'wishlist', 'meter', 'statistics', 'maintenance', 'mail-return'];
  const EXAMPLES = ['北京 主题邮局', '35000447', 'RR123456789CN', '美国 退信', '2024 有照片', '上海 长寿路'];

  function field(key, text, weight) {
    const t = norm(text);
    return t ? { key, text: t, weight } : null;
  }

  function buildCommandEntries() {
    return COMMANDS.map((cmd) => ({
      type: 'command',
      id: cmd.id,
      command: cmd,
      title: cmd.label,
      subtitle: cmd.desc,
      meta: '页面',
      fields: [
        field('label', cmd.label, 2.6),
        field('keys', cmd.keys, 1.8),
        field('desc', cmd.desc, 1),
      ].filter(Boolean),
      years: [],
      ym: [],
      ts: 0,
    }));
  }

  const COMMAND_ENTRIES = buildCommandEntries();

  // ============================================================
  // 索引：只在数据变化后重建；网点参考库单独按名称索引
  // ============================================================

  let indexCache = null;
  let poCache = null;

  function buildRecordEntries() {
    const out = [];
    if (typeof RecordStore === 'undefined' || typeof RecordStore.getAll !== 'function') return out;

    RecordStore.getAll().forEach((rec) => {
      if (!rec) return;
      const d = digits(rec.cancelDate);
      const dates = RecordStore.getStampDates(rec);
      const dp = dateParts(dates);
      const title = rec.postOffice || '(无名称)';
      const loc = locText(rec.province, rec.city, rec.district);
      const stamps = (typeof RecordStore.formatStamps === 'function')
        ? RecordStore.formatStamps(rec, ' ')
        : (Array.isArray(rec.stampNumbers) ? rec.stampNumbers.join(' ') : '');
      const scenic = Array.isArray(rec.scenicNames) ? rec.scenicNames.join(' ') : '';
      const meter = [rec.meterModel, rec.meterNo, rec.meterHeader, rec.meterLowerRing]
        .filter(Boolean).join(' ');
      const tags = Array.isArray(rec.tags) ? rec.tags.join(' ') : '';
      const dateText = dates.map(v => fmtDigitsDate(v) + ' ' + v).join(' ');

      out.push({
        type: 'record',
        id: rec.id,
        rec,
        title,
        subtitle: [
          loc,
          rec.institutionCode ? `机构号 ${rec.institutionCode}` : '',
          rec.postalCode ? `邮编 ${rec.postalCode}` : '',
          tags ? `标签 ${tags}` : '',
          d ? RecordStore.dateSummary(rec) : '',
        ].filter(Boolean).join(' · '),
        meta: RECORD_STATUS_LABEL[rec.status || 'open'] || '',
        fields: [
          field('name', title, 3),
          field('inst', rec.institutionCode, 3.2),
          field('postal', rec.postalCode, 2.4),
          field('loc', [rec.province, rec.city, rec.district].filter(Boolean).join(' '), 1.6),
          field('date', dateText, 1.2),
          field('stamps', stamps, 1.7),
          field('scenic', scenic, 1.6),
          field('meter', meter, 1.4),
          field('tags', tags, 2.2),
          field('notes', rec.notes, 1),
        ].filter(Boolean),
        years: dp.years,
        ym: dp.ym,
        ts: Date.parse(rec.createdAt) || 0,
      });
    });
    return out;
  }

  function buildMeterEntries() {
    const out = [];
    if (typeof MeterStore === 'undefined' || typeof MeterStore.getAll !== 'function') return out;

    MeterStore.getAll().forEach((rec) => {
      if (!rec) return;
      const d = digits(rec.printDate);
      const dp = dateParts([rec.printDate]);
      const title = rec.printOffice || '(无打印网点)';
      const loc = locText(rec.province, rec.city, rec.district);

      out.push({
        type: 'meter',
        id: rec.id,
        rec,
        title,
        subtitle: [
          loc,
          rec.meterModel,
          rec.meterNo,
          rec.meterUpperRing ? `上环 ${rec.meterUpperRing}` : '',
          rec.meterLowerRing ? `下环 ${rec.meterLowerRing}` : '',
          rec.meterHeader ? `表头 ${rec.meterHeader}` : '',
          d ? fmtDigitsDate(d) : '',
        ].filter(Boolean).join(' · '),
        meta: '',
        fields: [
          field('name', title, 3),
          field('meterNo', rec.meterNo, 3.2),
          field('model', rec.meterModel, 2.2),
          field('header', rec.meterHeader, 1.8),
          field('rings', [rec.meterUpperRing, rec.meterLowerRing].filter(Boolean).join(' '), 1.5),
          field('loc', [rec.province, rec.city, rec.district].filter(Boolean).join(' '), 1.6),
          field('date', d ? fmtDigitsDate(d) + ' ' + d : '', 1.2),
          field('notes', rec.notes, 1),
        ].filter(Boolean),
        years: dp.years,
        ym: dp.ym,
        ts: Date.parse(rec.createdAt) || 0,
      });
    });
    return out;
  }

  function buildMailEntries() {
    const out = [];
    if (typeof MailStore === 'undefined' || typeof MailStore.getAll !== 'function') return out;

    MailStore.getAll().forEach((rec) => {
      if (!rec) return;
      const dp = dateParts([rec.sendDate]);
      const fromTo = [rec.fromPlace, rec.toPlace].filter(Boolean).join(' → ');
      const statusLabel = MAIL_STATUS_LABEL[rec.status] || rec.status || '';

      out.push({
        type: 'mail',
        id: rec.id,
        rec,
        title: rec.mailNo || `（${statusLabel || '邮件'}无号码）`,
        subtitle: [rec.mailType, rec.sendDate, fromTo].filter(Boolean).join(' · '),
        meta: statusLabel,
        fields: [
          field('mailNo', rec.mailNo, 3.2),
          field('type', rec.mailType, 1.6),
          field('from', rec.fromPlace, 1.8),
          field('to', rec.toPlace, 1.8),
          field('content', rec.content, 1.2),
          field('date', [rec.sendDate, digits(rec.sendDate)].filter(Boolean).join(' '), 1.2),
        ].filter(Boolean),
        years: dp.years,
        ym: dp.ym,
        ts: Date.parse(rec.createdAt) || 0,
      });
    });
    return out;
  }

  function buildReturnEntries() {
    const out = [];
    if (typeof ReturnStore === 'undefined' || typeof ReturnStore.getAll !== 'function') return out;

    ReturnStore.getAll().forEach((rec) => {
      if (!rec) return;
      const dp = dateParts([rec.sendDate, rec.arriveDate, rec.returnDate, rec.recoverDate]);
      const route = (typeof ReturnStore.routeSummary === 'function')
        ? ReturnStore.routeSummary(rec.route)
        : '';
      const progress = rec.recoverDate ? '已收回'
        : (rec.returnDate ? '已返回' : (rec.arriveDate ? '已寄达' : '已寄出'));
      const country = [rec.countryZh, rec.countryEn].filter(Boolean).join(' ');

      out.push({
        type: 'return',
        id: rec.id,
        rec,
        title: rec.mailNo || `${rec.countryZh || '国际'}退信`,
        subtitle: [
          country,
          rec.sendMethod,
          rec.sendDate ? `寄出 ${rec.sendDate}` : '',
          rec.acceptOffice ? `接收 ${rec.acceptOffice}` : '',
        ].filter(Boolean).join(' · '),
        meta: progress,
        fields: [
          field('mailNo', rec.mailNo, 3.2),
          field('countryZh', rec.countryZh, 2.6),
          field('countryEn', rec.countryEn, 2.2),
          field('countryCode', rec.countryCode, 2.6),
          field('offices', [rec.acceptOffice, rec.exportOffice].filter(Boolean).join(' '), 1.8),
          field('method', rec.sendMethod, 1.4),
          field('route', route, 1.2),
          field('notes', rec.notes, 1),
          field('date', [rec.sendDate, rec.arriveDate, rec.returnDate, rec.recoverDate]
            .filter(Boolean).join(' '), 1.2),
        ].filter(Boolean),
        years: dp.years,
        ym: dp.ym,
        ts: Date.parse(rec.createdAt) || 0,
      });
    });
    return out;
  }

  function buildWishEntries() {
    const out = [];
    if (typeof WishStore === 'undefined' || typeof WishStore.getAll !== 'function') return out;

    WishStore.getAll().forEach((rec) => {
      if (!rec) return;
      const dp = dateParts([rec.sendDate, rec.replyDate]);
      const loc = locText(rec.province, rec.city, rec.district);

      out.push({
        type: 'wish',
        id: rec.id,
        rec,
        title: rec.name || '(无名称)',
        subtitle: [
          loc,
          rec.postalCode ? `邮编 ${rec.postalCode}` : '',
          rec.sendDate ? `寄出 ${rec.sendDate}` : '',
          rec.replyDate ? `回复 ${rec.replyDate}` : '',
        ].filter(Boolean).join(' · '),
        meta: WISH_STATUS_LABEL[rec.status] || rec.status || '',
        fields: [
          field('name', rec.name, 3),
          field('address', rec.address, 1.6),
          field('postal', rec.postalCode, 2.2),
          field('content', WishStore.requestText(rec), 1.2),
          field('notes', rec.notes, 1),
          field('loc', [rec.province, rec.city, rec.district].filter(Boolean).join(' '), 1.6),
          field('date', [rec.sendDate, rec.replyDate, digits(rec.sendDate), digits(rec.replyDate)]
            .filter(Boolean).join(' '), 1.2),
        ].filter(Boolean),
        years: dp.years,
        ym: dp.ym,
        ts: Date.parse(rec.createdAt) || 0,
      });
    });
    return out;
  }

  function buildCountryEntries() {
    const out = [];
    if (typeof CountryData === 'undefined' || typeof CountryData.all !== 'function') return out;

    CountryData.all().forEach((c) => {
      out.push({
        type: 'country',
        id: c.code,
        rec: c,
        title: `${c.zh}（${c.code}）`,
        subtitle: c.en,
        meta: '国家 / 地区',
        fields: [
          field('zh', c.zh, 3),
          field('en', c.en, 2.4),
          field('code', c.code, 3),
        ].filter(Boolean),
        years: [],
        ym: [],
        ts: 0,
      });
    });
    return out;
  }

  function ensureIndex() {
    if (indexCache) return indexCache;
    indexCache = {
      records: buildRecordEntries(),
      meters: buildMeterEntries(),
      mails: buildMailEntries(),
      returns: buildReturnEntries(),
      wishes: buildWishEntries(),
      countries: buildCountryEntries(),
      commands: COMMAND_ENTRIES,
    };
    return indexCache;
  }

  function poSignature() {
    if (typeof PODatabase === 'undefined' || typeof PODatabase.count !== 'function') return '';
    let stats = {};
    try {
      stats = (typeof PODatabase.getStats === 'function' && PODatabase.getStats()) || {};
    } catch (e) {
      stats = {};
    }
    const hist = (typeof PODatabase.historyCount === 'function') ? PODatabase.historyCount() : 0;
    return [PODatabase.count(), hist, stats.lastImportTime || ''].join('|');
  }

  /** 网点参考库约 11 万条：只缓存「记录 + 小写名称」，查询时用快速匹配扫描 */
  function ensurePOIndex() {
    if (typeof PODatabase === 'undefined' || typeof PODatabase.search !== 'function') return null;
    const key = poSignature();
    if (!key) return null;
    if (poCache && poCache.key === key) return poCache;

    let records = [];
    try {
      records = PODatabase.search({ limit: Number.MAX_SAFE_INTEGER, includeHistory: true }) || [];
    } catch (e) {
      console.warn('[GlobalSearch] 读取网点参考库失败:', e);
      return null;
    }
    poCache = {
      key,
      records,
      names: records.map((rec) => norm(rec && rec.name)),
    };
    return poCache;
  }

  // ============================================================
  // 匹配执行
  // ============================================================

  function scoreEntry(entry, prepared) {
    if (!prepared || prepared.length === 0) return { score: 0, field: null };

    let total = 0;
    let bestField = null;
    let bestScore = -1;

    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      let termBest = -1;
      let termField = null;

      for (let j = 0; j < entry.fields.length; j++) {
        const f = entry.fields[j];
        if (!f.text) continue;
        const s = matchField(f.text, p);
        if (s < 0) continue;
        const weighted = s * f.weight;
        if (weighted > termBest) {
          termBest = weighted;
          termField = f;
        }
      }

      if (termBest < 0) return { score: -1, field: null };
      total += termBest;
      if (termBest > bestScore) {
        bestScore = termBest;
        bestField = termField;
      }
    }
    return { score: total, field: bestField ? bestField.key : null };
  }

  function recencyBonus(entry) {
    if (!entry.ts) return 0;
    const days = (Date.now() - entry.ts) / 86400000;
    if (days < 0) return 20;
    return Math.max(0, Math.round(20 - days / 15));
  }

  function intentBoost(entry, q) {
    let bonus = 0;
    if (q.intent === 'inst' && q.codes.inst) {
      if (entry.type === 'record' && String(entry.rec.institutionCode || '') === q.codes.inst) bonus += 5000;
    } else if (q.intent === 'mail' && q.codes.mailNo) {
      if ((entry.type === 'mail' || entry.type === 'return')
        && String(entry.rec.mailNo || '').toUpperCase() === q.codes.mailNo) bonus += 5000;
    } else if (q.intent === 'postal' && q.codes.postalCode) {
      if ((entry.type === 'record' || entry.type === 'po')
        && String(entry.rec.postalCode || '') === q.codes.postalCode) bonus += 3000;
    } else if (q.intent === 'country') {
      const hit = q.countryHit;
      if (entry.type === 'country') {
        if (hit && entry.rec.code === hit.code) bonus += 5000;
        else if (q.codes.countryCode && entry.rec.code === q.codes.countryCode) bonus += 5000;
      }
    }
    return bonus;
  }

  function passFilters(entry, f) {
    if (!f) return true;

    if (f.year && (!entry.years || entry.years.indexOf(f.year) < 0)) return false;
    if (f.month && (!entry.ym || !entry.ym.some((pair) => pair[1] === f.month && (!f.year || pair[0] === f.year)))) {
      return false;
    }

    switch (entry.type) {
      case 'record': {
        const rec = entry.rec;
        if (f.province && !sameAdmin(rec.province, f.province)) return false;
        if (f.city && !sameAdmin(rec.city, f.city)) return false;
        if (f.district && !sameAdmin(rec.district, f.district)) return false;
        if (f.status && (rec.status || 'open') !== f.status) return false;
        if (f.hasPhotos && !(Array.isArray(rec.photos) && rec.photos.some(Boolean))) return false;
        if (f.hasMeter && !rec.hasPostageMeter) return false;
        if (f.hasScenic
          && !rec.hasScenicPostmark
          && !(Array.isArray(rec.scenicNames) && rec.scenicNames.some(Boolean))) return false;
        if (f.instPending && !rec.instCodePending) return false;
        if (f.noStampNumber) {
          const stamps = (typeof RecordStore !== 'undefined' && typeof RecordStore.getStamps === 'function')
            ? RecordStore.getStamps(rec)
            : [];
          if (!stamps.some(s => !s.number && ((!f.year && !f.month) || s.cancelDates.some(d => {
            const parts = dateParts([d]);
            return (!f.year || parts.years.includes(f.year)) && (!f.month || parts.ym.some(pair => pair[1] === f.month));
          })))) return false;
        }
        if (f.hasCoords || f.noCoords) {
          const coords = (typeof RecordStore !== 'undefined' && typeof RecordStore.getCoords === 'function')
            ? RecordStore.getCoords(rec)
            : null;
          if (f.hasCoords && !coords) return false;
          if (f.noCoords && coords) return false;
        }
        return true;
      }
      case 'po':
        if (f.province && !sameAdmin(entry.rec.province, f.province)) return false;
        if (f.city && !sameAdmin(entry.rec.city, f.city)) return false;
        if (f.district && !sameAdmin(entry.rec.district, f.district)) return false;
        return true;
      case 'mail':
        if (f.mailStatus && entry.rec.status !== f.mailStatus) return false;
        if (f.mailType && entry.rec.mailType !== f.mailType) return false;
        return true;
      case 'return':
        if (f.sendMethod && entry.rec.sendMethod !== f.sendMethod) return false;
        return true;
      case 'wish':
        if (f.province && !sameAdmin(entry.rec.province, f.province)) return false;
        if (f.city && !sameAdmin(entry.rec.city, f.city)) return false;
        if (f.wishStatus && entry.rec.status !== f.wishStatus) return false;
        return true;
      case 'meter':
        if (f.province && !sameAdmin(entry.rec.province, f.province)) return false;
        if (f.city && !sameAdmin(entry.rec.city, f.city)) return false;
        return true;
      default:
        return true;
    }
  }

  /**
   * 筛选条件是否适用于该类型。
   * 省 / 市 / 县不在这里排除：它们同时会作为关键词保留，邮件、退信等没有行政区划字段的类型
   * 仍能用「北京」去匹配寄出地 / 寄达地 / 备注。只有状态、照片、邮件状态这类
   * 只对某一张表有意义的条件才会把其它类型整体排除。
   */
  const HARD_FILTER_TYPES = [
    ['status', ['record']],
    ['hasPhotos', ['record']],
    ['hasMeter', ['record']],
    ['hasScenic', ['record']],
    ['instPending', ['record']],
    ['noStampNumber', ['record']],
    ['hasCoords', ['record']],
    ['noCoords', ['record']],
    ['mailStatus', ['mail']],
    ['mailType', ['mail']],
    ['sendMethod', ['return']],
    ['wishStatus', ['wish']],
    ['year', ['record', 'meter', 'mail', 'return', 'wish']],
    ['month', ['record', 'meter', 'mail', 'return', 'wish']],
  ];

  function typeAllowed(type, q) {
    if (q.scope && !q.scope.has(type)) return false;
    if (type === 'command') return true;
    for (let i = 0; i < HARD_FILTER_TYPES.length; i++) {
      const key = HARD_FILTER_TYPES[i][0];
      if (q.filters[key] && HARD_FILTER_TYPES[i][1].indexOf(type) < 0) return false;
    }
    return true;
  }

  function matchEntries(entries, q) {
    const out = [];
    if (!entries || entries.length === 0) return out;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!passFilters(entry, q.filters)) continue;
      const m = scoreEntry(entry, q.prepared);
      if (m.score < 0) continue;

      // 地名筛选命中时给同省 / 同市的结果一点加权：
      // 「北京」应该先出北京的记录，而不是恰好寄出地写着北京的邮件。
      let locBonus = 0;
      if (entry.rec) {
        if (q.filters.province && sameAdmin(entry.rec.province, q.filters.province)) locBonus += 600;
        if (q.filters.city && sameAdmin(entry.rec.city, q.filters.city)) locBonus += 400;
      }

      out.push({
        entry,
        score: m.score + intentBoost(entry, q) + recencyBonus(entry) + locBonus,
        field: m.field,
      });
    }

    out.sort((a, b) => b.score - a.score
      || (b.entry.ts || 0) - (a.entry.ts || 0)
      || a.entry.title.localeCompare(b.entry.title, 'zh-Hans-CN'));
    return out;
  }

  /** 命令只按非地名关键词匹配：输入「北京 统计」时，命令「统计」仍然应该出现 */
  function matchCommands(q) {
    const prepared = [];
    q.prepared.forEach((p, i) => {
      if (!q.locationTerms.has(q.terms[i])) prepared.push(p);
    });
    if (prepared.length === 0) return [];

    const out = [];
    COMMAND_ENTRIES.forEach((entry) => {
      const m = scoreEntry(entry, prepared);
      if (m.score < 0) return;
      out.push({ entry, score: m.score, field: m.field });
    });
    out.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title, 'zh-Hans-CN'));
    return out;
  }

  // ============================================================
  // 网点参考库：11 万条，按名称索引 + 快速匹配，保留得分最高的若干条
  // ============================================================

  function pushTop(list, item, limit) {
    let pos = list.length;
    while (pos > 0 && list[pos - 1].score < item.score) pos--;
    list.splice(pos, 0, item);
    if (list.length > limit) list.pop();
  }

  function searchPO(q) {
    const index = ensurePOIndex();
    if (!index) return { total: 0, matches: [] };

    const f = q.filters;
    const prepared = q.prepared;
    const code = q.codes.postalCode || '';
    const items = [];
    let total = 0;

    for (let i = 0; i < index.records.length; i++) {
      const rec = index.records[i];
      if (!rec) continue;
      if (f.province && !sameAdmin(rec.province, f.province)) continue;
      if (f.city && !sameAdmin(rec.city, f.city)) continue;
      if (f.district && !sameAdmin(rec.district, f.district)) continue;
      if (code && String(rec.postalCode || '') !== code) continue;

      const nameLower = index.names[i];
      const address = rec.address || '';
      let score = 0;
      let ok = true;

      for (let j = 0; j < prepared.length; j++) {
        const p = prepared[j];
        const nameScore = quickScore(nameLower, p.raw) * 3;
        const pcScore = quickScore(String(rec.postalCode || ''), p.raw) * 2.4;
        const locScore = Math.max(
          quickScore(rec.province || '', p.raw),
          quickScore(rec.city || '', p.raw),
          quickScore(rec.district || '', p.raw)
        ) * 1.5;
        const addrHay = p.ascii ? address.toLowerCase() : address;
        const addrScore = quickScore(addrHay, p.raw) * 0.9;
        const best = Math.max(nameScore, pcScore, locScore, addrScore);
        if (best <= 0) { ok = false; break; }
        score += best;
      }
      if (!ok) continue;

      // 与本地记录一致：地名筛选命中时给同省 / 同市的结果加权
      if (f.province) score += 600;
      if (f.city) score += 400;

      total++;
      pushTop(items, { rec, score }, PO_SCAN_TOP);
    }

    items.sort((a, b) => b.score - a.score
      || (a.rec.historical ? 1 : 0) - (b.rec.historical ? 1 : 0)
      || String(a.rec.name || '').localeCompare(String(b.rec.name || ''), 'zh-Hans-CN'));

    const matches = items.slice(0, GROUP_CAP.po);
    matches.forEach((item) => {
      item.collected = !item.rec.historical
        && typeof Tools !== 'undefined'
        && typeof Tools.isCollected === 'function'
        && Tools.isCollected(item.rec);
    });
    return { total, matches };
  }

  // ============================================================
  // 结果组装
  // ============================================================

  function makeGroup(type, matches, q) {
    const cap = GROUP_CAP[type] || 5;
    const items = matches.slice(0, cap).map((match) => toDisplay(type, match, q));
    return {
      type,
      label: TYPE_META[type].label,
      total: matches.length,
      items,
      score: matches[0] ? matches[0].score : 0,
    };
  }

  /** 备注 / 求戳内容命中时截一段上下文；标题已经命中就不重复显示 */
  function fieldSnippet(entry, fieldKey, q) {
    if (!fieldKey || (fieldKey !== 'notes' && fieldKey !== 'content')) return '';
    const text = fieldKey === 'notes'
      ? (entry.rec && entry.rec.notes)
      : (entry.type === 'wish' ? WishStore.requestText(entry.rec) : entry.rec && entry.rec.content);
    if (!text) return '';

    const hay = norm(entry.title + ' ' + (entry.subtitle || ''));
    if (q.terms.some((term) => term && hay.indexOf(term) >= 0)) return '';
    return (fieldKey === 'notes' ? '备注：' : '内容：') + snippet(text, q.terms);
  }

  function toDisplay(type, match, q) {
    const entry = match.entry;
    let subtitle = entry.subtitle || '';
    const extra = fieldSnippet(entry, match.field, q);
    if (extra) subtitle = subtitle ? subtitle + ' · ' + extra : extra;

    return {
      type,
      entry,
      rec: entry.rec,
      command: entry.command,
      title: entry.title,
      titleHtml: markHtml(entry.title, q.terms),
      subtitleHtml: markHtml(subtitle, q.terms),
      meta: entry.meta || '',
      metaClass: '',
      score: match.score,
    };
  }

  function makePOGroup(po, q) {
    const items = po.matches.map((match) => {
      const rec = match.rec;
      const loc = locText(rec.province, rec.city, rec.district);
      const bits = [
        loc,
        rec.postalCode ? `邮编 ${rec.postalCode}` : '',
        rec.source === 'post' ? 'POST' : 'SPB',
        rec.historical ? '历史归档' : '',
      ].filter(Boolean);

      return {
        type: 'po',
        rec,
        title: rec.name || '(无名称)',
        titleHtml: markHtml(rec.name || '(无名称)', q.terms),
        subtitleHtml: markHtml(bits.join(' · '), q.terms),
        meta: match.collected ? '已收集' : (rec.historical ? '历史' : ''),
        metaClass: match.collected ? ' is-ok' : '',
        score: match.score,
      };
    });

    return {
      type: 'po',
      label: TYPE_META.po.label,
      total: po.total,
      items,
      score: items.length ? items[0].score : 0,
    };
  }

  // ============================================================
  // 搜索主流程
  // ============================================================

  function runSearch(raw) {
    state.query = String(raw == null ? '' : raw);
    const q = parseQuery(state.query);
    state.parsed = q;
    renderIntent(q);

    if (!state.query.trim()) {
      state.groups = [];
      state.items = [];
      state.active = -1;
      renderHome();
      return;
    }

    const index = ensureIndex();
    const groups = [];

    if (typeAllowed('command', q)) {
      const matches = matchCommands(q);
      if (matches.length) groups.push(makeGroup('command', matches, q));
    }
    if (typeAllowed('record', q)) {
      const matches = matchEntries(index.records, q);
      if (matches.length) groups.push(makeGroup('record', matches, q));
    }
    if (typeAllowed('po', q)) {
      const po = searchPO(q);
      if (po.total > 0) groups.push(makePOGroup(po, q));
    }
    if (typeAllowed('mail', q)) {
      const matches = matchEntries(index.mails, q);
      if (matches.length) groups.push(makeGroup('mail', matches, q));
    }
    if (typeAllowed('return', q)) {
      const matches = matchEntries(index.returns, q);
      if (matches.length) groups.push(makeGroup('return', matches, q));
    }
    if (typeAllowed('wish', q)) {
      const matches = matchEntries(index.wishes, q);
      if (matches.length) groups.push(makeGroup('wish', matches, q));
    }
    if (typeAllowed('meter', q)) {
      const matches = matchEntries(index.meters, q);
      if (matches.length) groups.push(makeGroup('meter', matches, q));
    }
    if (typeAllowed('country', q)) {
      let matches = matchEntries(index.countries, q);
      // 二字代码只认代码本身：否则「US」会把 Australia 之类含 us 的国家一起带出来
      if (q.intent === 'country' && q.codes.countryCode) {
        const exact = matches.filter((m) => m.entry.rec.code === q.codes.countryCode);
        if (exact.length) matches = exact;
      }
      if (matches.length) groups.push(makeGroup('country', matches, q));
    }

    if (q.terms.length > 0) {
      groups.sort((a, b) => (b.score - a.score) || (TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type)));
    } else {
      groups.sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type));
    }

    state.groups = groups;
    state.items = [];
    groups.forEach((group) => {
      group.items.forEach((item) => {
        item.idx = state.items.length;
        state.items.push(item);
      });
    });
    state.active = state.items.length ? 0 : -1;
    renderResults();
  }

  // ============================================================
  // 渲染
  // ============================================================

  function itemHtml(item) {
    return `<button type="button" class="gs-item" id="gs-opt-${item.idx}" data-idx="${item.idx}" role="option" aria-selected="false">`
      + `<span class="gs-item-badge gs-badge-${item.type}">${escHtml(TYPE_META[item.type].badge)}</span>`
      + '<span class="gs-item-main">'
      + `<span class="gs-item-title">${item.titleHtml}</span>`
      + (item.subtitleHtml ? `<span class="gs-item-sub">${item.subtitleHtml}</span>` : '')
      + '</span>'
      + (item.meta ? `<span class="gs-item-meta${item.metaClass || ''}">${escHtml(item.meta)}</span>` : '')
      + '</button>';
  }

  function renderResults() {
    if (!els.results) return;
    if (state.groups.length === 0) {
      renderNoResults();
      return;
    }

    let html = '';
    state.groups.forEach((group) => {
      html += `<div class="gs-group" data-group="${group.type}">`
        + `<div class="gs-group-head"><span>${escHtml(group.label)}</span>`
        + `<span class="gs-group-count">${group.total}</span></div>`;

      group.items.forEach((item) => { html += itemHtml(item); });

      if (group.type !== 'country' && group.type !== 'command' && group.total > group.items.length) {
        html += `<button type="button" class="gs-more" data-more="${group.type}">查看全部 ${group.total} 条 →</button>`;
      }
      html += '</div>';
    });

    els.results.innerHTML = html;
    applyActive(false);
  }

  function applyActive(doScroll) {
    if (!els.results) return;
    const nodes = els.results.querySelectorAll('.gs-item');
    nodes.forEach((node, i) => {
      const on = i === state.active;
      node.classList.toggle('is-active', on);
      node.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    if (els.input) {
      els.input.setAttribute('aria-activedescendant', state.active >= 0 ? `gs-opt-${state.active}` : '');
    }

    // 鼠标悬停只换高亮、不滚动：否则列表边缘会来回跳
    const active = nodes[state.active];
    if (doScroll && active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  }

  function setActive(index, doScroll) {
    if (index === state.active) return;
    state.active = index;
    applyActive(doScroll);
  }

  function renderIntent(q) {
    if (!els.intent) return;
    const smart = q && (q.intent || q.scope || Object.keys(q.filters).length > 0);
    if (!smart || !state.query.trim()) {
      els.intent.hidden = true;
      els.intent.innerHTML = '';
      return;
    }
    els.intent.hidden = false;
    els.intent.innerHTML = '<span class="gs-intent-label">智能识别</span>'
      + q.hints.map(([key, value]) => `<span class="gs-tag"><b>${escHtml(key)}</b>${escHtml(value)}</span>`).join('');
  }

  function dataCounts() {
    const countOf = (store) => (store && typeof store.count === 'function') ? store.count() : 0;
    return [
      ['日戳', typeof RecordStore !== 'undefined' ? countOf(RecordStore) : 0],
      ['网点', typeof PODatabase !== 'undefined' ? countOf(PODatabase) : 0],
      ['邮件', typeof MailStore !== 'undefined' ? countOf(MailStore) : 0],
      ['退信', typeof ReturnStore !== 'undefined' ? countOf(ReturnStore) : 0],
      ['愿望', typeof WishStore !== 'undefined' ? countOf(WishStore) : 0],
      ['机戳', typeof MeterStore !== 'undefined' ? countOf(MeterStore) : 0],
    ];
  }

  function renderHome() {
    if (!els.results) return;
    if (els.input) els.input.setAttribute('aria-activedescendant', '');
    const recent = loadRecent();
    const parts = [];

    if (recent.length) {
      parts.push('<div class="gs-home-section">'
        + '<div class="gs-home-title"><span>最近搜索</span>'
        + '<button type="button" class="gs-link" data-act="clear-recent">清除</button></div>'
        + '<div class="gs-chips">'
        + recent.map((r) => `<button type="button" class="gs-chip" data-fill="${escAttr(r)}">${escHtml(r)}</button>`).join('')
        + '</div></div>');
    }

    parts.push('<div class="gs-home-section">'
      + '<div class="gs-home-title"><span>快捷入口</span></div>'
      + '<div class="gs-chips">'
      + HOME_COMMANDS.map((id) => {
        const cmd = COMMANDS.find((item) => item.id === id);
        return cmd
          ? `<button type="button" class="gs-chip" data-command="${cmd.id}">${escHtml(cmd.label)}</button>`
          : '';
      }).join('')
      + '</div></div>');

    parts.push('<div class="gs-home-section">'
      + '<div class="gs-home-title"><span>数据概况</span></div>'
      + '<div class="gs-stats">'
      + dataCounts().map(([label, n]) => `<span class="gs-stat">${escHtml(label)} <strong>${escHtml(fmtCount(n))}</strong></span>`).join('')
      + '</div></div>');

    parts.push('<div class="gs-home-section">'
      + '<div class="gs-home-title"><span>试试这样搜</span></div>'
      + '<div class="gs-chips">'
      + EXAMPLES.map((x) => `<button type="button" class="gs-chip" data-fill="${escAttr(x)}">${escHtml(x)}</button>`).join('')
      + '</div>'
      + '<p class="gs-home-tip">支持机构号、邮件号、邮编、国家代码，也支持「北京 主题邮局」「2024 有照片」「美国 退信」这样的组合；错一个字也能找到。</p>'
      + '</div>');

    els.results.innerHTML = `<div class="gs-home">${parts.join('')}</div>`;
  }

  /** 无结果时用双字覆盖率找几个相近的网点 / 记录名 */
  function suggestTitles(q) {
    if (!q) return [];
    const term = q.terms
      .filter((t) => !q.locationTerms.has(t))
      .sort((a, b) => b.length - a.length)[0];
    if (!term || term.length < 2) return [];

    const p = prepareTerm(term);
    if (!p.useFuzzy) return [];

    const out = [];
    const seen = new Set();
    const push = (title, type, score) => {
      const key = title + '|' + type;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ title, type, score });
    };

    const index = ensureIndex();
    [].concat(index.records, index.meters, index.wishes, index.returns).forEach((entry) => {
      const s = fuzzyMatchProfile(norm(entry.title), p);
      if (s > 0) push(entry.title, entry.type, s);
    });

    if (!q.scope || q.scope.has('po')) {
      const po = ensurePOIndex();
      if (po) {
        for (let i = 0; i < po.names.length && out.length < 80; i++) {
          const s = fuzzyMatchProfile(po.names[i], p);
          if (s > 0) push(po.records[i].name, 'po', s);
        }
      }
    }

    out.sort((a, b) => b.score - a.score);
    return out.slice(0, 3);
  }

  function renderNoResults() {
    if (!els.results) return;
    if (els.input) els.input.setAttribute('aria-activedescendant', '');
    const q = state.parsed;
    const suggestions = suggestTitles(q);
    const filtered = q && (q.scope || Object.keys(q.filters).length > 0);

    let html = '<div class="gs-empty">'
      + `<div class="gs-empty-title">没有找到「${escHtml(state.query)}」</div>`
      + `<div class="gs-empty-sub">${filtered
        ? '已识别的筛选条件可能过窄，换个关键词或放宽条件试试。'
        : '换个关键词，或试试下面的入口。'}</div>`;

    if (suggestions.length) {
      html += '<div class="gs-suggest"><div class="gs-suggest-title">你是不是要找</div>'
        + suggestions.map((s) => `<button type="button" class="gs-suggest-item" data-fill="${escAttr(s.title)}">`
          + `${markHtml(s.title, q ? q.terms : [])}`
          + `<span>${escHtml(TYPE_META[s.type] ? TYPE_META[s.type].badge : '')}</span></button>`).join('')
        + '</div>';
    }

    html += '<div class="gs-empty-actions">'
      + '<button type="button" class="gs-action" data-act="records">在「日戳记录」中搜索</button>'
      + '<button type="button" class="gs-action" data-act="records-all">忽略筛选，只按关键词搜索</button>'
      + '</div></div>';
    els.results.innerHTML = html;
  }

  // ============================================================
  // 跳转 / 打开详情
  // ============================================================

  function findYearTerm(q) {
    return q.terms.find((t) => /^\d{4}$/.test(t) && Number(t) >= 1900 && Number(t) <= 2100) || '';
  }

  /** 交给「日戳记录」页的关键词：去掉已经变成筛选条件的地名 / 年份 */
  function pageQuery(q) {
    const yearTerm = findYearTerm(q);
    return q.terms.filter((t) => !q.locationTerms.has(t) && t !== yearTerm);
  }

  function pageDateRange(q) {
    if (q.filters.year) {
      const y = q.filters.year;
      if (q.filters.month) {
        const m = q.filters.month;
        const last = new Date(y, m, 0).getDate();
        return { from: `${y}-${pad2(m)}-01`, to: `${y}-${pad2(m)}-${pad2(last)}` };
      }
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    }
    const yearTerm = findYearTerm(q);
    if (yearTerm) return { from: `${yearTerm}-01-01`, to: `${yearTerm}-12-31` };
    return { from: '', to: '' };
  }

  function openRecordsList(q, opts) {
    const parsed = q || parseQuery('');
    const allTerms = Boolean(opts && opts.allTerms);
    const yearTerm = findYearTerm(parsed);
    const terms = allTerms
      ? parsed.terms.filter((t) => t !== yearTerm)
      : pageQuery(parsed);

    // 区县筛选在「日戳记录」页是精确匹配（东城 ≠ 东城区），
    // 这里改成关键字交给列表搜索框，列表的 haystack 本来就包含区县。
    const district = parsed.filters.district || '';
    if (district) {
      const key = norm(district);
      if (key && terms.indexOf(key) < 0) terms.push(key);
    }

    const range = pageDateRange(parsed);
    close();

    if (typeof AppNav !== 'undefined' && AppNav && typeof AppNav.showRecords === 'function') {
      AppNav.showRecords({
        query: terms.join(' '),
        province: allTerms ? '' : (parsed.filters.province || ''),
        city: allTerms ? '' : (parsed.filters.city || ''),
        district: '',
        status: allTerms ? '' : (parsed.filters.status || ''),
        hasPhotos: allTerms ? false : Boolean(parsed.filters.hasPhotos),
        hasMeter: allTerms ? false : Boolean(parsed.filters.hasMeter),
        hasScenic: allTerms ? false : Boolean(parsed.filters.hasScenic),
        dateFrom: range.from,
        dateTo: range.to,
      });
      return;
    }

    // AppNav 尚未就绪（极少见）：退回工具栏搜索框
    click('btn-show-records');
    setListSearch('f-records-search', terms.join(' '));
  }

  function openPOSearchFromQuery(q) {
    const terms = pageQuery(q);
    close();

    const input = $('tool-po-search-input');
    if (input) input.value = terms.join(' ');
    clickPage('po-search');

    const province = q.filters.province || '';
    if (province) {
      const sel = $('tool-po-search-province');
      if (sel) {
        sel.value = province;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    if (input) input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function openMailListFromQuery(q, fallbackStatus) {
    const status = q.filters.mailStatus || fallbackStatus || 'pending';
    close();
    clickPage(`mail-${status}`);
    setListSearch('mail-list-search', q.terms.join(' '));
  }

  function openReturnListFromQuery(q) {
    close();
    clickPage('mail-return');
    setListSearch('f-return-search', q.terms.join(' '));
  }

  function openWishListFromQuery(q) {
    close();
    clickPage('wishlist');
    // 愿望清单页自己保留着上一次的状态筛选，这里按查询条件重置，避免看起来「没有结果」
    setSelectValue('f-wish-status-filter', q.filters.wishStatus || '');
    setListSearch('f-wish-search', q.terms.join(' '));
  }

  function openMeterListFromQuery(q) {
    close();
    clickPage('meter');
    setListSearch('f-meter-search', q.terms.join(' '));
  }

  function openCountry(country) {
    if (!country) return;
    close();
    clickPage('mail-return');
    setListSearch('f-return-search', country.zh);
  }

  function openCountryFromQuery(q) {
    if (q.countryHit) {
      openCountry(q.countryHit);
      return;
    }
    const term = q.terms.find((t) => !q.locationTerms.has(t)) || '';
    close();
    clickPage('mail-return');
    setListSearch('f-return-search', term);
  }

  function openListForType(type) {
    const q = state.parsed;
    if (!q) return;
    pushRecent(state.query);

    if (type === 'record') {
      openRecordsList(q);
    } else if (type === 'po') {
      openPOSearchFromQuery(q);
    } else if (type === 'mail') {
      const group = state.groups.find((g) => g.type === 'mail');
      const first = group && group.items[0];
      openMailListFromQuery(q, first && first.rec ? first.rec.status : '');
    } else if (type === 'return') {
      openReturnListFromQuery(q);
    } else if (type === 'wish') {
      openWishListFromQuery(q);
    } else if (type === 'meter') {
      openMeterListFromQuery(q);
    } else if (type === 'country') {
      openCountryFromQuery(q);
    } else if (type === 'command') {
      const group = state.groups.find((g) => g.type === 'command');
      const first = group && group.items[0];
      if (first) runCommand(first.command);
    }
  }

  function openMailRecord(rec) {
    if (!rec) return;
    close();
    clickPage(`mail-${rec.status || 'pending'}`);
    setListSearch('mail-list-search', rec.mailNo || rec.fromPlace || '');
  }

  function openReturnRecord(rec) {
    if (!rec) return;
    close();
    clickPage('mail-return');
    setListSearch('f-return-search', rec.mailNo || rec.countryZh || '');
    if (typeof ReturnList !== 'undefined' && typeof ReturnList.openDetail === 'function') {
      ReturnList.openDetail(rec.id);
    }
  }

  function openWishRecord(rec) {
    if (!rec) return;
    close();
    clickPage('wishlist');
    setListSearch('f-wish-search', rec.name || '');
    if (typeof WishList !== 'undefined' && typeof WishList.openDetail === 'function') {
      WishList.openDetail(rec.id);
    }
  }

  function activateItem(item) {
    if (!item) return;

    switch (item.type) {
      case 'record':
        close();
        if (typeof RecordDetail !== 'undefined' && typeof RecordDetail.open === 'function') {
          RecordDetail.open(item.rec);
        }
        break;
      case 'meter':
        close();
        if (typeof RecordDetail !== 'undefined' && typeof RecordDetail.openMeter === 'function') {
          RecordDetail.openMeter(item.rec);
        }
        break;
      case 'po':
        close();
        if (typeof Tools !== 'undefined' && typeof Tools.openPODetail === 'function') {
          Tools.openPODetail(item.rec);
        }
        break;
      case 'mail':
        openMailRecord(item.rec);
        break;
      case 'return':
        openReturnRecord(item.rec);
        break;
      case 'wish':
        openWishRecord(item.rec);
        break;
      case 'country':
        openCountry(item.rec);
        break;
      case 'command':
        runCommand(item.command);
        break;
      default:
        break;
    }
  }

  function activateIndex(index) {
    const item = state.items[index];
    if (!item) return;
    pushRecent(state.query);
    activateItem(item);
  }

  function setListSearch(id, term) {
    const input = $(id);
    if (!input) return;
    input.value = term || '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** 设置列表页的筛选下拉并触发 change（各页面把筛选值存在模块变量里） */
  function setSelectValue(id, value) {
    const select = $(id);
    if (!select) return;
    select.value = value == null ? '' : String(value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function click(id) {
    const el = $(id);
    if (el) el.click();
  }

  function clickPage(key) {
    const el = document.querySelector(`#sidebar [data-page="${key}"]`);
    if (el) {
      el.click();
      return;
    }
    const btn = $('btn-show-' + key);
    if (btn) btn.click();
  }

  /** 邮件管理的几个视图不再各占侧边栏入口，统一交给 app.js 的 AppNav.showMail */
  function showMail(key) {
    if (typeof AppNav !== 'undefined' && AppNav && typeof AppNav.showMail === 'function') {
      AppNav.showMail(key);
      return;
    }
    clickPage(key);
  }

  function runCommand(cmd) {
    if (!cmd) return;
    close();
    if (typeof cmd.run === 'function') {
      try {
        cmd.run();
      } catch (e) {
        console.error('[GlobalSearch] 命令执行失败:', e);
      }
    }
  }

  function runCommandById(id) {
    const cmd = COMMANDS.find((item) => item.id === id);
    if (cmd) runCommand(cmd);
  }

  // ============================================================
  // 最近搜索
  // ============================================================

  function loadRecent() {
    try {
      const raw = window.PostmarkDB.getPref(RECENT_KEY);
      if (!raw) return [];
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return [];
      return list.filter((item) => typeof item === 'string' && item.trim()).slice(0, RECENT_MAX);
    } catch (e) {
      return [];
    }
  }

  function saveRecent(list) {
    try {
      window.PostmarkDB.setPref(RECENT_KEY, JSON.stringify((list || []).slice(0, RECENT_MAX)));
    } catch (e) {
      // 隐私模式 / 配额已满：最近搜索不是关键数据，忽略
    }
  }

  function pushRecent(query) {
    const text = String(query == null ? '' : query).trim();
    if (!text) return;
    const list = loadRecent().filter((item) => item !== text);
    list.unshift(text);
    saveRecent(list);
  }

  // ============================================================
  // 面板状态
  // ============================================================

  const state = {
    open: false,
    query: '',
    parsed: null,
    groups: [],
    items: [],
    active: -1,
  };

  let els = null;
  let inited = false;
  let lastFocus = null;
  let composing = false;
  let searchTimer = null;

  function isOpen() {
    return Boolean(state.open);
  }

  function open(query) {
    if (!inited) init();
    if (!inited || !els || !els.overlay) return;

    if (!state.open) {
      // 录入表单 / 详情弹窗 / 启动加载层已经打开时不再叠一层，避免 Esc 与滚动锁互相抢
      const other = document.querySelector('.modal-overlay.active:not(#global-search-overlay), #loading-overlay.active');
      if (other) return;

      lastFocus = document.activeElement;
      state.open = true;
      composing = false;
      clearTimeout(searchTimer);
      searchTimer = null;
      els.overlay.classList.add('active');
      document.body.style.overflow = 'hidden';

      const text = query == null ? '' : String(query);
      els.input.value = text;
      if (els.clear) els.clear.hidden = !text;
      runSearch(text);

      setTimeout(() => {
        try {
          els.input.focus();
          els.input.select();
        } catch (e) { /* 忽略 */ }
      }, 0);
      return;
    }

    if (query != null) setQuery(String(query));
  }

  function close() {
    if (!state.open || !els || !els.overlay) return false;
    state.open = false;
    composing = false;
    clearTimeout(searchTimer);
    searchTimer = null;
    els.overlay.classList.remove('active');
    document.body.style.overflow = '';
    state.active = -1;

    if (lastFocus && document.contains(lastFocus) && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus(); } catch (e) { /* 忽略 */ }
    }
    lastFocus = null;
    return true;
  }

  function toggle() {
    if (state.open) close();
    else open();
  }

  function refresh() {
    indexCache = null;
    poCache = null;
    if (state.open) scheduleSearch(true);
  }

  function setQuery(text) {
    if (!els) return;
    els.input.value = text == null ? '' : String(text);
    if (els.clear) els.clear.hidden = !els.input.value;
    runSearch(els.input.value);
    els.input.focus();
  }

  function clearQuery() {
    if (!els) return;
    els.input.value = '';
    if (els.clear) els.clear.hidden = true;
    runSearch('');
    els.input.focus();
  }

  // ============================================================
  // 事件
  // ============================================================

  function scheduleSearch(immediate) {
    if (!els || composing) return;
    clearTimeout(searchTimer);
    if (immediate) {
      searchTimer = null;
      runSearch(els.input.value);
      return;
    }
    searchTimer = setTimeout(() => {
      searchTimer = null;
      runSearch(els.input.value);
    }, SEARCH_DEBOUNCE);
  }

  function onInput() {
    if (!els) return;
    if (els.clear) els.clear.hidden = !els.input.value;
    scheduleSearch();
  }

  function onResultsClick(event) {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;

    const more = target.closest('[data-more]');
    if (more) {
      openListForType(more.dataset.more);
      return;
    }
    const item = target.closest('.gs-item');
    if (item) {
      activateIndex(Number(item.dataset.idx));
      return;
    }
    const fill = target.closest('[data-fill]');
    if (fill) {
      setQuery(fill.dataset.fill);
      return;
    }
    const command = target.closest('[data-command]');
    if (command) {
      runCommandById(command.dataset.command);
      return;
    }
    const act = target.closest('[data-act]');
    if (act) handleHomeAction(act.dataset.act);
  }

  function handleHomeAction(act) {
    if (act === 'clear-recent') {
      saveRecent([]);
      renderHome();
      return;
    }
    if (act === 'records') {
      pushRecent(state.query);
      openRecordsList(state.parsed || parseQuery(state.query));
      return;
    }
    if (act === 'records-all') {
      openRecordsList(state.parsed || parseQuery(state.query), { allTerms: true });
    }
  }

  function onResultsMove(event) {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    const item = target.closest('.gs-item');
    if (!item) return;
    const index = Number(item.dataset.idx);
    if (index !== state.active) setActive(index, false);
  }

  function onDocKey(event) {
    const key = event.key;

    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
      && (key === 'k' || key === 'K')) {
      event.preventDefault();
      if (state.open) close();
      else open();
      return;
    }

    if (!state.open || event.isComposing) return;

    if (key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }

    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (state.items.length === 0) return;
      event.preventDefault();
      const dir = key === 'ArrowDown' ? 1 : -1;
      let next = state.active + dir;
      if (next < 0) next = state.items.length - 1;
      if (next >= state.items.length) next = 0;
      setActive(next, true);
      if (els.input && document.activeElement !== els.input) {
        try { els.input.focus(); } catch (e) { /* 忽略 */ }
      }
      return;
    }

    if (key === 'Enter') {
      const target = event.target;
      if (target && typeof target.closest === 'function'
        && target.closest('[data-more], .gs-chip, .gs-clear, .gs-action, .gs-suggest-item')) {
        return; // 让按钮自己响应回车
      }
      event.preventDefault();

      if (event.ctrlKey || event.metaKey) {
        if (state.items.length && state.active >= 0) openListForType(state.items[state.active].type);
        else openRecordsList(state.parsed || parseQuery(state.query));
        return;
      }
      if (state.items.length && state.active >= 0) {
        activateIndex(state.active);
        return;
      }
      pushRecent(state.query);
      openRecordsList(state.parsed || parseQuery(state.query));
    }
  }

  function subscribe() {
    const bump = () => {
      indexCache = null;
      if (state.open) scheduleSearch(true);
    };

    if (typeof RecordStore !== 'undefined' && typeof RecordStore.onChange === 'function') RecordStore.onChange(bump);
    if (typeof MeterStore !== 'undefined' && typeof MeterStore.onChange === 'function') MeterStore.onChange(bump);
    if (typeof MailStore !== 'undefined' && typeof MailStore.onChange === 'function') MailStore.onChange(bump);
    if (typeof ReturnStore !== 'undefined' && typeof ReturnStore.onChange === 'function') ReturnStore.onChange(bump);
    if (typeof WishStore !== 'undefined' && typeof WishStore.onChange === 'function') WishStore.onChange(bump);

    window.addEventListener('postal-data-changed', () => {
      poCache = null;
      if (state.open) scheduleSearch(true);
    });
  }

  function init() {
    if (inited) return;

    const next = {
      overlay: $('global-search-overlay'),
      input: $('gs-input'),
      clear: $('gs-clear'),
      intent: $('gs-intent'),
      results: $('gs-results'),
    };
    if (!next.overlay || !next.input || !next.results) return;
    els = next;
    inited = true;

    els.input.addEventListener('input', onInput);
    els.input.addEventListener('compositionstart', () => { composing = true; });
    els.input.addEventListener('compositionend', () => {
      composing = false;
      scheduleSearch(true);
    });
    if (els.clear) els.clear.addEventListener('click', clearQuery);

    els.overlay.addEventListener('mousedown', (event) => {
      if (event.target === els.overlay) close();
    });
    els.results.addEventListener('mousedown', (event) => {
      if (event.target && typeof event.target.closest === 'function' && event.target.closest('button')) {
        event.preventDefault(); // 保持输入框焦点，方向键继续可用
      }
    });
    els.results.addEventListener('click', onResultsClick);
    els.results.addEventListener('mousemove', onResultsMove);
    els.results.addEventListener('focusin', (event) => {
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      const item = target.closest('.gs-item');
      if (item) setActive(Number(item.dataset.idx));
    });

    document.addEventListener('keydown', onDocKey);

    const btn = $('btn-global-search');
    if (btn) btn.addEventListener('click', () => open());

    subscribe();
  }

  window.GlobalSearch = {
    open: (query) => open(query),
    close: () => close(),
    toggle: () => toggle(),
    isOpen: () => isOpen(),
    refresh: () => refresh(),
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
