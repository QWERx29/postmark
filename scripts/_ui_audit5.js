const fs = require('fs');
const css = fs.readFileSync('css/style.css', 'utf8');
const noComment = css.replace(/\/\*[\s\S]*?\*\//g, '');
const lines = noComment.split(/\r?\n/);

// find all top-level rules matching a name pattern
function findRules(pattern) {
  const out = [];
  let depth = 0, selText = '', startLine = 0, buf = '', inAt = false;
  lines.forEach((ln, i) => {
    const t = ln.trim();
    if (depth === 0) {
      if (t.endsWith('{')) {
        const sel = t.slice(0, -1).trim();
        if (sel.startsWith('@')) { inAt = true; depth = 1; return; }
        selText = sel; startLine = i + 1; buf = ''; depth = 1; return;
      }
      return;
    }
    if (inAt) {
      depth += (ln.match(/{/g) || []).length - (ln.match(/}/g) || []).length;
      if (depth === 0) inAt = false;
      return;
    }
    buf += ' ' + t;
    depth += (ln.match(/{/g) || []).length - (ln.match(/}/g) || []).length;
    if (depth === 0) {
      if (pattern.test(selText)) out.push({ sel: selText, decl: buf.replace(/\s+/g, ' ').trim(), line: startLine });
      selText = ''; buf = '';
    }
  });
  return out;
}

const groups = {
  'btn': /(^|[\s,])\.btn/,
  'card': /\.card/,
  'table': /table|tbody|thead/,
  'form': /\.form-/,
  'tag/badge/chip': /\.(tag|badge|chip|pill)/,
  'page header': /-header\b/,
  'empty': /empty/,
  'toast': /toast/,
  'modal': /modal-overlay|\.modal-container/,
};
for (const [label, re] of Object.entries(groups)) {
  const rs = findRules(re);
  console.log('\n===== ' + label + ' : ' + rs.length + ' rules =====');
  console.log(rs.map(r => r.line + '\t' + r.sel + ' {' + r.decl.slice(0, 100) + '}').join('\n'));
}
