const fs = require('fs');
const css = fs.readFileSync('css/style.css', 'utf8');
const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
let depth = 0, line = 1, bad = null;
for (let i = 0; i < stripped.length; i++) {
  const ch = stripped[i];
  if (ch === '\n') line++;
  else if (ch === '{') depth++;
  else if (ch === '}') { depth--; if (depth < 0 && !bad) bad = '第 ' + line + ' 行出现多余的 }'; }
}
console.log('括号平衡: ' + (depth === 0 ? 'OK' : '不平衡，剩余深度 ' + depth));
if (bad) console.log(bad);

// 每个规则块内是否还有未闭合的圆括号
const parenBad = [];
let pd = 0;
for (let i = 0; i < stripped.length; i++) {
  if (stripped[i] === '(') pd++;
  else if (stripped[i] === ')') pd--;
  if (pd < 0) { parenBad.push(i); pd = 0; }
}
console.log('圆括号平衡: ' + (pd === 0 && parenBad.length === 0 ? 'OK' : '异常'));
console.log('文件行数: ' + css.split('\n').length);
console.log('文件字节: ' + Buffer.byteLength(css));
