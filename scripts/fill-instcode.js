#!/usr/bin/env node
/**
 * 机构号补缺 —— 一次性批处理脚本
 * ================================
 * 背景：给「还没有真实机构号」的记录补上机构号。与 fix-instcode.js（校正已有错码、
 *       要求「真实码前 6 位 == 邮编」）不同，本脚本只补缺号，且采用口径更宽：
 *       11185 唯一命中即采用，不校验邮编前缀。
 *
 * 补缺范围（2026-12-23 与用户确认）：
 *   - institutionCode 为空，或 instCodePending === true（按邮编生成的兜底码）；
 *   - 假邮局（status === 'fake'）跳过：不在 11185 参考库，避免误配到同名真网点。
 *
 * 采用规则（2026-12-23 与用户确认）：
 *   - 11185 唯一命中且机构号为 8 位 → 直接采用（写入真实机构号、清掉待核标记）；
 *   - 未找到 / 多候选 / 区县不符 / 接口失败 → 保留原值，标 instCodePending，进清单。
 *
 * 数据源与产物：
 *   - 输入：应用导出的快照 JSON（--snapshot），格式同 fix-instcode.js（记录数组或 tables.records）；
 *   - 需要桌面版正在运行（11185 经 http://127.0.0.1:19876 查询，见 lib/desktop-api.js）；
 *   - 产物在 output/fill-instcode/：
 *       records.json            修正后的完整记录集（全部记录，补缺的已写真实机构号），
 *                               可直接用「导入 JSON → 覆盖现有」；
 *       report.csv              本批补缺记录逐条对照表（UTF-8 BOM，Excel 可开）；
 *       pending.csv             未匹配（待核）记录清单，供人工查询处理；
 *       decisions-template.json 待核记录的人工决定模板，填好 institutionCode 后用 --decisions 重跑；
 *       changes.json            变更日志（旧码 / 新码 / 依据）；
 *       summary.json            批次统计；
 *       lookup-cache.json       断点续跑缓存（按记录 id，跨批次共享）。
 *
 * 说明：本脚本只补机构号字段，不改动图片文件、不改名、不动邮编。
 *       兜底码记录的图片文件名仍保留兜底码前缀（如需统一改名另行处理）。
 *
 * 用法：
 *   node scripts/fill-instcode.js --snapshot <快照.json> [--decisions <人工决定.json>]
 *                                [--limit 0] [--offset 0] [--dry-run]
 *                                [--delay 200] [--retries 2]
 *   --limit 0 表示处理全部待补记录（默认）；正数表示每批处理这么多条（分批用）。
 *   --dry-run 不产出 records.json（导入文件），其余审查产物照常生成，查询缓存照常累积。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OrgCode = require('./lib/desktop-api');

// ==================== 参数 ====================

function parseArgs(argv) {
  const out = {
    snapshot: '',
    limit: 0, // 0 = 全部
    offset: 0,
    delay: 200,
    dryRun: false,
    retries: 2,
    decisions: '',
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--snapshot') out.snapshot = argv[++i];
    else if (a === '--limit') out.limit = parseInt(argv[++i], 10);
    else if (a === '--offset') out.offset = parseInt(argv[++i], 10);
    else if (a === '--delay') out.delay = parseInt(argv[++i], 10);
    else if (a === '--retries') out.retries = parseInt(argv[++i], 10);
    else if (a === '--decisions') out.decisions = argv[++i];
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv);
if (args.help || !args.snapshot) {
  console.log('用法: node scripts/fill-instcode.js --snapshot <快照.json> [--decisions <人工决定.json>]');
  console.log('      [--limit 0] [--offset 0] [--dry-run] [--delay 200] [--retries 2]');
  console.log('  --limit 0 表示处理全部待补记录（空号或待核兜底码，假邮局除外）；正数分批。');
  console.log('  需要桌面版正在运行（11185 查询经 127.0.0.1:19876）。');
  process.exit(args.help ? 0 : 1);
}

// ==================== 工具 ====================

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) lines.push(headers.map((h) => csvCell(row[h])).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

/** 记录时间统一成毫秒数；取不到返回 NaN */
function timeOf(value) {
  if (value == null || value === '') return NaN;
  if (typeof value === 'number') return value;
  const s = String(value).trim();
  if (/^\d{10}$/.test(s)) return parseInt(s, 10) * 1000;
  if (/^\d{13}$/.test(s)) return parseInt(s, 13);
  const t = Date.parse(s);
  return Number.isNaN(t) ? NaN : t;
}

