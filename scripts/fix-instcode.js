#!/usr/bin/env node
/**
 * 机构号校正 —— 一次性批处理脚本
 * ================================
 * 背景：机构号的获取方式已从「邮编 + 随机位 + 校验位」改为按网点名称查 11185 真实机构号。
 *       历史记录的机构号基本是随机生成或手填序号，需要按名称回查真实值。
 *
 * 校正口径（B 方案，2026-11-25 定稿）：
 *   1. 按「省 / 市 / 县 + 邮局名称」查 11185，只认唯一命中；
 *   2. 真实机构号前 6 位 == 记录邮编  → 采用真实机构号（结论「已更正」）；
 *   3. 真实机构号 == 现机构号          → 不动（结论「一致」）；
 *   4. 前 6 位与邮编不一致 / 多候选 / 未找到 / 接口失败
 *      → 保留原值，记录加 instCodePending: true，进清单人工处理；
 *   5. 邮编一律不动。
 *
 * 分批：按录入时间（createdAt）从旧到新，同一时间戳用原始下标兜平级，保证可重放。
 *
 * 用法：
 *   node scripts/fix-instcode.js --snapshot <快照.json> --limit 100 [--offset 0]
 *                               [--dry-run] [--no-images] [--delay 200]
 *
 * 产物（output/instcode-fix/batch-<offset+1>_<offset+limit>/）：
 *   records.json          修正后的记录数组，可直接用「导入 JSON → 覆盖现有」
 *   report.csv            逐条对照表（Excel 可开，UTF-8 BOM）
 *   changes.json          变更日志（旧码 / 新码 / 依据）
 *   image-rename-log.json 图片改名日志，可据此反向恢复
 *   summary.json          批次统计
 *   lookup-cache.json     断点续跑缓存（按记录 id）
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OrgCode = require(path.join(ROOT, 'orgcode.js'));

// ==================== 参数 ====================

function parseArgs(argv) {
  const out = {
    snapshot: '',
    limit: 100,
    offset: 0,
    delay: 200,
    dryRun: false,
    images: true,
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
    else if (a === '--no-images') out.images = false;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv);
if (args.help || !args.snapshot) {
  console.log('用法: node scripts/fix-instcode.js --snapshot <快照.json> --limit 100 [--offset 0]');
  console.log('       [--decisions <人工决定.json>] [--dry-run] [--no-images] [--delay 200] [--retries 2]');
  process.exit(args.help ? 0 : 1);
}

// ==================== 工具 ====================

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 记录里的时间可能是 ISO、时间戳或中文日期，统一成毫秒数；取不到时返回 NaN */
function timeOf(value) {
  if (value == null || value === '') return NaN;
  if (typeof value === 'number') return value;
  const s = String(value).trim();
  if (/^\d{10}$/.test(s)) return parseInt(s, 10) * 1000;
  if (/^\d{13}$/.test(s)) return parseInt(s, 13);
  const t = Date.parse(s);
  return Number.isNaN(t) ? NaN : t;
}

/** CSV 单元格转义 */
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

// 稳定排序：录入时间升序，同一时间戳按原始下标
const ordered = allRecords
  .map((rec, index) => ({ rec, index, t: timeOf(rec.createdAt) }))
  .sort((a, b) => {
    const ta = Number.isNaN(a.t) ? -Infinity : a.t;
    const tb = Number.isNaN(b.t) ? -Infinity : b.t;
    if (ta !== tb) return ta - tb;
    return a.index - b.index;
  })
  .map((x) => x.rec);

const start = Math.max(0, args.offset);
const end = Math.min(ordered.length, start + args.limit);
const batch = ordered.slice(start, end);

if (batch.length === 0) {
  console.error(`偏移 ${start} 超出记录范围（共 ${ordered.length} 条）`);
  process.exit(1);
}

const batchName = `batch-${String(start + 1).padStart(4, '0')}_${String(end).padStart(4, '0')}`;
const outDir = path.join(ROOT, 'output', 'instcode-fix', batchName);
const cachePath = path.join(outDir, 'lookup-cache.json');

// 人工决定：{ 记录id: { institutionCode, postalCode, note, notesAppend, pending } }
// 有决定的记录跳过自动判定，直接采用人工值；pending=true 时保留 instCodePending 标记。
let decisions = {};
if (args.decisions) {
  const p = path.resolve(args.decisions);
  if (!fs.existsSync(p)) {
    console.error(`找不到人工决定文件: ${p}`);
    process.exit(1);
  }
  decisions = readJson(p) || {};
  const decisionCount = Object.keys(decisions).filter((k) => !k.startsWith('_')).length;
  console.log(`人工决定: ${p}（${decisionCount} 条）`);
}

