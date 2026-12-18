#!/usr/bin/env node
/**
 * 记录编辑历史验证（纯 Node，不需要浏览器）
 * ============================================
 * 覆盖：
 *   - 业务字段更新会留一个历史版本，同一状态不重复记；
 *   - 只改 wishId 的关联操作不记历史；
 *   - 恢复历史版本会先记当前状态，恢复后还能撤回；
 *   - 清空历史 / 删除进回收站保留历史 / 彻底删除清历史；
 *   - replaceAll / clear 会清空历史。
 *
 * 用法: node scripts/test-record-history.js
 * 退出码: 0 全部通过 / 1 有失败
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, detail) {
  console.log(`  ${cond ? '✓' : '✗'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!cond) failures++;
}

function makeLocalStorage() {
  const map = new Map();
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
  };
}

function makeContext() {
  const ctx = {
    console,
    localStorage: makeLocalStorage(),
    window: { addEventListener() {} },
  };
  vm.createContext(ctx);
  vm.runInContext(
    fs.readFileSync(path.join(ROOT, 'js/store.js'), 'utf8'),
    ctx,
    { filename: 'js/store.js' }
  );
  return ctx;
}

function run(ctx, code, data) {
  if (data !== undefined) ctx.__data = data;
  return vm.runInContext(code, ctx);
}

function plain(ctx, expr) {
  return JSON.parse(JSON.stringify(run(ctx, expr)));
}

function addRecord(ctx, id) {
  return plain(ctx, 'RecordStore.add(__data)', {
    id,
    province: '北京市',
    city: '北京市',
    district: '东城区',
    postOffice: '测试甲局',
    institutionCode: '10001001',
    postalCode: '100010',
    cancelDate: '2026.01.01.10',
    stamps: [{ number: '1', material: '拨轮' }],
    photos: [],
  });
}

// ============================================================
// 1. 更新留版本 / 同一状态不重复 / wishId 不记
// ============================================================
console.log('\n场景 1  更新快照与跳过规则');
{
  const ctx = makeContext();
  const rec = addRecord(ctx, 'r1');
  check('新增记录不产生历史', plain(ctx, 'RecordStore.getHistory("r1")').length === 0);

  run(ctx, 'RecordStore.update("r1", { notes: "第二版" })');
  let history = plain(ctx, 'RecordStore.getHistory("r1")');
  check('第一次编辑留 1 个版本', history.length === 1, String(history.length));
  check('版本里是编辑前的内容', history[0].data.notes === '', JSON.stringify(history[0].data.notes));

  run(ctx, 'RecordStore.update("r1", { notes: "第二版" })');
  history = plain(ctx, 'RecordStore.getHistory("r1")');
  check('内容没变不重复记', history.length === 1, String(history.length));

  run(ctx, 'RecordStore.update("r1", { cancelDate: "2026.02.02.11" })');
  history = plain(ctx, 'RecordStore.getHistory("r1")');
  check('第二次编辑留 2 个版本', history.length === 2, String(history.length));

  run(ctx, 'RecordStore.update("r1", { wishId: "wish-1" })');
  history = plain(ctx, 'RecordStore.getHistory("r1")');
  check('只改 wishId 不记历史', history.length === 2, String(history.length));
  check('wishId 仍然写入', plain(ctx, 'RecordStore.getById("r1")').wishId === 'wish-1');
}

// ============================================================
// 2. 恢复历史版本
// ============================================================
console.log('\n场景 2  恢复历史版本');
{
  const ctx = makeContext();
  addRecord(ctx, 'r2');
  run(ctx, 'RecordStore.update("r2", { notes: "改过" })');
  run(ctx, 'RecordStore.update("r2", { cancelDate: "2026.03.03.09" })');
  const history = plain(ctx, 'RecordStore.getHistory("r2")');
  const target = history[history.length - 1];       // 最早：初始状态
  const restored = plain(ctx, 'RecordStore.restoreVersion("r2", __data)', target.at);
  check('恢复返回记录', Boolean(restored));
  check('备注恢复为空', restored.notes === '', JSON.stringify(restored.notes));
  check('盖销日期恢复为初始值', restored.cancelDate === '2026.01.01.10', restored.cancelDate);
  const after = plain(ctx, 'RecordStore.getHistory("r2")');
  check('恢复前状态也记入历史', after.some(e => e.action === 'restore'), String(after.length));
  check('恢复后仍保留 id', restored.id === 'r2');
}

// ============================================================
// 3. 清空历史 / 回收站 / 整表替换
// ============================================================
console.log('\n场景 3  清理时机');
{
  const ctx = makeContext();
  addRecord(ctx, 'r3');
  run(ctx, 'RecordStore.update("r3", { notes: "x" })');
  check('清空前有历史', plain(ctx, 'RecordStore.getHistory("r3")').length === 1);
  run(ctx, 'RecordStore.clearHistory("r3")');
  check('clearHistory 清空', plain(ctx, 'RecordStore.getHistory("r3")').length === 0);

  run(ctx, 'RecordStore.update("r3", { notes: "y" })');
  run(ctx, 'RecordStore.delete("r3")');
  check('删除进回收站保留历史', plain(ctx, 'RecordStore.getHistory("r3")').length === 1);
  run(ctx, 'RecordStore.purgeTrash("r3")');
  check('彻底删除清历史', plain(ctx, 'RecordStore.getHistory("r3")').length === 0);

  addRecord(ctx, 'r4');
  run(ctx, 'RecordStore.update("r4", { notes: "z" })');
  run(ctx, 'RecordStore.replaceAll([])');
  check('replaceAll 清空历史', plain(ctx, 'RecordStore.getHistory("r4")').length === 0);

  addRecord(ctx, 'r5');
  run(ctx, 'RecordStore.update("r5", { notes: "w" })');
  run(ctx, 'RecordStore.clear()');
  check('clear 清空历史', plain(ctx, 'RecordStore.getHistory("r5")').length === 0);
}

console.log('\n' + '='.repeat(56));
if (failures > 0) {
  console.error(`失败 ${failures} 项`);
  process.exitCode = 1;
} else {
  console.log('全部通过');
}
