const fs = require('fs');
const path = require('path');

const css = fs.readFileSync('css/style.css', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
const jsFiles = fs.readdirSync('js').filter(f => f.endsWith('.js'));
let jsAll = '';
for (const f of jsFiles) jsAll += fs.readFileSync(path.join('js', f), 'utf8');
for (const f of fs.readdirSync('.').filter(f => f.endsWith('.js'))) jsAll += fs.readFileSync(f, 'utf8');

// strip comments from CSS
const cssNoComment = css.replace(/\/\*[\s\S]*?\*\//g, '');

// ---- 1. selectors defined more than once ----
const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
const selectorDecls = new Map();
let m;
while ((m = ruleRe.exec(cssNoComment))) {
  const sel = m[1].trim().replace(/\s+/g, ' ');
  if (!sel || sel.startsWith('@')) continue;
  if (!selectorDecls.has(sel)) selectorDecls.set(sel, []);
  selectorDecls.get(sel).push(m[2].replace(/\s+/g, ' ').trim());
}
const dupSelectors = [...selectorDecls.entries()].filter(([, v]) => v.length > 1);
console.log('=== 重复选择器：' + dupSelectors.length + ' 组 ===');
for (const [sel, decls] of dupSelectors.sort((a, b) => b[1].length - a[1].length).slice(0, 60)) {
  const identical = decls.every(d => d === decls[0]);
  console.log((identical ? '[完全相同] ' : '[有差异 ' + decls.length + ' 次] ') + sel);
}

// ---- 2. class usage ----
const cssClasses = new Set();
const classRe = /\.([a-zA-Z_][\w-]*)/g;
let cm;
while ((cm = classRe.exec(cssNoComment))) cssClasses.add(cm[1]);

function usedIn(src) {
  const set = new Set();
  let x;
  const re1 = /class\s*=\s*"([^"]*)"/g;
  while ((x = re1.exec(src))) for (const c of x[1].split(/\s+/)) if (c) set.add(c);
  const re2 = /class\s*=\s*'([^']*)'/g;
  while ((x = re2.exec(src))) for (const c of x[1].split(/\s+/)) if (c) set.add(c);
  const re3 = /classList\.(?:add|remove|toggle|contains)\(([^)]*)\)/g;
  while ((x = re3.exec(src))) for (const q of x[1].match(/['"`]([^'"`]+)['"`]/g) || []) set.add(q.slice(1, -1));
  const re4 = /className\s*=\s*['"`]([^'"`]*)['"`]/g;
  while ((x = re4.exec(src))) for (const c of x[1].split(/\s+/)) if (c) set.add(c);
  const re5 = /class=\\?"([^"\\]*)/g;
  while ((x = re5.exec(src))) for (const c of x[1].split(/\s+/)) if (c) set.add(c);
  return set;
}
const used = new Set([...usedIn(html), ...usedIn(jsAll)]);
const unused = [...cssClasses].filter(c => !used.has(c)).sort();
console.log('\n=== CSS 中定义但 HTML/JS 未引用的类：' + unused.length + ' / ' + cssClasses.size + ' ===');
console.log(unused.join(' '));

// ---- 3. button-ish classes ----
const btnClasses = [...cssClasses].filter(c => /btn|button/.test(c)).sort();
console.log('\n=== 按钮类：' + btnClasses.length + ' ===');
console.log(btnClasses.join(' '));
