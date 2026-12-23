#!/usr/bin/env node
'use strict';

/**
 * scripts/fill-office-links.js
 *
 * 一次性脚本：为「邮资机戳」+「风景戳」两张表补全网点关联（officeId / officeCode / officeName）。
 *
 * 背景（P2-03）：移植来的邮资机戳只有 printOffice（名称）、没有网点关联；风景戳有机构号
 * （officeCode / 编号前 8 位）但可能缺 officeId / officeName。本脚本为两张表补全网点关联。
 *
 * 解析方式：
 *   - 邮资机戳：机构号缺失时，按「省 / 市 / 县 + printOffice 名称」查 11185 → 机构号 → 网点库
 *     （offices 表）匹配 → 命中则补 officeId / officeCode / officeName；机构号不在网点库或查不到 → 待核。
 *   - 风景戳：不查 11185，直接按机构号（officeCode / 编号前 8 位）查网点库 → 命中则补 officeId /
 *     officeName；查不到 → 待核。
 *   - 网点库 = offices 表（OfficeLinks），机构号在库内唯一。命中才补全；不命中只列待核，不做半截写入。
 *
 * 数据来源与写回：
 *   - 读：正在运行的桌面版 GET /api/db/bootstrap（需要桌面版正在运行；11185 也经此端口）。
 *   - 写回：默认 dry-run（只生成报告 / 清单 / 更新 JSON，不写库）；--apply 经 POST /api/db/tx 写库
 *     （upsert 仅写有改动的记录，不删除、不整表替换）。
 *   - --apply 后需重启 / 刷新应用才能看到更新（应用内存缓存在启动 bootstrap 时刷新）。
 *   - 写库前请先备份数据。
 *
 * 用法：
 *   node scripts/fill-office-links.js                            # dry-run：读 + 解析 + 生成文件
 *   node scripts/fill-office-links.js --apply                    # 写库（务必先备份！）
 *   node scripts/fill-office-links.js --decisions <人工决定.json> # 带人工决定重跑
 *   可选：--limit N  --offset N  --delay MS  --retries N  --out <目录>
 *
 * 输出（--out 目录，默认 output/fill-office-links/）：
 *   report.csv               全部记录处理报告
 *   pending.csv              未解析出的待核清单（供人工处理）
 *   decisions-template.json  人工决定模板（填 officeCode / officeId 后 --decisions 重跑）
 *   meters.json / scenics.json  更新后的完整记录（供审阅 / 备份）
 *   summary.json             统计
 *   lookup-cache.json        11185 断点续跑缓存（按记录 id，跨批次共享）
 */

const fs = require('fs');
const path = require('path');
const { request, lookup } = require('./lib/desktop-api');