/** 是否需要补机构号：空号或待核兜底码；假邮局不补 */
function needsFill(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.status === 'fake') return false;
  const code = String(rec.institutionCode || '').trim();
  if (!code) return true;
  if (rec.instCodePending === true) return true;
  return false;
}

const PENDING_STATUSES = new Set(['error', 'ambiguous', 'region-mismatch', 'not-found', 'bad-code']);

// ==================== 载入快照 ====================

const snapshotPath = path.resolve(args.snapshot);
if (!fs.existsSync(snapshotPath)) {
  console.error(`找不到快照文件: ${snapshotPath}`);
  process.exit(1);
}

const snapshot = readJson(snapshotPath);
const allRecords = Array.isArray(snapshot)
  ? snapshot
  : (snapshot.tables && Array.isArray(snapshot.tables.records) ? snapshot.tables.records : null);

if (!allRecords) {
  console.error('快照格式不对：既不是记录数组，也没有 tables.records');
  process.exit(1);
}

// 待补记录：空号或待核兜底码（假邮局除外）
const targets = allRecords.filter(needsFill);

// 稳定排序：录入时间升序，同一时间戳按原始下标兜平级，保证可重放
const orderedTargets = targets
  .map((rec, index) => ({ rec, index, t: timeOf(rec.createdAt) }))
  .sort((a, b) => {
    const ta = Number.isNaN(a.t) ? -Infinity : a.t;
    const tb = Number.isNaN(b.t) ? -Infinity : b.t;
    if (ta !== tb) return ta - tb;
    return a.index - b.index;
  })
  .map((x) => x.rec);

const start = Math.max(0, args.offset);
const end = args.limit > 0 ? Math.min(orderedTargets.length, start + args.limit) : orderedTargets.length;
const batch = orderedTargets.slice(start, end);

const outDir = path.join(ROOT, 'output', 'fill-instcode');
const cachePath = path.join(outDir, 'lookup-cache.json');

if (batch.length === 0) {
  console.log(`快照: ${snapshotPath}`);
  console.log(`总记录 ${allRecords.length} 条，其中待补（空号或待核兜底码，假邮局除外）${targets.length} 条。`);
  if (targets.length === 0) {
    console.log('没有需要补机构号的记录，无需处理。');
  } else {
    console.log(`偏移 ${start} 超出待补记录范围（共 ${targets.length} 条待补）。`);
  }
  process.exit(0);
}

// 人工决定：{ 记录id: { institutionCode, note, pending } }；有决定的记录跳过自动判定，直接采用人工值。
let decisions = {};
if (args.decisions) {
  const p = path.resolve(args.decisions);
  if (!fs.existsSync(p)) {
    console.error(`找不到人工决定文件: ${p}`);
    process.exit(1);
  }
  decisions = readJson(p) || {};
  const n = Object.keys(decisions).filter((k) => !k.startsWith('_')).length;
  console.log(`人工决定: ${p}（${n} 条）`);
}

console.log(`快照: ${snapshotPath}`);
console.log(`总记录 ${allRecords.length} 条，待补 ${targets.length} 条（空号或待核兜底码，假邮局除外）`);
console.log(`本批 ${batch.length} 条（第 ${start + 1}–${end} 条，按录入时间升序）`);
console.log(`输出目录: ${outDir}`);
console.log(args.dryRun
  ? '模式: DRY-RUN（不产出 records.json；查询缓存与审查产物照常）'
  : '模式: 执行（需要桌面版正在运行以查询 11185）');

