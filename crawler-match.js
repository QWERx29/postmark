/**
 * 横向对比匹配引擎 — crawler.py 的 JS 移植
 * ==========================================
 * 纯函数模块（不做任何 I/O），便于单独测试与回归比对。
 * 逐行对应 crawler.py 的 normalize_name / _enhanced_normalize_spb /
 * _find_longest_common_substring / _find_common_cn_substring /
 * _is_special_zone / _cross_match。
 *
 * 记录结构:
 *   POST: { province, city, district, name, postcode, address }
 *   SPB : { province, city, district, name, services, detailLink }
 */

'use strict';

// ===================== 常量 =====================

/**
 * 网点名称归一化时需要剥离的后缀（长后缀优先匹配）。
 *
 * 除原有的「邮政支局/邮政所/支局」外，补充邮管局备案名称里实际出现的
 * 机构后缀：便民服务点、营业厅/营业部/营业所/营业中心、邮电支局/邮电所/
 * 邮电局、邮政局/邮政局所、代办所/代办点。不补这些，「乃东区颇章乡邮政局所」
 * 这类名称永远对不上「颇章乡邮政所」。
 */
const NAME_SUFFIXES = [
  '（假期暂停）', '(假期暂停)',
  '（暂停）', '(暂停)',
  '（装修中）', '(装修中)',
  '（临时停业）', '(临时停业)',
  '邮政便民服务站',
  '邮政便民服务点',
  '邮政综合服务中心',
  '邮政营业厅',
  '邮政服务中心',
  '邮政支局所',
  '邮政代办点',
  '邮政代办所',
  '邮政营业部',
  '邮政局所',
  '营业中心',
  '营业局所',
  '邮电支局',
  '营业部',
  '营业所',
  '营业厅',
  '代办所',
  '代办点',
  '邮电所',
  '邮电局',
  '邮政支局',
  '邮政局',
  '邮政所',
  '邮政营业',
  '邮政',
  '支局',       // 无"邮政"前缀的裸"支局"（如"东贸路支局"）
];

/** 匹配括号注释的正则（全角/半角括号） */
const ANNOTATION_RE = /[（(][^）)]*[）)]/g;

/** 中国邮政集团有限公司 / 中国邮政集团公司 前缀 */
const COMPANY_PREFIX = '中国邮政集团有限公司';
const GROUP_PREFIX = '中国邮政集团公司';
const POSTAL_BUREAU_SUFFIX = '邮政局';

/**
 * 公司/集团层级前缀词条，按长度降序排列（剥离时命中即停）。
 * 邮管局备案名里这些写法混用，还有拼写错误：
 *   「中国邮政集团有限公司」「中国邮政集团有险公司」
 *   「中国邮政集团公司有限公司」「中国邮政局集团有限公司」
 * 少一条就会让整条记录对不上。
 */
const COMPANY_TOKENS = [
  '中国邮政集团有限公司有限公司',
  '中国邮政集团公司有限公司',
  '中国邮政局集团有限公司',
  '中国邮政邮政集团有限公司',
  '中国邮政集团有限公司',
  '中国邮政集团有险公司',
  '中国邮政集团冇险公司',
  '中国邮政集有限公司',
  '中国邮政集团公司',
  '邮政集团有限公司',
  '集团公司有限公司',
  '中国邮政集团',
  '中国邮政',
  '邮政集团',
  '集团公司',
  '有限公司',
  '集团',
];

/** 「XX分公司」分支前缀（城区分公司 / 德州市分公司 / 曲靖市城区分公司） */
const BRANCH_PREFIX_RE = /^[\u4e00-\u9fff]{1,8}分公司/;

/** 「XX镇/乡/街道/开发区/苏木…」乡镇级前缀 */
const ADMIN_UNIT_PREFIX_RE = /^.{1,6}?(镇|乡|街道|办事处|开发区|新区|园区|工业园|林场|农场|牧场|分场|苏木|嘎查)/;

/** 乡镇级单位词尾，用于「侯口 / 侯口乡」这类只差一个行政词的判定 */
const ADMIN_UNIT_SUFFIX_RE = /(镇|乡|街道|办事处|苏木|农场|牧场|分场|林场|嘎查|社区|新村|村)$/;

/** 形近字判定里视为「方位/序数」的字符：差异落在这里多半是两个不同网点 */
const OPPOSITE_CHARS = new Set([
  '东', '西', '南', '北', '中', '上', '下', '前', '后', '左', '右',
  '新', '老', '大', '小',
  '一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
]);

/**
 * 通用场所词。两个名称只共享这类词（静安大厦 / 南银大厦 → 大厦）时，
 * 不足以说明是同一网点，只能算弱疑似。
 * 例外：公共子串正好覆盖较短一方的全部（「开发区」/「南通市开发区」），
 * 说明这一方的名字本身就是这个词，仍算强证据。
 */
const GENERIC_WORDS = new Set([
  '大厦', '广场', '中心', '大道', '大街', '路', '街', '花园', '小区',
  '市场', '车站', '学校', '学院', '大学', '医院', '政府', '社区',
  '园区', '工业园', '新城', '新区', '开发区', '营业', '邮政', '支局',
  '邮政所', '门市', '营业厅', '超市', '商城', '宾馆', '酒店', '公园',
  '新村', '大院', '宿舍', '公寓', '大楼', '写字楼', '综合楼', '商场',
]);

// ===================== 基础工具 =====================

/**
 * 剥离括号注释和已知类型后缀，返回核心名称用于归一化匹配。
 * 对应 crawler.py: normalize_name
 */
function normalizeName(name) {
  let normalized = String(name == null ? '' : name).trim();
  // 去除括号内的注释（全角/半角）
  normalized = normalized.replace(ANNOTATION_RE, '').trim();
  // 去除尾部已知后缀（长后缀优先，命中即停）
  for (const suffix of NAME_SUFFIXES) {
    if (normalized.endsWith(suffix) && normalized.length > suffix.length) {
      normalized = normalized.slice(0, normalized.length - suffix.length).trim();
      break;
    }
  }
  return normalized.replace(/[，, ]+$/, '');
}

/** 仅保留汉字（U+4E00–U+9FFF），对应 Python 的 "一" <= c <= "鿿" */
function onlyChinese(s) {
  let out = '';
  for (const ch of s) {
    if (ch >= '一' && ch <= '鿿') out += ch;
  }
  return out;
}

