/**
 * 成就定义与评估
 * ==============
 * 依赖: Profile（汇总口径）、localStorage
 *
 * 设计口径见 docs/achievements-design.md：
 *   - 徽章永久：解锁只写不删，删记录不回收；
 *   - 点亮 / 完成度实时：由 Profile 现算，不落盘；
 *   - 不做等级 / 总分，档位只是单枚徽章的难度标识。
 *
 * 存储 postmark_achievements：
 *   { v, unlocked: { id: ISO }, seen: [id], flags: { backupAt }, lastEvalAt, lastBaseSig }
 *
 * 公开接口
 * --------
 *   Achievements.BADGES / CATEGORIES / TIERS
 *   Achievements.measureAll(profile)   每枚徽章的当前进度
 *   Achievements.evaluateNow(opts)     立即评估一次（异步）
 *   Achievements.scheduleEvaluate()    防抖评估（数据变更时调用）
 *   Achievements.onUnlock(cb)          新解锁回调
 *   Achievements.unseenCount() / markSeen()
 *   Achievements.notifyBackup()        备份成功打标记
 *   Achievements.replaceState(raw)     整表覆盖（恢复备份用，外部数据按 loadState 规则清洗）
 *   Achievements.mergeState(raw)       并集合并（恢复备份用）
 *   Achievements.reset()               清空成就（调试用）
 */
