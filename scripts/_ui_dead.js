const fs = require('fs');
const path = require('path');
const css = fs.readFileSync('css/style.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
let src = fs.readFileSync('index.html', 'utf8');
for (const f of fs.readdirSync('js')) if (f.endsWith('.js')) src += '\n' + fs.readFileSync(path.join('js', f), 'utf8');
for (const f of fs.readdirSync('.').filter(f => f.endsWith('.js'))) src += '\n' + fs.readFileSync(f, 'utf8');

const cssClasses = new Set();
let m; const re = /\.([a-zA-Z_][\w-]*)/g;
while ((m = re.exec(css))) cssClasses.add(m[1]);

const dead = [];
for (const c of [...cssClasses].sort()) {
  // 词边界：类名前后不能紧邻字母数字或连字符
  const rx = new RegExp('(^|[^A-Za-z0-9_-])' + c.replace(/[-]/g, '\\-') + '($|[^A-Za-z0-9_-])');
  if (!rx.test(src)) dead.push(c);
}
console.log('=== 完全未被引用的类：' + dead.length + ' / ' + cssClasses.size + ' ===');
console.log(dead.join('\n'));