/**
 * 两个字符串的最长公共子串（DP）。
 * 对应 crawler.py: _find_longest_common_substring
 */
function findLongestCommonSubstring(s1, s2) {
  if (!s1 || !s2) return '';
  const m = s1.length;
  const n = s2.length;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  let maxLen = 0;
  let endPos = 0;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (s1[i - 1] === s2[j - 1]) {
        curr[j] = prev[j - 1] + 1;
        if (curr[j] > maxLen) {
          maxLen = curr[j];
          endPos = i;
        }
      } else {
        curr[j] = 0;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  return s1.slice(endPos - maxLen, endPos);
}

/**
 * 剥离后缀后，提取两个名称的公共中文字符子串（>=2个汉字）。
 * 对应 crawler.py: _find_common_cn_substring
 */
function findCommonCnSubstring(name1, name2) {
  const cn1 = onlyChinese(normalizeName(name1));
  const cn2 = onlyChinese(normalizeName(name2));
  if (cn1.length < 2 || cn2.length < 2) return '';
  const lcs = findLongestCommonSubstring(cn1, cn2);
  return lcs.length >= 2 ? lcs : '';
}

/**
 * 判断区县名称是否包含特殊园区关键字。
 * 对应 crawler.py: _is_special_zone
 */
function isSpecialZone(district) {
  if (!district) return false;
  // "新城区"是正规行政区划名（如呼和浩特/西安/南宁），非特殊园区，排除
  if (district === '新城区' || district.endsWith('市新城区')) return false;
  const keywords = ['新区', '新城', '开发区', '示范区', '聚集区', '管理区'];
  return keywords.some(kw => district.includes(kw));
}

/**
 * SPB 名称增强归一化：生成多个候选归一化形式用于匹配。
 * 对应 crawler.py: _enhanced_normalize_spb
 * @returns {Set<string>}
 */
function enhancedNormalizeSpb(name, city = '', district = '', province = '') {
  const results = new Set();
  name = String(name == null ? '' : name).trim();

  // 策略1: 标准归一化（始终包含）
  const std = normalizeName(name);
  if (std) results.add(std);

  const addNorm = (candidate) => {
    const norm = normalizeName(candidate);
    if (norm) results.add(norm);
  };

  // 策略2: 剥离"中国邮政集团有限公司"及其后续层级前缀
  if (name.startsWith(COMPANY_PREFIX)) {
    const working = name.slice(COMPANY_PREFIX.length);
    const candidates = [];

    if (province) {
      // 2a: 剥离 "{省名}分公司" / "{省名}省分公司"
      for (const branchSuffix of ['分公司', '省分公司']) {
        const branchPrefix = province + branchSuffix;
        if (working.startsWith(branchPrefix)) {
          candidates.push(working.slice(branchPrefix.length));
          break;  // 匹配到最长的一个即可
        }
      }
      // 2b: 剥离省名后继续尝试剥离地市/区县名
      if (working.startsWith(province)) {
        let afterProvince = working.slice(province.length);
        for (const loc of [city, district]) {
          if (loc && afterProvince.startsWith(loc)) afterProvince = afterProvince.slice(loc.length);
        }
        if (afterProvince.length >= 2) candidates.push(afterProvince);
      }
    }

    // 2c: 剥离地市名
    for (const loc of [city, district]) {
      if (loc && working.startsWith(loc)) {
        let afterLoc = working.slice(loc.length);
        for (const loc2 of [district, city]) {
          if (loc2 && loc2 !== loc && afterLoc.startsWith(loc2)) {
            afterLoc = afterLoc.slice(loc2.length);
            break;
          }
        }
        if (afterLoc.length >= 2) candidates.push(afterLoc);
      }
    }

    // 如果上述都没有命中，直接使用 working 作为候选
    if (candidates.length === 0 && working.length >= 2) candidates.push(working);
    candidates.forEach(addNorm);
  }

  // 策略3: 剥离开头的地市名
  if (city && name.startsWith(city)) {
    const candidate = name.slice(city.length);
    if (candidate.length >= 2) addNorm(candidate);
  }

  // 策略4: 剥离开头的区县名
  if (district && name.startsWith(district)) {
    const candidate = name.slice(district.length);
    if (candidate.length >= 2) addNorm(candidate);
  }

  // 策略5: 剥离"{地市}邮政局"前缀（如"沈阳市邮政局马官桥邮政支局"）
  if (city) {
    const bureauPrefix = city + POSTAL_BUREAU_SUFFIX;
    if (name.startsWith(bureauPrefix)) {
      const candidate = name.slice(bureauPrefix.length);
      if (candidate.length >= 2) addNorm(candidate);
    }
  }

  // 策略6: 剥离"{区县}邮政局"前缀（如"康平县邮政局四家子邮政支局"）
  if (district) {
    const bureauPrefix = district + POSTAL_BUREAU_SUFFIX;
    if (name.startsWith(bureauPrefix)) {
      const candidate = name.slice(bureauPrefix.length);
      if (candidate.length >= 2) addNorm(candidate);
    }
  }

  // 策略7: 剥离"中国邮政集团公司"及其后续地市/区县前缀
  if (name.startsWith(GROUP_PREFIX)) {
    const working = name.slice(GROUP_PREFIX.length);
    const candidates = [];
    for (const loc of [city, district]) {
      if (loc && working.startsWith(loc)) {
        let afterLoc = working.slice(loc.length);
        for (const loc2 of [district, city]) {
          if (loc2 && loc2 !== loc && afterLoc.startsWith(loc2)) {
            afterLoc = afterLoc.slice(loc2.length);
            break;
          }
        }
        if (afterLoc.length >= 2) candidates.push(afterLoc);
      }
    }
    if (candidates.length === 0 && working.length >= 2) candidates.push(working);
    candidates.forEach(addNorm);
  }

  return results;
}

// ===================== 多阶匹配引擎 =====================

/** 区县一致性判定：普通区县必须相同；任一方为特殊园区则放宽 */
function districtCompatible(postDistrict, spbDistrict) {
  if (!postDistrict || !spbDistrict || postDistrict === spbDistrict) {
    return { ok: true, note: '' };
  }
  if (isSpecialZone(postDistrict) || isSpecialZone(spbDistrict)) {
    return { ok: true, note: `【${postDistrict}↔${spbDistrict}】` };
  }
  return { ok: false, note: '' };
}

/** 严格区县一致（扩展匹配用）：普通区县与特殊园区一视同仁，必须同名 */
function sameDistrictStrict(postDistrict, spbDistrict) {
  const a = postDistrict || '';
  const b = spbDistrict || '';
  if (!a || !b) return true;
  return a === b;
}

/**
 * 行政区划名的全称与简称。
 * 「丰宁满族自治县」→ {丰宁满族自治县, 丰宁}；「张家口市」→ {张家口市, 张家口}。
 * 简称是剥离前缀的关键：邮管局常写「通州三余邮政支局」而不是「通州区三余邮政支局」。
 */
function adminNameVariants(full) {
  const set = new Set();
  const name = String(full == null ? '' : full).trim();
  if (!name) return set;
  set.add(name);
  // 自治县/自治州/自治旗：取"族"之前的地名（丰宁满族自治县 → 丰宁）
  const autonomy = name.match(/^(.+?)(?:[\u4e00-\u9fff]{1,3}族)+(自治县|自治州|自治旗|县|旗|州)$/);
  if (autonomy && autonomy[1].length >= 2) set.add(autonomy[1]);
  // 去掉末尾的行政区划通名（省/市/县/区/旗/盟…）
  const short = name.replace(
    /(特别行政区|自治区|自治州|自治县|自治旗|地区|林区|特区|街道|市辖区|省|市|县|区|旗|盟)$/,
    ''
  );
  if (short && short !== name && short.length >= 2) set.add(short);
  return set;
}

/**
 * 收集该省全部行政区划名（含简称），按长度降序返回。
 * 前缀剥离与"地名片段"判定共用这一份集合。
 */
function buildAdminTokens(postRecords, spbRecords) {
  const set = new Set();
  const add = (rec) => {
    if (!rec) return;
    for (const field of [rec.province, rec.city, rec.district]) {
      for (const variant of adminNameVariants(field)) set.add(variant);
    }
  };
  for (const r of postRecords || []) add(r);
  for (const r of spbRecords || []) add(r);
  return Array.from(set)
    .filter((t) => t.length >= 2)
    .sort((a, b) => (b.length - a.length) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * 迭代剥离名称开头的层级前缀：公司词条 → 分公司 → 省/市/区县名 → 乡镇级单位。
 * 每剥一层都要求剩余至少 2 个字，避免把网点名本身吃掉。
 *
 * 对应「中国邮政集团有限公司张家口市宣化区分公司大西街邮政支局」→「大西街」。
 * @returns {{ core: string, steps: Array<{kind: string, text: string}> }}
 */
function stripOrgPrefixes(name, adminTokens) {
  const tokens = adminTokens || [];
  let core = String(name == null ? '' : name);
  const steps = [];
  for (let guard = 0; guard < 8; guard++) {
    let hit = null;
    let kind = '';

    const branch = core.match(BRANCH_PREFIX_RE);
    if (branch && core.length - branch[0].length >= 2) {
      hit = branch[0];
      kind = 'branch';
    }
    if (hit === null) {
      for (const token of COMPANY_TOKENS) {
        if (core.startsWith(token) && core.length - token.length >= 2) {
          hit = token;
          kind = 'company';
          break;
        }
      }
    }
    if (hit === null) {
      for (const token of tokens) {
        if (!core.startsWith(token)) continue;
        const rest = core.slice(token.length);
        // 剥完不足 2 字、或只剩一个通用场所词（宣化大道 → 大道），说明剥过头了：
        // 直接停手，不再退而求其次去试更短的区划名（否则会剥出「旗蛮会」这种残渣）。
        if (rest.length < 2 || (rest.length < 3 && GENERIC_WORDS.has(rest))) break;
        hit = token;
        kind = 'admin';
        break;
      }
    }
    if (hit === null) {
      const unit = core.match(ADMIN_UNIT_PREFIX_RE);
      if (unit && core.length - unit[0].length >= 2) {
        hit = unit[0];
        kind = 'unit';
      }
    }

    if (hit === null) break;
    core = core.slice(hit.length);
    steps.push({ kind, text: hit });
  }
  return { core, steps };
}

/**
 * 等长汉明距离。返回 null 表示长度不同（不做比较）。
 * opp 标记差异字里是否含方位/序数字，这类差异多半是两个不同网点。
 */
function hammingDiff(a, b) {
  if (!a || !b || a.length !== b.length) return null;
  let dist = 0;
  let opp = false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    dist += 1;
    if (OPPOSITE_CHARS.has(a[i]) || OPPOSITE_CHARS.has(b[i])) opp = true;
    if (dist > 2) break;
  }
  return { d: dist, opp };
}

/**
 * 疑似匹配的证据：两个核心名的公共子串，并判断它是不是「地名片段」。
 *
 * 反例（必须排除）：「呼和马场邮政所」与「呼和浩特市金隅时代城邮政支局」
 * 的公共子串是「呼和」，它只是城市名的前缀，不构成网点同名。
 * 判据：公共子串没有覆盖较短一方，且是某个行政区划名的真子串 → 视为地名噪声。
 */
function commonEvidence(coreP, coreS, adminTokens) {
  const cp = onlyChinese(coreP);
  const cs = onlyChinese(coreS);
  const shorter = Math.min(cp.length, cs.length);
  if (shorter < 2) return { common: '', adminOnly: false, generic: false, ratio: 0 };
  const lcs = findLongestCommonSubstring(cp, cs);
  if (lcs.length < 2) return { common: '', adminOnly: false, generic: false, ratio: 0 };

  let adminOnly = false;
  if (lcs.length < shorter) {
    for (const token of adminTokens || []) {
      if (token.length > lcs.length && token.includes(lcs)) {
        adminOnly = true;
        break;
      }
    }
  }
  // 公共子串覆盖较短一方全部时，说明这一方的名字本身就是它，不算通用词
  const generic = lcs.length < shorter && GENERIC_WORDS.has(lcs);
  return { common: lcs, adminOnly, generic, ratio: lcs.length / shorter };
}

/**
 * 多阶名称匹配引擎。
 *
 * 阶1 精确匹配 → 阶2 标准/增强归一化 → 阶3 同名异区 →
 * 阶4 扩展匹配（剥离前缀 / 包含 / 行政词尾）→ 阶5 近似（形近字）→
 * 阶6 疑似（强 / 弱）→ 阶7 模糊（可选）→ 阶8 跨区县末次匹配
 *
 * 阶3–阶6 是本文件相对 crawler.py: _cross_match 的新增部分：邮管局备案名
 * 普遍带「中国邮政集团有限公司XX市XX区分公司」前缀、乡镇级单位词尾，
 * 只做归一化会把同一网点判成疑似，人工核对量极大。新增阶按证据强弱排开，
 * 强的直接算匹配（阶3/阶4），弱的单列成桶（阶5 近似、阶6 弱疑似），
 * 不再混在一个「疑似」里。
 *
 * 应用侧不启用阶7：横向对比只跑到阶8。实现保留是为了 scripts/regression-cross-match.js
 * 仍可按 --fuzzy 开关做桶级比对。
 */
function crossMatch(postRecords, spbRecords, options = {}) {
  const enableFuzzy = !!options.enableFuzzy;
  const fuzzyThreshold = options.fuzzyThreshold == null ? 0.8 : options.fuzzyThreshold;

  // ── 阶1: 精确匹配 ──
  const spbByName = new Map();
  spbRecords.forEach((r, idx) => {
    if (!spbByName.has(r.name)) spbByName.set(r.name, []);
    spbByName.get(r.name).push([idx, r]);
  });

  const usedSpb = new Set();
  const matchedExact = [];
  let postUnmatched = [];

  for (const post of postRecords) {
    const pname = post.name;
    const postDistrict = post.district || '';
    const bucket = spbByName.get(pname);
    let found = false;
    if (bucket) {
      for (const [si, spbRec] of bucket) {
        if (usedSpb.has(si)) continue;
        // 区县名必须一致，防止跨区县误匹配
        const spbDistrict = spbRec.district || '';
        if (postDistrict && spbDistrict && postDistrict !== spbDistrict) continue;
        matchedExact.push([post, spbRec]);
        usedSpb.add(si);
        found = true;
        break;
      }
    }
    if (!found) postUnmatched.push(post);
  }

  // ── 阶2: 归一化匹配（Pass1 标准归一化） ──
  const spbByNormalized = new Map();
  spbRecords.forEach((r, idx) => {
    if (usedSpb.has(idx)) return;
    const norm = normalizeName(r.name);
    if (!norm) return;
    if (!spbByNormalized.has(norm)) spbByNormalized.set(norm, []);
    spbByNormalized.get(norm).push([idx, r]);
  });

  const matchedNormalized = [];
  let stillUnmatched = [];
  for (const post of postUnmatched) {
    const pnorm = normalizeName(post.name);
    const postDistrict = post.district || '';
    const bucket = pnorm ? spbByNormalized.get(pnorm) : null;
    if (bucket) {
      let found = false;
      for (const [si, spbRec] of bucket) {
        if (usedSpb.has(si)) continue;
        const spbDistrict = spbRec.district || '';
        if (postDistrict && spbDistrict && postDistrict !== spbDistrict) continue;
        matchedNormalized.push([post, spbRec]);
        usedSpb.add(si);
        found = true;
        break;
      }
      if (!found) stillUnmatched.push(post);
    } else {
      stillUnmatched.push(post);
    }
  }

  // ── 阶2 Pass2: 增强归一化（SPB 侧使用多种策略剥离前缀） ──
  if (stillUnmatched.length > 0 && usedSpb.size < spbRecords.length) {
    const spbEnhanced = new Map();
    spbRecords.forEach((r, idx) => {
      if (usedSpb.has(idx)) return;
      const forms = enhancedNormalizeSpb(
        r.name, r.city || '', r.district || '', r.province || ''
      );
      for (const form of forms) {
        if (!spbEnhanced.has(form)) spbEnhanced.set(form, []);
        spbEnhanced.get(form).push([idx, r]);
      }
    });

    const stillUnmatched2 = [];
    for (const post of stillUnmatched) {
      const pnorm = normalizeName(post.name);
      const postDistrict = post.district || '';
      const bucket = pnorm ? spbEnhanced.get(pnorm) : null;
      if (bucket) {
        let found = false;
        for (const [si, spbRec] of bucket) {
          if (usedSpb.has(si)) continue;
          const spbDistrict = spbRec.district || '';
          if (postDistrict && spbDistrict && postDistrict !== spbDistrict) continue;
          matchedNormalized.push([post, spbRec]);
          usedSpb.add(si);
          found = true;
          break;
        }
        if (!found) stillUnmatched2.push(post);
      } else {
        stillUnmatched2.push(post);
      }
    }
    stillUnmatched = stillUnmatched2;
  }

  // 行政区划名集合（含简称）：前缀剥离与「地名片段」判定共用
  const adminTokens = buildAdminTokens(postRecords, spbRecords);

  // ── 阶3: 同名异区（名称完全一致，仅区县不同 —— 区划调整 / 园区代管） ──
  // 阶1/阶2 都要求区县严格一致，于是「大港区」与「滨海新区」这类同一网点的
  // 两种区划写法会掉进疑似桶，公共字串列显示的却是整个名称，毫无信息量。
  // 这里单独成阶：名称一致 + 区县可放宽 → 归「同名异区」，并在备注里标出区划差异。
  const matchedSameName = [];
  if (stillUnmatched.length > 0) {
    const spbByCore = new Map();
    spbRecords.forEach((r, idx) => {
      if (usedSpb.has(idx)) return;
      const core = normalizeName(r.name);
      if (!core) return;
      if (!spbByCore.has(core)) spbByCore.set(core, []);
      spbByCore.get(core).push([idx, r]);
    });

    const rest = [];
    for (const post of stillUnmatched) {
      const core = normalizeName(post.name);
      const bucket = core ? spbByCore.get(core) : null;
      let hit = null;
      if (bucket) {
        for (const [si, spbRec] of bucket) {
          if (usedSpb.has(si)) continue;
          const compat = districtCompatible(post.district || '', spbRec.district || '');
          if (!compat.ok) continue;
          hit = [si, spbRec, compat.note];
          break;
        }
      }
      if (hit) {
        matchedSameName.push([post, hit[1], hit[2]]);
        usedSpb.add(hit[0]);
      } else {
        rest.push(post);
      }
    }
    stillUnmatched = rest;
  }

  // ── 阶4: 扩展匹配（剥离前缀 / 包含式 / 行政单位词尾差异） ──
  // 三档都要求区县严格一致：区县不同而名字只差前缀的，多半是另一个网点，
  // 交给后面的疑似阶去标「区县不同」，不在这里直接算匹配。
  const matchedExtended = [];
  if (stillUnmatched.length > 0) {
    const spbCores = [];
    const byCore = new Map();
    const byTail = new Map();
    const byUnitless = new Map();
    const pushIndex = (map, key, cand) => {
      if (!key) return;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(cand);
    };

    spbRecords.forEach((r, idx) => {
      if (usedSpb.has(idx)) return;
      const base = onlyChinese(normalizeName(r.name));
      if (base.length < 2) return;
      const core = stripOrgPrefixes(base, adminTokens).core;
      if (core.length < 2) return;
      const unitless = core.replace(ADMIN_UNIT_SUFFIX_RE, '');
      const cand = { idx, rec: r, core, unitless };
      spbCores.push(cand);
      pushIndex(byCore, core, cand);
      pushIndex(byUnitless, unitless.length >= 2 ? unitless : '', cand);
      // 后缀索引：核心名的每个真后缀，用于「一方是另一方尾段」的包含式
      for (let k = 2; k < core.length; k++) {
        pushIndex(byTail, core.slice(core.length - k), cand);
      }
    });

    const rest = [];
    for (const post of stillUnmatched) {
      const base = onlyChinese(normalizeName(post.name));
      if (base.length < 2) { rest.push(post); continue; }
      const pCore = stripOrgPrefixes(base, adminTokens).core;
      if (pCore.length < 2) { rest.push(post); continue; }
      const pUnitless = pCore.replace(ADMIN_UNIT_SUFFIX_RE, '');

      let best = null;
      const consider = (cand, score, method, note, relaxed) => {
        if (!cand || usedSpb.has(cand.idx)) return;
        if (relaxed) {
          const compat = districtCompatible(post.district || '', cand.rec.district || '');
          if (!compat.ok) return;
          if (!compat.note) return;   // 区县一致走正常路径
          if (!best || score > best.score) {
            best = { cand, score, method, note: `${note}${compat.note}`.trim(), relaxed: true };
          }
          return;
        }
        if (!sameDistrictStrict(post.district, cand.rec.district)) return;
        if (!best || score > best.score) best = { cand, score, method, note };
      };

      // 1) 剥离前缀后完全一致（最强证据；特殊园区允许跨区县，进「同名异区」桶）
      for (const cand of byCore.get(pCore) || []) consider(cand, 30, '剥离前缀', '');
      for (const cand of byCore.get(pCore) || []) consider(cand, 29, '剥离前缀', '', true);
      // 2) 邮管名比邮政名多了个前缀：邮政名是它的尾段
      for (const cand of byTail.get(pCore) || []) {
        const head = cand.core.slice(0, cand.core.length - pCore.length);
        if (head.length <= 4) {
          consider(cand, 20 + Math.min(pCore.length, 9), '包含', `邮管前缀:${head}`);
        }
      }
      // 3) 邮政名比邮管名多了个前缀
      for (let k = Math.min(pCore.length - 1, 6); k >= 2; k--) {
        const tail = pCore.slice(pCore.length - k);
        for (const cand of byCore.get(tail) || []) {
          const head = pCore.slice(0, pCore.length - k);
          if (head.length <= 4) {
            consider(cand, 20 + Math.min(k, 9), '包含', `邮政前缀:${head}`);
          }
        }
      }
      // 4) 只差一个行政单位词尾（侯口 / 侯口乡）
      if (pUnitless.length >= 2) {
        for (const cand of byUnitless.get(pUnitless) || []) {
          const pTail = pCore.slice(pUnitless.length) || '-';
          const sTail = cand.core.slice(cand.unitless.length) || '-';
          consider(cand, 10 + Math.min(pUnitless.length, 9), '行政词尾', `词尾:${pTail}/${sTail}`);
        }
      }

      if (best) {
        if (best.relaxed) {
          // 区县不同但剥离前缀后同名：与「同名异区」同属区划调整，单列同一个人工桶
          matchedSameName.push([post, best.cand.rec, `剥离前缀后同名:${pCore} ${best.note}`.trim()]);
        } else {
          matchedExtended.push([post, best.cand.rec, best.method, best.note]);
        }
        usedSpb.add(best.cand.idx);
      } else {
        rest.push(post);
      }
    }
    stillUnmatched = rest;
  }

  // ── 阶5: 近似匹配（等长、形近字/译名差异 1–2 字，且不是方位/序数） ──
  // 玛柯河/马可河、俄堡/峨堡、纳木措/纳木湖、黄河崖/黄河涯这类是同一网点；
  // 淮海北路/淮海南路、静安大厦/南银大厦这类必须挡住，所以方位/序数字一出现就否掉。
  // 本阶结果单列「近似匹配」桶，默认不计入确定匹配，仍需人工过一眼。
  const matchedNear = [];
  if (stillUnmatched.length > 0) {
    const cands = [];
    spbRecords.forEach((r, idx) => {
      if (usedSpb.has(idx)) return;
      const base = onlyChinese(normalizeName(r.name));
      if (base.length < 3) return;
      const core = stripOrgPrefixes(base, adminTokens).core;
      if (core.length >= 3) cands.push({ idx, rec: r, core });
    });

    const rest = [];
    for (const post of stillUnmatched) {
      const base = onlyChinese(normalizeName(post.name));
      if (base.length < 3) { rest.push(post); continue; }
      const pCore = stripOrgPrefixes(base, adminTokens).core;
      if (pCore.length < 3) { rest.push(post); continue; }

      let best = null;
      for (const cand of cands) {
        if (usedSpb.has(cand.idx)) continue;
        if (!sameDistrictStrict(post.district, cand.rec.district)) continue;
        const diff = hammingDiff(pCore, cand.core);
        if (!diff || diff.d === 0 || diff.opp) continue;
        const limit = pCore.length >= 5 ? 2 : 1;
        if (diff.d > limit) continue;
        if (!best || diff.d < best.d) best = { cand, d: diff.d };
      }
      if (best) {
        matchedNear.push([post, best.cand.rec, `${pCore}/${best.cand.core}`]);
        usedSpb.add(best.cand.idx);
      } else {
        rest.push(post);
      }
    }
    stillUnmatched = rest;
  }

  // ── 阶6: 疑似匹配（强 / 弱） ──
  // 强：公共子串覆盖较短核心名的一半以上，且不是地名片段；
  // 弱：只共享通用词（大道/新城/中心）或仅地名相同（呼和浩特 → 呼和）。
  const matchedSuspected = [];
  const matchedWeakSuspected = [];
  if (stillUnmatched.length > 0) {
    const cands = [];
    spbRecords.forEach((r, idx) => {
      if (usedSpb.has(idx)) return;
      const base = onlyChinese(normalizeName(r.name));
      if (base.length < 2) return;
      const core = stripOrgPrefixes(base, adminTokens).core;
      if (core.length >= 2) cands.push({ idx, rec: r, core });
    });

    const rest = [];
    for (const post of stillUnmatched) {
      const base = onlyChinese(normalizeName(post.name));
      if (base.length < 2) { rest.push(post); continue; }
      const pCore = stripOrgPrefixes(base, adminTokens).core;
      if (pCore.length < 2) { rest.push(post); continue; }

      let bestStrong = null;
      let bestWeak = null;
      for (const cand of cands) {
        if (usedSpb.has(cand.idx)) continue;
        const compat = districtCompatible(post.district || '', cand.rec.district || '');
        if (!compat.ok) continue;
        const ev = commonEvidence(pCore, cand.core, adminTokens);
        if (!ev.common) continue;

        if (ev.adminOnly) {
          if (!bestWeak || ev.common.length > bestWeak.common.length) {
            bestWeak = { cand, common: ev.common, note: `仅地名相同:${ev.common}${compat.note}` };
          }
        } else if (ev.generic) {
          if (!bestWeak || ev.common.length > bestWeak.common.length) {
            bestWeak = { cand, common: ev.common, note: `仅通用词相同:${ev.common}${compat.note}` };
          }
        } else if (ev.ratio >= 0.5) {
          if (!bestStrong || ev.ratio > bestStrong.ratio) {
            bestStrong = { cand, common: ev.common, note: compat.note, ratio: ev.ratio };
          }
        } else if (!bestWeak || ev.common.length > bestWeak.common.length) {
          bestWeak = { cand, common: ev.common, note: compat.note };
        }
      }

      const pick = bestStrong || bestWeak;
      if (pick) {
        const item = [post, pick.cand.rec, pick.common, pick.note];
        if (bestStrong) matchedSuspected.push(item);
        else matchedWeakSuspected.push(item);
        usedSpb.add(pick.cand.idx);
      } else {
        rest.push(post);
      }
    }
    stillUnmatched = rest;
  }

  // ── 阶7: 模糊匹配（可选） ──
  const matchedFuzzy = [];
  let finalPostOnly = [];

  if (enableFuzzy && stillUnmatched.length > 0) {
    const remainingSpb = [];
    spbRecords.forEach((r, idx) => {
      if (!usedSpb.has(idx)) remainingSpb.push([idx, r]);
    });

    const spbCoreMap = new Map();   // norm → [idx, rec]
    const spbCoreList = [];
    for (const [idx, r] of remainingSpb) {
      // 取最简形式（最短非空结果）
      const forms = Array.from(enhancedNormalizeSpb(
        r.name, r.city || '', r.district || '', r.province || ''
      )).filter(Boolean);
      forms.sort((a, b) => (a.length - b.length) || (a < b ? -1 : a > b ? 1 : 0));
      for (const norm of forms) {
        if (!spbCoreMap.has(norm)) {
          spbCoreMap.set(norm, [idx, r]);
          spbCoreList.push(norm);
        }
      }
    }

    for (const post of stillUnmatched) {
      const pnorm = normalizeName(post.name);
      const postDistrict = post.district || '';
      if (!pnorm || spbCoreList.length === 0) {
        finalPostOnly.push(post);
        continue;
      }
      const matches = getCloseMatches(pnorm, spbCoreList, 1, fuzzyThreshold);
      if (matches.length > 0) {
        const matchedNorm = matches[0];
        const [si, spbRec] = spbCoreMap.get(matchedNorm);
        const spbDistrict = spbRec.district || '';
        if (postDistrict && spbDistrict && postDistrict !== spbDistrict) {
          finalPostOnly.push(post);
          continue;
        }
        const ratio = sequenceRatio(pnorm, matchedNorm);
        matchedFuzzy.push([post, spbRec, ratio]);
        usedSpb.add(si);
        spbCoreList.splice(spbCoreList.indexOf(matchedNorm), 1);
        spbCoreMap.delete(matchedNorm);
      } else {
        finalPostOnly.push(post);
      }
    }
  } else {
    finalPostOnly = stillUnmatched;
  }

  // ── 阶8: 跨区县末次匹配（不限制区县，对剩余记录做归一化+子串匹配） ──
  const matchedCrossDistrict = [];
  if (finalPostOnly.length > 0) {
    let remainingSpbFinal = [];
    spbRecords.forEach((r, idx) => {
      if (!usedSpb.has(idx)) remainingSpbFinal.push([idx, r]);
    });

    if (remainingSpbFinal.length > 0) {
      const spbCrossMap = new Map();
      for (const [idx, r] of remainingSpbFinal) {
        const forms = enhancedNormalizeSpb(
          r.name, r.city || '', r.district || '', r.province || ''
        );
        for (const form of forms) {
          if (!spbCrossMap.has(form)) spbCrossMap.set(form, [idx, r]);
        }
      }

      const stillFinal = [];
      for (const post of finalPostOnly) {
        const pnorm = normalizeName(post.name);
        if (pnorm && spbCrossMap.has(pnorm)) {
          const [si, spbRec] = spbCrossMap.get(pnorm);
          let districtNote = '';
          const pd = post.district || '';
          const sd = spbRec.district || '';
          if (pd && sd && pd !== sd) districtNote = `【${pd}↔${sd}】`;
          matchedCrossDistrict.push([post, spbRec, '归一化', districtNote]);
          usedSpb.add(si);
        } else if (pnorm && pnorm.length >= 2) {
          // 尝试公共子串匹配
          let bestStr = '';
          let bestSi = null;
          let bestSr = null;
          for (const [si, spbRec] of remainingSpbFinal) {
            const common = findCommonCnSubstring(post.name, spbRec.name);
            if (common.length > bestStr.length) {
              bestStr = common;
              bestSi = si;
              bestSr = spbRec;
            }
          }
          if (bestStr && bestStr.length >= 2) {
            let districtNote = '';
            const pd = post.district || '';
            const sd = bestSr.district || '';
            if (pd && sd && pd !== sd) districtNote = `【${pd}↔${sd}】`;
            matchedCrossDistrict.push([post, bestSr, `子串:${bestStr}`, districtNote]);
            usedSpb.add(bestSi);
            remainingSpbFinal = remainingSpbFinal.filter(([i]) => i !== bestSi);
          } else {
            stillFinal.push(post);
          }
        } else {
          stillFinal.push(post);
        }
      }
      finalPostOnly = stillFinal;
    }
  }

  // ── 剩余 SPB 记录 ──
  const finalSpbOnly = spbRecords.filter((_, idx) => !usedSpb.has(idx));

  return {
    matchedExact,
    matchedNormalized,
    matchedSameName,
    matchedExtended,
    matchedNear,
    matchedSuspected,
    matchedWeakSuspected,
    matchedFuzzy,
    matchedCrossDistrict,
    postOnly: finalPostOnly,
    spbOnly: finalSpbOnly,
  };
}

// ===================== difflib 等价实现 =====================

/**
 * difflib.SequenceMatcher(None, a, b).ratio() 的等价实现。
 * ratio = 2 * M / (len(a) + len(b))，M 为匹配字符总数（ratcliff-obershelp，
 * 含 junk 处理与 autojunk：b 长度 >= 200 时出现次数超过 1% 的字符视为 popular）。
 */
function sequenceRatio(a, b) {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (la === 0 || lb === 0) return 0;
  let matches = 0;
  for (const m of getMatchingBlocks(a, b)) matches += m.size;
  return (2 * matches) / (la + lb);
}

/** 等价 difflib.get_close_matches(word, possibilities, n, cutoff) */
function getCloseMatches(word, possibilities, n = 3, cutoff = 0.6) {
  if (n <= 0) return [];
  const result = [];
  for (const p of possibilities) {
    const ratio = sequenceRatio(word, p);
    if (ratio >= cutoff) result.push([ratio, p]);
  }
  // 按相似度降序；同分保持原有相对顺序（与 difflib 的排序稳定性一致）
  result.sort((x, y) => y[0] - x[0]);
  return result.slice(0, n).map(x => x[1]);
}

/**
 * difflib 的匹配块算法（find_longest_match + 递归），返回 [{a, b, size}]。
 * 用于计算 ratio，实现与原脚本一致的相似度。
 */
function getMatchingBlocks(a, b) {
  const b2j = new Map();
  const popular = new Set();

  // autojunk: b 长度 >= 200 时，出现频率 > 1% 的字符视为 popular（不予匹配）
  const autojunk = b.length >= 200;
  const ntest = Math.floor(b.length / 100) + 1;

  for (let i = 0; i < b.length; i++) {
    const ch = b[i];
    if (b2j.has(ch)) b2j.get(ch).push(i);
    else b2j.set(ch, [i]);
  }
  if (autojunk) {
    for (const [ch, idxs] of b2j) {
      if (idxs.length > ntest) {
        popular.add(ch);
      }
    }
    for (const ch of popular) b2j.delete(ch);
  }

  const queue = [[0, a.length, 0, b.length]];
  const matchingBlocks = [];

  while (queue.length > 0) {
    const [alo, ahi, blo, bhi] = queue.pop();
    const m = findLongestMatch(a, b, b2j, alo, ahi, blo, bhi);
    if (m.size > 0) {
      matchingBlocks.push(m);
      if (alo < m.a && blo < m.b) queue.push([alo, m.a, blo, m.b]);
      if (m.a + m.size < ahi && m.b + m.size < bhi) {
        queue.push([m.a + m.size, ahi, m.b + m.size, bhi]);
      }
    }
  }

  matchingBlocks.sort((x, y) => (x.a - y.a) || (x.b - y.b));
  return matchingBlocks;
}

/** difflib.SequenceMatcher.find_longest_match 的等价实现 */
function findLongestMatch(a, b, b2j, alo, ahi, blo, bhi) {
  let besti = alo;
  let bestj = blo;
  let bestsize = 0;
  let j2len = new Map();

  for (let i = alo; i < ahi; i++) {
    const newj2len = new Map();
    const idxs = b2j.get(a[i]);
    if (idxs) {
      for (const j of idxs) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) || 0) + 1;
        newj2len.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
    }
    j2len = newj2len;
  }

  // 向两侧扩展 junk 边界（本实现无 junk 元素，仅保留边界收敛逻辑）
  while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
    besti--; bestj--; bestsize++;
  }
  while (
    besti + bestsize < ahi && bestj + bestsize < bhi &&
    a[besti + bestsize] === b[bestj + bestsize]
  ) {
    bestsize++;
  }

  return { a: besti, b: bestj, size: bestsize };
}

