'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const layout = fs.readFileSync(path.join(__dirname, 'data-layout.conf'), 'utf8')
  .trim().split(/\r?\n/).map(line => line.split('='));

function resolveRoot(program = __dirname) {
  const explicit = process.env.POSTMARK_DATA_DIR;
  const preferred = path.resolve(explicit || path.join(program, 'data'));
  try {
    fs.mkdirSync(preferred, { recursive: true });
    const probe = path.join(preferred, '.probe-' + crypto.randomUUID());
    fs.writeFileSync(probe, '', { flag: 'wx' });
    fs.unlinkSync(probe);
    return preferred;
  } catch (err) {
    if (explicit || !process.env.LOCALAPPDATA || fs.existsSync(directories(preferred).db)) throw err;
    return path.join(process.env.LOCALAPPDATA, 'com.postmark.system', 'data');
  }
}

function directories(root = resolveRoot()) {
  const dirs = Object.fromEntries(layout.map(([key, rel]) => [key, path.join(root, rel)]));
  dirs.root = root;
  dirs.clear = path.join(dirs.state, 'clear-cache');
  dirs.browser = path.join(dirs.webview, 'browser-chrome');
  dirs.base = path.join(dirs.exports, 'reference');
  return dirs;
}

// 只复制普通文件。中断时不发布半份文件，同名内容不同则保留两端并报告冲突。
function copyVerified(src, dst) {
  if (path.resolve(src) === path.resolve(dst) || !fs.existsSync(src)) return;
  const stat = fs.lstatSync(src);
  if (stat.isSymbolicLink()) throw new Error('跳过链接，需人工检查：' + src);
  if (fs.existsSync(dst) && fs.lstatSync(dst).isSymbolicLink()) throw new Error('目标为链接：' + dst);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) {
      copyVerified(path.join(src, name), path.join(dst, name));
    }
    return;
  }
  if (!stat.isFile()) return;
  const tmp = dst + '.' + crypto.randomUUID() + '.part';
  const exists = fs.existsSync(dst);
  try {
    if (!exists) fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
    const digest = file => {
      const hash = crypto.createHash('sha256');
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.allocUnsafe(1024 * 1024);
      try {
        let n;
        while ((n = fs.readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, n));
        return hash.digest('hex');
      } finally { fs.closeSync(fd); }
    };
    if (digest(src) !== digest(exists ? dst : tmp)) throw new Error('迁移校验失败或文件冲突：' + src);
    if (!exists) fs.renameSync(tmp, dst);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

// 便携版从旧 Tauri 路径迁出时，用 SQLite 生成一致快照（包含 WAL 中的提交）。
function migrateDatabase(dirs) {
  const previous = process.env.POSTMARK_PREVIOUS_DATA;
  if (!previous || fs.existsSync(dirs.db)) return;
  const source = directories(previous).db;
  if (!fs.existsSync(source)) return;
  const { DatabaseSync } = require('node:sqlite');
  const tmp = path.join(dirs.tmp, crypto.randomUUID() + '.db');
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.prepare('VACUUM INTO ?').run(tmp);
    const snapshot = new DatabaseSync(tmp, { readOnly: true });
    try {
      if (snapshot.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
        throw new Error('旧数据库复制校验失败');
    } finally { snapshot.close(); }
    fs.renameSync(tmp, dirs.db);
  } finally {
    db.close();
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

function migrate(dirs, program) {
  const marker = path.join(dirs.root, '.layout-v1');
  if (fs.existsSync(marker)) return;
  const old = process.env.POSTMARK_LEGACY_ROOT || program;
  const output = process.env.POSTMARK_OUTPUT_DIR || path.join(old, 'output');
  const images = process.env.POSTMARK_IMAGES_DIR || path.join(old, 'images');
  for (const src of [images, output]) {
    const rel = path.relative(src, dirs.root);
    if (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) throw new Error('数据根不能放在旧目录内：' + src);
  }
  copyVerified(images, dirs.images);
  copyVerified(path.join(output, 'images'), dirs.images);
  if (fs.existsSync(output)) {
    for (const name of fs.readdirSync(output)) {
      if (/^(images|_refstage|tmp|_staging|_crop_.*\.png|.*\.part)$/i.test(name)) continue;
      if (name === 'backup') {
        const backup = path.join(output, name);
        for (const file of fs.readdirSync(backup)) {
          if (file !== '_staging' && !file.endsWith('.part'))
            copyVerified(path.join(backup, file), path.join(dirs.backups, file));
        }
      } else {
        copyVerified(path.join(output, name), path.join(/\.log$/i.test(name) ? dirs.logs : dirs.exports, name));
      }
    }
  }
  // 只迁移旧 profile 中首次入库所需的数据，避免复制正在使用的整个浏览器缓存。
  for (const [from, to] of [
    [path.join(old, 'EBWebView'), path.join(dirs.webview, 'EBWebView')],
    [path.join(dirs.root, 'browser-chrome'), dirs.browser],
  ]) {
    const rel = path.join('Default', 'Local Storage');
    const src = path.join(from, rel);
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(path.join(to, rel)), { recursive: true });
      copyVerified(src, path.join(to, rel));
    }
  }
  migrateDatabase(dirs);
  fs.writeFileSync(marker, new Date().toISOString());
}

function prepare(program) {
  const dirs = directories(resolveRoot(program));
  const rel = path.relative(dirs.root, program);
  if (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))
    throw new Error('请指定独立的数据目录，不能包含程序目录');
  // 不允许布局中的父目录或子目录经联接落到数据根之外。
  for (const [, subdir] of layout) {
    let current = dirs.root;
    for (const part of subdir.split('/')) {
      current = path.join(current, part);
      if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink())
        throw new Error('数据目录不能是链接：' + current);
    }
  }
  // WebView2 运行时锁定 profile，等下次服务器启动、创建窗口前再执行。
  if (fs.existsSync(dirs.clear)) {
    fs.rmSync(dirs.cache, { recursive: true, force: true });
    fs.unlinkSync(dirs.clear);
  }
  for (const [key] of layout) {
    if (key !== 'db') fs.mkdirSync(dirs[key], { recursive: true });
  }
  migrate(dirs, program);
  return dirs;
}

module.exports = { prepare, directories, resolveRoot, copyVerified };
