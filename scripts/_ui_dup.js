const fs = require('fs');
let css = fs.readFileSync('css/style.css', 'utf8');
// 去掉注释
css = css.replace(/\/\*[\s\S]*?\*\//g, '');
// 粗略切分顶层规则
const rules = [];
let depth = 0, start = 0;
for (let i = 0; i < css.length; i++) {
  const ch = css[i];
  if (ch === '{') depth++;
  else if (ch === '}') {
    depth--;
    if (depth === 0) {
      rules.push(css.slice(start, i + 1).trim());
      start = i + 1;
    }
  }
}
const byBody = new Map();
for (const r of rules) {
  const k = r.indexOf('{');
  if (k < 0) continue;
  const sel = r.slice(0, k).trim().replace(/\s+/g, ' ');
  const body = r.slice(k).replace(/\s+/g, ' ').trim();
  if (!byBody.has(body)) byBody.set(body, []);
  byBody.get(body).push(sel);
}
let n = 0;
const out = [];
for (const [body, sels] of byBody) {
  if (sels.length < 2) continue;
  n++;
  out.push('[' + sels.length + '] ' + sels.join('  ||  ') + '\n      ' + body.slice(0, 150));
}
console.log('重复声明块组数: ' + n);
console.log(out.join('\n'));
