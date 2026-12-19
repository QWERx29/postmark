const fs = require('fs');
const path = require('path');
let src = fs.readFileSync('index.html', 'utf8');
for (const f of fs.readdirSync('js')) if (f.endsWith('.js')) src += '\n' + fs.readFileSync(path.join('js', f), 'utf8');
// 根目录的 JS 也一起查（tools.js 等可能被引用）
for (const f of fs.readdirSync('.').filter(f => f.endsWith('.js'))) src += '\n' + fs.readFileSync(f, 'utf8');

const candidates = [
  'is-closed', 'is-delivery', 'is-temporary', 'is-themed',
  'mail-no-link', 'modal-lg', 'nav-group-note', 'nav-note', 'photo-pending',
  'rm-intro', 'tpo-del', 'tpo-time',
  'toast-achievement', 'toast-error',
  'tool-b64-col', 'tool-b64-cols', 'tool-import-errors', 'tool-import-results',
  'tool-progress-bar', 'tool-progress-bar-inner', 'tool-progress-text', 'tool-progress-wrapper',
  'tool-result-grid', 'tool-result-item', 'tool-stat-grid', 'tool-stat-item', 'tool-stat-label', 'tool-stat-value',
  'tier-bronze', 'tier-gold', 'tier-silver',
];
console.log('=== 逐个核对（是否出现在 index.html + js/ + 根 js） ===');
for (const c of candidates) {
  const hits = src.includes(c);
  // 再查是否有动态拼接能生成它
  console.log((hits ? 'USED  ' : 'DEAD  ') + c);
}
