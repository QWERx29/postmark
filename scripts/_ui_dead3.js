const fs = require('fs');
const path = require('path');
let src = fs.readFileSync('index.html', 'utf8');
for (const f of fs.readdirSync('js')) if (f.endsWith('.js')) src += '\n' + fs.readFileSync(path.join('js', f), 'utf8');
for (const f of fs.readdirSync('.').filter(f => f.endsWith('.js'))) src += '\n' + fs.readFileSync(f, 'utf8');
// 测试脚本里对类名的断言也算"引用"
for (const f of fs.readdirSync('scripts')) if (f.endsWith('.js') && !f.startsWith('_ui_')) src += '\n' + fs.readFileSync(path.join('scripts', f), 'utf8');

// 动态前缀：`prefix-${` 或 `prefix-' +`
const dynPrefixes = new Set();
let m;
const re1 = /['"`]([a-z][a-z0-9]*(?:-[a-z0-9]+)*)-\$\{/g;
while ((m = re1.exec(src))) dynPrefixes.add(m[1]);
const re2 = /['"`]([a-z][a-z0-9]*(?:-[a-z0-9]+)*-)['"`]\s*\+/g;
while ((m = re2.exec(src))) dynPrefixes.add(m[1].replace(/-$/, ''));

// 也把 CSS 里的通用前缀算进去：.rec-status-tag.is-* 说明 is- 是动态的
const css = fs.readFileSync('css/style.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const cssClasses = new Set();
const re3 = /\.([a-zA-Z_][\w-]*)/g;
while ((m = re3.exec(css))) cssClasses.add(m[1]);

function isDynamic(cls) {
  for (const p of dynPrefixes) {
    if (cls.startsWith(p + '-') || cls === p) return p;
  }
  return null;
}

const dead = [];
const dyn = [];
for (const c of [...cssClasses].sort()) {
  const rx = new RegExp('(^|[^A-Za-z0-9_-])' + c.replace(/[-]/g, '\\-') + '($|[^A-Za-z0-9_-])');
  if (rx.test(src)) continue;          // 字面出现
  const p = isDynamic(c);
  if (p) { dyn.push(c + '   (动态前缀: ' + p + ')'); continue; }
  dead.push(c);
}
console.log('=== 动态生成（保留）：' + dyn.length + ' ===');
console.log(dyn.join('\n'));
console.log('\n=== 确认无引用的类：' + dead.length + ' ===');
console.log(dead.join('\n'));
