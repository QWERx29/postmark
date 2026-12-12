#!/usr/bin/env node
/**
 * 回填「问题记录」校正结果
 * =========================
 * 读取 scripts/export-problem-records.js 导出的 CSV（人工填过 校正后机构号 /
 * 校正后邮编 / 追加备注 三列），把结果写回 all-records.json 的副本。
 *
 * 填写规则：
 *   - 校正后机构号：填 8 位数字 = 采用该值并清除待核标记；留空 = 保持现状
 *   - 校正后邮编  ：填 6 位数字 = 覆盖邮编；留空 = 保持现状
 *   - 追加备注    ：非空则追加到记录备注后（用「；」连接）
 *
 * 校验：
 *   - 机构号必须 8 位数字、邮编必须 6 位
 *   - 新机构号不得与库里其它记录重复（按最终状态判断）
 *   - 可选 --check-11185：联网确认该码在 11185 里是否属于别的网点
 *
 * 图片：机构号变了会按新码改文件名（幂等），并同步 photos / photoKinds，
 *       改名日志写入 image-rename-log.json，可据此恢复。用 --no-images 关闭。
 *
 * 用法：
 *   node scripts/apply-problem-fixes.js --csv output/instcode-fix/problem-records.csv
 *        [--out output/instcode-fix/all-records-fixed.json]
 *        [--dry-run] [--no-images] [--check-11185]
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FIX_ROOT = path.join(ROOT, 'output', 'instcode-fix');
const IMAGES_DIR = path.join(ROOT, 'images');
const LEGACY_IMAGES_DIR = path.join(ROOT, 'output', 'images');

const args = process.argv.slice(2);
const opts = {
  csv: path.join(FIX_ROOT, 'problem-records.csv'),
  out: path.join(FIX_ROOT, 'all-records-fixed.json'),
  dryRun: false,
  images: true,
  check11185: false,
};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--csv') opts.csv = path.resolve(args[++i]);
  else if (a === '--out') opts.out = path.resolve(args[++i]);
  else if (a === '--dry-run') opts.dryRun = true;
  else if (a === '--no-images') opts.images = false;
  else if (a === '--check-11185') opts.check11185 = true;
  else if (a === '--help' || a === '-h') {
    console.log('用法: node scripts/apply-problem-fixes.js --csv <填好的CSV> [--out <json>] [--dry-run] [--no-images] [--check-11185]');
    process.exit(0);
  }
}

// ---------- 工具 ----------

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { cur += '"'; i++; }
        else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 读 CSV ----------

if (!fs.existsSync(opts.csv)) {
  console.error(`找不到 CSV: ${opts.csv}`);
  process.exit(1);
}
const table = parseCsv(fs.readFileSync(opts.csv, 'utf8'));
if (!table.length) {
  console.error('CSV 是空的');
  process.exit(1);
}
const head = table[0];
const col = (name) => {
  const i = head.indexOf(name);
  if (i === -1) {
    console.error(`CSV 缺少列「${name}」，请用 export-problem-records.js 重新导出`);
    process.exit(1);
  }
  return i;
};
const C = {
  no: col('序号'),
  postOffice: col('邮局名称'),
  id: col('记录id'),
  oldCode: col('原机构号'),
  curCode: col('现机构号'),
  postal: col('邮编'),
  newCode: col('校正后机构号'),
  newPostal: col('校正后邮编'),
  addNote: col('追加备注'),
};

const entries = table.slice(1)
  .filter((r) => r.length && String(r[C.id] || '').trim())
  .map((r) => ({
    no: String(r[C.no] || '').trim(),
    id: String(r[C.id]).trim(),
    postOffice: String(r[C.postOffice] || '').trim(),
    oldCode: String(r[C.oldCode] || '').trim(),
    curCode: String(r[C.curCode] || '').trim(),
    postal: String(r[C.postal] || '').trim(),
    newCode: String(r[C.newCode] || '').trim(),
    newPostal: String(r[C.newPostal] || '').trim(),
    addNote: String(r[C.addNote] || '').trim(),
  }));

const touched = entries.filter((e) => e.newCode || e.newPostal || e.addNote);
if (touched.length === 0) {
  console.log('CSV 里没有填写任何「校正后机构号 / 校正后邮编 / 追加备注」，无需处理。');
  process.exit(0);
}

// ---------- 读数据 ----------

const allPath = path.join(FIX_ROOT, 'all-records.json');
if (!fs.existsSync(allPath)) {
  console.error(`找不到 ${allPath}`);
  process.exit(1);
}
const records = JSON.parse(fs.readFileSync(allPath, 'utf8'));
const byId = new Map(records.map((r, i) => [r.id, i]));

// ---------- 逐条应用 ----------

const report = [];
const imageLogs = [];

/** 记录按 id 是否唯一存在 */
function findRecord(id) {
  const idx = byId.get(id);
  return idx === undefined ? null : records[idx];
}

