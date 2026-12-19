const fs = require('fs');
const css = fs.readFileSync('css/style.css', 'utf8');

function count(re, label) {
  const m = css.match(re) || [];
  const map = new Map();
  for (const x of m) {
    const k = x.toLowerCase();
    map.set(k, (map.get(k) || 0) + 1);
  }
  const arr = [...map.entries()].sort((a, b) => b[1] - a[1]);
  console.log('\n=== ' + label + ' (unique ' + arr.length + ', total ' + m.length + ') ===');
  console.log(arr.map(([k, v]) => v + '\t' + k).join('\n'));
}

count(/#[0-9a-f]{3,8}\b/gi, 'hex colors');
count(/font-size:\s*[^;}]+/gi, 'font-size');
count(/border-radius:\s*[^;}]+/gi, 'border-radius');
count(/box-shadow:\s*[^;}]+/gi, 'box-shadow');
count(/z-index:\s*[^;}]+/gi, 'z-index');
count(/padding:\s*[^;}]+/gi, 'padding');
