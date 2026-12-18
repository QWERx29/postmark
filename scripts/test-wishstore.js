#!/usr/bin/env node
/**
 * 愿望清单数据层验证（纯 Node，不需要浏览器）
 * ============================================
 * 覆盖求戳闭环里最容易回归的几条规则：
 *   - 关联字段（mailId / recordId）的清洗：非法 id 一律清空；
 *   - 按网点匹配愿望：省 + 归一化名称 + 县区兼容，名称对不上再退 6 位邮编；
 *   - 邮件进入在途 / 妥收后，待寄愿望自动推进为已寄（不覆盖已有寄出日期）；
 *   - 关联日戳后愿望变已回并补收到日期；
 *   - 批量改状态一次写入；
 *   - 统计：平均回件天数、待寄 / 已寄超期条数；
 *   - 悬空关联清理，以及删除愿望时清掉邮件上的反向引用。
 *
 * 用法: node scripts/test-wishstore.js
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
    _map: map,
  };
}

/** 载入 wishstore.js；MailStore / RecordStore 由用例按需注入 */
function makeContext() {
  const ctx = { console, localStorage: makeLocalStorage() };
  vm.createContext(ctx);
  vm.runInContext(
    fs.readFileSync(path.join(ROOT, 'js/wishstore.js'), 'utf8'),
    ctx,
    { filename: 'js/wishstore.js' }
  );
  return ctx;
}

/** 往上下文里塞参数后执行表达式，结果转成普通对象 */
function run(ctx, code, data) {
  if (data !== undefined) ctx.__data = data;
  return vm.runInContext(code, ctx);
}

function plain(ctx, expr) {
  return JSON.parse(JSON.stringify(run(ctx, expr)));
}

const DAY = 86400000;
function daysAgo(n) {
  return new Date(Date.now() - n * DAY).toISOString();
}

function addWish(ctx, record) {
  return plain(ctx, 'WishStore.add(__data)', record);
}

// ============================================================
// 1. 关联字段清洗 / 匹配
// ============================================================
console.log('\n场景 1  关联字段清洗与网点匹配');
{
  const ctx = makeContext();
  const w = addWish(ctx, {
    id: '"><script>alert(1)</script>',
    province: '北京市',
    city: '北京市',
    district: '东城区',
    name: '东四邮政支局',
    address: '北京市东城区东四北大街 1 号',
    postalCode: '100010',
    status: 'todo',
    mailId: 'x" onmouseover="alert(1)',
    recordId: 'ok-id_1',
  });

  check('非法 id 重新生成', /^[A-Za-z0-9_-]+$/.test(w.id) && w.id !== '"><script>alert(1)</script>', w.id);
  check('非法 mailId 清空', w.mailId === '', JSON.stringify(w.mailId));
  check('合法 recordId 保留', w.recordId === 'ok-id_1', w.recordId);

  const hit = plain(ctx, `WishStore.findMatch({
    province: '北京市', city: '北京市', district: '东城区',
    name: '东四邮政支局（暂停）', postalCode: ''
  })`);
  check('同省 + 同县区 + 名称（去尾部括注）命中', hit && hit.id === w.id);

  const miss = plain(ctx, `WishStore.findMatch({
    province: '北京市', city: '北京市', district: '西城区', name: '东四邮政支局'
  })`);
  check('同省同名但县区不同不命中', miss === null);

  const byPostal = plain(ctx, `WishStore.findMatch({
    province: '北京市', district: '东城区', name: '另一个名字', postalCode: '100010'
  })`);
  check('名称对不上时按邮编兜底', byPostal && byPostal.id === w.id);

  const wrongProvince = plain(ctx, `WishStore.findMatch({
    province: '上海市', name: '东四邮政支局', postalCode: '100010'
  })`);
  check('省份不同不按邮编误配', wrongProvince === null);
}

