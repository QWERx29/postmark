const fs = require('fs');
const path = require('path');
let src = fs.readFileSync('index.html', 'utf8');
for (const f of fs.readdirSync('js')) if (f.endsWith('.js')) src += '\n' + fs.readFileSync(path.join('js', f), 'utf8');
for (const f of fs.readdirSync('.').filter(f => f.endsWith('.js'))) src += '\n' + fs.readFileSync(f, 'utf8');

// 找所有 `xxx-${` 或 `xxx-' + ` 形式的动态拼接前缀
const dyn = new Set();
let m;
const re1 = /['"`]([a-z][a-z0-9]*(?:-[a-z0-9]+)*)-\$\{/g;
while ((m = re1.exec(src))) dyn.add(m[1]);
const re2 = /['"`]([a-z][a-z0-9]*(?:-[a-z0-9]+)*-)['"`]\s*\+/g;
while ((m = re2.exec(src))) dyn.add(m[1].replace(/-$/, ''));
console.log('=== 动态拼接的类名前缀 ===');
console.log([...dyn].sort().join('\n'));
