#!/usr/bin/env node
/** 静态检查发布资源。用法 node scripts/verify-packaged-artifacts.js [releaseDir] */

'use strict';

const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const RELEASE = path.resolve(process.argv[2] || path.join(ROOT, '.rust', 'target', 'release'));
const resources = path.join(RELEASE, 'resources');
const extractDir = path.join(resources, 'app');

let passed = 0;
let failed = 0;

function check(label, cond, detail) {
  if (cond) { passed++; console.log(`  OK   ${label}`); }
  else { failed++; console.log(`  FAIL ${label}${detail ? '  → ' + detail : ''}`); }
}

async function main() {
  console.log('打包产物校验');
  console.log(`  产物目录: ${RELEASE}`);

  const { ASSETS } = require('./stage-tauri-resources');
  check('桌面程序', fs.existsSync(path.join(RELEASE, 'postmark.exe')));
  check('资源目录', fs.existsSync(extractDir));
  if (failed) { report(); return; }

  function inspect(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, ent.name);
      const rel = path.relative(resources, file).split(path.sep).join('/');
      if (ent.isSymbolicLink()) { check('不允许链接 ' + rel, false); continue; }
      if (ent.isDirectory()) {
        if (rel !== 'app' && !ASSETS.some(a => ('app/' + a).startsWith(rel + '/') || rel === 'app/' + a || rel.startsWith('app/' + a + '/'))) {
          check('资源目录无额外模块 ' + rel, false);
        }
        inspect(file);
        continue;
      }
      const allowed = ASSETS.some(a => rel === 'app/' + a || rel.startsWith('app/' + a + '/'));
      if (!allowed || /\.(exe|dll|node)$/i.test(rel)) check('无运行时或额外文件 ' + rel, false);
    }
  }
  inspect(resources);
  for (const asset of ASSETS) {
    const file = path.join(extractDir, asset);
    check('已包含 ' + asset, fs.existsSync(file));
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      check('与源码一致 ' + asset, fs.readFileSync(file).equals(fs.readFileSync(path.join(ROOT, asset))));
    }
  }
  check('无旧版运行时', !fs.existsSync(path.join(RELEASE, 'node.exe')) && !fs.existsSync(path.join(resources, 'node')));
  check('无外部比较器', !fs.existsSync(path.join(extractDir, 'txt_compare.exe')));
  const appFiles = ['js/export-utils.js', 'js/maintenance.js',
                    'css/style.css', 'css/components.css',
                    'js/crawler.js', 'js/postodb.js', 'js/data.js', 'js/idb.js',
                    'js/theme.js', 'js/about.js', 'js/orgcode.js',
                    'js/postal-store.js', 'js/postal-page.js',
                    'js/image.js', 'js/image-editor.js', 'js/img-naming.js'];
  for (const f of appFiles) {
    check(`已打包 ${f}`, fs.existsSync(path.join(extractDir, f)));
  }
  const baseCsv = fs.readdirSync(path.join(extractDir, 'base')).filter((f) => f.endsWith('.csv'));
  check('base CSV 数量不少于 62（港澳台 +base 为可选文件）', baseCsv.length >= 62);

  // ---- [4] 打包的是当前源码，而不是上一次构建的残留 ----
  // 只查「文件在不在」会让忘记 rebuild 的旧包一路绿灯，这里比对新功能的标记。
  console.log('\n[4] 打包内容与当前源码一致（防陈旧构建）');
  const readApp = (f) => {
    const p = path.join(extractDir, f);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  };
  const packedCrawler = readApp('js/crawler.js');
  const packedHtml = readApp('index.html');
  const packedCss = readApp('css/style.css');

  check('打包的 js/crawler.js 含报告弹窗组件',
    packedCrawler.includes('function openReportModal') &&
    packedCrawler.includes('function buildCrossSpec') &&
    packedCrawler.includes('function buildCompareSpec'),
    '疑似陈旧构建：请重新 npm run build:tauri');
  check('打包的 js/crawler.js 含横向对比明细渲染', packedCrawler.includes('buildProvinceDetail'));
  check('打包的 js/crawler.js 含日志摘要提示',
    packedCrawler.includes('updateLogHint') && packedCrawler.includes('registerLog'));
  check('打包的 index.html 含主题与关于页',
    packedHtml.includes('js/theme.js') &&
    packedHtml.includes('js/about.js') &&
    packedHtml.includes('id="about-page"') &&
    packedHtml.includes('btn-theme-toggle'),
    '疑似陈旧构建：请重新 npm run build:tauri');
  check('打包的 css/style.css 含深色主题变量',
    packedCss.includes('html[data-theme="dark"]') && packedCss.includes('--surface'),
    '疑似陈旧构建：请重新 npm run build:tauri');
  check('打包的 index.html 已移除内联汇总块', !packedHtml.includes('cross-summary-wrap'));
  check('打包的 index.html 含「查看上次报告」按钮',
    packedHtml.includes('btn-cross-view-report'));
  check('打包的 css/style.css 含报告弹窗样式',
    packedCss.includes('.report-modal') && packedCss.includes('.rm-cards') &&
    packedCss.includes('.collapse-arrow'),
    '疑似陈旧构建：请重新 npm run build:tauri');
  check('打包的 css/style.css 含嵌套分段样式（智能判别区块层级）',
    packedCss.includes('.rm-sec-body .rm-section'),
    '疑似陈旧构建：请重新 npm run build:tauri');
  check('打包的 css/style.css 含省份下拉框样式',
    packedCss.includes('.rm-selector-bar') && packedCss.includes('.rm-selector-detail'),
    '疑似陈旧构建：请重新 npm run build:tauri');

  check('打包的 index.html 含日戳图片区并引入图片模块',
    packedHtml.includes('f-photo-add') &&
    packedHtml.includes('js/image.js') &&
    packedHtml.includes('js/image-editor.js') &&
    packedHtml.includes('js/img-naming.js'),
    '疑似陈旧构建：请重新 npm run build:tauri');
  check('打包的 css/style.css 含图片编辑器样式',
    packedCss.includes('.ie-crop-box') && packedCss.includes('.photo-thumb'),
    '疑似陈旧构建：请重新 npm run build:tauri');

  check('打包的机戳查询页面含图片展示区',
    packedHtml.includes('tool-uprins-image-wrap') &&
    packedHtml.includes('tool-uprins-image') &&
    packedCss.includes('.tool-uprins-image'),
    '疑似陈旧构建：请重新 npm run build:tauri');
  check('打包的机戳查询页面含 JSON 表格展示',
    packedHtml.includes('tool-uprins-json-table-wrap') &&
    packedCss.includes('.tool-uprins-json-table') &&
    readApp('js/tools.js').includes('renderJsonTable'),
    '疑似陈旧构建：请重新 npm run build:tauri');

  check('打包的 js/orgcode.js 已接入页面',
    packedHtml.includes('js/orgcode.js') &&
    readApp('js/orgcode.js').includes('/api/orgcode/lookup'),
    '疑似陈旧构建：请重新 npm run build:tauri');

  check('前端使用 Rust 文件转换接口', readApp('js/export-utils.js').includes('/api/export/') &&
    readApp('js/export-utils.js').includes('/api/import/') && !packedHtml.includes('xlsx.full.min.js'));
  check('打包的 js/crawler.js 含智能判别渲染',
    packedCrawler.includes('makeSelector') &&
    packedCrawler.includes('buildIntelligentDetail') &&
    packedCrawler.includes('INTELLIGENT_VIEWS'));
  check('打包的 js/crawler.js 含省份下拉框与汇总表入口',
    packedCrawler.includes('buildCompareProvinceDetail') &&
    packedCrawler.includes('function buildCompareFileDetail') &&
    packedCrawler.includes('__summary__'),
    '疑似陈旧构建：请重新 npm run build:tauri');

  // PO 参考库改存 IndexedDB：漏打 js/idb.js 或漏改 index.html 的 script 顺序，
  // postodb 会在运行时才炸（IdbKV is not defined），因此这里一并核对
  const packedIdb = readApp('js/idb.js');
  const packedPoref = readApp('js/postodb.js');
  check('打包的 js/idb.js 含 IdbKV 实现',
    packedIdb.includes('const IdbKV') && packedIdb.includes('function write'),
    '疑似陈旧构建：请重新 npm run build:tauri');
  check('打包的 index.html 已在 postodb.js 之前引入 js/idb.js',
    packedHtml.indexOf('js/idb.js') > 0 &&
    packedHtml.indexOf('js/idb.js') < packedHtml.indexOf('js/postodb.js'),
    '疑似陈旧构建：请重新 npm run build:tauri');
  check('打包的 js/postodb.js 已改用 IndexedDB',
    packedPoref.includes('IdbKV') && packedPoref.includes('legacyUpgrade') &&
    !/localStorage\.setItem\(DATA_PREFIX/.test(packedPoref),
    '疑似陈旧构建：请重新 npm run build:tauri');

  report();
}

function report() {
  console.log('\n' + '='.repeat(50));
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('校验异常:', e);
  process.exit(1);
});
