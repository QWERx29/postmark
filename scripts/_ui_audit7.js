const fs = require('fs');
const html = fs.readFileSync('index.html', 'utf8');
const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m => m[1]);
console.log('=== index.html script tags (' + scripts.length + ') ===');
console.log(scripts.join('\n'));

const links = [...html.matchAll(/<link[^>]*href="([^"]+)"/g)].map(m => m[1]);
console.log('\n=== link tags ===');
console.log(links.join('\n'));

// who references root-level modules
const files = ['server.js', 'launch.js', 'main.js', 'preload.js', 'doctor.js'];
const targets = ['crawler-engine', 'crawler-match', 'crawler-intelligent', 'crawler-cities', 'uprins', 'csv-compare', 'img-export', 'zip-lite', 'backup', 'orgcode'];
const all = files.map(f => ({ f, src: fs.readFileSync(f, 'utf8') }));
for (const t of targets) {
  const hits = all.filter(o => o.src.includes("'" + t + "'") || o.src.includes('"' + t + '"') || o.src.includes('./' + t)).map(o => o.f);
  const inHtml = scripts.some(s => s.includes(t));
  console.log(t.padEnd(22) + ' html=' + (inHtml ? 'Y' : 'n') + '  node=' + (hits.join(',') || '-'));
}
