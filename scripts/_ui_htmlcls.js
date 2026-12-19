const fs = require('fs');
const html = fs.readFileSync('index.html', 'utf8');
const counts = new Map();
const re = /class="([^"]+)"/g;
let m;
while ((m = re.exec(html))) {
  for (const c of m[1].split(/\s+/)) {
    if (!c || c.includes('${')) continue;
    counts.set(c, (counts.get(c) || 0) + 1);
  }
}
const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]);
console.log('HTML 中出现的类名总数: ' + rows.length);
console.log(rows.slice(0, 120).map(([c, n]) => String(n).padStart(4) + '  ' + c).join('\n'));
