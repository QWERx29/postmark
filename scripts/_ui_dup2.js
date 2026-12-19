const fs = require('fs');
let css = fs.readFileSync('css/style.css', 'utf8');
const noComment = css.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [];
let depth = 0, start = 0;
for (let i = 0; i < noComment.length; i++) {
  const ch = noComment[i];
  if (ch === '{') depth++;
  else if (ch === '}') { depth--; if (depth === 0) { rules.push(noComment.slice(start, i + 1).trim()); start = i + 1; } }
}
// 完全相同的「选择器 + 声明」整条规则重复
const seen = new Map();
const dupExact = [];
for (const r of rules) {
  const k = r.replace(/\s+/g, ' ');
  if (seen.has(k)) dupExact.push(k.slice(0, 160));
  else seen.set(k, true);
}
console.log('整条规则完全重复: ' + dupExact.length);
console.log(dupExact.join('\n'));

// 同一选择器出现多次（非媒体查询内）
const selCount = new Map();
for (const r of rules) {
  const k = r.indexOf('{');
  if (k < 0) continue;
  const sel = r.slice(0, k).trim().replace(/\s+/g, ' ');
  selCount.set(sel, (selCount.get(sel) || 0) + 1);
}
const dupSel = [...selCount.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
console.log('\n同一选择器重复出现: ' + dupSel.length + ' 组');
console.log(dupSel.slice(0, 40).map(([s, n]) => n + 'x  ' + s.slice(0, 110)).join('\n'));
