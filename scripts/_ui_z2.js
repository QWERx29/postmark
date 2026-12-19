const fs = require('fs');
const file = 'css/style.css';
let css = fs.readFileSync(file, 'utf8');

// 逐条精确替换（带选择器上下文），保证替换后叠放顺序不变
const edits = [
  ['#loading-overlay {\n  position: fixed; inset: 0; z-index: 9999;',
   '#loading-overlay {\n  position: fixed; inset: 0; z-index: var(--z-loading);'],
  ['  left: 0;\n  z-index: 60;\n  width: 208px;',
   '  left: 0;\n  z-index: var(--z-nav);\n  width: 208px;'],
  ['  position: fixed; bottom: 28px; right: 28px; z-index: 100;',
   '  position: fixed; bottom: 28px; right: 28px; z-index: var(--z-fab);'],
  ['.modal-overlay {\n  position: fixed; inset: 0; z-index: 1000;',
   '.modal-overlay {\n  position: fixed; inset: 0; z-index: var(--z-modal);'],
  ['#dialog-overlay { z-index: 1200; }', '#dialog-overlay { z-index: var(--z-modal-dialog); }'],
  ['#image-editor-overlay { z-index: 1100; }', '#image-editor-overlay { z-index: var(--z-modal-editor); }'],
  ['.ie-conflict-overlay { z-index: 1150; }', '.ie-conflict-overlay { z-index: var(--z-modal-conflict); }'],
  ['#gallery-filter-overlay { z-index: 1050; }', '#gallery-filter-overlay { z-index: var(--z-modal-filter); }'],
  ['  box-shadow: var(--shadow-2);\n  padding: 12px;\n  z-index: 9999;\n  width: 272px;',
   '  box-shadow: var(--shadow-2);\n  padding: 12px;\n  z-index: var(--z-popover-top);\n  width: 272px;'],
  ['.photo-kind-popover {\n  position: fixed;\n  z-index: 1300;',
   '.photo-kind-popover {\n  position: fixed;\n  z-index: var(--z-popover-top);'],
  ['  bottom: 24px;\n  z-index: 1300;', '  bottom: 24px;\n  z-index: var(--z-toast);'],
  ['  padding: 10vh 16px 24px;\n  z-index: 1100;', '  padding: 10vh 16px 24px;\n  z-index: var(--z-modal-editor);'],
  ['  box-shadow: var(--shadow-2);\n  z-index: 200;\n  margin-top: 2px;',
   '  box-shadow: var(--shadow-2);\n  z-index: var(--z-popover);\n  margin-top: 2px;'],
  ['#wish-po-suggestions { z-index: 210; }', '#wish-po-suggestions { z-index: var(--z-popover); }'],
  ['  top: calc(100% + 4px);\n  z-index: 30;', '  top: calc(100% + 4px);\n  z-index: var(--z-popover);'],
  ['.record-detail-overlay {\n  position: fixed;\n  inset: 0;\n  z-index: 900;',
   '.record-detail-overlay {\n  position: fixed;\n  inset: 0;\n  z-index: var(--z-overlay-1);'],
  ['.record-photo-overlay {\n  position: fixed;\n  inset: 0;\n  z-index: 950;',
   '.record-photo-overlay {\n  position: fixed;\n  inset: 0;\n  z-index: var(--z-overlay-2);'],
  ['.omap-amap-tip {\n  position: fixed;\n  z-index: 900;',
   '.omap-amap-tip {\n  position: fixed;\n  z-index: var(--z-overlay-1);'],
  ['.about-page {\n  position: absolute;\n  inset: 0;\n  z-index: 30;',
   '.about-page {\n  position: absolute;\n  inset: 0;\n  z-index: var(--z-nav);'],
  ['.achievements-page {\n  position: absolute;\n  inset: 0;\n  z-index: 30;',
   '.achievements-page {\n  position: absolute;\n  inset: 0;\n  z-index: var(--z-nav);'],
  ['  position: sticky;\n  top: 0;\n  z-index: 6;', '  position: sticky;\n  top: 0;\n  z-index: var(--z-sticky-2);'],
];

let applied = 0;
for (const [from, to] of edits) {
  if (!css.includes(from)) { console.log('MISS: ' + JSON.stringify(from.slice(0, 60))); continue; }
  css = css.replace(from, to);
  applied++;
}
// 剩余的局部叠放（表格吸顶行、图片角标、地图内浮层）：值保持不变
css = css.replace(/z-index: 0;/g, 'z-index: var(--z-base);');
css = css.replace(/z-index: 1;/g, 'z-index: var(--z-raised);');
css = css.replace(/z-index: 2;/g, 'z-index: var(--z-sticky);');
css = css.replace(/z-index: 3;/g, 'z-index: var(--z-sticky-2);');
css = css.replace(/z-index: 5;/g, 'z-index: var(--z-sticky-2);');
css = css.replace(/z-index: 20;/g, 'z-index: var(--z-popover);');
console.log('applied contextual edits:', applied);
fs.writeFileSync(file, css);
