const fs = require('fs');
const path = require('path');
const css = fs.readFileSync('css/style.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
let src = fs.readFileSync('index.html', 'utf8');
for (const f of fs.readdirSync('js')) if (f.endsWith('.js')) src += fs.readFileSync(path.join('js', f), 'utf8');
for (const f of fs.readdirSync('.').filter(f => f.endsWith('.js'))) src += fs.readFileSync(f, 'utf8');

const cssClasses = new Set();
let m; const re = /\.([a-zA-Z_][\w-]*)/g;
while ((m = re.exec(css))) cssClasses.add(m[1]);

// 更宽松的用法检测：类名以任何形式出现在 HTML/JS 字符串里
const candidates = [...cssClasses].filter(c => !src.includes(c)).sort();
console.log('=== 类名在 HTML/JS 中完全找不到的：' + candidates.length + ' ===');
console.log(candidates.join(' '));
