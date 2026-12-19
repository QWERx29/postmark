const fs = require('fs');
const html = fs.readFileSync('index.html', 'utf8');
const cssLines = fs.readFileSync('css/style.css', 'utf8').split('\n');
// 页面容器骨架：247-327 行；页面头部骨架：288-327
const skeleton = cssLines.slice(240, 330).join('\n');

const re = /<([a-z]+)([^>]*\bid="([\w-]+-page)"[^>]*)>/g;
let m;
const pages = [];
while ((m = re.exec(html))) {
  const attrs = m[2];
  const cls = (attrs.match(/class="([^"]*)"/) || [, ''])[1];
  pages.push({ tag: m[1], id: m[3], cls, hidden: /\shidden/.test(attrs) });
}
console.log('页面容器共 ' + pages.length + ' 个：');
pages.forEach(p => {
  const hit = skeleton.includes('#' + p.id + ',') || skeleton.includes('#' + p.id + ' {');
  console.log('  ' + (hit ? '✓' : '✗') + ' #' + p.id + (p.cls ? '  class="' + p.cls + '"' : '') + (p.hidden ? '  [hidden]' : ''));
});

const reH = /<([a-z]+)([^>]*\bid="([\w-]+-header)"[^>]*)>/g;
const heads = [];
while ((m = reH.exec(html))) heads.push(m[3]);
console.log('');
console.log('页面头部共 ' + heads.length + ' 个：');
heads.forEach(id => {
  const hit = skeleton.includes('#' + id + ',') || skeleton.includes('#' + id + ' {');
  console.log('  ' + (hit ? '✓' : '✗') + ' #' + id);
});
