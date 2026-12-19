const fs = require('fs');
const path = require('path');
let src = fs.readFileSync('index.html', 'utf8');
for (const f of fs.readdirSync('js')) if (f.endsWith('.js')) src += '\n' + fs.readFileSync(path.join('js', f), 'utf8');
for (const f of fs.readdirSync('.').filter(f => f.endsWith('.js'))) src += '\n' + fs.readFileSync(f, 'utf8');

const css = fs.readFileSync('css/style.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const toolClasses = new Set();
let m; const re = /\.(tool-[a-zA-Z0-9-]+)/g;
while ((m = re.exec(css))) toolClasses.add(m[1]);

const rows = [];
for (const c of [...toolClasses].sort()) {
  const rx = new RegExp('(^|[^A-Za-z0-9_-])' + c.replace(/[-]/g, '\\-') + '($|[^A-Za-z0-9_-])');
  rows.push((rx.test(src) ? 'USED  ' : 'DEAD  ') + c);
}
console.log(rows.join('\n'));