// ===================== 地址匹配（仅单边补配） =====================

/**
 * 地址归一：全角转半角、去掉括号里的补充说明、去掉标点与空白。
 * 括号内容多为「(临时)」「(搬迁)」「(2 号门)」这类附注，比对前一律扔掉，
 * 否则「XX路1号(临时)」与「XX路1号」会被判成不同地址。
 */
function normalizeAddressText(text) {
  return String(text == null ? '' : text)
    .replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s\u3000，,。.、；;：:．·—\-_/\\"“”'']/g, '');
}

/** 门牌号：取第一个「数字 + 号」里的数字，没有则返回空串 */
function extractHouseNo(addr) {
  const m = /(\d+)\s*号/.exec(addr || '');
  return m ? m[1] : '';
}

/**
 * 民族自治地名的地名部分：「乐东黎族自治县」→「乐东」，「威宁彝族回族苗族自治县」→「威宁」。
 * 从最短前缀往后试，取第一个能让余下部分构成「民族名 + 自治通名」的切分。
 * 通用词表里的「乐东黎族」是这么来的：正则把民族名多切了一个字，
 * 地址里却常写「乐东县」，所以这里再退一步补出真正的简称。
 */
function ethnicBase(name) {
  const s = String(name == null ? '' : name);
  for (let i = 2; i < s.length; i++) {
    const rest = s.slice(i);
    if (/^(?:[\u4e00-\u9fff]{1,3}族)+(?:自治县|自治州|自治旗|县|旗|州)?$/.test(rest)) {
      return s.slice(0, i);
    }
  }
  return '';
}