/** 与其它记录（最终状态）是否撞码 */
function codeOwner(code, exceptId) {
  return records.find((r) => r.id !== exceptId && r.institutionCode === code) || null;
}

async function check11185(code, name) {
  const OrgCode = require(path.join(ROOT, 'orgcode.js'));
  try {
    const res = await OrgCode.lookupByCode({ orgCode: code });
    if (!res.matched) return { status: 'unknown', detail: '11185 无此码' };
    const norm = (s) => String(s || '').replace(/\s+/g, '');
    if (norm(res.orgName) === norm(name)) return { status: 'ok', detail: `11185 归本网点` };
    return { status: 'conflict', detail: `11185 归「${res.orgName}」` };
  } catch (e) {
    return { status: 'error', detail: e.message || '查询失败' };
  }
}

(async () => {
  for (const e of touched) {
    const rec = findRecord(e.id);
    if (!rec) {
      report.push({ ...e, result: '错误', detail: '库里找不到该记录 id' });
      continue;
    }

    const beforeCode = rec.institutionCode || '';
    const beforePostal = rec.postalCode || '';
    const details = [];

    // 1) 机构号
    if (e.newCode) {
      if (!/^\d{8}$/.test(e.newCode)) {
        report.push({ ...e, result: '错误', detail: `机构号必须是 8 位数字：${e.newCode}` });
        continue;
      }
      const owner = codeOwner(e.newCode, e.id);
      if (owner) {
        report.push({
          ...e,
          result: '错误',
          detail: `该机构号已被「${owner.postOffice}」占用，未写入`,
        });
        continue;
      }
      if (opts.check11185) {
        const chk = await check11185(e.newCode, e.postOffice);
        details.push(chk.detail);
        if (chk.status === 'conflict') {
          report.push({ ...e, result: '错误', detail: chk.detail + '，未写入' });
          await sleep(120);
          continue;
        }
        await sleep(120);
      }
      rec.institutionCode = e.newCode;
      delete rec.instCodePending;
      details.push(`机构号 ${beforeCode || '空'} → ${e.newCode}`);
    }

    // 2) 邮编
    if (e.newPostal) {
      if (!/^\d{6}$/.test(e.newPostal)) {
        report.push({ ...e, result: '错误', detail: `邮编必须是 6 位数字：${e.newPostal}` });
        continue;
      }
      rec.postalCode = e.newPostal;
      details.push(`邮编 ${beforePostal} → ${e.newPostal}`);
    }

    // 3) 备注
    if (e.addNote) {
      const base = String(rec.notes || '').trim();
      rec.notes = base ? `${base}；${e.addNote}` : e.addNote;
      details.push('备注已追加');
    }

    // 4) 图片改名（机构号变化时）
    if (opts.images && !opts.dryRun && rec.institutionCode !== beforeCode
      && Array.isArray(rec.photos) && rec.photos.length > 0) {
      const r = renameRecordImages(rec, beforeCode, rec.institutionCode);
      if (r.logs.some((l) => l.action !== 'skipped')) {
        imageLogs.push({ recordId: rec.id, postOffice: rec.postOffice, from: beforeCode, to: rec.institutionCode, logs: r.logs });
      }
    }

    report.push({ ...e, result: '已更新', detail: details.join('；') });
  }

  // ---------- 落盘 ----------

  const changed = report.filter((r) => r.result === '已更新').length;
  const failed = report.filter((r) => r.result === '错误').length;

  if (!opts.dryRun && changed > 0) {
    writeJson(opts.out, records);
    if (imageLogs.length) {
      writeJson(path.join(FIX_ROOT, 'image-rename-log.json'), imageLogs);
    }
  }

  const repHead = ['序号', '邮局名称', '记录id', '结果', '原机构号', '填写的机构号', '原邮编', '填写的邮编', '追加备注', '说明'];
  const repRows = report.map((r) => [
    r.no, r.postOffice, r.id, r.result, r.oldCode, r.newCode, r.postal, r.newPostal, r.addNote, r.detail,
  ]);
  const repPath = path.join(FIX_ROOT, 'apply-report.csv');
  fs.writeFileSync(
    repPath,
    '\uFEFF' + [repHead].concat(repRows).map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n',
    'utf8'
  );

  console.log(`填写了 ${touched.length} 行：已更新 ${changed}，错误 ${failed}，未改 ${touched.length - changed - failed}`);
  if (failed) console.log('错误明细见 apply-report.csv');
  console.log(opts.dryRun ? '（dry-run：未写入 JSON、未改图片）' : `已写出 ${opts.out}`);
  if (imageLogs.length) console.log(`图片改名 ${imageLogs.reduce((n, x) => n + x.logs.filter((l) => l.action !== 'skipped').length, 0)} 个`);
  console.log(`报告：${repPath}`);
})();