// ============================================================
// 2. 邮件 / 记录联动与批量状态
// ============================================================
console.log('\n场景 2  邮件状态推进 / 记录关联 / 批量更新');
{
  const ctx = makeContext();
  const w = addWish(ctx, {
    province: '上海市', city: '上海市', district: '黄浦区',
    name: '外滩邮政支局', address: '上海市黄浦区中山东一路 1 号',
    postalCode: '200002', status: 'todo',
  });

  run(ctx, 'WishStore.linkMail(__data.wishId, __data.mailId)', { wishId: w.id, mailId: 'mail-1' });
  let cur = plain(ctx, 'WishStore.getById(__data)', w.id);
  check('linkMail 写入 mailId', cur.mailId === 'mail-1', cur.mailId);

  run(ctx, 'WishStore.applyMailStatus(__data)', {
    id: 'mail-1', status: 'transit', sendDate: '2026-12-01', wishId: w.id,
  });
  cur = plain(ctx, 'WishStore.getById(__data)', w.id);
  check('邮件在途 → 愿望已寄', cur.status === 'sent', cur.status);
  check('寄出日期取邮件发出日期', cur.sendDate === '2026-12-01', cur.sendDate);

  // 再跑一次不覆盖已有寄出日期
  run(ctx, 'WishStore.applyMailStatus(__data)', {
    id: 'mail-1', status: 'delivered', sendDate: '2026-12-09', wishId: w.id,
  });
  cur = plain(ctx, 'WishStore.getById(__data)', w.id);
  check('邮件妥收不覆盖原寄出日期', cur.sendDate === '2026-12-01', cur.sendDate);

  const today = run(ctx, '(() => { const d = new Date(); const p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })()');
  run(ctx, 'WishStore.linkRecord(__data.wishId, __data.recordId)', { wishId: w.id, recordId: 'rec-1' });
  cur = plain(ctx, 'WishStore.getById(__data)', w.id);
  check('关联日戳 → 愿望已回', cur.status === 'replied', cur.status);
  check('收到日期补当天', cur.replyDate === today, `${cur.replyDate} vs ${today}`);
  check('recordId 写入', cur.recordId === 'rec-1', cur.recordId);

  const n = run(ctx, 'WishStore.updateMany([__data.a, __data.b], { status: "abandoned" })', {
    a: w.id,
    b: addWish(ctx, { province: '河北省', name: '测试局', address: 'x', status: 'todo' }).id,
  });
  check('批量更新写入 2 条', n === 2, String(n));
  check('批量更新后的状态', plain(ctx, 'WishStore.countByStatus()').abandoned === 2);
}

// ============================================================
// 3. 统计：平均回件天数与超期
// ============================================================
console.log('\n场景 3  求戳统计与超期');
{
  const ctx = makeContext();
  addWish(ctx, {
    province: '北京市', name: 'A 局', address: 'a', status: 'todo',
    createdAt: daysAgo(40),
  });
  addWish(ctx, {
    province: '上海市', name: 'B 局', address: 'b', status: 'sent',
    sendDate: (() => {
      const d = new Date(Date.now() - 70 * DAY);
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    })(),
  });
  addWish(ctx, {
    province: '河北省', name: 'C 局', address: 'c', status: 'replied',
    sendDate: '2026-01-01', replyDate: '2026-01-11',
  });
  addWish(ctx, {
    province: '河北省', name: 'D 局', address: 'd', status: 'replied',
    sendDate: '2026-02-01', replyDate: '2026-02-05',
  });

  const stats = plain(ctx, 'WishStore.stats()');
  check('总数 4', stats.total === 4, String(stats.total));
  check('待寄超期 1', stats.overdueTodo === 1, String(stats.overdueTodo));
  check('已寄超期 1', stats.overdueSent === 1, String(stats.overdueSent));
  check('平均回件天数 (10+4)/2=7', stats.avgReplyDays === 7, String(stats.avgReplyDays));
  check('回件日期有效条数 2', stats.replyDaysCount === 2, String(stats.replyDaysCount));
  check('回件覆盖 1 个省级行政区', run(ctx, "WishStore.stats().byProvince.get('河北省')") === 2);
}

// ============================================================
// 4. 悬空关联清理 / 删除愿望清反向引用
// ============================================================
console.log('\n场景 4  悬空关联与反向引用');
{
  const ctx = makeContext();
  const mail = { id: 'mail-9', wishId: '', status: 'pending', sendDate: '2026-12-01' };
  ctx.MailStore = {
    getAll: () => [mail],
    getById: (id) => (id === mail.id ? mail : null),
    update: (id, patch) => { Object.assign(mail, patch); return mail; },
  };
  ctx.RecordStore = { getAll: () => [], getById: () => null };

  const w = addWish(ctx, {
    province: '北京市', name: 'E 局', address: 'e', status: 'todo',
    mailId: 'missing-mail', recordId: 'missing-record',
  });

  const fixed = plain(ctx, 'WishStore.reconcile()');
  check('悬空 mailId 被清理', fixed.mail === 1, String(fixed.mail));
  check('悬空 recordId 被清理', fixed.record === 1, String(fixed.record));
  const after = plain(ctx, 'WishStore.getById(__data)', w.id);
  check('清理后两个关联为空', after.mailId === '' && after.recordId === '');

  // 重新挂上真实邮件后删除愿望，邮件上的 wishId 应被清空
  run(ctx, 'WishStore.linkMail(__data.wishId, __data.mailId)', { wishId: w.id, mailId: 'mail-9' });
  mail.wishId = w.id;
  run(ctx, 'WishStore.remove(__data)', w.id);
  check('删除愿望后邮件 wishId 清空', mail.wishId === '', JSON.stringify(mail.wishId));
  check('愿望确实已删除', plain(ctx, 'WishStore.count()') === 0);
}

// ============================================================
// 汇总
// ============================================================
console.log('\n' + '='.repeat(56));
if (failures > 0) {
  console.error(`失败 ${failures} 项`);
  process.exitCode = 1;
} else {
  console.log('全部通过');
}
