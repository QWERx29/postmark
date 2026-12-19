const fs = require('fs');
const file = 'css/style.css';
let css = fs.readFileSync(file, 'utf8');

// 圆角：4/8/12 + 胶囊 + 正圆。2/3/5/6/9/10/14px 这些"半档"归到最近的档。
const map = {
  '2px': 'var(--r-1)',
  '3px': 'var(--r-1)',
  '4px': 'var(--r-1)',
  '5px': 'var(--r-1)',
  '6px': 'var(--r-1)',
  '7px': 'var(--r-2)',
  '8px': 'var(--r-2)',
  '9px': 'var(--r-2)',
  '10px': 'var(--r-2)',
  '12px': 'var(--r-3)',
  '14px': 'var(--r-3)',
  '50%': 'var(--r-circle)',
  '999px': 'var(--r-pill)',
};
let n = 0;
const counts = {};
css = css.replace(/border-radius:\s*([^;}]+)/g, (m, val) => {
  const v = val.trim();
  if (v.startsWith('var(')) return m;
  // 多值（如 "8px 8px 0 0"）逐个换算，保持形状
  const parts = v.split(/\s+/);
  const mapped = parts.map(p => {
    if (map[p]) { counts[p] = (counts[p] || 0) + 1; n++; return map[p]; }
    return p;
  });
  return 'border-radius: ' + mapped.join(' ');
});
console.log('replaced radius values:', n);
console.log(counts);
fs.writeFileSync(file, css);