/**
 * 地址专用的区划词表：在通用词表基础上补齐「简称 + 行政通名」的组合。
 * 地址里常写「乐东县」而区划全称是「乐东黎族自治县」，简称「乐东」，
 * 直接拿通用词表剥会留下「县莺歌海镇…」这种残渣。
 */
function buildAddressTokens(adminTokens) {
  const set = new Set();
  const suffixes = ['省', '市', '区', '县', '旗', '盟', '州'];
  const addWithSuffix = (base) => {
    if (!base || base.length < 2) return;
    set.add(base);
    for (const suf of suffixes) set.add(base + suf);
  };
  for (const t of adminTokens || []) {
    if (!t || t.length < 2) continue;
    addWithSuffix(t);
    addWithSuffix(ethnicBase(t));
  }
  return Array.from(set).sort((a, b) => b.length - a.length);
}

/**
 * 剥掉地址开头的省 / 市 / 区县名，只留街道门牌。
 * 只在开头剥：地名出现在中间时多半是路名的一部分（「朝阳区朝阳路」剥完是「朝阳路」，
 * 而「三河市燕郊镇」里的「三河市」不该在中段被删）。
 * 每剥一次都要求剩余部分还有 4 个字，避免把「北京市」剥成空串。
 */
function stripAdminFromAddress(addr, adminTokens) {
  const tokens = adminTokens || [];
  let core = addr;
  for (let guard = 0; guard < 6; guard++) {
    let hit = '';
    for (const t of tokens) {           // adminTokens 已按长度降序，先命中的就是最长的
      if (!t || t.length < 2) continue;
      if (core.startsWith(t) && core.length - t.length >= 4) { hit = t; break; }
    }
    if (!hit) break;
    core = core.slice(hit.length);
    // 简称后面常拖着半个行政单位字：「乐东」+「县莺歌海镇…」。
    // 只在刚剥完时清这个字，避免把「县前街」这类街名开头的字误删。
    if (/^[省市区县旗盟州]/.test(core) && core.length - 1 >= 4) core = core.slice(1);
  }
  return core;
}

