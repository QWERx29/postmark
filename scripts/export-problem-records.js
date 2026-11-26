#!/usr/bin/env node
/**
 * 导出「问题记录」校正模板
 * ==========================
 * 从 all-records.json + 各批次 report.csv / decisions.json 汇总出所有存在偏差的记录，
 * 输出一张可直接回填的 CSV：
 *
 *   校正后机构号   —— 你填；留空表示不改
 *   校正后邮编     —— 你填；留空表示不改
 *   追加备注       —— 你填；会以「；」追加到记录备注后
 *
 * 填完用 scripts/apply-problem-fixes.js 写回，会生成新的 all-records.json。
 *
 * 用法：node scripts/export-problem-records.js [--out output/instcode-fix/problem-records.csv]
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FIX_ROOT = path.join(ROOT, 'output', 'instcode-fix');
const ALL_PATH = path.join(FIX_ROOT, 'all-records.json');
const SNAPSHOT_PATH = path.join(ROOT, 'output', 'backup', 'autosnapshot-20261125-193742.json');

const args = process.argv.slice(2);
let outPath = path.join(FIX_ROOT, 'problem-records.csv');
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out') outPath = path.resolve(args[i + 1]);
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

/** 分类排序权重：需要人工定值的排前面 */
const CATEGORY_ORDER = ['待核', '现码≠11185码', '前缀≠邮编', '已撤销保留原码', '邮编改动', '回收站（未校正）'];

function categoryRank(cats) {
  let best = CATEGORY_ORDER.length;
  for (const c of cats.split('+')) {
    const i = CATEGORY_ORDER.indexOf(c);
    if (i >= 0 && i < best) best = i;
  }
  return best;
}

// ---------- 读数据 ----------

const all = JSON.parse(fs.readFileSync(ALL_PATH, 'utf8'));
const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8'));
const original = new Map(snapshot.tables.records.map((r) => [r.id, r]));

// 批次归属与报告说明
const batchOf = new Map();
const noteOf = new Map();
for (const dirName of fs.readdirSync(FIX_ROOT).filter((d) => d.startsWith('batch-')).sort()) {
  const p = path.join(FIX_ROOT, dirName, 'report.csv');
  if (!fs.existsSync(p)) continue;
  const rows = parseCsv(fs.readFileSync(p, 'utf8'));
  if (!rows.length) continue;
  const head = rows[0];
  const ci = head.indexOf('记录id');
  const ni = head.indexOf('说明');
  for (const row of rows.slice(1)) {
    if (!row.length || !row[ci]) continue;
    batchOf.set(row[ci], dirName);
    noteOf.set(row[ci], row[ni] || '');
  }
}

// 人工决定
const decisionOf = new Map();
for (const dirName of fs.readdirSync(FIX_ROOT).filter((d) => d.startsWith('batch-'))) {
  const p = path.join(FIX_ROOT, dirName, 'decisions.json');
  if (!fs.existsSync(p)) continue;
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  for (const [id, v] of Object.entries(data)) {
    if (!id.startsWith('_')) decisionOf.set(id, v);
  }
}

/** 记录对应的 11185 真实机构号（从决定 / 报告说明里取） */
function realCodeOf(id) {
  const dec = decisionOf.get(id);
  const text = (dec && dec.note) ? dec.note : (noteOf.get(id) || '');
  const m = text.match(/11185 机构号\s*(\d{8})/)
    || text.match(/真实码\s*(\d{8})/)
    || text.match(/采用真实码\s*(\d{8})/);
  return m ? m[1] : '';
}

// ---------- 汇总 ----------

const rows = [];
for (const rec of all) {
  const orig = original.get(rec.id);
  if (!orig) continue;
  const cats = [];
  const real = realCodeOf(rec.id);

  if (rec.instCodePending === true) cats.push('待核');
  else if (real && rec.institutionCode !== real) cats.push('现码≠11185码');

  if (rec.instCodePending !== true
    && /^\d{8}$/.test(rec.institutionCode)
    && rec.institutionCode.slice(0, 6) !== String(rec.postalCode)) {
    cats.push('前缀≠邮编');
  }
  if (String(rec.postalCode) !== String(orig.postalCode)) cats.push('邮编改动');
  if (orig.status === 'closed' && rec.institutionCode === orig.institutionCode) cats.push('已撤销保留原码');

  if (cats.length === 0) continue;

  rows.push({
    category: cats.join('+'),
    batch: batchOf.get(rec.id) || '',
    province: rec.province || '',
    city: rec.city || '',
    district: rec.district || '',
    postOffice: rec.postOffice || '',
    postalCode: rec.postalCode || '',
    originalCode: orig.institutionCode || '',
    currentCode: rec.institutionCode || '',
    realCode: real || '',
    status: orig.status || '',
    note: noteOf.get(rec.id) || '',
    notes: rec.notes || '',
    id: rec.id,
  });
}

// 回收站
for (const t of (snapshot.tables.trash || [])) {
  rows.push({
    category: '回收站（未校正）',
    batch: '',
    province: t.province || '',
    city: t.city || '',
    district: t.district || '',
    postOffice: t.postOffice || '',
    postalCode: t.postalCode || '',
    originalCode: t.institutionCode || '',
    currentCode: t.institutionCode || '',
    realCode: '',
    status: '',
    note: '回收站记录未做校正，机构号仍是旧值',
    notes: t.notes || '',
    id: t.id,
  });
}

// 排序：需定值的在前，其次按省市
rows.sort((a, b) => {
  const ra = categoryRank(a.category);
  const rb = categoryRank(b.category);
  if (ra !== rb) return ra - rb;
  return [a.province, a.city, a.district, a.postOffice].join('|')
    .localeCompare([b.province, b.city, b.district, b.postOffice].join('|'), 'zh-CN');
});

// ---------- 输出 ----------

const header = [
  '序号',
  '分类',
  '省', '市', '区', '邮局名称', '邮编',
  '原机构号', '现机构号', '11185机构号',
  '校正后机构号', '校正后邮编', '追加备注',
  '处理说明', '现有备注',
  '批次', '记录id',
];

const out = [header];
rows.forEach((r, i) => {
  out.push([
    i + 1,
    r.category,
    r.province, r.city, r.district, r.postOffice, r.postalCode,
    r.originalCode, r.currentCode, r.realCode,
    '', '', '',
    r.note, r.notes,
    r.batch, r.id,
  ]);
});

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(
  outPath,
  '\uFEFF' + out.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n',
  'utf8'
);

const byCat = {};
for (const r of rows) for (const c of r.category.split('+')) byCat[c] = (byCat[c] || 0) + 1;
console.log(`已导出 ${rows.length} 行 -> ${outPath}`);
console.log('分类统计：', JSON.stringify(byCat));
console.log('待填列：校正后机构号 / 校正后邮编 / 追加备注（留空 = 不改）');
