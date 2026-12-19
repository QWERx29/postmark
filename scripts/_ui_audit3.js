const fs = require('fs');
const path = require('path');

const css = fs.readFileSync('css/style.css', 'utf8');
const noComment = css.replace(/\/\*[\s\S]*?\*\//g, '');

// ---- 1. 只统计顶层（不在 @media / @keyframes 内）的重复选择器 ----
const lines = noComment.split(/\r?\n/);
let depth = 0;
let mediaDepth = -1;
const topRules = []; // {sel, decl, line}
let buf = '';
let startLine = 0;
let selText = '';
lines.forEach((ln, i) => {
  const t = ln.trim();
  if (depth === 0) {
    if (t.endsWith('{')) {
      const sel = t.slice(0, -1).trim();
      if (sel.startsWith('@')) {
        mediaDepth = 0;
        depth = 1;
        buf = '';
        return;
      }
      selText = sel;
      startLine = i + 1;
      buf = '';
      depth = 1;
      return;
    }
    if (t === '}') return;
    return;
  }
  if (mediaDepth === 0) {
    depth += (ln.match(/{/g) || []).length - (ln.match(/}/g) || []).length;
    if (depth === 0) mediaDepth = -1;
    return;
  }
  // inside a top-level rule
  const open = (ln.match(/{/g) || []).length;
  const close = (ln.match(/}/g) || []).length;
  if (open > 0 && depth === 1) {
    // nested at-rule inside rule? unlikely; treat as decl
  }
  buf += t + ' ';
  depth += open - close;
  if (depth === 0) {
    topRules.push({ sel: selText.replace(/\s+/g, ' '), decl: buf.replace(/\s+/g, ' ').trim(), line: startLine });
  }
});

const bySel = new Map();
for (const r of topRules) {
  if (!bySel.has(r.sel)) bySel.set(r.sel, []);
  bySel.get(r.sel).push(r);
}
const dup = [...bySel.entries()].filter(([, v]) => v.length > 1);
console.log('=== 顶层重复选择器：' + dup.length + ' 组（共 ' + topRules.length + ' 条顶层规则）===');
for (const [sel, arr] of dup.sort((a, b) => b[1].length - a[1].length)) {
  const same = arr.every(r => r.decl === arr[0].decl);
  console.log((same ? '[完全相同→可删] ' : '[叠加 ' + arr.length + ' 次] ') + sel + '  @行 ' + arr.map(r => r.line).join(','));
}

// ---- 2. 完全相同的声明块（不同选择器） ----
const declMap = new Map();
for (const r of topRules) {
  if (!r.decl) continue;
  if (!declMap.has(r.decl)) declMap.set(r.decl, []);
  declMap.get(r.decl).push(r.sel);
}
const sameBlock = [...declMap.entries()].filter(([, v]) => v.length > 1).sort((a, b) => b[1].length - a[1].length);
console.log('\n=== 相同声明块（可合并选择器）：' + sameBlock.length + ' 组 ===');
for (const [decl, sels] of sameBlock.slice(0, 25)) {
  console.log('[' + sels.length + '] ' + sels.join(' , ') + '   { ' + decl.slice(0, 70) + ' }');
}