/**
 * 用邮管局详情页的「地址」去配「仅单边」的两侧记录。
 *
 * 只处理「仅单边」：邮政官网侧没有可抓的详情页，地址本来就在 CSV 里；
 * 邮管局侧只有详情链接，地址要靠 engine 抓回来塞进 addrMap。
 *
 * 判定：
 *   - 门牌号双方都有且不同 → 直接否决（同一条街不同门牌是不同网点）；
 *   - 地址核心（剥掉省市区县后）的公共子串覆盖较短一方的 70% 以上才算候选；
 *   - 核心完全一致 + 区县也对得上 → 归「地址匹配」（确定）；
 *   - 其余（仅相近、或核心一致但区县不同）→ 归「地址相近」（待确认）。
 *
 * @param {object[]} postOnly 邮政侧单边记录
 * @param {object[]} spbOnly  邮管侧单边记录（每条带 detail_link）
 * @param {Map<string, {address:string, postcode:string}>} addrMap 详情链接 → 地址信息
 * @param {string[]} adminTokens buildAdminTokens() 的结果
 */
function matchByAddress(postOnly, spbOnly, addrMap, adminTokens) {
  const tokens = buildAddressTokens(adminTokens);
  const pairs = [];

  // 先把有地址的邮管记录挑出来，没地址的（抓取失败 / 详情页没有地址）不参与
  const spbInfo = new Map();
  spbOnly.forEach((r, i) => {
    const info = r && r.detail_link ? addrMap.get(r.detail_link) : null;
    if (info && info.address) spbInfo.set(i, info);
  });

  for (const [si, info] of spbInfo) {
    const spb = spbOnly[si];
    const coreS = stripAdminFromAddress(normalizeAddressText(info.address), tokens);
    if (coreS.length < 4) continue;
    const hS = extractHouseNo(coreS);

    for (let pi = 0; pi < postOnly.length; pi++) {
      const post = postOnly[pi];
      const coreP = stripAdminFromAddress(normalizeAddressText(post.address), tokens);
      if (coreP.length < 4) continue;
      const hP = extractHouseNo(coreP);
      if (hP && hS && hP !== hS) continue;

      const common = findLongestCommonSubstring(coreP, coreS);
      const ratio = common.length / Math.min(coreP.length, coreS.length);
      if (ratio < 0.7) continue;

      const exact = coreP === coreS;
      pairs.push({
        pi, si, exact, ratio, coreP, coreS,
        // 门牌号对上再加一点分，一对一贪心分配时优先配对更可信的
        score: (exact ? 100 : ratio * 100) + (hP && hS ? 20 : 0),
        post, spb, info,
      });
    }
  }

  pairs.sort((a, b) => b.score - a.score);
  const usedP = new Set();
  const usedS = new Set();
  const matched = [];
  const near = [];

  for (const p of pairs) {
    if (usedP.has(p.pi) || usedS.has(p.si)) continue;
    const sameDist = sameDistrictStrict(p.post.district, p.spb.district);
    // 核心完全一致、区县对得上，且地址本身足够具体（≥6 字或带门牌号），才当同一网点
    const strong = p.exact && sameDist && (p.coreS.length >= 6 || extractHouseNo(p.coreS));
    usedP.add(p.pi);
    usedS.add(p.si);
    const note = (p.exact ? '地址一致' : `地址相近 ${Math.round(p.ratio * 100)}%`) +
      `：${p.coreS}` +
      (sameDist ? '' : `【${p.post.district || '?'}↔${p.spb.district || '?'}】`) +
      (p.info.postcode ? ` · 邮管邮编 ${p.info.postcode}` : '');
    const rec = [p.post, p.spb, p.exact ? '地址一致' : '地址相近', note];
    (strong ? matched : near).push(rec);
  }

  return {
    matchedAddress: matched,
    matchedAddressNear: near,
    postOnly: postOnly.filter((_, i) => !usedP.has(i)),
    spbOnly: spbOnly.filter((_, i) => !usedS.has(i)),
  };
}

module.exports = {
  NAME_SUFFIXES,
  normalizeName,
  onlyChinese,
  findLongestCommonSubstring,
  findCommonCnSubstring,
  isSpecialZone,
  adminNameVariants,
  buildAdminTokens,
  stripOrgPrefixes,
  hammingDiff,
  commonEvidence,
  enhancedNormalizeSpb,
  crossMatch,
  normalizeAddressText,
  extractHouseNo,
  stripAdminFromAddress,
  matchByAddress,
  sequenceRatio,
  getCloseMatches,
};
