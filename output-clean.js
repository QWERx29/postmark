/**
 * output/ 过期文件清理
 * =====================
 * 「过期」= 既不是当天、也不是该分组最新一份的产出文件。
 *
 * 只识别 output 根目录下程序自己生成的文件，其它文件一律不动：
 *   1. 报告      compare_report_YYYYMMDD_HHMMSS.txt
 *                intelligent_report_YYYYMMDD_HHMMSS.txt
 *                cross_compare_YYYYMMDD_HHMMSS.txt
 *   2. 抓取数据  <已知前缀>-YYYYMMDD.csv
 *                （postxx / spbxx 省级数据，posthk / postmo / posttw / agencytw 港澳台数据）
 *   3. 抓取日志  postal-crawl-YYYYMMDD_HHMMSS.log
 *
 * 保留规则（按「分组」判断，分组键 = 类型 + 文件名前缀）：
 *   - 文件名日期等于「今天」的，全部保留；
 *   - 每个分组里最新的一份（按文件名里的日期 + 时间排序），保留；
 *   - 其余旧日期的文件列入清理。
 *
 * 不递归子目录（backup/、images/、_refstage/、instcode-fix/ 等都不动），
 * 也不碰符号链接、未知文件、旧版固定文件名（如 posthk.csv）。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const REPORT_RE = /^(compare_report|cross_compare|intelligent_report)_(\d{8})_(\d{6})\.txt$/;
const CSV_RE = /^([a-z][a-z0-9]*)-(\d{8})\.csv$/i;
const LOG_RE = /^(postal-crawl)-(\d{8})_(\d{6})\.log$/;

const CATEGORY_LABEL = { report: '报告', data: '抓取数据', log: '抓取日志' };

function pad2(n) { return String(n).padStart(2, '0'); }

/** 本地日期 YYYYMMDD，与产出文件名里的日期口径一致 */
function dateStr(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}

/** 校验 YYYYMMDD 是真实存在的日期 */
function validDate(s) {
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(4, 6));
  const d = Number(s.slice(6, 8));
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/**
 * 识别文件名：返回 { category, group, date, sortKey } 或 null（不认识的永不清理）。
 * @param {string} name 仅文件名（不含目录）
 * @param {Set<string>} [prefixes] 允许清理的 CSV 前缀（小写）；不传则不限制
 */
function classify(name, prefixes) {
  let m = REPORT_RE.exec(name);
  if (m) {
    if (!validDate(m[2])) return null;
    return { category: 'report', group: m[1], date: m[2], sortKey: m[2] + '_' + m[3] };
  }
  m = CSV_RE.exec(name);
  if (m) {
    if (!validDate(m[2])) return null;
    const prefix = m[1].toLowerCase();
    if (prefixes && !prefixes.has(prefix)) return null;
    return { category: 'data', group: prefix, date: m[2], sortKey: m[2] };
  }
  m = LOG_RE.exec(name);
  if (m) {
    if (!validDate(m[2])) return null;
    return { category: 'log', group: m[1], date: m[2], sortKey: m[2] + '_' + m[3] };
  }
  return null;
}

function summarize(files, today, keptToday, keptLatest) {
  const categories = {};
  let bytes = 0;
  for (const f of files) {
    bytes += f.size;
    const c = categories[f.category] || (categories[f.category] = {
      count: 0, bytes: 0, label: CATEGORY_LABEL[f.category],
    });
    c.count++;
    c.bytes += f.size;
  }
  return {
    today,
    total: files.length,
    bytes,
    categories,
    keptToday,
    keptLatest,
    files: files.map((f) => ({
      name: f.name, size: f.size, category: f.category, group: f.group, date: f.date,
    })),
  };
}

/**
 * 计算清理方案（不删文件）。
 * @param {string} outputDir
 * @param {Date} [now]
 * @param {Set<string>|string[]} [prefixes] 允许清理的 CSV 前缀（小写）
 */
function scan(outputDir, now = new Date(), prefixes) {
  const today = dateStr(now);
  const allow = prefixes
    ? (prefixes instanceof Set ? prefixes : new Set(Array.from(prefixes, (s) => String(s).toLowerCase())))
    : null;

  let names;
  try {
    names = fs.readdirSync(outputDir);
  } catch (e) {
    return summarize([], today, 0, 0);
  }

  const entries = [];
  for (const name of names) {
    const info = classify(name, allow);
    if (!info) continue;
    let st;
    try {
      st = fs.lstatSync(path.join(outputDir, name));
    } catch (e) {
      continue;
    }
    // 只处理普通文件；符号链接 / 联接 / 目录都跳过
    if (st.isSymbolicLink() || !st.isFile()) continue;
    entries.push({ name, ...info, size: st.size });
  }

  // 按「类型 + 前缀」分组，各自决定保留哪些
  const groups = new Map();
  for (const e of entries) {
    const key = `${e.category}:${e.group}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }

  const files = [];
  let keptToday = 0;
  let keptLatest = 0;
  for (const list of groups.values()) {
    let maxKey = '';
    for (const e of list) if (e.sortKey > maxKey) maxKey = e.sortKey;
    for (const e of list) {
      if (e.date === today) { keptToday++; continue; }
      if (e.sortKey === maxKey) { keptLatest++; continue; }
      files.push(e);
    }
  }
  files.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  return summarize(files, today, keptToday, keptLatest);
}

/**
 * 执行清理：删除 scan() 列出的过期文件。
 * @param {string} outputDir
 * @param {Date} [now]
 * @param {Set<string>|string[]} [prefixes] 允许清理的 CSV 前缀（小写）
 * @returns {{today:string,total:number,bytes:number,categories:object,
 *            removed:string[],failed:Array<{name:string,error:string}>}}
 */
function clean(outputDir, now = new Date(), prefixes) {
  const plan = scan(outputDir, now, prefixes);
  const removed = [];
  const failed = [];
  const categories = {};
  let bytes = 0;

  for (const f of plan.files) {
    const full = path.join(outputDir, f.name);
    try {
      // 删除前再核对一次：必须是 output 根目录下的普通文件，防止期间被替换成链接
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink() || !st.isFile()) {
        failed.push({ name: f.name, error: '不是普通文件，已跳过' });
        continue;
      }
      fs.unlinkSync(full);
      removed.push(f.name);
      bytes += f.size;
      const c = categories[f.category] || (categories[f.category] = {
        count: 0, bytes: 0, label: CATEGORY_LABEL[f.category],
      });
      c.count++;
      c.bytes += f.size;
    } catch (e) {
      if (e && e.code === 'ENOENT') continue;   // 已被别处删掉，不算失败
      failed.push({ name: f.name, error: e && e.message ? e.message : String(e) });
    }
  }

  return {
    today: plan.today,
    total: removed.length,
    bytes,
    categories,
    removed,
    failed,
  };
}

module.exports = { scan, clean, classify, dateStr };
