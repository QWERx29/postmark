#!/usr/bin/env node
'use strict';

/**
 * scripts/link-meters-to-stamps.js
 *
 * 一次性脚本：把「邮资机戳」表里【没有机构号】的记录，按网点名称匹配到「日戳记录」，
 * 从日戳记录取机构号，解析 / 新建网点库网点，回填机戳的 officeId / officeCode / officeName。
 *
 * 背景（P2-03 延伸）：移植来的邮资机戳大多只有 printOffice（名称），没有网点关联。
 * 风景戳已全部有 officeCode，本脚本不处理风景戳。
 *
 * 匹配规则（用户 2026-12-23 确认）：
 *   - 按网点名称匹配：机戳 printOffice ↔ 日戳记录 postOffice（去空白后精确相等）。
 *   - 同名多条时用 省 / 市 / 区 逐级消歧；消歧后仍不唯一或无同名 → 待核，不自动挂。
 *   - 匹配到的日戳记录机构号必须是 8 位，否则待核。
 *
 * 网点处理（方案 A，用户确认「建网点」）：
 *   - 机构号已在网点库 → 复用该网点；不在 → 新建网点（与「录机戳时 OfficeLinks.add」同机制）。
 *   - 因此网点库会增大（约 +250）。新建网点的 id 形如 of_xxx，与 OfficeLinks._genId 一致。
 *
 * 数据来源与写回：
 *   - 读：正在运行的桌面版 GET /api/db/bootstrap（需桌面版正在运行，127.0.0.1:19876）。
 *   - 写回：默认 dry-run（只生成报告，不写库）；--apply 经 POST /api/db/tx 写库
 *     （upsert 仅写有改动的机戳 + 新建的网点，不删除、不整表替换）。
 *   - --apply 后需重启 / 刷新应用才能看到更新。写库前请先备份数据。
 *
 * 用法：
 *   node scripts/link-meters-to-stamps.js          # dry-run：预览，不写库
 *   node scripts/link-meters-to-stamps.js --apply  # 写库（务必先备份！）
 *   可选：--limit N  --out <目录>
 *
 * 输出（--out 目录，默认 output/link-meters-to-stamps/）：
 *   report.csv          全部待处理机戳的匹配报告
 *   pending.csv         未匹配 / 歧义 / 机构号异常的待核清单
 *   updated-meters.json 回填后的机戳记录（供审阅 / 备份）
 *   new-offices.json    新建的网点记录
 *   summary.json        统计
 */

const fs = require('fs');
const path = require('path');
const { request } = require('./lib/desktop-api');