const Achievements = (function () {
  'use strict';

  const STORAGE_KEY = 'postmark_achievements';
  const VERSION = 1;
  const SEP = '\u0001';
  const DEBOUNCE_MS = 300;

  const TIERS = [
    { key: 'bronze', label: '铜' },
    { key: 'silver', label: '银' },
    { key: 'gold', label: '金' },
  ];

  const CATEGORIES = [
    { key: 'geo', label: '地理' },
    { key: 'scale', label: '规模' },
    { key: 'depth', label: '深度' },
    { key: 'time', label: '时间' },
    { key: 'quality', label: '质量' },
    { key: 'mail', label: '邮件' },
    { key: 'meter', label: '机戳' },
    { key: 'wish', label: '求戳' },
  ];

  // ============================================================
  // 小工具
  // ============================================================
  function clean(value) {
    return String(value == null ? '' : value).trim();
  }

  function pctText(ratio) {
    const n = Math.max(0, Math.min(1, Number(ratio) || 0));
    return `${Math.round(n * 1000) / 10}%`;
  }

  function regionRatio(item) {
    if (!item || !item.collectable) return 0;
    return Math.max(0, Math.min(1, item.coveredCollectable / item.collectable));
  }

  function bestRegion(entries, filter) {
    let best = null;
    entries.forEach((item, key) => {
      if (filter && !filter(key, item)) return;
      if (!item || !item.collectable) return;
      const ratio = regionRatio(item);
      if (!best || ratio > best.ratio) {
        best = { key, item, ratio };
      }
    });
    return best;
  }

  function ratioResult(best, labelOf, goalRatio) {
    const goal = Number(goalRatio) > 0 ? Number(goalRatio) : 1;
    if (!best) return { value: 0, goal, text: '参考库未导入', unit: 'ratio' };
    // 阶梯徽章（goal < 1）的「还差 N 个」按达到该比例所需网点数算，不按全部收齐算
    const need = Math.max(0, Math.ceil(best.item.collectable * goal) - best.item.coveredCollectable);
    const suffix = goal < 1
      ? (need > 0 ? `（达 ${pctText(goal)} 还差 ${need} 个）` : `（已达 ${pctText(goal)}）`)
      : `（还差 ${need} 个）`;
    return {
      value: best.ratio,
      goal,
      unit: 'ratio',
      text: `${labelOf(best)} ${pctText(best.ratio)}${suffix}`,
    };
  }

  function litProvinceCount(profile) {
    let n = 0;
    profile.regions.provinces.forEach((item) => {
      if (item && item.records > 0) n++;
    });
    return n;
  }

  /** 不同市级行政区数量：直辖市与港澳台各算 1 个市 */
  function cityCount(profile) {
    let n = 0;
    profile.regions.provinces.forEach((item, province) => {
      if (!item || !item.records) return;
      if (Profile.isMunicipality(province) || Profile.HMT_PROVINCES.has(province)) n++;
    });
    profile.regions.cities.forEach((item, key) => {
      const province = key.split(SEP)[0];
      if (Profile.isMunicipality(province) || Profile.HMT_PROVINCES.has(province)) return;
      if (item && item.records > 0) n++;
    });
    return n;
  }

  function maxOffice(profile, pick) {
    let max = 0;
    profile.officeList.forEach((office) => {
      const n = Number(pick(office)) || 0;
      if (n > max) max = n;
    });
    return max;
  }

  function hasNumberedAndPlain(profile) {
    return profile.officeList.some((office) => {
      if (!office.stamps || office.stamps.size < 2) return false;
      let numbered = false;
      let plain = false;
      office.stamps.forEach((number) => {
        if (number === '无戳号') plain = true;
        else numbered = true;
      });
      return numbered && plain;
    });
  }

  function currentYearSlice(profile) {
    return profile.years.get(String(new Date().getFullYear())) || null;
  }

  // ============================================================
  // 徽章定义
  // ------------------------------------------------------------
  // id 稳定，只增不改。measure(profile) 返回 { value, goal, text, unit? }，
  // value >= goal 即达成；unit='ratio' 时进度按百分比显示。
  // ============================================================
  const BADGES = [
    // ---- 地理 ----
    {
      id: 'geo-province-first', tier: 'bronze', category: 'geo', short: '初到',
      title: '初来乍到', desc: '至少 1 个省级行政区有记录',
      measure(profile) {
        const n = litProvinceCount(profile);
        return { value: n, goal: 1, text: n ? `${n} 个省级行政区` : '还没有记录' };
      },
    },
    {
      id: 'geo-city-two', tier: 'bronze', category: 'geo', short: '双城',
      title: '双城记', desc: '2 个不同市级行政区有记录（直辖市按 1 个市计）',
      measure(profile) {
        const n = cityCount(profile);
        return { value: n, goal: 2, text: `${n}/2 个市` };
      },
    },
    {
      id: 'geo-provinces-31', tier: 'silver', category: 'geo', short: '卅省',
      title: '三十一省', desc: '大陆 31 个省级行政区各有至少 1 条记录',
      measure(profile) {
        const list = Profile.MAINLAND_PROVINCES || [];
        const goal = list.length || 31;
        let n = 0;
        list.forEach((name) => {
          const item = profile.regions.provinces.get(name);
          if (item && item.records > 0) n++;
        });
        return { value: n, goal, text: `${n}/${goal} 省` };
      },
    },
    {
      id: 'geo-hmt', tier: 'silver', category: 'geo', short: '港澳',
      title: '港澳台', desc: '香港、澳门、台湾各至少 1 条记录',
      measure(profile) {
        let n = 0;
        Profile.HMT.forEach((h) => {
          const item = profile.regions.provinces.get(h.province);
          if (item && item.records > 0) n++;
        });
        return { value: n, goal: 3, text: `${n}/3 地` };
      },
    },
    {
      id: 'geo-province-full', tier: 'gold', category: 'geo', short: '省通',
      title: '一省通', desc: '任一省级行政区「可收集 POST 网点」100% 覆盖',
      unit: 'ratio',
      measure(profile) {
        const best = bestRegion(profile.coverage.provinces);
        return ratioResult(best, b => b.key);
      },
    },
    {
      id: 'geo-province-half', tier: 'silver', category: 'geo', short: '半省',
      title: '半壁', desc: '任一省级行政区「可收集网点」覆盖达到 50%',
      unit: 'ratio',
      measure(profile) {
        const best = bestRegion(profile.coverage.provinces);
        return ratioResult(best, b => b.key, 0.5);
      },
    },
    {
      id: 'geo-city-full', tier: 'gold', category: 'geo', short: '市通',
      title: '一市通', desc: '任一大陆地级市「可收集 POST 网点」100% 覆盖（直辖市按区县算一县通）',
      unit: 'ratio',
      measure(profile) {
        const best = bestRegion(profile.coverage.cities, (key) => {
          const province = key.split(SEP)[0];
          return !Profile.isMunicipality(province);
        });
        return ratioResult(best, (b) => {
          const parts = b.key.split(SEP);
          return `${parts[0]} ${parts[1]}`;
        });
      },
    },
    {
      id: 'geo-city-half', tier: 'bronze', category: 'geo', short: '半市',
      title: '半城', desc: '任一大陆地级市「可收集网点」覆盖达到 50%',
      unit: 'ratio',
      measure(profile) {
        const best = bestRegion(profile.coverage.cities, (key) => {
          const province = key.split(SEP)[0];
          return !Profile.isMunicipality(province);
        });
        return ratioResult(best, (b) => {
          const parts = b.key.split(SEP);
          return `${parts[0]} ${parts[1]}`;
        }, 0.5);
      },
    },
    {
      id: 'geo-county-full', tier: 'bronze', category: 'geo', short: '县通',
      title: '一县通', desc: '任一县 / 区「可收集 POST 网点」100%，且该县至少 5 个网点',
      unit: 'ratio',
      measure(profile) {
        const best = bestRegion(profile.coverage.counties, (key, item) => {
          return Number(item.collectable) >= 5;
        });
        return ratioResult(best, (b) => {
          const parts = b.key.split(SEP);
          return `${parts[0]} ${parts[2]}`;
        });
      },
    },
    {
      id: 'geo-hk-full', tier: 'gold', category: 'geo', short: '港通',
      title: '香港通', desc: '香港可收集网点 100% 覆盖',
      unit: 'ratio',
      measure(profile) {
        const h = profile.hmt.hk || { total: 0, covered: 0, completion: 0 };
        return {
          value: Math.min(1, h.completion || 0),
          goal: 1,
          unit: 'ratio',
          text: h.total ? `${h.covered}/${h.total} 个（${pctText(h.completion)}）` : '港澳台参考库未加载',
        };
      },
    },
    {
      id: 'geo-mo-full', tier: 'gold', category: 'geo', short: '澳通',
      title: '澳门通', desc: '澳门可收集网点 100% 覆盖',
      unit: 'ratio',
      measure(profile) {
        const h = profile.hmt.mo || { total: 0, covered: 0, completion: 0 };
        return {
          value: Math.min(1, h.completion || 0),
          goal: 1,
          unit: 'ratio',
          text: h.total ? `${h.covered}/${h.total} 个（${pctText(h.completion)}）` : '港澳台参考库未加载',
        };
      },
    },
    {
      id: 'geo-tw-full', tier: 'gold', category: 'geo', short: '台通',
      title: '台湾通', desc: '台湾可收集网点 100% 覆盖（邮局 + 代办所）',
      unit: 'ratio',
      measure(profile) {
        const h = profile.hmt.tw || { total: 0, covered: 0, completion: 0 };
        return {
          value: Math.min(1, h.completion || 0),
          goal: 1,
          unit: 'ratio',
          text: h.total ? `${h.covered}/${h.total} 个（${pctText(h.completion)}）` : '港澳台参考库未加载',
        };
      },
    },
    {
      id: 'geo-spb', tier: 'bronze', category: 'geo', short: '备案',
      title: '备案有据', desc: '至少 1 条记录命中 SPB 备案网点（且不在 POST 名单内）',
      measure(profile) {
        const n = profile.spb ? profile.spb.covered : 0;
        return { value: n, goal: 1, text: n ? `${n} 个备案网点` : '还没对上备案网点' };
      },
    },

    // ---- 规模 ----
    {
      id: 'size-10', tier: 'bronze', category: 'scale', short: '十戳',
      title: '十戳', desc: '10 条日戳记录',
      measure(p) { return { value: p.totals.records, goal: 10, text: `${p.totals.records}/10 条` }; },
    },
    {
      id: 'size-100', tier: 'bronze', category: 'scale', short: '百戳',
      title: '百戳', desc: '100 条日戳记录',
      measure(p) { return { value: p.totals.records, goal: 100, text: `${p.totals.records}/100 条` }; },
    },
    {
      id: 'size-500', tier: 'silver', category: 'scale', short: '五百',
      title: '五百戳', desc: '500 条日戳记录',
      measure(p) { return { value: p.totals.records, goal: 500, text: `${p.totals.records}/500 条` }; },
    },
    {
      id: 'size-1000', tier: 'gold', category: 'scale', short: '千戳',
      title: '千戳', desc: '1000 条日戳记录',
      measure(p) { return { value: p.totals.records, goal: 1000, text: `${p.totals.records}/1000 条` }; },
    },
    {
      id: 'offices-1000', tier: 'gold', category: 'scale', short: '千点',
      title: '千点', desc: '1000 个不同网点',
      measure(p) { return { value: p.totals.offices, goal: 1000, text: `${p.totals.offices}/1000 个网点` }; },
    },

    // ---- 深度 ----
    {
      id: 'depth-stamps-2', tier: 'bronze', category: 'depth', short: '双戳',
      title: '双戳', desc: '同一网点至少 2 把不同戳号（「无戳号」算 1 把）',
      measure(p) {
        const n = maxOffice(p, o => o.stamps.size);
        return { value: n, goal: 2, text: `最多 ${n}/2 把` };
      },
    },
    {
      id: 'depth-stamps-5', tier: 'silver', category: 'depth', short: '五戳',
      title: '五戳', desc: '同一网点至少 5 把不同戳号',
      measure(p) {
        const n = maxOffice(p, o => o.stamps.size);
        return { value: n, goal: 5, text: `最多 ${n}/5 把` };
      },
    },
    {
      id: 'depth-kinds-6', tier: 'silver', category: 'depth', short: '六艺',
      title: '六艺', desc: '同一网点六类戳（收寄 / 电脑 / 投递 / 风景 / 文化 / 临时）齐全',
      measure(p) {
        const n = maxOffice(p, o => o.kinds.size);
        return { value: n, goal: 6, text: `最多 ${n}/6 类` };
      },
    },
    {
      id: 'depth-numbered', tier: 'silver', category: 'depth', short: '号无',
      title: '有号无号', desc: '同一网点同时有带号与无号日戳',
      measure(p) {
        const ok = hasNumberedAndPlain(p);
        return { value: ok ? 1 : 0, goal: 1, text: ok ? '已达成' : '还没遇到' };
      },
    },
    {
      id: 'depth-scenic-10', tier: 'gold', category: 'depth', short: '十景',
      title: '风景十景', desc: '10 个不同风景 / 文化戳名称',
      measure(p) {
        const n = p.scenicNames.size;
        return { value: n, goal: 10, text: `${n}/10 个` };
      },
    },
    {
      id: 'depth-photo-1', tier: 'bronze', category: 'depth', short: '首图',
      title: '有图为证', desc: '首张邮戳图片',
      measure(p) {
        return { value: p.totals.photos > 0 ? 1 : 0, goal: 1, text: p.totals.photos ? `${p.totals.photos} 张` : '还没有图片' };
      },
    },
    {
      id: 'depth-photos-100', tier: 'silver', category: 'depth', short: '百图',
      title: '百图', desc: '100 张邮戳图片',
      measure(p) { return { value: p.totals.photos, goal: 100, text: `${p.totals.photos}/100 张` }; },
    },
    {
      id: 'depth-kinds-global', tier: 'silver', category: 'depth', short: '六类',
      title: '六类齐全', desc: '六类戳都至少出现过一次',
      measure(p) {
        const n = p.kinds.size;
        return { value: n, goal: 6, text: `${n}/6 类` };
      },
    },

    // ---- 时间 ----
    {
      id: 'time-streak-7', tier: 'bronze', category: 'time', short: '七日',
      title: '七日', desc: '连续 7 天有录入',
      measure(p) {
        const n = p.streaks.longest;
        return { value: n, goal: 7, text: `最长连续 ${n}/7 天` };
      },
    },
    {
      id: 'time-streak-30', tier: 'silver', category: 'time', short: '卅日',
      title: '三十日', desc: '连续 30 天有录入',
      measure(p) {
        const n = p.streaks.longest;
        return { value: n, goal: 30, text: `最长连续 ${n}/30 天` };
      },
    },
    {
      id: 'time-streak-100', tier: 'gold', category: 'time', short: '百日',
      title: '百日', desc: '连续 100 天有录入',
      measure(p) {
        const n = p.streaks.longest;
        return { value: n, goal: 100, text: `最长连续 ${n}/100 天` };
      },
    },
    {
      id: 'time-goal', tier: 'silver', category: 'time', short: '目标',
      title: '目标达成', desc: '当年年度目标大于 0 且已达成（按新增日戳把数）',
      measure(p) {
        const goal = Number(p.goals.annual) || 0;
        const slice = currentYearSlice(p);
        const done = slice ? slice.dated : 0;
        if (goal <= 0) return { value: 0, goal: 1, text: '先在统计页设置年度目标' };
        return { value: done, goal, text: `${done}/${goal} 把` };
      },
    },
    {
      id: 'time-span-10', tier: 'bronze', category: 'time', short: '十年',
      title: '十年', desc: '收集跨度至少 10 年（按盖销日期）',
      measure(p) {
        // 只看真的有记录的年份；只有「本年录入」的空切片不算
        const years = Array.from(p.years.values())
          .filter(slice => slice.records > 0)
          .map(slice => Number(slice.year))
          .filter(y => y > 1900)
          .sort((a, b) => a - b);
        if (!years.length) return { value: 0, goal: 10, text: '还没有记录' };
        const span = years[years.length - 1] - years[0] + 1;
        return { value: span, goal: 10, text: `${years[0]}–${years[years.length - 1]}（${span}/10 年）` };
      },
    },

    // ---- 质量 ----
    {
      id: 'quality-instcode', tier: 'silver', category: 'quality', short: '码全',
      title: '码全', desc: '至少 100 条记录且机构号 100% 补齐',
      unit: 'ratio',
      measure(p) {
        const total = p.totals.records;
        if (total < 100) {
          return { value: 0, goal: 1, unit: 'ratio', text: `记录不足 100 条（${total}）` };
        }
        let filled = 0;
        p.records.forEach((record) => {
          // 兜底码（instCodePending）不算「补齐」：号码是造的，还要按名称纠正
          if (record.instCodePending === true) return;
          if (/^\d{8}$/.test(clean(record.institutionCode))) filled++;
        });
        const ratio = total > 0 ? filled / total : 0;
        return { value: ratio, goal: 1, unit: 'ratio', text: `${filled}/${total} 条有机构号` };
      },
    },
    {
      id: 'quality-backup', tier: 'bronze', category: 'quality', short: '备份',
      title: '有备无患', desc: '首次整包备份成功',
      measure(p) {
        const ok = Boolean(p.flags && p.flags.backupAt);
        return { value: ok ? 1 : 0, goal: 1, text: ok ? '已备份' : '还没做过整包备份' };
      },
    },

    // ---- 邮件 ----
    {
      id: 'mail-return-1', tier: 'bronze', category: 'mail', short: '退信',
      title: '首封退信', desc: '国际退信表至少 1 条',
      measure(p) {
        const n = p.returnsAgg.total;
        return { value: n, goal: 1, text: n ? `${n} 件` : '还没有退信' };
      },
    },
    {
      id: 'mail-countries-10', tier: 'silver', category: 'mail', short: '十国',
      title: '十国', desc: '10 个不同寄达国家 / 地区',
      measure(p) {
        const n = p.returnsAgg.countries.size;
        return { value: n, goal: 10, text: `${n}/10 个` };
      },
    },
    {
      id: 'mail-countries-30', tier: 'gold', category: 'mail', short: '卅国',
      title: '三十国', desc: '30 个不同寄达国家 / 地区',
      measure(p) {
        const n = p.returnsAgg.countries.size;
        return { value: n, goal: 30, text: `${n}/30 个` };
      },
    },

    // ---- 机戳 ----
    {
      id: 'meter-first', tier: 'bronze', category: 'meter', short: '首机',
      title: '首台机戳', desc: '邮资机戳表至少 1 条',
      measure(p) {
        const n = p.metersAgg.total;
        return { value: n, goal: 1, text: n ? `${n} 条` : '还没有机戳' };
      },
    },
    {
      id: 'meter-models-10', tier: 'silver', category: 'meter', short: '十型',
      title: '十型', desc: '10 个不同邮资机型号',
      measure(p) {
        const n = p.metersAgg.models.size;
        return { value: n, goal: 10, text: `${n}/10 型` };
      },
    },
    {
      id: 'meter-100', tier: 'silver', category: 'meter', short: '百枚',
      title: '百枚', desc: '100 条邮资机戳记录',
      measure(p) {
        const n = p.metersAgg.total;
        return { value: n, goal: 100, text: `${n}/100 条` };
      },
    },

    // ---- 求戳 ----
    // 口径：只统计愿望清单状态为「已回」的条目；回件率分母 = 已寄 + 已回；
    // 省份按 wishesAgg.replies 的 province 去重。旧数据 / 愿望模块缺失时 wishesAgg
    // 可能不存在，一律按 0 处理，不抛异常。
    {
      id: 'wish-first-reply', tier: 'bronze', category: 'wish', short: '首回',
      title: '首封回件', desc: '愿望清单至少 1 条状态为「已回」',
      measure(profile) {
        const w = profile && profile.wishesAgg;
        const n = (w && Number(w.replied)) || 0;
        return { value: n, goal: 1, text: n ? `已回 ${n} 封` : '还没有回件' };
      },
    },
    {
      id: 'wish-reply-10', tier: 'silver', category: 'wish', short: '十回',
      title: '十封回件', desc: '愿望清单 10 条状态为「已回」',
      measure(profile) {
        const w = profile && profile.wishesAgg;
        const n = (w && Number(w.replied)) || 0;
        return { value: n, goal: 10, text: `${n}/10 封` };
      },
    },
    {
      id: 'wish-reply-50', tier: 'gold', category: 'wish', short: '五十',
      title: '五十封回件', desc: '愿望清单 50 条状态为「已回」',
      measure(profile) {
        const w = profile && profile.wishesAgg;
        const n = (w && Number(w.replied)) || 0;
        return { value: n, goal: 50, text: `${n}/50 封` };
      },
    },
    {
      id: 'wish-reply-rate', tier: 'silver', category: 'wish', short: '半回',
      title: '回件过半', desc: '已寄出（已寄 + 已回）满 10 封，且回件率达到 50%',
      unit: 'ratio',
      measure(profile) {
        const w = profile && profile.wishesAgg;
        const sent = (w && Number(w.sent)) || 0;
        const replied = (w && Number(w.replied)) || 0;
        const total = sent + replied;
        // 样本不足 10 封时不给达成，也不按小数率显示，避免刚寄一封就「100%」
        if (total < 10) {
          return { value: 0, goal: 0.5, unit: 'ratio', text: `已寄 ${total} 封（满 10 封后评估）` };
        }
        const rate = replied / total;
        return {
          value: rate,
          goal: 0.5,
          unit: 'ratio',
          text: `已寄 ${total} · 已回 ${replied}（${pctText(rate)}）`,
        };
      },
    },
    {
      id: 'wish-provinces-5', tier: 'bronze', category: 'wish', short: '五省',
      title: '求戳五省', desc: '回件覆盖 5 个省级行政区',
      measure(profile) {
        const w = profile && profile.wishesAgg;
        const list = w && Array.isArray(w.replies) ? w.replies : [];
        const provinces = new Set();
        list.forEach((item) => {
          const name = clean(item && item.province);
          if (name) provinces.add(name);
        });
        const n = provinces.size;
        return { value: n, goal: 5, text: n ? `回件覆盖 ${n} 个省级行政区` : '还没有回件' };
      },
    },
  ];

  // ============================================================
  // 状态
  // ============================================================
  let state = null;
  let _timer = null;
  let _evalPromise = null;
  let _pending = false;
  const _unlockListeners = [];
  const _changeListeners = [];

  function defaultState() {
    return {
      v: VERSION,
      unlocked: {},
      seen: [],
      flags: {},
      lastEvalAt: '',
      lastBaseSig: '',
    };
  }

  /**
   * 按存储结构清洗一份外部数据：脏字段逐个丢弃，整体不是对象时回落成默认状态。
   * loadState / replaceState / mergeState 共用同一套规则，避免两条路径口径不一。
   */
  function sanitizeState(raw) {
    const st = defaultState();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return st;
    if (raw.unlocked && typeof raw.unlocked === 'object' && !Array.isArray(raw.unlocked)) {
      Object.keys(raw.unlocked).forEach((id) => {
        const at = raw.unlocked[id];
        if (typeof at === 'string' && at) st.unlocked[id] = at;
      });
    }
    if (Array.isArray(raw.seen)) {
      st.seen = raw.seen.filter(id => typeof id === 'string');
    }
    if (raw.flags && typeof raw.flags === 'object' && !Array.isArray(raw.flags)) {
      // 浅拷贝：备份数据不能直接变成内部 state 的一部分
      st.flags = Object.assign({}, raw.flags);
    }
    st.lastEvalAt = typeof raw.lastEvalAt === 'string' ? raw.lastEvalAt : '';
    st.lastBaseSig = typeof raw.lastBaseSig === 'string' ? raw.lastBaseSig : '';
    return st;
  }

  function loadState() {
    if (state) return state;
    let raw = null;
    if (typeof window !== 'undefined' && window.PostmarkDB && window.PostmarkDB.isDb()) {
      // P0-A：成就状态存在 SQLite（单行 state）
      try { raw = window.PostmarkDB.loadAchievements(); } catch (e) { raw = null; }
    } else {
      try {
        raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      } catch (e) {
        raw = null;
      }
    }
    state = sanitizeState(raw);
    return state;
  }

  /** 两个时间串里较新的那个（解析失败时按字符串比较兜底，空值最小） */
  function newerStamp(a, b) {
    const ta = Date.parse(a);
    const tb = Date.parse(b);
    if (Number.isFinite(ta) && Number.isFinite(tb)) return ta >= tb ? a : b;
    if (Number.isFinite(ta)) return a;
    if (Number.isFinite(tb)) return b;
    return String(a || '') >= String(b || '') ? a : b;
  }

  /**
   * 整表覆盖成就状态（备份恢复 / 覆盖恢复用）。
   * 外部数据按 loadState 的清洗规则重建，null / 脏数据不抛异常。
   * @param {object|null} raw
   * @returns {object} 写入后的状态
   */
  function replaceState(raw) {
    state = sanitizeState(raw);
    saveState();
    notifyChanged();
    scheduleEvaluate();
    return state;
  }

  /**
   * 并集合并成就状态（合并恢复用）。
   *   unlocked  只补缺失 id，已有解锁时间保留；
   *   seen      取并集；
   *   flags     只补缺失键；
   *   lastEvalAt / lastBaseSig  取较新的非空值。
   * null / 脏数据不抛异常。
   * @param {object|null} raw
   * @returns {object} 合并后的状态
   */
  function mergeState(raw) {
    const incoming = sanitizeState(raw);
    const st = loadState();

    Object.keys(incoming.unlocked).forEach((id) => {
      if (!st.unlocked[id]) st.unlocked[id] = incoming.unlocked[id];
    });

    const seen = new Set(st.seen);
    incoming.seen.forEach(id => seen.add(id));
    st.seen = Array.from(seen);

    Object.keys(incoming.flags).forEach((key) => {
      if (st.flags[key] == null) st.flags[key] = incoming.flags[key];
    });

    // lastEvalAt 与 lastBaseSig 成对使用：谁那次评估更新就整体采用谁，避免签名和时间错配
    if (incoming.lastEvalAt
      && newerStamp(incoming.lastEvalAt, st.lastEvalAt) === incoming.lastEvalAt
      && incoming.lastEvalAt !== st.lastEvalAt) {
      st.lastEvalAt = incoming.lastEvalAt;
      if (incoming.lastBaseSig) st.lastBaseSig = incoming.lastBaseSig;
    } else if (!st.lastBaseSig && incoming.lastBaseSig) {
      st.lastBaseSig = incoming.lastBaseSig;
    }

    saveState();
    notifyChanged();
    scheduleEvaluate();
    return st;
  }

  function saveState() {
    if (typeof window !== 'undefined' && window.PostmarkDB && window.PostmarkDB.isDb()) {
      try {
        window.PostmarkDB.saveAchievements(state);
        return;
      } catch (e) {
        console.warn('[Achievements] 成就状态保存失败:', e);
        return;
      }
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      // 配额满只影响本次会话的持久化，不打断界面
      console.warn('[Achievements] 成就状态保存失败:', e);
    }
  }

  function measureAll(profile) {
    const out = new Map();
    BADGES.forEach((badge) => {
      let result = null;
      try {
        result = badge.measure(profile);
      } catch (e) {
        result = null;
      }
      out.set(badge.id, result || { value: 0, goal: 1, text: '评估失败' });
    });
    return out;
  }

  function notifyUnlock(ids) {
    const list = ids.map(id => BADGES.find(b => b.id === id)).filter(Boolean);
    _unlockListeners.forEach((cb) => {
      try { cb(list); } catch (e) { console.error('[Achievements] 解锁回调出错:', e); }
    });
  }

  /** 状态落盘后统一通知（红点等），首次静默解锁也要走到 */
  function notifyChanged() {
    _changeListeners.forEach((cb) => {
      try { cb(state); } catch (e) { console.error('[Achievements] 状态回调出错:', e); }
    });
  }

  // ============================================================
  // 评估
  // ============================================================
  async function evaluateNow(opts) {
    const silent = Boolean(opts && opts.silent);
    const profile = await Profile.build();
    const st = loadState();
    const firstRun = !st.lastEvalAt;
    const now = new Date().toISOString();
    const newly = [];

    BADGES.forEach((badge) => {
      if (st.unlocked[badge.id]) return;
      let result = null;
      try {
        result = badge.measure(profile);
      } catch (e) {
        result = null;
      }
      if (!result) return;
      const value = Number(result.value);
      const goal = Number(result.goal);
      if (Number.isFinite(value) && Number.isFinite(goal) && goal > 0 && value >= goal) {
        st.unlocked[badge.id] = now;
        newly.push(badge.id);
      }
    });

    st.lastEvalAt = now;
    st.lastBaseSig = profile.base.signature;
    saveState();

    // 首次评估（本地还没有任何解锁记录）不弹提示，只留红点，避免升级时刷一屏
    if (newly.length && !silent && !firstRun) notifyUnlock(newly);
    notifyChanged();
    return { newly, profile, firstRun };
  }

  function scheduleEvaluate() {
    if (_timer) clearTimeout(_timer);
    _timer = setTimeout(() => {
      _timer = null;
      runQueued();
    }, DEBOUNCE_MS);
  }

  function runQueued() {
    if (_evalPromise) {
      _pending = true;
      return _evalPromise;
    }
    _evalPromise = (async () => {
      try {
        return await evaluateNow({});
      } catch (e) {
        console.error('[Achievements] 评估失败:', e);
        return null;
      } finally {
        _evalPromise = null;
        if (_pending) {
          _pending = false;
          scheduleEvaluate();
        }
      }
    })();
    return _evalPromise;
  }

  // ============================================================
  // 红点 / 标记
  // ============================================================
  function unseenCount() {
    const st = loadState();
    const seen = new Set(st.seen);
    let n = 0;
    Object.keys(st.unlocked).forEach((id) => {
      if (!seen.has(id)) n++;
    });
    return n;
  }

  function markSeen() {
    const st = loadState();
    const seen = new Set(st.seen);
    Object.keys(st.unlocked).forEach((id) => seen.add(id));
    st.seen = Array.from(seen);
    saveState();
    notifyChanged();
  }

  function notifyBackup() {
    const st = loadState();
    if (!st.flags.backupAt) {
      st.flags.backupAt = new Date().toISOString();
      saveState();
      notifyChanged();
    }
    scheduleEvaluate();
  }

  function reset() {
    state = defaultState();
    saveState();
    notifyChanged();
    scheduleEvaluate();
  }

  return {
    BADGES,
    CATEGORIES,
    TIERS,
    measureAll,
    evaluateNow,
    scheduleEvaluate,
    onUnlock(cb) {
      if (typeof cb === 'function') _unlockListeners.push(cb);
    },
    /** 状态（解锁 / 已读 / 标记）变化后回调，用来刷新红点 */
    onChange(cb) {
      if (typeof cb === 'function') _changeListeners.push(cb);
    },
    unseenCount,
    markSeen,
    notifyBackup,
    replaceState,
    mergeState,
    reset,
    getState() {
      return loadState();
    },
  };
})();
