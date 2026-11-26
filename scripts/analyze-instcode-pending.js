#!/usr/bin/env node
/**
 * 机构号校正 —— 待核记录分析器
 * =============================
 * 对某一批次里 instCodePending 的记录，按「邮编前 6 位 + 11185 后 2 位」试算新码，
 * 并检查四类冲突：
 *   1. 试算码与原码相同（等于不用改）
 *   2. 批内两条记录试算到同一个码
 *   3. 与已完成批次里「已定值」的码相同
 *   4. 11185 认为该码属于另一个网点
 * 另标注库内其他记录当前占用该码（多为待更正批次的旧码，属暂时冲突）。
 *
 * 用法：node scripts/analyze-instcode-pending.js --batch output/instcode-fix/batch-0701_0900
 *
 * 产物：<batch>/proposed-rule.json、<batch>/proposed-rule.csv
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OrgCode = require(path.join(ROOT, 'orgcode.js'));

const args = process.argv.slice(2);
let batchDir = '';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--batch') batchDir = args[i + 1];
}
if (!batchDir) {
  console.error('用法: node scripts/analyze-instcode-pending.js --batch <批次目录>');
  process.exit(1);
}
batchDir = path.resolve(batchDir);

// ---------- 工具 ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s || '').replace(/\s+/g, '');

/** 简易 CSV 解析（支持引号与转义引号） */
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

// ---------- 读数据 ----------

const records = JSON.parse(fs.readFileSync(path.join(batchDir, 'records.json'), 'utf8'));
const reportRows = parseCsv(fs.readFileSync(path.join(batchDir, 'report.csv'), 'utf8'));
const head = reportRows[0];
const col = (name) => head.indexOf(name);
const byId = {};
for (const r of reportRows.slice(1)) {
  if (!r.length || !r[col('记录id')]) continue;
  byId[r[col('记录id')]] = {
    name: r[col('邮局名称')],
    province: r[col('省')],
    city: r[col('市')],
    district: r[col('县/区')],
    postal: r[col('邮编')],
    old: r[col('旧机构号')],
    note: r[col('说明')] || '',
    addr: r[col('11185地址')] || '',
  };
}

const snapshot = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'output', 'backup', 'autosnapshot-20261125-193742.json'), 'utf8')
);
const allRecords = snapshot.tables.records;

// 已完成批次里「已定值」的码
const decided = new Map();
const fixRoot = path.join(ROOT, 'output', 'instcode-fix');
for (const dirName of fs.readdirSync(fixRoot)) {
  const p = path.join(fixRoot, dirName, 'records.json');
  if (!fs.existsSync(p) || path.resolve(path.dirname(p)) === batchDir) continue;
  for (const r of JSON.parse(fs.readFileSync(p, 'utf8'))) {
    if (r.instCodePending !== true) decided.set(r.institutionCode, r.postOffice);
  }
}

const pending = records
  .filter((r) => r.instCodePending === true)
  .map((r) => ({ id: r.id, ...byId[r.id] }));

// ---------- 试算与检查 ----------

(async () => {
  const proposedCount = new Map();
  for (const x of pending) {
    const m = x.note.match(/(\d{8})/);
    x.real = m ? m[1] : '';
    x.proposed = x.real ? String(x.postal).slice(0, 6) + x.real.slice(6) : '';
    if (x.proposed) {
      if (!proposedCount.has(x.proposed)) proposedCount.set(x.proposed, []);
      proposedCount.get(x.proposed).push(x.name);
    }
  }

  const clean = [];
  const conflict = [];
  const notFound = [];

  for (const x of pending) {
    if (!x.real) { notFound.push(x); continue; }
    const flags = [];

    if (x.proposed === x.old) flags.push('与原码相同');
    const others = (proposedCount.get(x.proposed) || []).filter((n) => n !== x.name);
    if (others.length) flags.push(`批内撞码:${others.join('/')}`);
    if (decided.has(x.proposed) && decided.get(x.proposed) !== x.name) {
      flags.push(`与已定值撞码:${decided.get(x.proposed)}`);
    }
    const holders = allRecords
      .filter((a) => a.id !== x.id && String(a.institutionCode) === x.proposed)
      .map((a) => a.postOffice);
    if (holders.length) flags.push(`库内现存:${holders.join('/')}`);

    let res;
    try { res = await OrgCode.lookupByCode({ orgCode: x.proposed }); } catch (e) { res = { matched: false }; }
    if (res.matched && norm(res.orgName) !== norm(x.name)) flags.push(`11185归:${res.orgName}`);
    await sleep(110);

    x.flags = flags;
    if (flags.length) conflict.push(x); else clean.push(x);
  }

  const out = { batch: path.basename(batchDir), generatedAt: new Date().toISOString(), clean, conflict, notFound };
  fs.writeFileSync(path.join(batchDir, 'proposed-rule.json'), JSON.stringify(out, null, 2), 'utf8');

  const header = ['分类', '邮局', '省', '市', '区', '邮编', '旧机构号', '11185真实码', '按规则试算', '说明', '记录id'];
  const rows = [];
  for (const x of clean) rows.push(['可套用', x.name, x.province, x.city, x.district, x.postal, x.old, x.real, x.proposed, '', x.id]);
  for (const x of conflict) rows.push(['需注意', x.name, x.province, x.city, x.district, x.postal, x.old, x.real, x.proposed, x.flags.join('；'), x.id]);
  for (const x of notFound) rows.push(['无真实码', x.name, x.province, x.city, x.district, x.postal, x.old, '-', '-', x.addr, x.id]);
  const csv = '\uFEFF' + [header].concat(rows).map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  fs.writeFileSync(path.join(batchDir, 'proposed-rule.csv'), csv, 'utf8');

  console.log(`待核 ${pending.length} 条：可套用 ${clean.length}，需注意 ${conflict.length}，无真实码 ${notFound.length}`);
  if (conflict.length) {
    console.log('\n=== 需注意 ===');
    for (const x of conflict) console.log(`${x.name} | ${x.postal} | ${x.old} -> ${x.proposed} | ${x.flags.join('；')}`);
  }
  if (notFound.length) {
    console.log('\n=== 无真实码 ===');
    for (const x of notFound) console.log(`${x.name} | ${x.postal} | ${x.old} | ${x.province}${x.city}${x.district}`);
  }
  console.log(`\n产物: ${path.join(batchDir, 'proposed-rule.csv')}`);
})();
