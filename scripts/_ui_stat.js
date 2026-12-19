const fs = require('fs');
const path = require('path');
const css = fs.readFileSync('css/style.css', 'utf8');
const noComment = css.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [];
let depth = 0, start = 0;
for (let i = 0; i < noComment.length; i++) {
  if (noComment[i] === '{') depth++;
  else if (noComment[i] === '}') { depth--; if (depth === 0) { rules.push(noComment.slice(start, i + 1).trim()); start = i + 1; } }
}
// 只统计顶层规则（不含 @media 内部）
const top = rules.filter(r => !r.startsWith('@'));
const classes = new Set();
let m;
const re = /\.([a-zA-Z_][\w-]*)/g;
while ((m = re.exec(noComment))) classes.add(m[1]);
const hexes = new Set();
const reHex = /#[0-9a-fA-F]{3,8}\b/g;
while ((m = reHex.exec(noComment))) hexes.add(m[0].toLowerCase());

const stat = {
  '文件行数': css.split('\n').length,
  '文件字节': Buffer.byteLength(css),
  '顶层规则数': top.length,
  '总规则数(含媒体查询)': rules.length,
  'CSS 类名总数': classes.size,
  '硬编码 hex 色值种类': hexes.size,
  'var(--...) 引用次数': (noComment.match(/var\(--/g) || []).length,
};
for (const [k, v] of Object.entries(stat)) console.log(k + ': ' + v);

// 还有多少硬编码 font-size / border-radius / z-index
const fsBad = (noComment.match(/font-size:\s*\d/g) || []).length;
const rBad = (noComment.match(/border-radius:\s*\d/g) || []).length;
const zBad = (noComment.match(/z-index:\s*\d/g) || []).length;
const shadowBad = (noComment.match(/box-shadow:\s*0/g) || []).length;
console.log('未 token 化的 font-size: ' + fsBad);
console.log('未 token 化的 border-radius: ' + rBad);
console.log('未 token 化的 z-index: ' + zBad);
console.log('未 token 化的 box-shadow: ' + shadowBad);