console.log(`快照: ${snapshotPath}`);
console.log(`总记录 ${ordered.length} 条，本批 ${batch.length} 条（第 ${start + 1}–${end} 条，按录入时间升序）`);
console.log(`时间范围: ${batch[0].createdAt} → ${batch[batch.length - 1].createdAt}`);
console.log(`输出目录: ${outDir}`);
console.log(args.dryRun ? '模式: DRY-RUN（不改文件、不改图片）' : '模式: 执行');

// ==================== 查询（带缓存与重试） ====================

const cache = fs.existsSync(cachePath) ? readJson(cachePath) : {};

async function lookupOnce(rec) {
  return OrgCode.lookup(
    {
      province: rec.province || '',
      city: rec.city || '',
      district: rec.district || '',
      name: rec.postOffice || '',
    },
    { root: ROOT }
  );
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

/** 把一次查询结果归类 */
function classify(rec, result, error) {
  const oldCode = String(rec.institutionCode || '').trim();
  const postal = String(rec.postalCode || '').trim();

  if (error) {
    return { status: 'error', label: '待核-接口失败', note: error.message || '查询异常', newCode: '', result: null };
  }
  if (!result) {
    return { status: 'error', label: '待核-接口失败', note: '没有返回结果', newCode: '', result: null };
  }
  if (!result.ok) {
    return {
      status: 'error',
      label: '待核-接口失败',
      note: result.message || result.reason || '接口返回失败',
      newCode: '',
      result,
    };
  }
  if (!result.matched) {
    const reason = result.reason || '';
    if (reason === 'ambiguous') {
      const names = (result.candidates || []).map((c) => `${c.orgName}(${c.orgCode})`).join(' / ');
      return { status: 'ambiguous', label: '待核-多候选', note: names || result.message || '', newCode: '', result };
    }
    if (reason === 'region-mismatch') {
      const names = (result.candidates || []).map((c) => `${c.orgName}(${c.orgCode})`).join(' / ');
      return { status: 'region-mismatch', label: '待核-区县不符', note: names || result.message || '', newCode: '', result };
    }
    return { status: 'not-found', label: '待核-未找到', note: result.message || '11185 未收录', newCode: '', result };
  }

  const real = String(result.orgCode || '');
  if (!/^\d{8}$/.test(real)) {
    return { status: 'bad-code', label: '待核-接口异常', note: `接口返回的机构号不是 8 位: ${real}`, newCode: '', result };
  }
  if (real === oldCode) {
    return { status: 'same', label: '一致', note: '', newCode: real, result };
  }
  if (real.slice(0, 6) === postal) {
    return { status: 'change', label: '已更正', note: '', newCode: real, result };
  }
  return {
    status: 'prefix-mismatch',
    label: '待核-前缀不符',
    note: `真实码 ${real} 前 6 位 ${real.slice(0, 6)} ≠ 邮编 ${postal}`,
    newCode: '',
    result,
  };
}

// ==================== 图片改名 ====================

const IMAGES_DIR = path.join(ROOT, 'images');
const LEGACY_IMAGES_DIR = path.join(ROOT, 'output', 'images');

function splitRel(rel) {
  const norm = String(rel).replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? { dir: '', base: norm } : { dir: norm.slice(0, idx), base: norm.slice(idx + 1) };
}

/** 在 images/ 与旧目录里找文件，返回实际绝对路径 */
function resolveExisting(dir, base) {
  const candidates = [];
  if (dir) {
    candidates.push(path.join(IMAGES_DIR, dir, base));
    candidates.push(path.join(LEGACY_IMAGES_DIR, dir, base));
  }
  candidates.push(path.join(IMAGES_DIR, base));
  candidates.push(path.join(LEGACY_IMAGES_DIR, base));
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch (e) { /* 不存在就继续找 */ }
  }
  return null;
}

/**
 * 给一条记录改名图片：仅当文件名以旧机构号开头。
 * 返回 { photos, photoKinds, logs }
 */