// ==================== 参数 ====================
function parseArgs(argv) {
  const out = {
    apply: false, decisions: '', limit: 0, offset: 0,
    delay: 300, retries: 2, out: '', help: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') out.apply = true;
    else if (a === '--decisions') out.decisions = argv[++i] || '';
    else if (a === '--limit') out.limit = parseInt(argv[++i], 10) || 0;
    else if (a === '--offset') out.offset = parseInt(argv[++i], 10) || 0;
    else if (a === '--delay') out.delay = parseInt(argv[++i], 10) || 0;
    else if (a === '--retries') out.retries = parseInt(argv[++i], 10) || 0;
    else if (a === '--out') out.out = argv[++i] || '';
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}
const args = parseArgs(process.argv);
if (args.help) {
  console.log([
    '用法: node scripts/fill-office-links.js [--apply] [--decisions <人工决定.json>]',
    '      [--limit N] [--offset N] [--delay MS] [--retries N] [--out <目录>]',
    '',
    '为邮资机戳 + 风景戳补网点关联（officeId/officeCode/officeName）。',
    '邮资机戳按 printOffice 名查 11185 → 机构号 → 网点库；风景戳按机构号直接查网点库。',
    '需要桌面版正在运行（127.0.0.1:19876）。默认 dry-run；--apply 写库（先备份）。',
  ].join('\n'));
  process.exit(0);
}

// ==================== 工具 ====================
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(headers, rows) {
  return [headers.join(',')]
    .concat(rows.map((r) => headers.map((h) => csvCell(r[h])).join(',')))
    .join('\r\n') + '\r\n';
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function writeJson(file, data) { fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8'); }

const eightDigit = (s) => /^\d{8}$/.test(String(s || '').trim());
const normCode = (s) => String(s || '').replace(/\s+/g, '');

// ==================== 待补判定 ====================
// 邮资机戳：机构号不是 8 位，或 officeId / officeName 缺失
function meterNeedsFill(m) {
  return !eightDigit(m.officeCode) || !String(m.officeId || '').trim() || !String(m.officeName || '').trim();
}
// 风景戳：officeId 或 officeName 缺失（officeCode 必填，一般已有）
function scenicNeedsFill(s) {
  return !String(s.officeId || '').trim() || !String(s.officeName || '').trim();
}

// ==================== 11185 归类（沿用 fill-instcode.js 逻辑：唯一命中即采用，不校验邮编前缀） ====================
function classify11185(result, error) {
  const cand = (r) => (r && Array.isArray(r.candidates)
    ? r.candidates.map((c) => ({ code: String(c.orgCode || ''), name: String(c.orgName || '') }))
    : []);
  if (error) return { status: 'error', label: '待核-接口失败', note: error.message || '查询异常', code: '', candidates: [] };
  if (!result) return { status: 'error', label: '待核-接口失败', note: '没有返回结果', code: '', candidates: [] };
  if (result.ok === false) return { status: 'error', label: '待核-接口失败', note: result.message || result.reason || '接口返回失败', code: '', candidates: cand(result) };
  if (!result.matched) {
    const cs = cand(result);
    const names = cs.map((c) => `${c.name}(${c.code})`).join(' / ');
    if (result.reason === 'ambiguous') return { status: 'ambiguous', label: '待核-多候选', note: names || result.message || '', code: '', candidates: cs };
    if (result.reason === 'region-mismatch') return { status: 'region-mismatch', label: '待核-区县不符', note: names || result.message || '', code: '', candidates: cs };
    return { status: 'not-found', label: '待核-未找到', note: result.message || '11185 未收录', code: '', candidates: cs };
  }
  const real = String(result.orgCode || '');
  if (!eightDigit(real)) return { status: 'bad-code', label: '待核-接口异常', note: `接口返回的机构号不是 8 位: ${real}`, code: '', candidates: [] };
  return {
    status: 'found', label: '11185 命中', note: '', code: real, candidates: [],
    matchedName: String(result.orgName || ''), matchedAddress: String(result.orgAddress || ''),
  };
}

// ==================== 主流程 ====================
(async () => {
  const startedAt = new Date();

  // 读取活动数据库（需要桌面版正在运行）
  let db;
  try {
    db = await request('/api/db/bootstrap');
  } catch (e) {
    console.error('读取数据库失败：' + e.message);
    console.error('请确认桌面版正在运行（11185 查询与数据读写都经 127.0.0.1:19876）。');
    process.exit(1);
  }
  if (!db || !db.ok || !db.tables) {
    console.error('数据库 bootstrap 数据无效。');
    process.exit(1);
  }
  const meters = Array.isArray(db.tables.meters) ? db.tables.meters : [];
  const scenics = Array.isArray(db.tables.scenics) ? db.tables.scenics : [];
  const offices = Array.isArray(db.tables.offices) ? db.tables.offices : [];

  // 网点库索引（机构号在库内唯一）
  const officesByCode = {};
  const officesById = {};
  for (const o of offices) {
    const code = normCode(o.code);
    if (code) officesByCode[code] = o;
    if (o.id) officesById[o.id] = o;
  }

  // 工作清单：先邮资机戳，后风景戳；再套用 offset / limit
  const meterWork = meters.filter(meterNeedsFill);
  const scenicWork = scenics.filter(scenicNeedsFill);
  let work = meterWork.map((m) => ({ table: 'meters', rec: m }))
    .concat(scenicWork.map((s) => ({ table: 'scenics', rec: s })));
  if (args.offset) work = work.slice(args.offset);
  if (args.limit) work = work.slice(0, args.limit);

  const outDir = path.resolve(args.out || path.join('output', 'fill-office-links'));
  fs.mkdirSync(outDir, { recursive: true });
  const cachePath = path.join(outDir, 'lookup-cache.json');
  const cache = fs.existsSync(cachePath) ? readJson(cachePath) : {};

  let decisions = {};
  if (args.decisions) {
    const p = path.resolve(args.decisions);
    if (!fs.existsSync(p)) { console.error('找不到人工决定文件: ' + p); process.exit(1); }
    decisions = readJson(p) || {};
  }

  console.log(`读取：邮资机戳 ${meters.length} 条、风景戳 ${scenics.length} 条、网点库 ${offices.length} 条。`);
  console.log(`待补：邮资机戳 ${meterWork.length} 条、风景戳 ${scenicWork.length} 条（本批处理 ${work.length} 条）。`);
  console.log(args.apply ? '模式：--apply 写库（请确认已备份数据！）' : '模式：dry-run（不写库；审阅后用 --apply 写入）。');

  const reportRows = [];
  const pendingRows = [];
  const decisionsTemplate = {
    _说明: '为每条待核记录填入 officeCode（8 位机构号）或 officeId 后，用 --decisions 指向本文件重跑。以 _ 开头的键会被忽略；_name/_region 仅供参考。机构号需已存在于网点库才能补全 officeId。',
  };
  const updatedMeters = [];
  const updatedScenics = [];
  const counts = {};

  for (const item of work) {
    const { table, rec } = item;
    const isMeter = table === 'meters';
    const cacheKey = table + ':' + (rec.id || '');
    const name = isMeter ? (rec.printOffice || '') : (rec.name || '');
    let entry = rec.id ? cache[cacheKey] : undefined;
    let office = null;

    if (isMeter) {
      if (eightDigit(rec.officeCode)) {
        // 机构号已在：直接查网点库补 officeId / officeName
        const code = normCode(rec.officeCode);
        office = officesByCode[code] || null;
        entry = {
          status: office ? 'filled' : 'no-office',
          label: office ? '已补全' : '待核-机构号不在网点库',
          code, note: office ? '' : `机构号 ${code} 未在网点库找到`, candidates: [],
        };
      } else {
        // 机构号缺失：查 11185（带缓存 + 重试）
        if (!entry) {
          let result = null; let error = null;
          for (let attempt = 0; attempt <= args.retries; attempt++) {
            try {
              result = await lookup({
                province: rec.province || '', city: rec.city || '',
                district: rec.district || '', name: rec.printOffice || '',
              });
              break;
            } catch (e) {
              error = e;
              if (attempt < args.retries) await sleep(1000 * (attempt + 1));
            }
          }
          const cls = classify11185(result, error);
          entry = {
            at: new Date().toISOString(), status: cls.status, label: cls.label, note: cls.note,
            code: cls.code, matchedName: cls.matchedName || '', matchedAddress: cls.matchedAddress || '',
            candidates: cls.candidates || [],
          };
          if (rec.id) cache[cacheKey] = entry;
          await sleep(args.delay);
        }
        if (entry.status === 'found') {
          office = officesByCode[entry.code] || null;
          if (office) { entry.status = 'filled'; entry.label = '已补全'; entry.note = ''; }
          else { entry.status = 'no-office'; entry.label = '待核-机构号不在网点库'; entry.note = `11185 机构号 ${entry.code} 未在网点库找到`; }
        }
      }
    } else {
      // 风景戳：按机构号（officeCode / 编号前 8 位）直接查网点库，不查 11185
      const code = eightDigit(rec.officeCode) ? normCode(rec.officeCode) : String(rec.id || '').slice(0, 8);
      office = officesByCode[code] || null;
      entry = {
        status: office ? 'filled' : 'no-office',
        label: office ? '已补全' : '待核-机构号不在网点库',
        code, note: office ? '' : `机构号 ${code} 未在网点库找到`, candidates: [],
      };
    }

    // 人工决定优先：命中网点库则覆盖；未命中保持待核（不做半截写入）
    const dec = rec.id ? decisions[rec.id] : undefined;
    if (dec) {
      const dCode = eightDigit(dec.officeCode) ? normCode(dec.officeCode) : '';
      const dOffice = dCode ? officesByCode[dCode] : (dec.officeId ? officesById[dec.officeId] : null);
      if (dOffice) {
        office = dOffice;
        entry = { ...(entry || {}), status: 'manual', label: '人工确认', code: dOffice.code, note: dec.note || '' };
      } else if (dCode || dec.officeId) {
        entry = {
          ...(entry || {}), status: 'manual-pending', label: '人工定值·待核',
          code: dCode || (dOffice && dOffice.code) || '', note: dec.note || '决定中的机构号 / officeId 未在网点库找到',
        };
        office = null;
      }
    }

    counts[entry.status] = (counts[entry.status] || 0) + 1;

    // 仅在网点库命中时补全（officeId / officeCode / officeName 三字段齐全）
    const applied = (entry.status === 'filled' || entry.status === 'manual') && !!office;
    if (applied) {
      rec.officeId = office.id;
      rec.officeCode = office.code;
      rec.officeName = office.name;
      if (isMeter) updatedMeters.push(rec); else updatedScenics.push(rec);
    }

    reportRows.push({
      '序号': reportRows.length + 1,
      '表': isMeter ? '邮资机戳' : '风景戳',
      '名称': name,
      '省': rec.province || '', '市': rec.city || '', '县/区': rec.district || '',
      '旧机构号': rec.officeCode || '',
      '新officeId': applied ? office.id : '',
      '新机构号': applied ? office.code : (entry.code || ''),
      '新网点名': applied ? office.name : '',
      '结论': entry.label, '说明': entry.note || '',
      '11185网点名': entry.matchedName || '', '记录id': rec.id || '',
    });

    if (!applied) {
      pendingRows.push({
        '序号': pendingRows.length + 1,
        '表': isMeter ? '邮资机戳' : '风景戳',
        '名称': name,
        '省': rec.province || '', '市': rec.city || '', '县/区': rec.district || '',
        '现机构号': rec.officeCode || '',
        '结论': entry.label, '说明/候选': entry.note || '',
        '11185候选网点': (entry.candidates || []).map((c) => `${c.name}(${c.code})`).join(' / '),
        '记录id': rec.id || '',
      });
      decisionsTemplate[rec.id] = {
        officeCode: '', officeId: '', _name: name,
        _region: `${rec.province || ''}${rec.city || ''}${rec.district || ''}`,
      };
    }
  }

  writeJson(cachePath, cache);

  // 输出文件
  const reportHeaders = ['序号', '表', '名称', '省', '市', '县/区', '旧机构号', '新officeId', '新机构号', '新网点名', '结论', '说明', '11185网点名', '记录id'];
  const pendingHeaders = ['序号', '表', '名称', '省', '市', '县/区', '现机构号', '结论', '说明/候选', '11185候选网点', '记录id'];
  fs.writeFileSync(path.join(outDir, 'report.csv'), toCsv(reportHeaders, reportRows), 'utf8');
  fs.writeFileSync(path.join(outDir, 'pending.csv'), toCsv(pendingHeaders, pendingRows), 'utf8');
  writeJson(path.join(outDir, 'decisions-template.json'), decisionsTemplate);
  writeJson(path.join(outDir, 'meters.json'), updatedMeters);
  writeJson(path.join(outDir, 'scenics.json'), updatedScenics);

  // --apply：写库（upsert 仅写有改动的记录）
  const appliedToDb = { meters: 0, scenics: 0, ok: false };
  if (args.apply && (updatedMeters.length || updatedScenics.length)) {
    const ops = [];
    if (updatedMeters.length) ops.push({ table: 'meters', op: 'upsert', rows: updatedMeters });
    if (updatedScenics.length) ops.push({ table: 'scenics', op: 'upsert', rows: updatedScenics });
    try {
      const res = await request('/api/db/tx', { ops });
      if (res && res.ok === false) throw new Error('tx 返回失败: ' + JSON.stringify(res));
      appliedToDb.meters = updatedMeters.length;
      appliedToDb.scenics = updatedScenics.length;
      appliedToDb.ok = true;
      console.log(`\n--apply 已写库：邮资机戳 ${updatedMeters.length} 条、风景戳 ${updatedScenics.length} 条（upsert）。`);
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
    read: { meters: meters.length, scenics: scenics.length, offices: offices.length },
    needFill: { meters: meterWork.length, scenics: scenicWork.length },
    processed: work.length,
    counts,
    updated: { meters: updatedMeters.length, scenics: updatedScenics.length },
    appliedToDb,
    pending: pendingRows.length,
    outDir,
  };
  writeJson(path.join(outDir, 'summary.json'), summary);

  console.log(`\n处理完成：本批 ${work.length} 条。`);
  console.log(`统计：${JSON.stringify(counts)}`);
  console.log(`补全：邮资机戳 ${updatedMeters.length} 条、风景戳 ${updatedScenics.length} 条；待核 ${pendingRows.length} 条。`);
  console.log(`输出目录：${outDir}`);
  console.log('  report.csv / pending.csv / decisions-template.json / meters.json / scenics.json / summary.json');
  if (!args.apply) {
    console.log('\n下一步：');
    console.log('  1. 审阅 report.csv 与 meters.json / scenics.json；');
    console.log('  2. 待核记录在 decisions-template.json 填 officeCode（或据此建 decisions.json）；');
    console.log('  3. 重跑：node scripts/fill-office-links.js --decisions <填好的.json>（仍为 dry-run）；');
    console.log('  4. 确认无误、备份数据后，加 --apply 写库。');
  }
})().catch((e) => { console.error('执行失败: ' + ((e && e.stack) || e)); process.exit(1); });