/**
 * 邮资计算器 — 纯数据与计算
 * ==========================
 * 资费依据：用户提供的国内邮件（函件）资费简表（2026-05-22）、
 * 国际函件（航空 / 空运水陆路 / 水陆路）资费、港澳台函件资费，
 * 以及《中国邮政营业业务产品统计与代码对照新版（2025年12月修订版）》。
 *
 * 金额全程用「分」整数计算，最后格式化为元。只计算表中列明的
 * 基本资费和随业务代码而来的挂号 / 约投费用；不计算保价、回执等可选业务。
 * 对外接口：window.PostageCalc（同时支持 CommonJS 引入）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PostageCalc = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const SCOPE_DOMESTIC = 'domestic';
  const SCOPE_HKMT = 'hkmt';
  const SCOPE_INTL = 'intl';

  const MODE_NAMES = { air: '航空', sal: '空运水陆路', surface: '水陆路' };

  const KIND_NAMES = {
    letter: '信函', printed: '印刷品', postcard: '明信片', postal: '邮简',
    aerogram: '航空邮简', blind: '盲人邮件', packet: '小包', bag: '印刷品专袋',
    youtou: '约投挂号信函', conscript: '义务兵免费信函',
  };

  // 业务代码只取函件资费表能对应的常用产品；统计汇总类代码、无对应资费的
  // 管理类代码以及包裹 / 特快 / 报刊等不在此表范围内。
  const CODES = [
    { code: '100', name: '平常信函', kind: 'letter', scopes: ['domestic', 'hkmt', 'intl'] },
    { code: '200', name: '给据信函', kind: 'letter', registered: true, scopes: ['domestic', 'hkmt', 'intl'] },
    { code: '101', name: '邮简', kind: 'postal', scopes: ['domestic', 'hkmt', 'intl'] },
    { code: '201', name: '给据邮简', kind: 'postal', registered: true, scopes: ['domestic', 'hkmt', 'intl'] },
    { code: '102', name: '义务兵', kind: 'conscript', scopes: ['domestic'] },
    { code: '110', name: '平常印刷品', kind: 'printed', scopes: ['domestic', 'hkmt', 'intl'] },
    { code: '210', name: '给据印刷品', kind: 'printed', registered: true, scopes: ['domestic', 'hkmt', 'intl'] },
    { code: '111', name: '盲人邮件', kind: 'blind', scopes: ['domestic', 'hkmt', 'intl'] },
    { code: '211', name: '给据盲人邮件', kind: 'blind', registered: true, scopes: ['domestic', 'hkmt', 'intl'] },
    { code: '112', name: '平常印刷品专袋', kind: 'bag', scopes: ['hkmt', 'intl'] },
    { code: '212', name: '给据印刷品专袋', kind: 'bag', registered: true, scopes: ['hkmt', 'intl'] },
    { code: '120', name: '明信片', kind: 'postcard', scopes: ['domestic', 'hkmt', 'intl'] },
    { code: '220', name: '给据明信片', kind: 'postcard', registered: true, scopes: ['domestic', 'hkmt', 'intl'] },
    { code: '24', name: '约投挂号信函', kind: 'youtou', registered: true, scopes: ['domestic'] },
    { code: '150', name: '平常小包', kind: 'packet', scopes: ['hkmt', 'intl'] },
    { code: '250', name: '给据小包', kind: 'packet', registered: true, scopes: ['hkmt', 'intl'] },
  ];

  // ---- 国际函件分组（用户提供的表格原文） ----
  // 航空信函：第一组（亚洲邻近国家）、第二组（其他亚洲）、第三组（欧洲及美加澳新）、第四组（美洲其他、非洲、太平洋岛屿）。
  const AIR_LETTER_G1 = ['KP', 'MN', 'VN', 'JP', 'KR', 'KZ', 'KG', 'TJ', 'UZ', 'TM'];
  const AIR_LETTER_G2 = ['AE', 'AF', 'AM', 'AZ', 'BD', 'BH', 'BN', 'BT', 'CY', 'GE', 'ID', 'IL', 'IN', 'IQ', 'IR', 'JO', 'KH', 'KW', 'LA', 'LB', 'LK', 'MM', 'MV', 'MY', 'NP', 'OM', 'PH', 'PK', 'PS', 'QA', 'SA', 'SG', 'SY', 'TH', 'TL', 'TR', 'YE'];
  const AIR_LETTER_G3 = ['AD', 'AL', 'AT', 'BA', 'BE', 'BG', 'BY', 'CH', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FO', 'FR', 'GB', 'GG', 'GI', 'GR', 'HR', 'HU', 'IE', 'IM', 'IS', 'IT', 'JE', 'LI', 'LT', 'LU', 'LV', 'MC', 'MD', 'ME', 'MK', 'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'RS', 'RU', 'SE', 'SI', 'SK', 'SM', 'UA', 'VA', 'US', 'CA', 'AU', 'NZ', 'X_CANARY', 'X_AZORES'];
  const AIR_LETTER_G4 = ['AG', 'AI', 'AR', 'AW', 'BB', 'BM', 'BO', 'BR', 'BS', 'BZ', 'CL', 'CO', 'CR', 'CU', 'CW', 'DM', 'DO', 'EC', 'FK', 'GF', 'GD', 'GL', 'GP', 'GT', 'GY', 'HN', 'HT', 'JM', 'KN', 'KY', 'LC', 'MQ', 'MS', 'MX', 'NI', 'PA', 'PE', 'PM', 'PR', 'PY', 'SR', 'SV', 'SX', 'TC', 'TT', 'UY', 'VC', 'VE', 'VG', 'VI', 'AO', 'BF', 'BI', 'BJ', 'BW', 'CD', 'CF', 'CG', 'CI', 'CM', 'CV', 'DJ', 'DZ', 'EG', 'ER', 'ET', 'GA', 'GH', 'GM', 'GN', 'GQ', 'GW', 'KE', 'KM', 'LR', 'LS', 'LY', 'MA', 'MG', 'ML', 'MR', 'MU', 'MW', 'MZ', 'NA', 'NE', 'NG', 'RE', 'RW', 'SC', 'SD', 'SH', 'SL', 'SN', 'SO', 'SS', 'ST', 'SZ', 'TD', 'TG', 'TN', 'TZ', 'UG', 'YT', 'ZA', 'ZM', 'ZW', 'AS', 'CK', 'FJ', 'FM', 'GU', 'KI', 'MH', 'MP', 'NC', 'NF', 'NR', 'NU', 'PF', 'PG', 'PW', 'SB', 'TK', 'TO', 'TV', 'VU', 'WF', 'WS', 'X_ASCENSION', 'X_TRISTAN'];

  // 航空的其他函件（明信片、航空邮简、印刷品、盲人邮件、小包、印刷品专袋）分三组。
  const AIR_OTHER_G1 = ['AE', 'OM', 'PK', 'BH', 'PH', 'GE', 'KH', 'QA', 'KW', 'LA', 'MV', 'MY', 'BD', 'MM', 'NP', 'LK', 'TH', 'BN', 'SG', 'IN', 'ID'];
  const AIR_OTHER_G2 = ['AZ', 'KP', 'KZ', 'KR', 'KG', 'MN', 'JP', 'TJ', 'TR', 'TM', 'UZ', 'IQ', 'JO', 'VN', 'AL', 'IE', 'EE', 'AT', 'BY', 'BG', 'BE', 'IS', 'PL', 'DK', 'DE', 'FR', 'FI', 'NL', 'CZ', 'HR', 'LV', 'LT', 'LU', 'RO', 'MT', 'MD', 'NO', 'PT', 'SE', 'RS', 'SK', 'SI', 'UA', 'ES', 'GR', 'HU', 'IT', 'GB', 'CA', 'US', 'AU', 'NZ', 'X_CANARY', 'X_AZORES'];

  // 空运水陆路信函分四组；其余函件分三组（与信函分组不同）。
  const SAL_LETTER_G1 = ['KR', 'JP'];
  const SAL_LETTER_G2 = ['CY'];
  const SAL_LETTER_G3 = ['AM', 'AZ', 'GE', 'AL', 'DE', 'AD', 'AT', 'BY', 'BE', 'BA', 'BG', 'HR', 'DK', 'ES', 'EE', 'FO', 'FI', 'FR', 'GI', 'GB', 'GR', 'HU', 'IE', 'IS', 'IT', 'LV', 'LI', 'LT', 'LU', 'MK', 'MT', 'MD', 'MC', 'NO', 'NL', 'PL', 'PT', 'SM', 'RO', 'RU', 'SK', 'SI', 'SE', 'CH', 'CZ', 'UA', 'VA', 'RS', 'ME', 'US', 'CA', 'AU'];
  const SAL_LETTER_G4 = ['KM', 'X_AZORES', 'LS', 'ST', 'AI', 'X_ASCENSION', 'BO', 'BR', 'GL', 'BM', 'PM', 'X_TRISTAN', 'VI', 'PY', 'PR'];
  const SAL_OTHER_G1 = ['GE'];
  const SAL_OTHER_G2 = ['AZ', 'KR', 'JP', 'AL', 'IE', 'EE', 'AT', 'BY', 'BG', 'BE', 'IS', 'PL', 'DK', 'DE', 'FR', 'FI', 'NL', 'CZ', 'HR', 'LV', 'LT', 'LU', 'RO', 'MT', 'MD', 'NO', 'PT', 'SE', 'RS', 'SK', 'SI', 'UA', 'ES', 'GR', 'HU', 'IT', 'GB', 'CA', 'US', 'AU'];
  const SAL_OTHER_G3 = ['RU', 'KM', 'ST', 'LS', 'AI', 'PY', 'BR', 'BM', 'PR', 'BO', 'GL', 'VI', 'PM', 'AD', 'BA', 'FO', 'VA', 'ME', 'LI', 'MK', 'MC', 'CH', 'SM', 'X_AZORES', 'GI', 'CY', 'AM'];

  // 水陆路信函 27 个优惠路向（只影响水陆路信函，不影响明信片、印刷品等）。
  const SURFACE_LETTER_DISCOUNT = ['AF', 'AU', 'BT', 'BD', 'BN', 'KH', 'FJ', 'IN', 'ID', 'IR', 'JP', 'KR', 'LA', 'MY', 'MV', 'MM', 'NR', 'NP', 'NZ', 'PK', 'PG', 'PH', 'SG', 'SB', 'LK', 'TH', 'VN'];

  const INTERNATIONAL_CODES = new Set([].concat(AIR_LETTER_G1, AIR_LETTER_G2, AIR_LETTER_G3, AIR_LETTER_G4));

  const EXTRA_DESTINATIONS = [
    { code: 'X_CANARY', zh: '加那利群岛（西班牙）' },
    { code: 'X_AZORES', zh: '亚速尔群岛和马德拉群岛（葡萄牙）' },
    { code: 'X_ASCENSION', zh: '阿松森岛' },
    { code: 'X_TRISTAN', zh: '特里斯坦-达库尼亚群岛' },
  ];

  // ---- 国内邮件（函件）资费，单位：分 ----
  const DOMESTIC = {
    letter: { firstLimit: 100, firstUnit: 20, first: [80, 120], stepLimit: 2000, stepUnit: 100, step: [120, 200] },
    printed: { firstLimit: 100, first: [80, 120], stepLimit: 35000, stepUnit: 100, step: [20, 40] },
    postcard: { flat: 80 },
    postal: { flat: 80 },
    blind: { flat: 0 },
    conscript: { maxGrams: 20, flat: 0 },
  };

  // ---- 国际函件资费，单位：分。groups 为分组规则的键；first 为各组的首重资费 ----
  const INTERNATIONAL = {
    air: {
      letter: { groups: 'airLetter', firstGrams: 20, first: [500, 550, 600, 700], stepGrams: 10, step: [100, 150, 180, 230] },
      printed: { groups: 'airOther', firstGrams: 20, first: [450, 500, 600], stepGrams: 10, step: [220, 250, 280] },
      postcard: { flat: 500 },
      aerogram: { flat: 550 },
      blind: { groups: 'airOther', stepGrams: 10, step: [60, 80, 100] },
      packet: { groups: 'airOther', firstGrams: 100, first: [2500, 3000, 3500], stepGrams: 100, step: [2300, 2700, 3300] },
      bag: { groups: 'airOther', firstGrams: 5000, first: [48500, 61000, 73000], stepGrams: 1000, step: [10000, 12000, 14500] },
    },
    sal: {
      letter: { groups: 'salLetter', firstGrams: 20, first: [450, 500, 550, 650], stepGrams: 10, step: [50, 60, 70, 80] },
      printed: { groups: 'salOther', firstGrams: 20, first: [400, 450, 500], stepGrams: 10, step: [190, 220, 250] },
      postcard: { flat: 450 },
      blind: { groups: 'salOther', stepGrams: 10, step: [30, 30, 40] },
      packet: { groups: 'salOther', firstGrams: 100, first: [2200, 2700, 3200], stepGrams: 100, step: [1800, 2300, 2800] },
      bag: { groups: 'salOther', firstGrams: 5000, first: [45500, 60000, 73000], stepGrams: 1000, step: [10000, 12000, 14500] },
    },
    surface: {
      letter: { groups: 'surfaceLetter', firstGrams: 20, first: 400, stepGrams: 10, step: 50 },
      printed: { firstGrams: 20, first: 400, stepGrams: 10, step: 180 },
      postcard: { flat: 350 },
      blind: { flat: 0 },
      packet: { firstGrams: 100, first: 1800, stepGrams: 100, step: 1300 },
      bag: { firstGrams: 5000, first: 20000, stepGrams: 1000, step: 5000 },
    },
  };

  // ---- 港澳台函件资费，单位：分 ----
  const HKMT = {
    letter: { brackets: [[20, 150], [50, 280], [100, 400], [250, 850], [500, 1670], [1000, 3170], [2000, 5580]] },
    printed: { firstGrams: 20, first: 350, stepGrams: 10, step: 130 },
    postcard: { flat: 350 },
    aerogram: { flat: 180 },
    blind: { flat: 0 },
    packet: { firstGrams: 100, first: 1500, stepGrams: 100, step: 1300 },
    bag: { firstGrams: 5000, first: 18000, stepGrams: 1000, step: 4500 },
  };

  function fail(message) {
    return { ok: false, message: message };
  }

  function scopeFor(destination) {
    if (destination === 'local' || destination === 'other') return SCOPE_DOMESTIC;
    if (destination === 'hk' || destination === 'mo' || destination === 'tw') return SCOPE_HKMT;
    if (destination === 'intl') return SCOPE_INTL;
    return '';
  }

  function formatYuan(cents) {
    return (Math.round(cents) / 100).toFixed(2);
  }

  function codesFor(scope) {
    return CODES.filter(c => c.scopes.indexOf(scope) !== -1).map(c => ({
      code: c.code, name: c.name, kind: c.kind, registered: !!c.registered,
    }));
  }

  function indexOfGroup(groups, country) {
    for (let i = 0; i < groups.length; i++) {
      if (groups[i].indexOf(country) !== -1) return i;
    }
    return -1;
  }

  function addLine(lines, label, detail, cents) {
    lines.push({ label: label, detail: detail, cents: cents });
  }

  function rateAt(rate, index) {
    return Array.isArray(rate) ? rate[index] : rate;
  }

  function requiresWeight(entry, scope, mode) {
    const kind = entry.kind;
    if (scope === SCOPE_DOMESTIC) {
      return kind === 'letter' || kind === 'printed' || kind === 'youtou' || kind === 'conscript';
    }
    if (kind === 'postcard' || kind === 'postal') return false;
    // 港澳台航空盲人邮件另按重量加收航空费；国际 SAL / 航空盲人邮件按重量计运费。
    if (kind === 'blind') return mode === 'air' || (scope === SCOPE_INTL && mode === 'sal');
    return true;
  }

  function chargeFirstAndStep(lines, kindName, def, index, weight) {
    const first = rateAt(def.first, index);
    const step = rateAt(def.step, index);
    addLine(lines, kindName + '基本资费',
      def.firstGrams + '克及以内：' + formatYuan(first) + ' 元', first);
    if (weight > def.firstGrams) {
      const units = Math.ceil((weight - def.firstGrams) / def.stepGrams);
      addLine(lines, kindName + '续重资费',
        '每续重' + def.stepGrams + '克或其零数：' + units + ' × ' + formatYuan(step) + ' 元',
        units * step);
    }
  }

  function chargeDomestic(entry, zone, weight, lines) {
    const kind = entry.kind;
    const zoneName = zone === 0 ? '本埠' : '外埠';

    if (kind === 'conscript') {
      if (weight > DOMESTIC.conscript.maxGrams) {
        return fail('义务兵免费信函仅限每件重量不超过20克；超过20克未在所给资费表中列明。');
      }
      addLine(lines, '义务兵免费信函', '每件重量不超过20克，免费', 0);
      return { ok: true, groupLabel: '国内函件资费 · 义务兵免费信函' };
    }

    if (kind === 'letter' || kind === 'youtou') {
      const def = DOMESTIC.letter;
      if (weight > def.stepLimit) {
        return fail('国内信函续重仅列至2000克；超过2000克未在所给资费表中列明。');
      }
      const firstUnits = weight > def.firstLimit ? 5 : Math.ceil(weight / def.firstUnit);
      const firstRate = def.first[zone];
      addLine(lines, '信函基本资费',
        '首重100克内：' + firstUnits + ' × ' + formatYuan(firstRate) + ' 元（每20克或其零数）',
        firstUnits * firstRate);
      if (weight > def.firstLimit) {
        const units = Math.ceil((weight - def.firstLimit) / def.stepUnit);
        const stepRate = def.step[zone];
        addLine(lines, '信函续重资费',
          '101～2000克：' + units + ' × ' + formatYuan(stepRate) + ' 元（每100克或其零数）',
          units * stepRate);
      }
      return { ok: true, groupLabel: '国内函件资费 · ' + zoneName };
    }

    if (kind === 'printed') {
      const def = DOMESTIC.printed;
      if (weight > def.stepLimit) {
        return fail('国内印刷品续重仅列至35000克；超过35000克未在所给资费表中列明。');
      }
      const firstRate = def.first[zone];
      addLine(lines, '印刷品基本资费',
        '首重100克（不足100克按100克计）：' + formatYuan(firstRate) + ' 元', firstRate);
      if (weight > def.firstLimit) {
        const units = Math.ceil((weight - def.firstLimit) / def.stepUnit);
        const stepRate = def.step[zone];
        addLine(lines, '印刷品续重资费',
          '101～35000克：' + units + ' × ' + formatYuan(stepRate) + ' 元（每100克或其零数）',
          units * stepRate);
      }
      return { ok: true, groupLabel: '国内函件资费 · ' + zoneName };
    }

    if (kind === 'postcard' || kind === 'postal') {
      const def = DOMESTIC[kind];
      addLine(lines, KIND_NAMES[kind] + '资费', '每件 ' + formatYuan(def.flat) + ' 元', def.flat);
      return { ok: true, groupLabel: '国内函件资费 · ' + zoneName };
    }

    if (kind === 'blind') {
      addLine(lines, '盲人读物基本资费', '按平常邮件寄递，免费', 0);
      return { ok: true, groupLabel: '国内函件资费 · ' + zoneName };
    }

    return fail('所给国内资费表未列出该函件种类的收费标准。');
  }

  function groupIndex(def, country) {
    switch (def.groups) {
      case 'airLetter':
        if (AIR_LETTER_G1.indexOf(country) !== -1) return 0;
        if (AIR_LETTER_G3.indexOf(country) !== -1) return 2;
        if (AIR_LETTER_G4.indexOf(country) !== -1) return 3;
        return 1;
      case 'airOther':
        if (AIR_OTHER_G1.indexOf(country) !== -1) return 0;
        if (AIR_OTHER_G2.indexOf(country) !== -1) return 1;
        return 2;
      case 'salLetter':
        return indexOfGroup([SAL_LETTER_G1, SAL_LETTER_G2, SAL_LETTER_G3, SAL_LETTER_G4], country);
      case 'salOther':
        return indexOfGroup([SAL_OTHER_G1, SAL_OTHER_G2, SAL_OTHER_G3], country);
      default:
        return 0;
    }
  }

  function groupLabel(def, index, country) {
    switch (def.groups) {
      case 'airLetter': return '航空函件 · 信函第' + (index + 1) + '组';
      case 'airOther': return '航空函件 · 其他函件第' + (index + 1) + '组';
      case 'salLetter': return '空运水陆路 · 信函第' + (index + 1) + '组';
      case 'salOther': return '空运水陆路 · 其他函件第' + (index + 1) + '组';
      case 'surfaceLetter':
        return SURFACE_LETTER_DISCOUNT.indexOf(country) !== -1
          ? '水陆路信函 · 27个优惠路向' : '水陆路信函 · 普通资费';
      default: return MODE_NAMES[def.mode] || '';
    }
  }

  function chargeInternational(entry, mode, country, weight, lines) {
    const key = entry.kind === 'postal' ? 'aerogram' : entry.kind;
    const kindName = KIND_NAMES[key];
    const rates = INTERNATIONAL[mode];
    const def = rates && rates[key];
    if (!def) return fail('所给' + (MODE_NAMES[mode] || '') + '函件资费未列出该函件种类的收费标准。');
    if (key === 'aerogram' && mode !== 'air') {
      return fail('航空邮简仅按航空方式计费，请将运输方式选为航空。');
    }

    let index = 0;
    let label = '';
    if (def.groups) {
      index = groupIndex(def, country);
      if (index < 0) {
        return fail('该寄达地未列入所给空运水陆路' + (key === 'letter' ? '信函' : '其他函件') + '的分组。');
      }
      label = groupLabel(def, index, country);
    } else {
      label = MODE_NAMES[mode] + '函件 · ' + kindName;
    }

    // 水陆路信函优惠路向：首重20克内3.50元，续重每10克或其零数0.40元。
    if (def.groups === 'surfaceLetter' && SURFACE_LETTER_DISCOUNT.indexOf(country) !== -1) {
      addLine(lines, '信函基本资费', '20克及以内：3.50 元', 350);
      if (weight > def.firstGrams) {
        const units = Math.ceil((weight - def.firstGrams) / def.stepGrams);
        addLine(lines, '信函续重资费',
          '每续重' + def.stepGrams + '克或其零数：' + units + ' × 0.40 元', units * 40);
      }
      return { ok: true, groupLabel: label };
    }

    if (def.flat !== undefined) {
      addLine(lines, kindName + '资费', '每件 ' + formatYuan(def.flat) + ' 元', def.flat);
      return { ok: true, groupLabel: label };
    }

    if (def.first === undefined) {
      // 盲人邮件：基本资费免收，航空 / 空运水陆路按每10克或其零数收取运费。
      const units = Math.ceil(weight / def.stepGrams);
      const step = rateAt(def.step, index);
      addLine(lines, kindName + '运费',
        '基本资费免收；每' + def.stepGrams + '克或其零数：' + units + ' × ' + formatYuan(step) + ' 元',
        units * step);
      return { ok: true, groupLabel: label };
    }

    chargeFirstAndStep(lines, kindName, def, index, weight);
    return { ok: true, groupLabel: label };
  }

  function chargeHKMT(entry, mode, weight, lines) {
    const key = entry.kind === 'postal' ? 'aerogram' : entry.kind;
    const kindName = KIND_NAMES[key];
    const def = HKMT[key];
    if (!def) return fail('所给港澳台函件资费未列出该函件种类的收费标准。');
    if (key === 'aerogram' && mode !== 'air') {
      return fail('航空邮简仅按航空方式计费，请将运输方式选为航空。');
    }

    if (def.brackets) {
      let bracket = null;
      for (let i = 0; i < def.brackets.length; i++) {
        if (weight <= def.brackets[i][0]) { bracket = def.brackets[i]; break; }
      }
      if (!bracket) return fail('港澳台信函资费仅列至2000克；超过2000克未在所给资费表中列明。');
      addLine(lines, '信函基本资费', bracket[0] + '克及以下：' + formatYuan(bracket[1]) + ' 元', bracket[1]);
    } else if (def.flat !== undefined) {
      addLine(lines, kindName + '资费', '每件 ' + formatYuan(def.flat) + ' 元', def.flat);
    } else {
      chargeFirstAndStep(lines, kindName, def, 0, weight);
    }

    // 港澳台航空费：信函、印刷品、盲人邮件、小包、印刷品专袋按每10克或其零数0.50元；
    // 明信片每件0.50元；航空邮简本身即航空资费，不重复加收。
    if (mode === 'air' && key !== 'aerogram') {
      if (key === 'postcard') {
        addLine(lines, '航空费', '明信片每件 0.50 元', 50);
      } else {
        const units = Math.ceil(weight / 10);
        addLine(lines, '航空费', '每10克或其零数：' + units + ' × 0.50 元', units * 50);
      }
    }

    let label = '港澳台函件资费 · ' + (mode === 'air' ? '另加航空费' : '水陆路基本资费');
    if (key === 'aerogram') label = '港澳台函件资费 · 航空邮简';
    return { ok: true, groupLabel: label };
  }

  /**
   * 计算邮资。
   * @param {object} opts
   * @param {string} opts.code 业务代码（100 / 200 / 110 ...）
   * @param {string} opts.destination local（本埠）/ other（外埠）/ hk / mo / tw / intl
   * @param {string} [opts.country] 国际寄达地的代码（destination 为 intl 时必填）
   * @param {string} [opts.mode] air / sal / surface（非国内必填）
   * @param {number|string} [opts.weightG] 重量（克）；按件计费的项目可留空
   * @returns {{ok:true,totalCents:number,lines:Array,groupLabel:string}|{ok:false,message:string}}
   */
  function calculate(opts) {
    opts = opts || {};
    const entry = CODES.find(c => c.code === String(opts.code || ''));
    if (!entry) return fail('请选择业务代码。');

    const destination = String(opts.destination || '');
    const scope = scopeFor(destination);
    if (!scope) return fail('请选择寄达地。');
    if (entry.scopes.indexOf(scope) === -1) return fail('该业务代码不适用于所选寄达地。');

    const rawWeight = opts.weightG;
    const hasWeight = !(rawWeight === undefined || rawWeight === null || String(rawWeight).trim() === '');
    let weight = 0;
    if (hasWeight) {
      weight = Number(rawWeight);
      if (!Number.isFinite(weight) || weight <= 0) return fail('请输入大于 0 的重量（克）。');
    }

    let country = '';
    if (scope === SCOPE_INTL) {
      country = String(opts.country || '').toUpperCase();
      if (!country) return fail('请选择寄达国家或地区。');
      if (!INTERNATIONAL_CODES.has(country)) return fail('未找到该寄达国家或地区。');
    }

    let mode = String(opts.mode || '');
    if (scope === SCOPE_DOMESTIC) {
      mode = '';
    } else if (scope === SCOPE_HKMT) {
      if (mode !== 'surface' && mode !== 'air') return fail('请选择运输方式（水陆路或航空）。');
    } else if (['air', 'sal', 'surface'].indexOf(mode) === -1) {
      return fail('请选择运输方式。');
    }

    if (!hasWeight && requiresWeight(entry, scope, mode)) return fail('请输入重量（克）。');

    const lines = [];
    let result;
    if (scope === SCOPE_DOMESTIC) {
      result = chargeDomestic(entry, destination === 'local' ? 0 : 1, weight, lines);
    } else if (scope === SCOPE_HKMT) {
      result = chargeHKMT(entry, mode, weight, lines);
    } else {
      result = chargeInternational(entry, mode, country, weight, lines);
    }
    if (!result.ok) return result;

    if (entry.registered) {
      let fee = 300;
      let label = '挂号费';
      let unit = '件';
      if (scope !== SCOPE_DOMESTIC) {
        fee = entry.kind === 'bag' ? 8000 : 1600;
        if (entry.kind === 'bag') { label = '印刷品专袋挂号费'; unit = '袋'; }
      }
      addLine(lines, label, '每' + unit + ' ' + formatYuan(fee) + ' 元', fee);
    }
    if (entry.kind === 'youtou') {
      addLine(lines, '约投服务费', '每件 2.00 元', 200);
    }

    const totalCents = lines.reduce((sum, line) => sum + line.cents, 0);
    return { ok: true, totalCents: totalCents, lines: lines, groupLabel: result.groupLabel || '' };
  }

  return {
    calculate: calculate,
    codesFor: codesFor,
    scopeFor: scopeFor,
    requiresWeight: requiresWeight,
    formatYuan: formatYuan,
    EXTRA_DESTINATIONS: EXTRA_DESTINATIONS,
  };
});
