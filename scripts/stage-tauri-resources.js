#!/usr/bin/env node
/** 仅暂存 Rust 服务读取的静态资源。Node 仅在开发机上执行此脚本。 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const STAGE = path.join(ROOT, 'src-tauri', 'resources');
const RELEASE = path.join(ROOT, '.rust', 'target', 'release', 'resources');
const ASSETS = [
  'index.html', 'icon.png', 'package.json', 'js', 'css', 'geo', 'base',
  'node_modules/echarts/dist/echarts.min.js',
  'node_modules/jsbarcode/dist/JsBarcode.all.min.js',
];

function inspect(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error('拒绝链接或目录联接 ' + file);
  return stat;
}

// 不跟随目录联接。清理仅限两个固定的构建输出位置，保留同级 data。
function clear(dir) {
  if (dir !== STAGE && dir !== RELEASE) throw new Error('不允许清理 ' + dir);
  let parent = ROOT;
  for (const part of path.relative(ROOT, dir).split(path.sep)) {
    parent = path.join(parent, part);
    if (!inspect(parent)) return;
  }
  function removeGenerated(file) {
    const stat = inspect(file);
    if (!stat) return;
    if (!stat.isDirectory()) return fs.unlinkSync(file);
    for (const child of fs.readdirSync(file)) removeGenerated(path.join(file, child));
    fs.rmdirSync(file);
  }
  for (const name of ['node', 'app']) removeGenerated(path.join(dir, name));
}

function copyTree(src, dst) {
  const stat = inspect(src);
  if (!stat) throw new Error('缺少资源 ' + src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) copyTree(path.join(src, name), path.join(dst, name));
  } else {
    if (!stat.isFile()) throw new Error('资源不是普通文件 ' + src);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function stage(app, source = ROOT) {
  for (const name of ASSETS) {
    const file = path.join(source, name);
    if (!inspect(file)) throw new Error('缺少资源 ' + file);
    copyTree(file, path.join(app, name));
  }
}

function checkStage(dir, rel = '') {
  if (!inspect(dir)?.isDirectory()) throw new Error('缺少暂存目录 ' + dir);
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const key = rel ? rel + '/' + name : name;
    const isDir = inspect(file).isDirectory();
    const allowed = ASSETS.some(asset => asset === key || key.startsWith(asset + '/') ||
      (isDir && asset.startsWith(key + '/')));
    if (!allowed || /\.(exe|dll|node)$/i.test(name)) {
      throw new Error('暂存区存在额外文件，请重新运行 npm run stage:tauri ' + key);
    }
    if (isDir) checkStage(file, key);
  }
}

if (require.main === module) {
  const mode = process.argv[2];
  if (mode && !['--clean', '--release', '--check'].includes(mode)) throw new Error('未知选项 ' + mode);
  const source = path.join(STAGE, 'app');
  if (mode === '--release' || mode === '--check') {
    if (inspect(path.join(STAGE, 'node'))) {
      throw new Error('检测到旧版资源，请重新运行 npm run stage:tauri');
    }
    checkStage(source);
    for (const name of ASSETS) {
      if (!inspect(path.join(source, name))) throw new Error('缺少暂存资源 ' + name);
    }
    if (mode === '--release') {
      clear(RELEASE);
      stage(path.join(RELEASE, 'app'), source);
    }
  } else {
    clear(STAGE);
    if (mode !== '--clean') stage(source);
  }
  console.log('[stage] ' + (mode || '暂存完成'));
}

module.exports = { stage, ASSETS };