function renameRecordImages(rec, oldCode, newCode) {
  const logs = [];
  const photos = Array.isArray(rec.photos) ? rec.photos.slice() : [];
  const kinds = (rec.photoKinds && typeof rec.photoKinds === 'object') ? rec.photoKinds : null;
  const newKinds = kinds ? {} : null;
  const renamed = new Map();

  for (const rel of photos) {
    const { dir, base } = splitRel(rel);
    const key = rel;

    if (!base.startsWith(oldCode + '_')) {
      logs.push({ path: rel, action: 'skipped', reason: '文件名不以旧机构号开头' });
      if (newKinds && kinds[key]) newKinds[key] = kinds[key];
      continue;
    }

    const newBase = newCode + base.slice(oldCode.length);
    const newRel = (dir ? dir + '/' : '') + newBase;
    const src = resolveExisting(dir, base);
    if (!src) {
      // 旧文件名已不在、目标文件名已在磁盘上：说明上一次已经改过名（重跑场景），
      // 按已改名处理，避免 photos 回退成不存在的旧路径。
      if (resolveExisting(dir, newBase)) {
        renamed.set(rel, newRel);
        logs.push({ path: rel, action: 'already-renamed', to: newRel });
        continue;
      }
      logs.push({ path: rel, action: 'skipped', reason: '文件不存在' });
      if (newKinds && kinds[key]) newKinds[key] = kinds[key];
      continue;
    }

    const dst = path.join(path.dirname(src), newBase);
    if (fs.existsSync(dst)) {
      logs.push({ path: rel, action: 'skipped', reason: `目标已存在: ${newBase}` });
      if (newKinds && kinds[key]) newKinds[key] = kinds[key];
      continue;
    }

    if (!args.dryRun) fs.renameSync(src, dst);
    renamed.set(rel, newRel);
    logs.push({ path: rel, action: 'renamed', to: newRel });
  }

  // 回填新路径（按原顺序，避免 photos 顺序变化）
  const outPhotos = photos.map((rel) => renamed.get(rel) || rel);
  if (newKinds) {
    for (const [oldRel, newRel] of renamed) {
      if (kinds[oldRel]) newKinds[newRel] = kinds[oldRel];
    }
  }

  // 「已停用」标记按路径存，改名后要跟着换键
  const stopped = (rec.photoStopped && typeof rec.photoStopped === 'object') ? rec.photoStopped : null;
  let newStopped = null;
  if (stopped) {
    const reverse = new Map();
    for (const [oldRel, newRel] of renamed) reverse.set(newRel, oldRel);
    newStopped = {};
    outPhotos.forEach((p) => {
      if (stopped[p] || stopped[reverse.get(p)]) newStopped[p] = true;
    });
  }

  return { photos: outPhotos, photoKinds: newKinds, photoStopped: newStopped, logs };
}

// ==================== 主流程 ====================

