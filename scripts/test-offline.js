#!/usr/bin/env node
/**
 * 离线测试聚合入口
 * ================
 * 用法:
 *   npm test
 *   npm run test:offline
 *   node scripts/test-offline.js                # 跑全部离线用例
 *   node scripts/test-offline.js test-server    # 只跑名字包含 test-server 的用例
 *   node scripts/test-offline.js --list         # 只列清单
 *
 * 只包含不联网、不依赖 Electron 的用例。带浏览器的（test-image-core /
 * test-image-e2e / smoke-app-page / verify-idb-storage）不在这里，
 * 需要本机装有 Chrome 或 Edge，按 README 里的单条命令跑。
 */
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

const TESTS = [
  ['smoke-crawler.js', '爬虫引擎冒烟（解析 / GBK / 对比 / 回写 / base_old）'],
  ['test-crawler-concurrency.js', '邮管局省份并发与取消'],
  ['test-compare-base-old.js', '对比逻辑与 base_old 归档'],
  ['test-intelligent-compare.js', '智能判别子系统'],
  ['test-server.js', 'server.js 回归（静态路由 / 路径穿越 / 图片接口）'],
  ['test-server-routes.js', '主进程 HTTP 路由'],
  ['test-report-modal.js', '报告弹窗渲染与日志折叠'],
  ['test-poref-idb.js', 'PO 参考库 IndexedDB 化'],
  ['test-stats-panel.js', '首页统计面板'],
  ['test-wishstore.js', '愿望清单数据层（关联 / 匹配 / 统计）'],
  ['test-record-history.js', '记录编辑历史（快照 / 恢复 / 清理）'],
  ['test-image-export.js', '图片落盘接口'],
  ['test-postal-crawl.js', '港澳台采集器纯函数'],
];

const args = process.argv.slice(2);
const listOnly = args.includes('--list');
const filters = args.filter((a) => !a.startsWith('--'));

function selected() {
  if (filters.length === 0) return TESTS;
  return TESTS.filter(([file]) => filters.some((f) => file.includes(f)));
}

const suite = selected();

if (listOnly) {
  suite.forEach(([file, desc]) => console.log(`  ${file.padEnd(34)} ${desc}`));
  process.exit(0);
}

if (suite.length === 0) {
  console.error('没有匹配的用例。可用 --list 查看清单。');
  process.exit(2);
}

console.log('='.repeat(64));
console.log(` 离线测试 — 共 ${suite.length} 项`);
console.log('='.repeat(64));

const failed = [];
const missing = [];
const startedAt = Date.now();

for (const [file, desc] of suite) {
  const script = path.join(__dirname, file);
  console.log(`\n▶ ${file} — ${desc}`);
  if (!fs.existsSync(script)) {
    console.error(`  [跳过] 文件不存在: ${script}`);
    missing.push(file);
    continue;
  }
  const started = Date.now();
  const result = spawnSync(process.execPath, [script], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  const ms = Date.now() - started;
  if (result.error) {
    console.error(`  [失败] 无法启动: ${result.error.message}`);
    failed.push(file);
  } else if (result.status !== 0) {
    console.error(`  [失败] 退出码 ${result.status}（${ms} ms）`);
    failed.push(file);
  } else {
    console.log(`  [通过] ${ms} ms`);
  }
}

const totalMs = Date.now() - startedAt;
console.log('\n' + '='.repeat(64));
if (missing.length) console.log(` 缺失脚本: ${missing.join(', ')}`);
if (failed.length) {
  console.error(` 失败 ${failed.length} / ${suite.length}: ${failed.join(', ')}`);
  console.error(` 总耗时 ${(totalMs / 1000).toFixed(1)} s`);
  process.exitCode = 1;
} else {
  console.log(` 全部通过（${suite.length} 项，${(totalMs / 1000).toFixed(1)} s）`);
}
