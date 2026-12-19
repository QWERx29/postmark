const fs = require('fs');
const css = fs.readFileSync('css/style.css', 'utf8');
const noComment = css.replace(/\/\*[\s\S]*?\*\//g, '');

function count(re) { return (noComment.match(re) || []).length; }

// 媒体查询
const media = count(/@media[^{]+/g);
// 断点
const bps = new Set();
let m;
const reBp = /@media[^{]*?\(\s*(?:max|min)-width:\s*(\d+)px/g;
while ((m = reBp.exec(noComment))) bps.add(m[1]);

// hex 颜色（去重 + 出现次数）
const hexes = {};
const reHex = /#[0-9a-fA-F]{3,8}\b/g;
while ((m = reHex.exec(noComment))) {
  const k = m[0].toLowerCase();
  hexes[k] = (hexes[k] || 0) + 1;
}
const hexList = Object.entries(hexes).sort((a, b) => b[1] - a[1]);

// 圆角取值
const radii = new Set();
const reR = /border-radius:\s*([^;}]+)/g;
while ((m = reR.exec(noComment))) radii.add(m[1].trim());

// 字号取值
const fss = {};
const reFs = /font-size:\s*([^;}]+)/g;
while ((m = reFs.exec(noComment))) {
  const k = m[1].trim();
  fss[k] = (fss[k] || 0) + 1;
}
const fsList = Object.entries(fss).sort((a, b) => b[1] - a[1]);

// 阴影
const shadows = count(/box-shadow:\s*(?!none)[^;}]+/g);

console.log('CSS 行数: ' + css.split('\n').length);
console.log('!important: ' + count(/!important/g));
console.log('媒体查询: ' + media + ' 个，断点: ' + [...bps].sort((a, b) => a - b).join('/') + 'px');
console.log('box-shadow: ' + shadows + ' 处');
console.log('hex 颜色: 去重 ' + hexList.length + ' 种，总出现 ' + hexList.reduce((s, x) => s + x[1], 0) + ' 次');
console.log('var(--) 引用: ' + count(/var\(--/g));
console.log('');
console.log('--- 出现最多的 hex ---');
hexList.slice(0, 10).forEach(([k, v]) => console.log('  ' + k + '  ' + v + ' 次'));
console.log('');
console.log('--- border-radius 取值 (' + radii.size + ' 种) ---');
[...radii].forEach(r => console.log('  ' + r));
console.log('');
console.log('--- font-size 取值 (' + fsList.length + ' 种) ---');
fsList.forEach(([k, v]) => console.log('  ' + k + '  ' + v + ' 次'));

// index.html
const html = fs.readFileSync('index.html', 'utf8');
console.log('');
console.log('--- index.html ---');
console.log('行数: ' + html.split('\n').length);
const ids = new Set();
const reId = /\sid="([^"]+)"/g;
while ((m = reId.exec(html))) ids.add(m[1]);
console.log('id 数量: ' + ids.size);
console.log('内联 style 属性: ' + (html.match(/\sstyle="/g) || []).length);
