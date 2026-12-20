#!/usr/bin/env node
/** 旧 Electron / Chrome Local Storage → Tauri WebView2。关闭应用后先干跑，确认路径再加 --apply。 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const LS = require('./lib/localstorage');

const ROOT = path.join(__dirname, '..');
const RECOVERY_DIR = path.join(ROOT, '_recovery');

/** Local Storage 在 profile 里的相对位置（浏览器把默认 profile 放在 Default/ 下） */
const LS_SUBPATH_BROWSER = path.join('Default', 'Local Storage', 'leveldb');
const LS_SUBPATH_ELECTRON = path.join('Local Storage', 'leveldb');

/** leveldb 的锁与日志文件：复制过去有害无益，由目标端重新生成 */
const SKIP_FILES = new Set(['LOCK', 'LOG', 'LOG.old']);

const SOURCES = {
  project: {
    label: '项目内 .userdata（旧 Electron profile）',
    dir: path.join(ROOT, '.userdata'),
  },
  system: {
    label: '%APPDATA%\\postmark-system（旧 Electron profile）',
    dir: path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'postmark-system'),
  },
};

// ============================================================
// 工具
// ============================================================
function parseArgs(argv) {
  const read = (name, dflt) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : dflt;
  };
  return {
    apply: argv.includes('--apply'),
    source: read('source', 'project'),
    target: read('target', ''),
    preset: read('preset', ''),
    port: Number(read('port', '19876')),
  };
}

/** 读取一个 Local Storage 目录，并统计指定 origin 上的记录条数与分表数 */
function inspect(lsDir, origin) {
  const { store } = LS.readLocalStorageDir(lsDir, { quiet: true });
  const entry = LS.latestEntry(store, 'postmark_records', origin)
    || LS.latestEntry(store, 'postmark_records');
  let count = null;
  if (entry) {
    try { count = JSON.parse(entry.value).length; } catch (e) { count = null; }
  }
  // 必须按 origin 过滤：历史端口（例如随机端口时代的 16893）会在同一个 profile 里
  // 留下各自的 poref_data_* 副本，不过滤就会把旧版本一起算进来，数字虚高。
  const porefTables = new Set(
    [...store.keys()]
      .map((k) => LS.parseKey(k))
      .filter((x) => /^poref_data_\d+$/.test(x.name) && x.origin === `_${origin}`)
      .map((x) => x.name)
  ).size;
  return { store, entry, count, porefTables };
}

function copyLevelDb(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  let copied = 0, bytes = 0;
  for (const name of fs.readdirSync(srcDir)) {
    if (SKIP_FILES.has(name)) continue;
    const src = path.join(srcDir, name);
    let st;
    try { st = fs.statSync(src); } catch (e) { continue; }
    if (!st.isFile()) continue;                 // leveldb 是平铺文件，不递归
    fs.copyFileSync(src, path.join(dstDir, name));
    copied++;
    bytes += st.size;
  }
  return { copied, bytes };
}

function backupDirFor(label, stamp) {
  const dest = path.join(RECOVERY_DIR, `${label}-backup-${stamp}`);
  fs.mkdirSync(RECOVERY_DIR, { recursive: true });
  return dest;
}