// ==================== 参数 ====================
function parseArgs(argv) {
  const out = { apply: false, limit: 0, out: '', help: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') out.apply = true;
    else if (a === '--limit') out.limit = parseInt(argv[++i], 10) || 0;
    else if (a === '--out') out.out = argv[++i] || '';
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}
const args = parseArgs(process.argv);
if (args.help) {
  console.log([
    '用法: node scripts/link-meters-to-stamps.js [--apply] [--limit N] [--out <目录>]',
    '',
    '把无机构号的邮资机戳按网点名称匹配到日戳记录，取机构号解析/新建网点，回填 officeId/officeCode/officeName。',
    '需要桌面版正在运行（127.0.0.1:19876）。默认 dry-run；--apply 写库（先备份）。',
  ].join('\n'));
  process.exit(0);
}

// ==================== 工具 ====================
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(headers, rows) {
  return [headers.join(',')]
    .concat(rows.map((r) => headers.map((h) => csvCell(r[h])).join(',')))
    .join('\r\n') + '\r\n';
}
function writeJson(file, data) { fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8'); }
const eightDigit = (s) => /^\d{8}$/.test(String(s || '').trim());
const normCode = (s) => String(s || '').replace(/\s+/g, '');
const normName = (s) => String(s || '').replace(/\s+/g, '').trim();
// 与 OfficeLinks._genId 一致：of_ + 时间戳 base36 + 随机段
function genOfficeId() {
  return 'of_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// 省 / 市 / 区 逐级消歧：每级只在「能缩小且不删光」时才采用该级过滤
function disambiguate(m, cands) {
  let c = cands.slice();
  for (const field of ['province', 'city', 'district']) {
    if (c.length <= 1) break;
    const mv = normName(m[field]);
    if (!mv) continue;
    const f = c.filter((r) => normName(r[field]) === mv);
    if (f.length > 0 && f.length < c.length) c = f;
  }
  return c;
}

// ==================== 主流程 ====================
(async () => {
  const startedAt = new Date();

  let db;
  try {
    db = await request('/api/db/bootstrap');
  } catch (e) {
    console.error('读取数据库失败：' + e.message);
    console.error('请确认桌面版正在运行（127.0.0.1:19876）。');
    process.exit(1);
  }
  if (!db || !db.ok || !db.tables) { console.error('数据库 bootstrap 数据无效。'); process.exit(1); }

  const meters = Array.isArray(db.tables.meters) ? db.tables.meters : [];
  const records = Array.isArray(db.tables.records) ? db.tables.records : [];
  const offices = Array.isArray(db.tables.offices) ? db.tables.offices : [];

  // 网点库索引（机构号在库内唯一）
  const officesByCode = {};
  for (const o of offices) { const c = normCode(o.code); if (c) officesByCode[c] = o; }

  // 日戳记录按网点名称（postOffice）索引
  const recordsByName = {};
  for (const r of records) {
    const n = normName(r.postOffice);
    if (!n) continue;
    (recordsByName[n] = recordsByName[n] || []).push(r);
  }

  // 工作清单：无机构号（且无 officeId）的机戳
  let work = meters.filter((m) => !eightDigit(normCode(m.officeCode)) && !String(m.officeId || '').trim());
  if (args.limit) work = work.slice(0, args.limit);

  const outDir = path.resolve(args.out || path.join('output', 'link-meters-to-stamps'));
  fs.mkdirSync(outDir, { recursive: true });

  console.log(`读取：邮资机戳 ${meters.length} 条、日戳记录 ${records.length} 条、网点库 ${offices.length} 条。`);
  console.log(`待处理（无机构号的机戳）：${work.length} 条。`);
  console.log(args.apply ? '模式：--apply 写库（请确认已备份数据！）' : '模式：dry-run（预览，不写库）。');

  const updatedMeters = [];
  const newOffices = [];
  const reportRows = [];
  const pendingRows = [];
  const counts = {};

  for (const m of work) {
    const name = normName(m.printOffice);
    const cands = recordsByName[name] || [];
    let matched = null;
    let status = '';
    let note = '';
    let officeAction = '';

    if (cands.length === 0) {
      status = '待核-无同名日戳'; note = '日戳库里没有同名网点';
    } else if (cands.length === 1) {
      matched = cands[0];
    } else {
      const c = disambiguate(m, cands);
      if (c.length === 1) matched = c[0];
      else {
        status = '待核-同名歧义';
        note = `同名 ${cands.length} 条，省市区消歧后仍 ${c.length} 条：`
          + c.slice(0, 8).map((r) => `${r.province || ''}${r.city || ''}${r.district || ''}(${normCode(r.institutionCode) || '无号'})`).join(' / ');
      }
    }

    // 匹配到的日戳记录机构号必须 8 位
    if (matched) {
      const code = normCode(matched.institutionCode);
      if (!eightDigit(code)) {
        status = '待核-机构号异常'; note = `匹配到的日戳记录机构号非 8 位：${matched.institutionCode || '(空)'}`;
        matched = null;
      }
    }

    if (matched) {
      const code = normCode(matched.institutionCode);
      let office = officesByCode[code];
      if (office) {
        officeAction = '复用网点';
      } else {
        const now = new Date().toISOString();
        office = {
          id: genOfficeId(),
          code,
          name: m.printOffice || matched.postOffice || '',
          province: m.province || matched.province || '',
          city: m.city || matched.city || '',
          district: m.district || matched.district || '',
          createdAt: now,
          updatedAt: now,
        };
        officesByCode[code] = office; // 同机构号的后续机戳复用它，不重复建
        newOffices.push(office);
        officeAction = '新建网点';
      }
      m.officeId = office.id;
      m.officeCode = office.code;
      m.officeName = office.name;
      updatedMeters.push(m);
      status = officeAction === '新建网点' ? '已补全·新建网点' : '已补全·复用网点';
    }

    counts[status] = (counts[status] || 0) + 1;

    reportRows.push({
      '序号': reportRows.length + 1,
      '机戳名称': m.printOffice || '',
      '省': m.province || '', '市': m.city || '', '县/区': m.district || '',
      '匹配日戳': matched ? (matched.postOffice || '') : '',
      '机构号': matched ? normCode(matched.institutionCode) : '',
      '网点动作': officeAction,
      'officeId': matched ? (m.officeId || '') : '',
      '结论': status, '说明': note,
      '机戳id': m.id || '',
    });

    if (!matched) {
      pendingRows.push({
        '序号': pendingRows.length + 1,
        '机戳名称': m.printOffice || '',
        '省': m.province || '', '市': m.city || '', '县/区': m.district || '',
        '同名日戳数': cands.length,
        '结论': status, '说明': note,
        '机戳id': m.id || '',
      });
    }
  }

  // 输出文件
  const reportHeaders = ['序号', '机戳名称', '省', '市', '县/区', '匹配日戳', '机构号', '网点动作', 'officeId', '结论', '说明', '机戳id'];
  const pendingHeaders = ['序号', '机戳名称', '省', '市', '县/区', '同名日戳数', '结论', '说明', '机戳id'];
  fs.writeFileSync(path.join(outDir, 'report.csv'), toCsv(reportHeaders, reportRows), 'utf8');
  fs.writeFileSync(path.join(outDir, 'pending.csv'), toCsv(pendingHeaders, pendingRows), 'utf8');
  writeJson(path.join(outDir, 'updated-meters.json'), updatedMeters);
  writeJson(path.join(outDir, 'new-offices.json'), newOffices);

  // --apply：写库（upsert 仅写有改动的机戳 + 新建网点）
  const appliedToDb = { meters: 0, offices: 0, ok: false };
  if (args.apply && (updatedMeters.length || newOffices.length)) {
    const ops = [];
    if (updatedMeters.length) ops.push({ table: 'meters', op: 'upsert', rows: updatedMeters });
    if (newOffices.length) ops.push({ table: 'offices', op: 'upsert', rows: newOffices });
    try {
      const res = await request('/api/db/tx', { ops });
      if (res && res.ok === false) throw new Error('tx 返回失败: ' + JSON.stringify(res));
      appliedToDb.meters = updatedMeters.length;
      appliedToDb.offices = newOffices.length;
      appliedToDb.ok = true;
      console.log(`\n--apply 已写库：机戳 ${updatedMeters.length} 条、新建网点 ${newOffices.length} 个（upsert）。`);
      console.log('请重启 / 刷新应用查看更新（应用内存缓存在启动时刷新）。');
    } catch (e) {
      console.error('\n--apply 写库失败：' + e.message);
      console.error('请确认应用正在运行后重试；失败时数据库未写入（或已回滚）。');
    }
  } else if (args.apply) {
    console.log('\n--apply：没有需要写入的改动。');
  }

  const summary = {
    startedAt: startedAt.toISOString(),
    apply: args.apply,
    read: { meters: meters.length, records: records.length, offices: offices.length },
    work: work.length,
    counts,
    updated: { meters: updatedMeters.length, newOffices: newOffices.length },
    appliedToDb,
    pending: pendingRows.length,
    outDir,
  };
  writeJson(path.join(outDir, 'summary.json'), summary);

  console.log(`\n处理完成：${work.length} 条。`);
  console.log(`统计：${JSON.stringify(counts)}`);
  console.log(`补全机戳 ${updatedMeters.length} 条（新建网点 ${newOffices.length} 个）；待核 ${pendingRows.length} 条。`);
  console.log(`输出目录：${outDir}`);
  console.log('  report.csv / pending.csv / updated-meters.json / new-offices.json / summary.json');
  if (!args.apply) {
    console.log('\n下一步：');
    console.log('  1. 审阅 report.csv（已补全）与 pending.csv（待核）；');
    console.log('  2. 确认无误、备份数据后，加 --apply 写库：node scripts/link-meters-to-stamps.js --apply');
  }
})().catch((e) => { console.error('执行失败: ' + ((e && e.stack) || e)); process.exit(1); });