const fs = require('fs');
const path = require('path');

const tracked = new Set(fs.readFileSync('scripts/_tracked.txt', 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean));
console.log('git tracked files:', tracked.size);

const rootJs = fs.readdirSync('.').filter(f => f.endsWith('.js'));
const subJs = fs.readdirSync('js').filter(f => f.endsWith('.js'));
const both = rootJs.filter(f => subJs.includes(f));
console.log('\n=== 根目录与 js/ 同名文件 ===');
for (const f of both) {
  const a = fs.readFileSync(f, 'utf8');
  const b = fs.readFileSync(path.join('js', f), 'utf8');
  console.log(f + '  root=' + a.length + '  js/=' + b.length + '  ' + (a === b ? '完全相同' : '不同'));
}

const html = fs.readFileSync('index.html', 'utf8');
const pkg = fs.readFileSync('package.json', 'utf8');
console.log('\n=== 根目录 js ===');
for (const f of rootJs) {
  console.log((html.includes(f) ? 'HTML' : '    ') + ' ' + (pkg.includes(f) ? 'PKG' : '    ') + ' ' + (tracked.has(f) ? 'GIT' : '---') + '  ' + f);
}
console.log('\n=== python ===');
for (const f of fs.readdirSync('.').filter(f => f.endsWith('.py'))) {
  console.log((html.includes(f) || pkg.includes(f) ? 'REF' : '   ') + ' ' + (tracked.has(f) ? 'GIT' : '---') + '  ' + f);
}
