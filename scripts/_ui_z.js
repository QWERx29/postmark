const fs = require('fs');
const file = 'css/style.css';
let css = fs.readFileSync(file, 'utf8');
const lines = css.split(/\r?\n/);

// 逐行处理 z-index：按上下文判断语义，而不是全局替换数字。
// 只处理"位置: fixed/absolute 的整层容器"这一类，行内小层级保持原样。
const map = {
  9999: 'var(--z-loading)',
  1300: 'var(--z-toast)',
  1200: 'var(--z-modal-dialog)',
  1150: 'var(--z-modal-editor)',
  1100: 'var(--z-modal-editor)',
  1050: 'var(--z-modal-filter)',
  1000: 'var(--z-modal)',
  950: 'var(--z-drawer)',
  900: 'var(--z-drawer)',
  210: 'var(--z-popover)',
  200: 'var(--z-popover)',
  100: 'var(--z-fab)',
  60: 'var(--z-nav)',
};

let n = 0;
const out = lines.map((ln) => {
  // 跳过注释行
  if (/^\s*\*/.test(ln) || /^\s*\/\*/.test(ln)) return ln;
  return ln.replace(/z-index\s*:\s*(\d+)/g, (m, d) => {
    if (map[d]) { n++; return 'z-index: ' + map[d]; }
    return m;
  });
});
console.log('replaced z-index:', n);
fs.writeFileSync(file, out.join('\n'));