// ==================== 查询（带缓存与重试） ====================

const cache = fs.existsSync(cachePath) ? readJson(cachePath) : {};

async function lookupOnce(rec) {
  return OrgCode.lookup({
    province: rec.province || '',
    city: rec.city || '',
    district: rec.district || '',
    name: rec.postOffice || '',
  });
}

async function lookupWithRetry(rec) {
  let lastErr = null;
  for (let attempt = 0; attempt <= args.retries; attempt++) {
    try {
      return { result: await lookupOnce(rec), error: null };
    } catch (e) {
      lastErr = e;
      if (attempt < args.retries) await sleep(1000 * (attempt + 1));
    }
  }
  return { result: null, error: lastErr };
}

/** 把一次查询结果归类（唯一命中即采用，不校验邮编前缀） */
function classify(result, error) {
  const cand = (r) => (r && Array.isArray(r.candidates)
    ? r.candidates.map((c) => ({ code: String(c.orgCode || ''), name: String(c.orgName || '') }))
    : []);
  if (error) return { status: 'error', label: '待核-接口失败', note: error.message || '查询异常', newCode: '', candidates: [] };
  if (!result) return { status: 'error', label: '待核-接口失败', note: '没有返回结果', newCode: '', candidates: [] };
  if (result.ok === false) return { status: 'error', label: '待核-接口失败', note: result.message || result.reason || '接口返回失败', newCode: '', candidates: cand(result) };
  if (!result.matched) {
    const cs = cand(result);
    const names = cs.map((c) => `${c.name}(${c.code})`).join(' / ');
    if (result.reason === 'ambiguous') return { status: 'ambiguous', label: '待核-多候选', note: names || result.message || '', newCode: '', candidates: cs };
    if (result.reason === 'region-mismatch') return { status: 'region-mismatch', label: '待核-区县不符', note: names || result.message || '', newCode: '', candidates: cs };
    return { status: 'not-found', label: '待核-未找到', note: result.message || '11185 未收录', newCode: '', candidates: cs };
  }
  const real = String(result.orgCode || '');
  if (!/^\d{8}$/.test(real)) return { status: 'bad-code', label: '待核-接口异常', note: `接口返回的机构号不是 8 位: ${real}`, newCode: '', candidates: [] };
  return {
    status: 'filled', label: '已补全', note: '', newCode: real, candidates: [],
    matchedName: String(result.orgName || ''), matchedAddress: String(result.orgAddress || ''),
  };
}

// ==================== 主流程 ====================