(async () => {
  const startedAt = new Date();
  const rows = [];
  const changes = [];
  const imageLogs = [];
  const counts = {
    same: 0,
    change: 0,
    manual: 0,
    'manual-pending': 0,
    'prefix-mismatch': 0,
    ambiguous: 0,
    'region-mismatch': 0,
    'not-found': 0,
    error: 0,
    'bad-code': 0,
  };
  const outRecords = [];

  let done = 0;
  for (const rec of batch) {
    const oldCode = String(rec.institutionCode || '').trim();
    let entry = cache[rec.id];

    if (!entry) {
      const { result, error } = await lookupWithRetry(rec);
      const cls = classify(rec, result, error);
      entry = {
        at: new Date().toISOString(),
        status: cls.status,
        label: cls.label,
        note: cls.note,
        newCode: cls.newCode,
        matchedName: result && result.matched ? String(result.orgName || '') : '',
        matchedAddress: result && result.matched ? String(result.orgAddress || '') : '',
        candidates: result && Array.isArray(result.candidates)
          ? result.candidates.map((c) => ({ code: c.orgCode, name: c.orgName }))
          : [],
      };
      cache[rec.id] = entry;
      await sleep(args.delay);
    }

    done++;
    if (done % 10 === 0) {
      writeJson(cachePath, cache);
      process.stdout.write(`  已查询 ${done}/${batch.length}\r`);
    }

    // 人工决定优先：命中后覆盖自动判定结果
    const dec = decisions[rec.id];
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

    const applied = entry.status === 'change'
      || entry.status === 'manual'
      || entry.status === 'manual-pending';

    // 组装修正后的记录
    const fixed = { ...rec };
    let imageLog = null;

    if (applied) {
      fixed.institutionCode = entry.newCode;
      if (dec && dec.postalCode) fixed.postalCode = String(dec.postalCode);
      if (entry.status === 'manual-pending') fixed.instCodePending = true;
      else delete fixed.instCodePending;

      if (dec && dec.note) fixed.instCodeNote = String(dec.note);
      if (dec && dec.notesAppend) {
        const baseNotes = String(fixed.notes || '').trim();
        fixed.notes = baseNotes ? `${baseNotes}；${dec.notesAppend}` : String(dec.notesAppend);
      }

      // dry-run 不动图片，也不改 photos 路径，避免产出指向尚未改名的文件
      if (entry.newCode !== oldCode
        && args.images && !args.dryRun
        && Array.isArray(rec.photos) && rec.photos.length > 0) {
        const r = renameRecordImages(rec, oldCode, entry.newCode);
        fixed.photos = r.photos;
        if (r.photoKinds && Object.keys(r.photoKinds).length > 0) fixed.photoKinds = r.photoKinds;
        else delete fixed.photoKinds;
        if (r.photoStopped && Object.keys(r.photoStopped).length > 0) fixed.photoStopped = r.photoStopped;
        else delete fixed.photoStopped;
        if (r.logs.some((l) => l.action === 'renamed' || l.action === 'already-renamed')) {
          imageLog = { recordId: rec.id, postOffice: rec.postOffice, oldCode, newCode: entry.newCode, logs: r.logs };
          imageLogs.push(imageLog);
        }
      }

      changes.push({
        id: rec.id,
        postOffice: rec.postOffice,
        province: rec.province,
        city: rec.city,
        district: rec.district,
        postalCode: fixed.postalCode,
        oldCode,
        newCode: entry.newCode,
        source: entry.status === 'change' ? '11185' : 'manual',
        note: (dec && dec.note) || '',
        matchedName: entry.matchedName,
        matchedAddress: entry.matchedAddress,
        at: entry.at,
      });
    } else if (entry.status === 'same') {
      delete fixed.instCodePending;
      if (dec && dec.postalCode) fixed.postalCode = String(dec.postalCode);
    } else {
      // 待核：保留原值，打标记
      fixed.institutionCode = oldCode;
      fixed.instCodePending = true;
      if (dec && dec.note) fixed.instCodeNote = String(dec.note);
    }

    outRecords.push(fixed);

    rows.push({
      '序号': outRecords.length,
      '录入时间': rec.createdAt || '',
      '省': rec.province || '',
      '市': rec.city || '',
      '县/区': rec.district || '',
      '邮局名称': rec.postOffice || '',
      '邮编': fixed.postalCode || '',
      '旧机构号': oldCode,
      '新机构号': applied ? entry.newCode : (entry.status === 'same' ? oldCode : ''),
      '结论': entry.label,
      '说明': entry.note || '',
      '11185网点名': entry.matchedName || '',
      '11185地址': entry.matchedAddress || '',
      '记录id': rec.id,
    });
  }

  process.stdout.write('\n');

  // ---- 落盘 ----
  writeJson(cachePath, cache);
  writeJson(path.join(outDir, 'records.json'), outRecords);
  writeJson(path.join(outDir, 'changes.json'), changes);
  writeJson(path.join(outDir, 'image-rename-log.json'), imageLogs);

  const headers = ['序号', '录入时间', '省', '市', '县/区', '邮局名称', '邮编', '旧机构号', '新机构号', '结论', '说明', '11185网点名', '11185地址', '记录id'];
  fs.writeFileSync(path.join(outDir, 'report.csv'), toCsv(headers, rows), 'utf8');

  const summary = {
    batch: batchName,
    snapshot: snapshotPath,
    snapshotCreatedAt: snapshot.createdAt || null,
    totalRecords: ordered.length,
    offset: start,
    limit: args.limit,
    batchSize: batch.length,
    fromCreatedAt: batch[0].createdAt || '',
    toCreatedAt: batch[batch.length - 1].createdAt || '',
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt.getTime(),
    rule: 'B: 真实码前6位==邮编则采用，否则保留原值并标记 instCodePending',
    dryRun: args.dryRun,
    imagesTouched: args.images && !args.dryRun,
    counts,
    imagesRenamed: imageLogs.reduce((n, x) => n + x.logs.filter((l) => l.action === 'renamed').length, 0),
    imagesAlreadyRenamed: imageLogs.reduce((n, x) => n + x.logs.filter((l) => l.action === 'already-renamed').length, 0),
  };
  writeJson(path.join(outDir, 'summary.json'), summary);

  // ---- 控制台摘要 ----
  console.log('==== 本批结果 ====');
  for (const [k, v] of Object.entries(counts)) {
    if (v > 0) console.log(`  ${k}: ${v}`);
  }
  console.log(`  已更正 ${changes.length} 条，图片改名 ${summary.imagesRenamed} 张`);
  console.log(`  耗时 ${(summary.elapsedMs / 1000).toFixed(1)} 秒`);
  console.log('==== 产物 ====');
  console.log(`  ${path.join(outDir, 'records.json')}`);
  console.log(`  ${path.join(outDir, 'report.csv')}`);
  console.log(`  ${path.join(outDir, 'changes.json')}`);
  console.log(`  ${path.join(outDir, 'image-rename-log.json')}`);
  console.log(`  ${path.join(outDir, 'summary.json')}`);
})();
