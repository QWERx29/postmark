const fs = require('fs');
const file = 'css/style.css';
let css = fs.readFileSync(file, 'utf8');

// 字号：统一到 12 档。11.5/13.5/.92em 等半档归到最近的一档。
const map = {
  '9px': 'var(--fs-2xs)',
  '10px': 'var(--fs-2xs)',
  '11px': 'var(--fs-xs)',
  '11.5px': 'var(--fs-xs)',
  '12px': 'var(--fs-sm)',
  '13px': 'var(--fs-md)',
  '13.5px': 'var(--fs-md)',
  '14px': 'var(--fs-lg)',
  '15px': 'var(--fs-xl)',
  '16px': 'var(--fs-2xl)',
  '17px': 'var(--fs-3xl)',
  '18px': 'var(--fs-3xl)',
  '20px': 'var(--fs-4xl)',
  '22px': 'var(--fs-5xl)',
  '23px': 'var(--fs-5xl)',
  '24px': 'var(--fs-6xl)',
  '26px': 'var(--fs-6xl)',
  '28px': 'var(--fs-6xl)',
  '34px': 'var(--fs-num)',
  '.92em': 'var(--fs-sm)',
};
const counts = {};
let n = 0;
css = css.replace(/font-size:\s*([^;}]+)/g, (m, val) => {
  const v = val.trim();
  if (v.startsWith('var(')) return m;
  if (map[v]) { counts[v] = (counts[v] || 0) + 1; n++; return 'font-size: ' + map[v]; }
  return m;
});
console.log('replaced font-size:', n);
console.log(counts);
fs.writeFileSync(file, css);

// 校验：还有哪些非 var 的字号
const left = [...css.matchAll(/font-size:\s*([^;}]+)/g)].map(x => x[1].trim()).filter(v => !v.startsWith('var('));
console.log('remaining non-token font-size:', [...new Set(left)]);
