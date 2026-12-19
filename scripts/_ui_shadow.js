const fs = require('fs');
const file = 'css/style.css';
let css = fs.readFileSync(file, 'utf8');

// 精确匹配：旧写法 -> token。只替换 box-shadow 的值，不动别处。
const map = [
  // ---- 高度 1：卡片、列表容器、工具栏的贴地阴影 ----
  ['0 1px 4px rgba(0,0,0,.08)', 'var(--shadow-1)'],
  ['0 1px 4px rgba(0, 0, 0, .08)', 'var(--shadow-1)'],
  ['0 1px 4px rgba(0,0,0,.06)', 'var(--shadow-1)'],
  ['0 1px 4px rgba(0, 0, 0, .06)', 'var(--shadow-1)'],
  ['0 1px 4px rgba(0, 0, 0, .05)', 'var(--shadow-1)'],
  ['0 1px 3px rgba(0, 0, 0, .1)', 'var(--shadow-1)'],
  ['0 2px 8px rgba(0,0,0,.15)', 'var(--shadow-1)'],
  ['0 2px 10px rgba(0,0,0,.45)', 'var(--shadow-2)'],
  // ---- 高度 2：悬停抬起、弹层、抽屉、下拉面板 ----
  ['0 4px 12px rgba(0,0,0,.12)', 'var(--shadow-2)'],
  ['0 4px 18px rgba(0,0,0,.18)', 'var(--shadow-2)'],
  ['0 6px 16px rgba(0, 0, 0, .12)', 'var(--shadow-2)'],
  ['0 6px 18px rgba(0,0,0,.12)', 'var(--shadow-2)'],
  ['0 6px 18px rgba(0,0,0,.16)', 'var(--shadow-2)'],
  ['0 6px 18px rgba(0, 0, 0, .08)', 'var(--shadow-2)'],
  ['0 8px 20px rgba(0, 0, 0, .12)', 'var(--shadow-2)'],
  ['0 8px 24px rgba(0,0,0,.14)', 'var(--shadow-2)'],
  ['0 8px 24px rgba(0,0,0,.16)', 'var(--shadow-2)'],
  ['0 8px 24px rgba(0, 0, 0, .16)', 'var(--shadow-2)'],
  ['0 12px 32px rgba(0, 0, 0, .18)', 'var(--shadow-2)'],
  // ---- 高度 3：模态框、报告、全屏浮层 ----
  ['0 20px 60px rgba(0,0,0,.2)', 'var(--shadow-3)'],
  ['0 20px 60px rgba(0, 0, 0, .2)', 'var(--shadow-3)'],
  ['0 20px 60px rgba(0, 0, 0, .5)', 'var(--shadow-3)'],
  ['0 24px 64px rgba(0, 0, 0, .24)', 'var(--shadow-3)'],
  ['0 24px 70px rgba(0, 0, 0, .28)', 'var(--shadow-3)'],
  ['0 24px 70px rgba(0, 0, 0, .65)', 'var(--shadow-3)'],
  ['0 24px 80px rgba(0, 0, 0, .28)', 'var(--shadow-3)'],
  // ---- 焦点环：绿色 2px 外描边，统一成 --focus-ring ----
  ['0 0 0 2px rgba(0,153,26,.1)', 'var(--focus-ring)'],
  ['0 0 0 2px rgba(0,153,26,.12)', 'var(--focus-ring)'],
  ['0 0 0 2px rgba(82, 196, 26, .15)', 'var(--focus-ring)'],
  ['0 0 0 2px rgba(250, 173, 20, .15)', 'var(--focus-ring)'],
];

let total = 0;
for (const [from, to] of map) {
  const needle = 'box-shadow: ' + from;
  const count = css.split(needle).length - 1;
  if (count) {
    css = css.split(needle).join('box-shadow: ' + to);
    total += count;
    console.log('  ' + count + '×  ' + from + '  ->  ' + to);
  }
}
console.log('replaced declarations:', total);

fs.writeFileSync(file, css);