// ============================================================
// 主流程
// ============================================================
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const origin = `http://127.0.0.1:${opts.port}`;

  console.log('============================================================');
  console.log(' Local Storage 迁移：旧 profile → Tauri WebView2');
  console.log('============================================================');
  console.log(` 固定 origin : ${origin}`);
  console.log(` 模式        : ${opts.apply ? '执行迁移 (--apply)' : '干跑（只报告，不动文件）'}`);

  // ---- 1. 定位源 ----
  let srcLs;
  if (opts.source === 'project' || opts.source === 'system') {
    const src = SOURCES[opts.source];
    srcLs = path.join(src.dir, LS_SUBPATH_ELECTRON);
    console.log(` 源 profile  : ${src.label}`);
  } else {
    // 当作直接给出的 profile 目录
    const dir = path.resolve(opts.source);
    srcLs = fs.existsSync(path.join(dir, LS_SUBPATH_ELECTRON))
      ? path.join(dir, LS_SUBPATH_ELECTRON)
      : fs.existsSync(path.join(dir, LS_SUBPATH_BROWSER)) ? path.join(dir, LS_SUBPATH_BROWSER) : dir;
    console.log(` 源 profile  : ${dir}`);
  }

  if (!LS.looksLikeLocalStorage(srcLs)) {
    console.error(`\n[错误] 源目录不是有效的 Local Storage: ${srcLs}`);
    console.error('       用 --source=<profile目录> 指定其它 profile。');
    process.exit(1);
  }
  console.log(` 源 leveldb  : ${path.relative(ROOT, srcLs)}`);

  const srcInfo = inspect(srcLs, origin);
  console.log(`\n[源] 记录数: ${srcInfo.count === null ? '读取失败' : srcInfo.count + ' 条'}`
    + `  (origin ${srcInfo.entry ? srcInfo.entry.origin : '?'} 序号 ${srcInfo.entry ? srcInfo.entry.seq : '?'})`);
  console.log(`[源] PO 参考库分表: ${srcInfo.porefTables} 个`);
  if (srcInfo.count === null) {
    console.error('\n[错误] 无法从源读取 postmark_records，终止。');
    process.exit(1);
  }

  // ---- 2. 定位目标 ----
  if (opts.preset && opts.preset !== 'webview2') throw new Error('仅支持 webview2 目标');
  const root = process.env.POSTMARK_DATA_DIR || path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'com.postmark.system', 'data');
  const layout = fs.readFileSync(path.join(ROOT, 'data-layout.conf'), 'utf8');
  const webview = /^webview=(.+)$/m.exec(layout)?.[1].trim();
  if (!webview || path.isAbsolute(webview) || webview.split(/[\\/]/).includes('..')) {
    throw new Error('data-layout.conf 中的 webview 路径无效');
  }
  const targetProfile = opts.target ? path.resolve(ROOT, opts.target) : path.resolve(root, webview);
  const dstLs = path.join(targetProfile, 'EBWebView', 'Default', 'Local Storage', 'leveldb');
  console.log(` 目标 profile: ${targetProfile}`);
  console.log(` 目标 leveldb: ${dstLs}`);

  const targetExists = fs.existsSync(targetProfile);
  if (targetExists) {
    let n = 0;
    try { n = fs.readdirSync(targetProfile).length; } catch (e) { /* ignore */ }
    console.log(` 目标状态    : 已存在（${n} 个条目）`);
    if (fs.existsSync(dstLs) && LS.looksLikeLocalStorage(dstLs)) {
      const dstInfo = inspect(dstLs, origin);
      console.log(`              其中已有记录 ${dstInfo.count === null ? '?' : dstInfo.count} 条`);
    }
  } else {
    console.log(' 目标状态    : 不存在（将新建）');
  }

  if (!opts.apply) {
    console.log('\n------------------------------------------------------------');
    console.log(' 干跑结束，未修改任何文件。');
    console.log(' 确认无误后执行：');
    console.log('   在原命令末尾追加 --apply，保留原有的来源和目标参数。');
    console.log('------------------------------------------------------------');
    return;
  }

  // ---- 3. 备份目标 ----
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  if (targetExists && fs.existsSync(dstLs)) {
    const backup = backupDirFor('browser-profile', stamp);
    fs.mkdirSync(backup, { recursive: true });
    const r = copyLevelDb(dstLs, backup);
    console.log(`\n[备份] 目标原有 Local Storage 已备份到 ${path.relative(ROOT, backup)}`
      + ` (${r.copied} 个文件)`);
  }

  // ---- 4. 复制 ----
  const copyResult = copyLevelDb(srcLs, dstLs);
  console.log(`[复制] ${copyResult.copied} 个文件, ${(copyResult.bytes / 1024 / 1024).toFixed(1)} MB`);

  // ---- 5. 回读校验 ----
  if (!LS.looksLikeLocalStorage(dstLs)) {
    console.error(`\n[错误] 复制后目标不是有效的 Local Storage: ${dstLs}`);
    process.exit(1);
  }
  const dstInfo = inspect(dstLs, origin);
  console.log(`\n[校验] 源 记录数 : ${srcInfo.count}`);
  console.log(`[校验] 目标记录数: ${dstInfo.count === null ? '读取失败' : dstInfo.count}`);
  console.log(`[校验] 目标 PO 参考库分表: ${dstInfo.porefTables} 个`);

  if (dstInfo.count !== srcInfo.count) {
    console.error('\n[失败] 目标记录数与源不一致，迁移不可信。');
    console.error('       目标 profile 已保留，可用 scripts/recover-localstorage.js 排查。');
    process.exit(1);
  }

  console.log('\n------------------------------------------------------------');
  console.log(' 迁移完成，源与目标的记录数一致。');
  console.log(' 请再启动一次应用，在界面里确认记录条数：');
  console.log('');
  console.log('   请打开对应数据目录的 postmark.exe。');
  console.log('');
  console.log(` 界面应显示 ${srcInfo.count} 条记录。若显示为 0，请把上面的输出发给维护者。`);
  console.log('------------------------------------------------------------');
}

main();
