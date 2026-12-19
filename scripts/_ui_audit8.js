const fs = require('fs');
const path = require('path');
const css = fs.readFileSync('css/style.css', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
let jsAll = '';
for (const f of fs.readdirSync('js')) if (f.endsWith('.js')) jsAll += fs.readFileSync(path.join('js', f), 'utf8');
const all = html + '\n' + jsAll;

console.log('=== 按钮类在 HTML/JS 中的出现次数 ===');
for (const c of ['btn-primary', 'btn-secondary', 'btn-small', 'btn-cancel', 'btn-danger', 'btn-link', 'btn-detail', 'btn-edit', 'btn-del', 'btn-remove', 'btn-move', 'btn-back']) {
  const re = new RegExp(c.replace(/-/g, '\\-'), 'g');
  const n = (all.match(re) || []).length;
  console.log(c.padEnd(16) + n);
}

console.log('\n=== 奇数字号出现位置 ===');
const lines = css.split(/\r?\n/);
const odd = ['9px', '11.5px', '13.5px', '17px', '23px', '26px', '28px', '34px', '.92em', '15px', '18px', '22px'];
lines.forEach((ln, i) => {
  const m = /font-size:\s*([^;}]+)/.exec(ln);
  if (m && odd.includes(m[1].trim())) console.log((i + 1) + '  ' + ln.trim().slice(0, 120));
});

console.log('\n=== z-index 出现位置 ===');
lines.forEach((ln, i) => {
  if (/z-index\s*:/.test(ln)) console.log((i + 1) + '  ' + ln.trim().slice(0, 120));
});