(async () => {
  const startedAt = new Date();
  const rows = [];          // report.csv：本批待补记录
  const pendingRows = [];   // pending.csv：未匹配（待核）记录
  const decisionsTemplate = {
    _说明: '为每条记录填入 institutionCode（8 位真实机构号）后，用 --decisions 指向本文件重跑；pending=true 表示采用该值但仍保留待核标记。以 _ 开头的键会被忽略。_name/_region 仅供参考。',
  };
  const changes = [];
  const counts = {};

  let done = 0;
  for (const rec of batch) {
    const oldCode = String(rec.institutionCode || '').trim();
    let entry = rec.id ? cache[rec.id] : undefined;

    if (!entry) {
      const { result, error } = await lookupWithRetry(rec);
      const cls = classify(result, error);
      // 11185 返回的码与现有码相同：视为已核实（极罕见，兜底码几乎不会撞上）
      if (cls.status === 'filled' && cls.newCode === oldCode) {
        cls.status = 'same';
        cls.label = '一致';
        cls.note = '';
      }
      entry = {
        at: new Date().toISOString(),
        status: cls.status,
        label: cls.label,
        note: cls.note,
        newCode: cls.newCode,
        matchedName: cls.matchedName || '',
        matchedAddress: cls.matchedAddress || '',
        candidates: cls.candidates || [],
      };
      if (rec.id) cache[rec.id] = entry;
      await sleep(args.delay);
    }

    // 人工决定优先：命中后覆盖自动判定结果
    const dec = rec.id ? decisions[rec.id] : undefined;
    if (dec && dec.institutionCode) {
      entry = {
        ...entry,
        status: dec.pending ? 'manual-pending' : 'manual',
        label: dec.pending ? '人工定值·待核' : '人工确认',
        newCode: String(dec.institutionCode).trim(),
        note: dec.note || entry.note,
      };
    }

    counts[entry.status] = (counts[entry.status] || 0) + 1;

    const applied = entry.status === 'filled' || entry.status === 'manual' || entry.status === 'manual-pending';
    const newRow = applied ? entry.newCode : (entry.status === 'same' ? oldCode : '');

    rows.push({
      '序号': rows.length + 1,
      '录入时间': rec.createdAt || '',
      '省': rec.province || '',
      '市': rec.city || '',
      '县/区': rec.district || '',
      '邮局名称': rec.postOffice || '',
      '邮编': rec.postalCode || '',
      '旧机构号': oldCode,
      '新机构号': newRow,
      '结论': entry.label,
      '说明': entry.note || '',
      '11185网点名': entry.matchedName || '',
      '11185地址': entry.matchedAddress || '',
      '记录id': rec.id || '',
    });

    if (PENDING_STATUSES.has(entry.status) || entry.status === 'manual-pending') {
      pendingRows.push({
        '省': rec.province || '',
        '市': rec.city || '',
        '县/区': rec.district || '',
        '邮局名称': rec.postOffice || '',
        '邮编': rec.postalCode || '',
        '现机构号(空/兜底)': oldCode,
        '结论': entry.label,
        '说明/候选': entry.note || '',
        '11185候选网点': (entry.candidates || []).map((c) => `${c.name}(${c.code})`).join(' / '),
        '记录id': rec.id || '',
      });
      if (rec.id) {
        decisionsTemplate[rec.id] = {
          _name: rec.postOffice || '',
          _region: [rec.province, rec.city, rec.district].filter(Boolean).join('/'),
          institutionCode: '',
          note: '',
          pending: false,
        };
      }
    }

    if (applied) {
      changes.push({
        id: rec.id || '',
        postOffice: rec.postOffice || '',
        province: rec.province || '',
        city: rec.city || '',
        district: rec.district || '',
        postalCode: rec.postalCode || '',
        oldCode,
        newCode: entry.newCode,
        source: (entry.status === 'manual' || entry.status === 'manual-pending') ? 'manual' : '11185',
        note: (dec && dec.note) || '',
        matchedName: entry.matchedName || '',
        matchedAddress: entry.matchedAddress || '',
        at: entry.at,
      });
    }

    done++;
    if (done % 10 === 0) {
      writeJson(cachePath, cache);
      process.stdout.write(`  已查询 ${done}/${batch.length}\r`);
    }
  }

  process.stdout.write('\n');
  writeJson(cachePath, cache);

  // ---- 组装完整修正记录集：全部记录，待补的按缓存 / 人工决定写入 ----
  const outRecords = allRecords.map((rec) => {
    const fixed = { ...rec };
    if (!rec.id || !needsFill(rec)) return fixed;
    const entry = cache[rec.id];
    const dec = decisions[rec.id];
    let status = entry ? entry.status : '';
    let newCode = entry ? entry.newCode : '';
    if (dec && dec.institutionCode) {
      status = dec.pending ? 'manual-pending' : 'manual';
      newCode = String(dec.institutionCode).trim();
    }
    if (status === 'filled' || status === 'manual') {
      fixed.institutionCode = newCode;
      delete fixed.instCodePending;
      if (dec && dec.note) fixed.instCodeNote = String(dec.note);
    } else if (status === 'manual-pending') {
      fixed.institutionCode = newCode;
      fixed.instCodePending = true;
      if (dec && dec.note) fixed.instCodeNote = String(dec.note);
    } else if (status === 'same') {
      delete fixed.instCodePending;
    } else if (entry && PENDING_STATUSES.has(entry.status)) {
      fixed.instCodePending = true;
      if (dec && dec.note) fixed.instCodeNote = String(dec.note);
    }
    // 无缓存且无人工决定：尚未处理（分批时后续批次会补），保持原样
    return fixed;
  });

  // ---- 落盘 ----
  const headers = ['序号', '录入时间', '省', '市', '县/区', '邮局名称', '邮编', '旧机构号', '新机构号', '结论', '说明', '11185网点名', '11185地址', '记录id'];
  fs.writeFileSync(path.join(outDir, 'report.csv'), toCsv(headers, rows), 'utf8');

  const pendingHeaders = ['省', '市', '县/区', '邮局名称', '邮编', '现机构号(空/兜底)', '结论', '说明/候选', '11185候选网点', '记录id'];
  fs.writeFileSync(path.join(outDir, 'pending.csv'), toCsv(pendingHeaders, pendingRows), 'utf8');

  writeJson(path.join(outDir, 'decisions-template.json'), decisionsTemplate);
  writeJson(path.join(outDir, 'changes.json'), changes);

  const filledCount = changes.length;
  const pendingCount = pendingRows.length;

  if (!args.dryRun) {
    writeJson(path.join(outDir, 'records.json'), outRecords);
  }

  const summary = {
    snapshot: snapshotPath,
    totalRecords: allRecords.length,
    targetRecords: targets.length,
    offset: start,
    limit: args.limit,
    batchSize: batch.length,
    fromCreatedAt: batch[0].createdAt || '',
    toCreatedAt: batch[batch.length - 1].createdAt || '',
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt.getTime(),
    rule: '唯一匹配即采用（不校验邮编前缀）；只补机构号，不改图片 / 邮编',
    dryRun: args.dryRun,
    counts,
    filled: filledCount,
    pending: pendingCount,
  };
  writeJson(path.join(outDir, 'summary.json'), summary);

  // ---- 控制台摘要 ----
  console.log('==== 本批结果 ====');
  for (const [k, v] of Object.entries(counts)) {
    if (v > 0) console.log(`  ${k}: ${v}`);
  }
  console.log(`  已补全 ${filledCount} 条，待核 ${pendingCount} 条`);
  console.log(`  耗时 ${(summary.elapsedMs / 1000).toFixed(1)} 秒`);
  console.log('==== 产物 ====');
  if (!args.dryRun) console.log(`  ${path.join(outDir, 'records.json')}（完整记录集，可「导入 JSON → 覆盖现有」）`);
  console.log(`  ${path.join(outDir, 'report.csv')}（本批逐条对照）`);
  console.log(`  ${path.join(outDir, 'pending.csv')}（待核清单）`);
  console.log(`  ${path.join(outDir, 'decisions-template.json')}（填好后 --decisions 重跑）`);
  console.log(`  ${path.join(outDir, 'changes.json')}`);
  console.log(`  ${path.join(outDir, 'summary.json')}`);
  if (pendingCount > 0) {
    console.log('==== 下一步 ====');
    console.log('  1. 打开 pending.csv 逐条查询真实机构号；');
    console.log('  2. 把结果填进 decisions-template.json 的 institutionCode（或据此建 decisions.json）；');
    console.log('  3. 重跑：node scripts/fill-instcode.js --snapshot <同一快照> --decisions <填好的.json>；');
    console.log('  4. 用最终 records.json「导入 JSON → 覆盖现有」。');
  }
})().catch((e) => {
  console.error('脚本执行失败:', e);
  process.exit(1);
});