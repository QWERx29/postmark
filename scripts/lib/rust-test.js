'use strict';

// 仅供开发测试。直接使用 Cargo 的测试可执行文件，生产程序没有可变端口入口。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { once } = require('events');
const { stage } = require('../stage-tauri-resources');
const ROOT = path.resolve(__dirname, '../..');
const DEFAULT_HOST = '127.0.0.1';

function cargoTests(buildOnly) {
  const stageDir = path.join(ROOT, 'src-tauri', 'resources');
  if (!fs.existsSync(path.join(stageDir, 'app', 'index.html')) || fs.existsSync(path.join(stageDir, 'node'))) {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts/stage-tauri-resources.js')], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error('暂存前端资源失败');
  }
  const env = { ...process.env };
  const local = path.join(ROOT, '.rust');
  const bin = path.join(local, 'cargo', 'bin');
  if (fs.existsSync(path.join(bin, 'cargo.exe'))) {
    env.CARGO_HOME = path.join(local, 'cargo');
    env.RUSTUP_HOME = path.join(local, 'rustup');
    env.CARGO_TARGET_DIR ||= path.join(local, 'target');
    env.PATH = bin + path.delimiter + env.PATH;
  }
  const args = ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--bin', 'postmark'];
  if (buildOnly) args.push('--no-run', '--message-format=json-render-diagnostics');
  const run = spawnSync('cargo', args, {
    env, cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', buildOnly ? 'pipe' : 'inherit', 'inherit'],
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error('Cargo 测试目标执行失败 ' + run.status);
  if (!buildOnly) return;
  const result = run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
    .find(item => item.target?.name === 'postmark' && item.profile?.test && item.executable);
  if (!result) throw new Error('找不到 postmark 测试程序');
  return result.executable;
}

async function start({ port = 0, fixture, dataDir } = {}) {
  const exe = cargoTests(true);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'postmark-test-'));
  const site = path.join(temp, 'site');
  const app = path.join(site, 'app');
  const data = dataDir || path.join(temp, 'data');
  let child;
  try {
    fs.mkdirSync(data, { recursive: true });
    stage(app);
    if (fixture) {
      const rel = path.relative(ROOT, path.resolve(ROOT, fixture));
      if (rel.startsWith('..') || path.isAbsolute(rel) || !rel.endsWith('.html')) throw new Error('测试页面路径无效');
      const target = path.join(app, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(ROOT, rel), target);
    }
    child = spawn(exe, ['server::tests::frontend_fixture', '--exact', '--ignored', '--nocapture'], {
      cwd: ROOT, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, POSTMARK_TEST_SITE: site, POSTMARK_DATA_DIR: data, POSTMARK_TEST_PORT: String(port) },
    });
    const closed = once(child, 'close');
    const ready = new Promise((resolve, reject) => {
      let lines = '';
      child.stdout.setEncoding('utf8').on('data', chunk => {
        lines += chunk;
        const match = /POSTMARK_READY=(\d+)\r?\n/.exec(lines);
        if (match) resolve(Number(match[1]));
      });
      closed.then(() => reject(new Error('测试服务未启动 ' + lines)), reject);
    });
    const server = { child, closed, temp };
    return { server, port: await ready };
  } catch (err) {
    child?.stdin?.end();
    fs.rmSync(temp, { recursive: true, force: true });
    throw err;
  }
}

async function stop({ child, closed, temp }) {
  child.stdin.end();
  const [code] = await closed;
  fs.rmSync(temp, { recursive: true, force: true });
  if (code !== 0) throw new Error('Rust 测试服务异常退出 ' + code);
}
module.exports = { DEFAULT_HOST, start, stop, cargoTests };