// ---------- 图片改名（与 fix-instcode.js 同一套幂等逻辑） ----------

function splitRel(rel) {
  const norm = String(rel).replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? { dir: '', base: norm } : { dir: norm.slice(0, idx), base: norm.slice(idx + 1) };
}

function resolveExisting(dir, base) {
  const candidates = [];
  if (dir) {
    candidates.push(path.join(IMAGES_DIR, dir, base));
    candidates.push(path.join(LEGACY_IMAGES_DIR, dir, base));
  }
  candidates.push(path.join(IMAGES_DIR, base));
  candidates.push(path.join(LEGACY_IMAGES_DIR, base));
  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return c; } catch (e) { /* 继续找 */ }
  }
  return null;
}

function renameRecordImages(rec, oldCode, newCode) {
  const logs = [];
  if (!oldCode || !newCode || oldCode === newCode) return { logs };
  const photos = Array.isArray(rec.photos) ? rec.photos.slice() : [];
  const kinds = (rec.photoKinds && typeof rec.photoKinds === 'object') ? rec.photoKinds : null;
  const newKinds = kinds ? {} : null;
  const renamed = new Map();

  for (const rel of photos) {
    const { dir, base } = splitRel(rel);
    if (!base.startsWith(oldCode + '_')) {
      logs.push({ path: rel, action: 'skipped', reason: '文件名不以原机构号开头' });
      if (newKinds && kinds[rel]) newKinds[rel] = kinds[rel];
      continue;
    }
    const newBase = newCode + base.slice(oldCode.length);
    const newRel = (dir ? dir + '/' : '') + newBase;
    const src = resolveExisting(dir, base);
    if (!src) {
      if (resolveExisting(dir, newBase)) {
        renamed.set(rel, newRel);
        logs.push({ path: rel, action: 'already-renamed', to: newRel });
      } else {
        logs.push({ path: rel, action: 'skipped', reason: '文件不存在' });
        if (newKinds && kinds[rel]) newKinds[rel] = kinds[rel];
      }
      continue;
    }
    const dst = path.join(path.dirname(src), newBase);
    if (fs.existsSync(dst)) {
      logs.push({ path: rel, action: 'skipped', reason: `目标已存在: ${newBase}` });
      if (newKinds && kinds[rel]) newKinds[rel] = kinds[rel];
      continue;
    }
    fs.renameSync(src, dst);
    renamed.set(rel, newRel);
    logs.push({ path: rel, action: 'renamed', to: newRel });
  }

  rec.photos = photos.map((p) => renamed.get(p) || p);
  if (newKinds) {
    for (const [oldRel, newRel] of renamed) {
      if (kinds[oldRel]) newKinds[newRel] = kinds[oldRel];
    }
    if (Object.keys(newKinds).length > 0) rec.photoKinds = newKinds;
    else delete rec.photoKinds;
  }

  // 「已停用」标记按路径存，改名后要跟着换键，否则会指向不存在的旧路径
  const stopped = (rec.photoStopped && typeof rec.photoStopped === 'object') ? rec.photoStopped : null;
  if (stopped) {
    const reverse = new Map();
    for (const [oldRel, newRel] of renamed) reverse.set(newRel, oldRel);
    const outStopped = {};
    rec.photos.forEach((p) => {
      if (stopped[p] || stopped[reverse.get(p)]) outStopped[p] = true;
    });
    if (Object.keys(outStopped).length > 0) rec.photoStopped = outStopped;
    else delete rec.photoStopped;
  }
  return { logs };
}
