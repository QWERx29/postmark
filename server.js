/**
 * 本地 HTTP 服务器 —— 新一代集邮管理系统
 * ==========================================
 * 本文件是从 main.js 平移出来的「与应用外壳无关」的服务端：
 *   - 静态文件（index.html / js / css / geo / 前端库）
 *   - /base/* 与 /output/* 的受控文件映射
 *   - /api/crawl/* 爬虫作业接口
 *
 * 设计要点
 * --------
 * 1. 本文件**不 require('electron')**，因此同一份代码可以被：
 *      - launch.js（Node 直接跑，系统浏览器当窗口）
 *      - main.js（Electron 外壳，可选）
 *      - node server.js（纯命令行，排错用）
 *    三者共用，不会出现两套服务器逻辑各自演化。
 *
 * 2. 所有路径都以显式传入的 root 为基准，不再依赖 __dirname 的巧合位置。
 *    root 由调用方给出（Electron 传 __dirname，Node 传项目根），
 *    这样打包成 asar 时路径依然正确。
 *
 * 3. 端口保持固定（默认 19876）。Local Storage 按 origin 隔离，
 *    端口一变就等于换了一份数据 —— 因此**任何情况下都不要随机端口**，
 *    宁可启动失败让用户看到，也不要静默换端口把记录"变没"。
 *
 * CLI: node server.js [--port=19876] [--host=127.0.0.1] [--root=<目录>]
 */

'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const util = require('util');
const { execFileSync } = require('child_process');

const CrawlerEngine = require('./crawler-engine');
const ImgExport = require('./img-export');
const Backup = require('./backup');
const Postal = require('./postal');
const PostalBase = require('./postal/base-updater');
const Uprins = require('./uprins');
const OrgCode = require('./orgcode');
const OutputClean = require('./output-clean');
const Db = require('./db');

// ---- 常量 ----
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 19876;

/**
 * 需要放行 POST 的接口前缀（其余一律只读）。
 * /api/images/save 是「录入日戳 → 上传图片」的落盘入口：渲染层没有 Node 权限，
 * 编码好的图片只能通过它交给服务端写盘。
 */
const POST_ROUTES = [
  '/api/cache/clear', '/api/cache/file', '/api/export',
  '/api/crawl/start', '/api/crawl/cancel', '/api/crawl/output-cleanup',
  '/api/postal/crawl/start',
  '/api/postal/apply-base',
  '/api/images/save', '/api/images/delete', '/api/images/migrate-legacy',
  '/api/backup/snapshot', '/api/backup/create', '/api/backup/inspect',
  '/api/backup/apply', '/api/backup/discard', '/api/backup/delete',
  '/api/tools/uprins',
  '/api/orgcode/lookup',
  '/api/orgcode/lookup-code',
  '/api/orgcode/status',
  '/api/orgcode/theme-by-postal',
];

/** 数据库接口前缀：只接受本机同源请求（见 isLocalDbRequest） */
const DB_ROUTE_PREFIX = '/api/db/';

/** 请求体大小上限，防止异常客户端撑爆内存 */
const MAX_BODY_BYTES = 1024 * 1024;

// ---- MIME 类型映射 ----
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv':  'text/csv',
  '.zip':  'application/zip',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.jpe':  'image/jpeg',
  '.webp': 'image/webp',
  '.bmp':  'image/bmp',
  '.svg':  'image/svg+xml; charset=utf-8',
  '.ico':  'image/x-icon',
  '.woff': 'font/woff',
  '.woff2':'font/woff2',
};

// ---- 控制台编码 ----
// 中文 Windows 的控制台代码页是 GBK(936)，而 Node 写出去的是裸 UTF-8 字节，
// 中文日志会变成乱码。这里在写出前把文本转成控制台使用的代码页。
// 设置 POSTMARK_CONSOLE_ENCODING=utf-8 可关闭本处理。
const CONSOLE_ENCODINGS = { 936: 'gbk', 54936: 'gb18030' };

function setupConsoleEncoding() {
  if (process.platform !== 'win32') return;
  if (process.stdout.isTTY) return;                    // TTY 由 Node 自己写，已是正确显示
  if (String(process.env.POSTMARK_CONSOLE_ENCODING).toLowerCase() === 'utf-8') return;

  let iconv;
  try { iconv = require('iconv-lite'); } catch (e) { return; }  // 没装依赖就保持原样

  // 派生进程拿到的是系统默认控制台，其代码页即交互式终端通常使用的那个
  let codePage = 0;
  try {
    const raw = execFileSync('cmd.exe', ['/c', 'chcp'], {
      windowsHide: true, encoding: 'buffer', stdio: ['ignore', 'pipe', 'ignore'],
    });
    // chcp 的输出本身也按该代码页编码，只有数字是 ASCII，从 latin1 里取即可
    const m = /:\s*(\d+)/.exec(raw.toString('latin1'));
    codePage = m ? Number(m[1]) : 0;
  } catch (e) {
    return;                                            // 取不到代码页：保持原样
  }

  const encoding = CONSOLE_ENCODINGS[codePage];
  if (!encoding) return;

  // 代码页装不下中文时（例如英文系统的 437）宁可保持 UTF-8，免得整成乱码
  const probe = '中文日志';
  if (iconv.decode(iconv.encode(probe, encoding), encoding) !== probe) return;

  const patch = (level, stream) => {
    console[level] = (...args) => {
      stream.write(iconv.encode(util.format(...args) + '\n', encoding));
    };
  };
  patch('log', process.stdout);
  patch('info', process.stdout);
  patch('warn', process.stderr);
  patch('error', process.stderr);
}

// ---- 目录解析 ----
// root 是应用根目录（静态文件与 base/ 的所在处）。
// packagedExeDir 供 Electron 便携版确定数据根。

/**
 * 创建一份目录解析器。返回的函数都绑定到同一个 root，
 * 避免各处散落的 __dirname 让打包后的路径失配。
 */
function createPaths(opts) {
  const root = path.resolve(opts.root);

  const storage = require('./data-paths');
  const dirs = storage.prepare(process.env.PORTABLE_EXECUTABLE_DIR || opts.packagedExeDir || root);
  const bundled = path.join(root, 'base');
  const resolveBaseDir = () => fs.existsSync(dirs.base) ? dirs.base : bundled;
  // 用户第一次确认更新时才生成工作副本，随包参考库始终只读。
  function writableBase() {
    if (!fs.existsSync(dirs.base)) {
      const stage = path.join(dirs.tmp, 'base-copy-' + require('crypto').randomUUID());
      storage.copyVerified(bundled, stage);
      fs.renameSync(stage, dirs.base);
      CrawlerEngine.configure({ baseDir: dirs.base });
    }
    return dirs.base;
  }
  ImgExport.configure({ imagesDir: dirs.images });
  return {
    root, dirs, resolveBaseDir, writableBase,
    resolveOutputDir: () => dirs.exports,
    resolveImagesDir: () => dirs.images,
    resolveLegacyImagesDir: () => '',
    resolveDataDir: () => dirs.root,
    resolveDbPath: () => dirs.db,
  };
}

// ---- 静态文件响应 ----
function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (err.code === 'ENOENT' || err.code === 'EISDIR') {
        res.writeHead(404);
        return res.end('Not Found');
      }
      res.writeHead(500);
      return res.end('Internal Server Error');
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

/**
 * 发送 index.html，并把首屏设置（主题、侧栏等）同步注入页面。
 * 这样页面第一次绘制前就能拿到数据库里的设置，避免先亮后暗的闪烁；
 * 注入失败时占位符保持 null，页面回退到 localStorage。
 */
function sendIndexHtml(res, filePath) {
  fs.readFile(filePath, 'utf8', (err, html) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    let settings = {};
    try {
      if (Db.isOpen()) settings = Db.readSettings();
    } catch (e) { /* 读不到设置就按空对象，页面回退 localStorage */ }
    let json = JSON.stringify(settings || {});
    json = json.replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    const marker = '/*__POSTMARK_SETTINGS__*/null';
    const out = html.indexOf(marker) >= 0 ? html.replace(marker, json) : html;
    res.writeHead(200, {
      'Content-Type': MIME['.html'],
      'Cache-Control': 'no-cache',
    });
    res.end(out);
  });
}

/**
 * 数据库接口只接受本机同源请求：
 *   - Host 必须是 localhost / 127.0.0.1 / [::1]（防 DNS rebinding）；
 *   - 带了 Origin / Referer 的，必须与 Host 同源（防其它网站跨域写数据）。
 */
function isLocalDbRequest(req) {
  const host = String((req.headers && req.headers.host) || '');
  const hostName = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  if (hostName !== '127.0.0.1' && hostName !== 'localhost' && hostName !== '::1') return false;
  const origin = req.headers && req.headers.origin;
  if (origin) {
    try {
      return new URL(origin).host === host;
    } catch (e) {
      return false;
    }
  }
  const referer = req.headers && req.headers.referer;
  if (referer) {
    try {
      return new URL(referer).host === host;
    } catch (e) {
      return false;
    }
  }
  return true;
}

/**
 * 流式发送文件（用于 output/ 下的备份包与报告）。
 * 备份 zip 可能上百 MB，sendFile 那种「整文件读进内存」的写法会白白占一份内存。
 */
function sendFileStream(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
    });
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      try { res.destroy(); } catch (e) { /* ignore */ }
    });
    stream.pipe(res);
  });
}

// ---- 工具：读取并解析 JSON 请求体 ----
// maxBytes 可按路由放宽：图片走 base64 传输，1 MiB 的默认上限连一张手机照都装不下。
function readJsonBody(req, maxBytes) {
  const limit = maxBytes || MAX_BODY_BYTES;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        const err = new Error(`请求体过大（上限 ${Math.round(limit / 1048576)} MB）`);
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        // 客户端发来的数据有误，属于 400 而非服务端故障
        const err = new Error('请求体不是合法 JSON');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

// ============================================================
// OpenStreetMap 瓦片代理
// ------------------------------------------------------------
// 渲染层不直接向 tile.openstreetmap.org 取瓦片，原因有两个：
//   1. index.html 为了 17TRACK 设了 <meta name="referrer" content="no-referrer">，
//      OSM 会以「Referer is required by tile usage policy」返回 403；
//   2. OSM 的使用条款要求客户端带上能标识应用的 User-Agent，浏览器里的 UA
//      由 Electron / WebView 决定，改不了。
// 服务端代取可以同时满足这两点：带明确的 User-Agent、不需要 Referer
// （条款里写明 native app 可以没有 Referer），并按条款返回 7 天缓存头。
// 瓦片在内存里留最近 400 张，重复浏览不再回源。
// ============================================================

const OSM_TILE_HOST = 'tile.openstreetmap.org';
const OSM_TILE_UA = 'PostmarkCollector/1.1 (local desktop app)';
const OSM_TILE_CACHE_MAX = 400;
/** key(z/x/y) → { type, buffer } */
const OSM_TILE_CACHE = new Map();

/**
 * GET /api/osm/{z}/{x}/{y}.png → 转发 OSM 瓦片。
 * @param {string} urlPath 已解码、不含 query 的路径
 * @param {http.ServerResponse} res
 */
function serveOsmTile(urlPath, res) {
  const match = /^\/api\/osm\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.png$/.exec(urlPath);
  if (!match) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad tile path');
  }

  const z = Number(match[1]);
  const x = Number(match[2]);
  const y = Number(match[3]);
  const limit = Math.pow(2, z);
  if (z > 19 || x >= limit || y >= limit) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad tile coords');
  }

  const key = `${z}/${x}/${y}`;
  const cached = OSM_TILE_CACHE.get(key);
  if (cached) {
    res.writeHead(200, {
      'Content-Type': cached.type,
      'Content-Length': cached.buffer.length,
      'Cache-Control': 'public, max-age=604800',
      'X-Tile-Cache': 'hit',
    });
    return res.end(cached.buffer);
  }

  const tileReq = https.request({
    host: OSM_TILE_HOST,
    path: `/${z}/${x}/${y}.png`,
    method: 'GET',
    timeout: 15000,
    headers: {
      'User-Agent': OSM_TILE_UA,
      'Accept': 'image/png,image/*;q=0.8',
    },
  }, (tileRes) => {
    const chunks = [];
    tileRes.on('data', (chunk) => chunks.push(chunk));
    tileRes.on('end', () => {
      if (tileRes.statusCode !== 200) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(`tile upstream ${tileRes.statusCode}`);
      }
      const buffer = Buffer.concat(chunks);
      const type = String(tileRes.headers['content-type'] || 'image/png');
      if (OSM_TILE_CACHE.size >= OSM_TILE_CACHE_MAX) {
        const oldest = OSM_TILE_CACHE.keys().next().value;
        if (oldest !== undefined) OSM_TILE_CACHE.delete(oldest);
      }
      OSM_TILE_CACHE.set(key, { type, buffer });
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': buffer.length,
        'Cache-Control': 'public, max-age=604800',
      });
      res.end(buffer);
    });
  });

  tileReq.on('timeout', () => tileReq.destroy(new Error('tile timeout')));
  tileReq.on('error', () => {
    if (res.headersSent) return;
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('tile fetch failed');
  });
  tileReq.end();
}

/**
 * 把请求体原样流式落盘（备份包上传用）。
 * 备份 zip 可能上百 MB，不能走 readJsonBody 那种「全读进内存」的路径；
 * 同时仍然要有一个上限，避免异常客户端把磁盘写满。
 *
 * @param {http.IncomingMessage} req
 * @param {string} destPath
 * @param {number} maxBytes
 * @returns {Promise<{size:number}>}
 */
function receiveToFile(req, destPath, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    let ws = null;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { req.unpipe(); } catch (e) { /* ignore */ }
      try { req.destroy(); } catch (e) { /* ignore */ }
      try { if (ws) ws.destroy(); } catch (e) { /* ignore */ }
      try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (e) { /* ignore */ }
      reject(err);
    };

    ws = fs.createWriteStream(destPath);

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error(`备份包过大（上限 ${Math.round(maxBytes / 1048576)} MB）`);
        err.statusCode = 413;
        fail(err);
      }
    });
    req.on('aborted', () => fail(Object.assign(new Error('上传被中断'), { statusCode: 400 })));
    req.on('error', (e) => fail(e));
    ws.on('error', (e) => fail(e));
    ws.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve({ size });
    });

    req.pipe(ws);
  });
}

/** 列出目录下的 CSV（name/size/mtime），目录不可读时返回空数组 */
function listCsv(dir) {
  try {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.csv'))
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { name: f, size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) {
    console.error('[Postmark] 读取目录失败:', dir, e);
    return [];
  }
}

/**
 * 在 output 中找某个港澳台站点的最新结果。
 * 新格式是 prefix-YYYYMMDD.csv；兼容旧版固定文件名 prefix.csv。
 * 返回 { name, path, size, mtime } 或 null。
 */
function findLatestPostalOutput(dir, prefix) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (e) {
    return null;
  }

  const p = String(prefix || '').toLowerCase();
  let best = null;
  let bestDate = '';
  let bestMtime = -1;

  for (const f of entries) {
    const lower = f.toLowerCase();
    let datePart = '';
    if (lower === `${p}.csv`) {
      datePart = '';
    } else {
      const m = new RegExp(`^${p}-(\\d{8})\\.csv$`).exec(lower);
      if (!m) continue;
      datePart = m[1];
    }

    let st;
    try {
      st = fs.statSync(path.join(dir, f));
      if (!st.isFile()) continue;
    } catch (e) {
      continue;
    }

    if (datePart > bestDate || (datePart === bestDate && st.mtimeMs > bestMtime)) {
      bestDate = datePart;
      bestMtime = st.mtimeMs;
      best = {
        name: f,
        path: path.join(dir, f),
        size: st.size,
        mtime: st.mtimeMs,
      };
    }
  }

  return best;
}

/**
 * 港澳台查询数据源：优先 base/{prefix}+base.csv，没有再用 output 最新结果。
 * 返回给前端的 url 只暴露受控的 /base/ 与 /output/ 路径。
 */
function getPostalSources(outputDir, baseDir) {
  const files = Postal.SITES.map((site) => {
    const basePath = path.join(baseDir, site.baseFile);
    let baseStat = null;
    try {
      const st = fs.statSync(basePath);
      if (st.isFile()) baseStat = st;
    } catch (e) { /* base 尚未更新 */ }

    const latest = findLatestPostalOutput(outputDir, site.prefix);
    let chosen = null;
    if (baseStat && baseStat.size > 0) {
      chosen = {
        source: 'base',
        name: site.baseFile,
        url: '/base/' + encodeURIComponent(site.baseFile),
        size: baseStat.size,
        mtime: baseStat.mtimeMs,
      };
    } else if (latest) {
      chosen = {
        source: 'output',
        name: latest.name,
        url: '/output/' + encodeURIComponent(latest.name),
        size: latest.size,
        mtime: latest.mtime,
      };
    }

    return {
      key: site.key,
      label: site.label,
      source: chosen ? chosen.source : 'none',
      name: chosen ? chosen.name : null,
      url: chosen ? chosen.url : null,
      size: chosen ? chosen.size : 0,
      mtime: chosen ? chosen.mtime : 0,
      baseFile: site.baseFile,
      baseExists: !!baseStat,
      outputName: latest ? latest.name : null,
      outputMtime: latest ? latest.mtime : 0,
    };
  });

  const outputs = Postal.SITES.map((site) => {
    const latest = findLatestPostalOutput(outputDir, site.prefix);
    if (!latest) return null;
    return {
      key: site.key,
      label: site.label,
      name: latest.name,
      url: '/output/' + encodeURIComponent(latest.name),
      size: latest.size,
      mtime: latest.mtime,
    };
  }).filter(Boolean);

  return { files, outputs };
}

/** 用户确认后，把本次作业成功产出的文件复制到 base/ */
function applyPostalBase(jobId, baseDir) {
  const job = postalJobs.get(String(jobId || ''));
  if (!job) {
    const err = new Error('作业不存在或已过期，无法更新 base');
    err.statusCode = 404;
    throw err;
  }
  if (job.state === 'running') {
    const err = new Error('作业仍在运行，不能更新 base');
    err.statusCode = 409;
    throw err;
  }
  if (postalRunningJob && postalRunningJob !== job) {
    const err = new Error('已有港澳台采集作业正在运行，请稍后再更新 base');
    err.statusCode = 409;
    throw err;
  }
  if (!Array.isArray(job.summary)) {
    const err = new Error('该作业没有可用的运行摘要，无法更新 base');
    err.statusCode = 400;
    throw err;
  }
  return PostalBase.applyToBase(job.summary, { baseDir });
}

/**
 * 港澳台采集作业 — 独立于大陆 crawler-engine 的作业表。
 * 只允许一个作业并发；日志逐行写入 job.logs，前端用 cursor 增量拉取。
 */
const postalJobs = new Map();
let postalRunningJob = null;

function startPostalJob(body, outputDir, logDir) {
  if (postalRunningJob) {
    const err = new Error('已有港澳台采集作业正在运行，请等待其结束');
    err.statusCode = 409;
    throw err;
  }

  const only = Array.isArray(body.only)
    ? body.only
    : (body.only ? String(body.only).split(',') : undefined);
  const delay = body.delay == null ? 0.4 : Number(body.delay);
  const timeout = body.timeout == null ? 30 : Number(body.timeout);
  const attempts = body.attempts == null ? 3 : Number(body.attempts);

  const job = {
    id: `postal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    state: 'running',
    logs: [],
    startedAt: new Date().toISOString(),
    finishedAt: null,
    summary: null,
    outputDir: null,
    logFile: null,
    error: null,
  };
  postalJobs.set(job.id, job);
  postalRunningJob = job;

  // 只保留最近 10 个作业，避免长时间运行时日志无限增长
  while (postalJobs.size > 10) {
    const oldest = postalJobs.keys().next().value;
    if (oldest === job.id) break;
    postalJobs.delete(oldest);
  }

  Postal.runAll({
    logDir,
    outputDir,
    only,
    delayMs: Number.isFinite(delay) ? Math.max(0, delay) * 1000 : 400,
    timeoutMs: Number.isFinite(timeout) ? Math.max(1, timeout) * 1000 : 30000,
    maxAttempts: Number.isFinite(attempts) ? Math.max(1, Math.floor(attempts)) : 3,
    dryRun: body.dryRun === true || body.dryRun === 'true' || body.dryRun === 1,
    onLine: (line) => { job.logs.push(line); },
  }).then((result) => {
    job.summary = result.summary;
    job.outputDir = result.outputDir;
    job.logFile = result.logFile;
    job.state = result.ok ? 'done' : 'failed';
    if (!result.ok) job.error = '部分站点采集失败，详见运行摘要';
  }).catch((e) => {
    job.state = 'failed';
    job.error = e && e.message ? e.message : String(e);
    job.logs.push(`[ERROR] ${job.error}`);
  }).finally(() => {
    job.finishedAt = new Date().toISOString();
    if (postalRunningJob === job) postalRunningJob = null;
  });

  return job;
}

function getPostalStatus(jobId, cursor) {
  const job = postalJobs.get(jobId);
  if (!job) return null;
  const start = Math.max(0, Math.min(Number(cursor) || 0, job.logs.length));
  return {
    jobId: job.id,
    state: job.state,
    logs: job.logs.slice(start),
    cursor: job.logs.length,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    summary: job.summary,
    outputDir: job.outputDir,
    logFile: job.logFile,
    error: job.error,
  };
}

/**
 * 处理一次请求。抽成独立函数是为了让 createServer 保持简短，
 * 也方便将来单独测路由。
 */
function createRequestHandler(paths) {
  const { root, resolveBaseDir, resolveOutputDir, resolveImagesDir, resolveLegacyImagesDir } = paths;

  /**
   * 备份 / 快照的数据来源：数据库启用且已完成首次迁移时用数据库导出，
   * 否则（回退开关 / 数据库不可用）仍用前端传来的 localStorage 表。
   */
  function dbTablesForBackup() {
    return Db.exportBackupTables();
  }

  return async function handleRequest(req, res) {
    // 解析路径 (去掉 query string + URL 解码)
    const qIndex = req.url.indexOf('?');
    const query = new URLSearchParams(qIndex >= 0 ? req.url.slice(qIndex + 1) : '');
    let urlPath = qIndex >= 0 ? req.url.slice(0, qIndex) : req.url;
    try { urlPath = decodeURIComponent(urlPath); } catch (e) { /* 保留原始路径 */ }

    const dbBacked = Db.isOpen() && Db.getMigration().done;

    // 方法的限制：作业与图片接口放行 POST，其余一律 GET；数据库接口前缀放行 POST
    const allowPost = POST_ROUTES.includes(urlPath) || urlPath.startsWith(DB_ROUTE_PREFIX);
    if (req.method !== 'GET' && !(allowPost && req.method === 'POST')) {
      res.writeHead(405);
      return res.end('Method Not Allowed');
    }

    if (['/api/cache/clear', '/api/cache/file', '/api/export'].includes(urlPath)) {
      if (!isLocalDbRequest(req) || req.headers['sec-fetch-site'] === 'cross-site')
        return sendJson(res, 403, { error: '仅允许本机请求' });
      const { dirs } = paths;
      try {
        if (urlPath === '/api/cache/file') {
          const key = query.get('key') || '';
          if (key !== 'oref_coords' && !/^geojson_cache_\d{6}$/.test(key))
            return sendJson(res, 400, { error: '未知缓存项' });
          const file = path.join(key === 'oref_coords' ? dirs.coords : dirs.maps, key + '.json');
          if (req.method === 'GET') {
            if (!fs.existsSync(file)) return sendJson(res, 200, { value: null });
            return sendJson(res, 200, { value: JSON.parse(fs.readFileSync(file, 'utf8')) });
          }
          const body = await readJsonBody(req, 64 * 1024 * 1024);
          fs.writeFileSync(file + '.part', JSON.stringify(body.value));
          fs.renameSync(file + '.part', file);
          return sendJson(res, 200, { ok: true });
        }
        if (req.method !== 'POST') return sendJson(res, 405, { error: '需要 POST' });
        if (urlPath === '/api/cache/clear') {
          if (!dbBacked) return sendJson(res, 409, { error: '请先完成数据库迁移' });
          fs.writeFileSync(dirs.clear, '1');
          return sendJson(res, 200, { ok: true });
        }
        const name = query.get('name') || '';
        if (!/^[^<>:"/\\|?*\x00-\x1f]+\.(json|csv|xlsx|png|jpg|jpeg|webp|svg)$/i.test(name)
            || /^(con|prn|aux|nul|com\d|lpt\d)\./i.test(name))
          return sendJson(res, 400, { error: '不支持的导出文件名' });
        const { name: stem, ext } = path.parse(name);
        const tmp = path.join(dirs.tmp, require('crypto').randomUUID() + '.part');
        await receiveToFile(req, tmp, 256 * 1024 * 1024);
        try {
          for (let i = 0; ; i++) {
            const file = path.join(dirs.exports, i ? stem + '-' + i + ext : name);
            try {
              fs.copyFileSync(tmp, file, fs.constants.COPYFILE_EXCL);
              return sendJson(res, 200, { file });
            } catch (e) { if (e.code !== 'EEXIST') throw e; }
          }
        } finally { try { fs.unlinkSync(tmp); } catch { /* 缓存清理时回收 */ } }
      } catch (e) { return sendJson(res, 400, { error: e.message }); }
    }

    // ---------- 工具箱 · 机戳查询 ----------
    if (urlPath === '/api/tools/uprins') {
      try {
        const body = await readJsonBody(req);
        const result = await Uprins.parse(body && body.url);
        return sendJson(res, 200, {
          ok: true,
          text: result.text,
          fields: result.fields,
          image: result.image || null,
        });
      } catch (e) {
        const status = e.statusCode || 500;
        if (status >= 500) console.error('[Postmark] 机戳查询接口异常:', e);
        return sendJson(res, status, { ok: false, error: e.message || String(e) });
      }
    }

    // ---------- 机构号查询（按网点名称 / 按机构号 / 按邮编 / 营业状态） ----------
    // 11185 的网点接口不接受带 Origin 的请求（403），只能由服务端代发；
    // 这里不落盘、不建表，只把单次查询结果回给渲染层。
    if (urlPath === '/api/orgcode/lookup'
        || urlPath === '/api/orgcode/lookup-code'
        || urlPath === '/api/orgcode/status'
        || urlPath === '/api/orgcode/theme-by-postal') {
      try {
        const body = await readJsonBody(req);
        let result;
        if (urlPath === '/api/orgcode/lookup-code') {
          result = await OrgCode.lookupByCode(body || {});
        } else if (urlPath === '/api/orgcode/status') {
          result = await OrgCode.lookupStatus(body || {});
        } else if (urlPath === '/api/orgcode/theme-by-postal') {
          result = await OrgCode.listThemeByPostal(body || {});
        } else {
          result = await OrgCode.lookup(body || {}, { root });
        }
        return sendJson(res, 200, result);
      } catch (e) {
        const status = e.statusCode || 500;
        if (status >= 500) console.error('[Postmark] 机构号查询接口异常:', e);
        return sendJson(res, status, {
          ok: false,
          matched: false,
          error: e.message || String(e),
        });
      }
    }

    // ---------- OpenStreetMap 瓦片（服务端代取，见 serveOsmTile） ----------
    if (urlPath.startsWith('/api/osm/')) {
      return serveOsmTile(urlPath, res);
    }

    // ---------- 港澳台采集接口 ----------
    if (urlPath.startsWith('/api/postal/')) {
      try {
        if (urlPath === '/api/postal/crawl/start') {
          const body = await readJsonBody(req);
          const job = startPostalJob(body || {}, resolveOutputDir(), paths.dirs.logs);
          return sendJson(res, 200, { jobId: job.id });
        }

        if (urlPath === '/api/postal/crawl/status') {
          const jobId = query.get('job');
          const cursor = Number(query.get('cursor')) || 0;
          const status = getPostalStatus(jobId, cursor);
          if (!status) return sendJson(res, 404, { error: '作业不存在或已过期' });
          return sendJson(res, 200, status);
        }

        if (urlPath === '/api/postal/apply-base') {
          const body = await readJsonBody(req);
          const result = applyPostalBase(body && body.jobId, paths.writableBase());
          return sendJson(res, 200, result);
        }

        if (urlPath === '/api/postal/files') {
          return sendJson(res, 200, getPostalSources(resolveOutputDir(), resolveBaseDir()));
        }

        res.writeHead(404);
        return res.end('Not Found');
      } catch (e) {
        const status = e.statusCode || 500;
        if (status >= 500) console.error('[Postmark] 港澳台采集接口异常:', e);
        return sendJson(res, status, { error: e.message || String(e) });
      }
    }

    // ---------- 爬虫接口 ----------
    if (urlPath.startsWith('/api/crawl/')) {
      try {
        // 省份表（供 UI 多选）
        if (urlPath === '/api/crawl/provinces') {
          res.setHeader('X-Postmark-Root', Buffer.from(paths.dirs.root).toString('hex'));
          return sendJson(res, 200, CrawlerEngine.PROVINCES);
        }

        // 清理 output 过期文件: body { apply:false } 只预览，{ apply:true } 才删除
        if (urlPath === '/api/crawl/output-cleanup') {
          const body = await readJsonBody(req);
          if (CrawlerEngine.hasAnyRunningJob() || postalRunningJob) {
            return sendJson(res, 409, {
              error: '有采集或对比作业正在运行，请等待结束后再清理过期文件',
            });
          }
          const dir = resolveOutputDir();
          const prefixes = new Set([
            ...CrawlerEngine.PROVINCES.map((p) => `post${p.abbr}`),
            ...CrawlerEngine.PROVINCES.map((p) => `spb${p.abbr}`),
            ...Postal.SITES.map((s) => s.prefix),
          ]);
          if (body.apply === true) {
            const result = OutputClean.clean(dir, new Date(), prefixes);
            console.log(`[Postmark] output 过期文件清理：删除 ${result.total} 个，失败 ${result.failed.length} 个`);
            return sendJson(res, 200, { ok: true, applied: true, ...result });
          }
          return sendJson(res, 200, { ok: true, applied: false, ...OutputClean.scan(dir, new Date(), prefixes) });
        }

        // 启动作业: body { kind: 'crawl'|'compare'|'apply-base'|'cross', ... }
        if (urlPath === '/api/crawl/start') {
          const body = await readJsonBody(req);
          const kind = body.kind || 'crawl';

          // 同一类型不并发，避免两个爬取互相抢占（不同省之间的请求频率翻倍）
          if (CrawlerEngine.hasRunningJob(kind)) {
            return sendJson(res, 409, {
              error: `已有同类作业正在运行，请等待其结束或先取消`,
            });
          }

          let job;
          if (kind === 'crawl') {
            job = CrawlerEngine.startCrawl(body);
          } else if (kind === 'compare') {
            job = CrawlerEngine.startCompare();
          } else if (kind === 'apply-base') {
            paths.writableBase();
            job = CrawlerEngine.applyBase();
          } else if (kind === 'cross') {
            job = CrawlerEngine.startCrossCompare(body);
          } else {
            return sendJson(res, 400, { error: `未知的作业类型: ${kind}` });
          }

          return sendJson(res, 200, { jobId: job.id, kind });
        }

        // 轮询状态: ?job=<id>&cursor=<n>
        if (urlPath === '/api/crawl/status') {
          const jobId = query.get('job');
          const cursor = Number(query.get('cursor')) || 0;
          const status = CrawlerEngine.getStatus(jobId, cursor);
          if (!status) return sendJson(res, 404, { error: '作业不存在或已过期' });
          return sendJson(res, 200, status);
        }

        // 取消作业: body { job: <id> }
        if (urlPath === '/api/crawl/cancel') {
          const body = await readJsonBody(req);
          const ok = CrawlerEngine.cancel(body.job);
          return sendJson(res, 200, { cancelled: ok });
        }

        res.writeHead(404);
        return res.end('Not Found');
      } catch (e) {
        const status = e.statusCode || 500;
        if (status >= 500) console.error('[Postmark] 爬虫接口异常:', e);
        return sendJson(res, status, { error: e.message || String(e) });
      }
    }

    // ---------- 数据库接口（P0-A：SQLite 是业务数据的唯一权威来源） ----------
    // 所有接口都要求本机同源。GET 只读；写操作一律 POST /api/db/tx，整批一个事务。
    if (urlPath.startsWith(DB_ROUTE_PREFIX)) {
      try {
        if (!isLocalDbRequest(req)) {
          return sendJson(res, 403, { ok: false, error: '数据库接口只接受本机同源请求' });
        }
        if (!Db.isOpen()) {
          return sendJson(res, 503, {
            ok: false,
            error: Db.getLastError() || '数据库未启用',
          });
        }

        if (urlPath === '/api/db/bootstrap' && req.method === 'GET') {
          return sendJson(res, 200, Db.bootstrap());
        }

        if (urlPath === '/api/db/migration' && req.method === 'GET') {
          return sendJson(res, 200, { ok: true, migration: Db.getMigration(), userVersion: Db.schemaVersion() });
        }

        if (urlPath.startsWith('/api/db/table/') && req.method === 'GET') {
          const name = urlPath.slice('/api/db/table/'.length);
          if (Db.DATA_TABLES.includes(name)) {
            return sendJson(res, 200, { ok: true, table: name, rows: Db.listRows(name) });
          }
          const trashMatch = /^trash_(records|meters|mails|returns|wishes)$/.exec(name);
          if (trashMatch) {
            return sendJson(res, 200, { ok: true, table: name, rows: Db.listTrash(trashMatch[1]) });
          }
          return sendJson(res, 404, { ok: false, error: '未知的数据表: ' + name });
        }

        if (urlPath === '/api/db/tx' && req.method === 'POST') {
          const body = await readJsonBody(req, 64 * 1024 * 1024);
          const result = Db.applyTx(body && body.ops);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (urlPath === '/api/db/migrate' && req.method === 'POST') {
          const body = await readJsonBody(req, 128 * 1024 * 1024);
          const result = Db.migrate(body);
          return sendJson(res, 200, { ok: true, ...result });
        }

        return sendJson(res, 404, { ok: false, error: '未知的数据库接口: ' + urlPath });
      } catch (e) {
        const status = e.statusCode || 500;
        if (status >= 500) console.error('[Postmark] 数据库接口异常:', e);
        return sendJson(res, status, { ok: false, error: e.message || String(e) });
      }
    }

    // ---------- 备份 / 恢复 / 自动快照 ----------
    // 记录在 localStorage（渲染层），图片在磁盘（服务端）。整包备份必须由服务端
    // 把两者合到一个 zip 里；恢复时图片也由服务端落盘，前端只负责写回六张表。
    if (urlPath.startsWith('/api/backup/')) {
      try {
        // 备份文件列表（data/backups 下的 .zip 与 .json）
        if (urlPath === '/api/backup/files') {
          return sendJson(res, 200, Backup.listBackups());
        }

        // 自动快照：只写数据表 JSON，体积小、可以每次启动都跑
        if (urlPath === '/api/backup/snapshot') {
          const body = await readJsonBody(req, 128 * 1024 * 1024);
          // 数据库启用且已迁移时，快照直接由数据库导出（不信任前端传来的表）；
          // 旧模式（回退开关 / 数据库不可用）仍用前端传上来的 localStorage 表。
          const tables = Backup.normalizeTables(dbBacked ? dbTablesForBackup() : body.tables);
          const counts = Backup.countsOf(tables);
          if (counts.records + counts.meters + counts.mails + counts.returns + counts.wishes === 0) {
            return sendJson(res, 400, { error: '当前没有可保存的数据' });
          }
          const result = Backup.writeSnapshot(tables, {
            reason: body.reason,
            keep: body.keep,
          });
          return sendJson(res, 200, { ok: true, ...result });
        }

        // 完整备份包：六表 + 图片（当前目录 + 旧目录）
        if (urlPath === '/api/backup/create') {
          const body = await readJsonBody(req, 128 * 1024 * 1024);
          const result = Backup.createPackage(dbBacked ? dbTablesForBackup() : body.tables, {
            base: body.base,
            note: body.note,
          });
          return sendJson(res, 200, { ok: true, ...result });
        }

        // 上传备份包 → 解到暂存目录，返回清单供用户确认（不直接改正式数据）
        if (urlPath === '/api/backup/inspect') {
          const token = Backup.newToken();
          const zipPath = Backup.stagingZipPath(token);
          const info = await receiveToFile(req, zipPath, Backup.maxUploadBytes());
          if (!info.size) {
            try { fs.unlinkSync(zipPath); } catch (e) { /* ignore */ }
            return sendJson(res, 400, { error: '备份包为空' });
          }
          const result = Backup.inspect(zipPath, token);
          return sendJson(res, 200, result);
        }

        // 确认恢复：把暂存图片搬进正式图片目录
        if (urlPath === '/api/backup/apply') {
          const body = await readJsonBody(req);
          const result = Backup.applyRestore(body.token, { images: body.images });
          return sendJson(res, 200, { ok: true, ...result });
        }

        // 取消恢复：清掉暂存
        if (urlPath === '/api/backup/discard') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, { ok: true, ...Backup.discard(body.token) });
        }

        // 删除备份文件：单个 { name }，或批量 { names: [...] }（数据快照批量清理）
        if (urlPath === '/api/backup/delete') {
          const body = await readJsonBody(req);
          if (Array.isArray(body.names)) {
            return sendJson(res, 200, { ok: true, ...Backup.deleteFiles(body.names) });
          }
          return sendJson(res, 200, { ok: true, ...Backup.deleteFile(body.name) });
        }

        res.writeHead(404);
        return res.end('Not Found');
      } catch (e) {
        const status = e.statusCode || 500;
        if (status >= 500) console.error('[Postmark] 备份接口异常:', e);
        return sendJson(res, status, { error: e.message || String(e) });
      }
    }

    // ---------- 图片接口（录入日戳 → 上传图片） ----------
    // 渲染层负责解码/裁剪/旋转/增强并编码，服务端只负责「校验 + 落到正确的位置」。
    if (urlPath.startsWith('/api/images/')) {
      try {
        const info = ImgExport.getInfo();

        // 配置与目录信息（前端用它显示「保存位置」）
        if (urlPath === '/api/images/config') {
          return sendJson(res, 200, {
            imagesDir: info.imagesDir,
            legacyDir: info.legacyDir,
            legacyExists: info.legacyExists,
            custom: info.custom,
            maxFileBytes: info.maxFileBytes,
            unfiledDir: info.unfiledDir,
          });
        }

        // 全量图片列表（图片管理 / 孤儿治理）：前端与记录里的 photos 比对
        if (urlPath === '/api/images/all') {
          const limit = Number(query.get('limit')) || 0;
          return sendJson(res, 200, {
            imagesDir: info.imagesDir,
            legacyDir: info.legacyDir,
            files: ImgExport.listAll({ limit }),
          });
        }

        // 把旧目录 output/images 的图片迁移到当前目录（保留相对路径）
        if (urlPath === '/api/images/migrate-legacy') {
          await readJsonBody(req);            // 请求体为空对象，读掉以免连接复用出问题
          const result = ImgExport.migrateLegacy({});
          return sendJson(res, 200, { ok: true, ...result });
        }

        // 重名检测: ?name=&subdir=
        if (urlPath === '/api/images/exists') {
          const name = query.get('name') || '';
          const subdir = query.get('subdir') || '';
          if (!name) return sendJson(res, 400, { error: '缺少 name 参数' });
          const hit = ImgExport.exists(name, subdir);
          return sendJson(res, 200, {
            exists: hit.exists,
            fileName: hit.relPath.split('/').pop(),
            relPath: hit.relPath,
            size: hit.size,
          });
        }

        // 图片列表: ?subdir=&limit=
        if (urlPath === '/api/images/list') {
          const files = ImgExport.list({
            subdir: query.get('subdir') || '',
            limit: Number(query.get('limit')) || 500,
          });
          return sendJson(res, 200, { imagesDir: info.imagesDir, files });
        }

        // 保存: body { dataUrl, fileName, subdir, conflict }
        if (urlPath === '/api/images/save') {
          const body = await readJsonBody(req, info.maxUploadBytes);
          const result = ImgExport.save({
            dataUrl: body.dataUrl,
            fileName: body.fileName,
            subdir: body.subdir,
            conflict: body.conflict,
          });
          return sendJson(res, 200, {
            ok: true,
            imagesDir: info.imagesDir,
            relPath: result.relPath,
            fileName: result.fileName,
            size: result.size,
            renamed: result.renamed,
            overwritten: result.overwritten,
          });
        }

        // 删除: body { fileName, subdir } 或 { relPath, legacy }
        // 图片管理页按相对路径删（可能是旧目录里的文件），录入表单仍用 fileName + subdir。
        if (urlPath === '/api/images/delete') {
          const body = await readJsonBody(req);
          if (body && body.relPath) {
            const result = ImgExport.removePath(body.relPath, { legacy: body.legacy === true });
            return sendJson(res, 200, { ok: true, deleted: result.deleted, relPath: result.relPath });
          }
          const result = ImgExport.remove(body.fileName, body.subdir);
          return sendJson(res, 200, { ok: true, deleted: result.deleted, relPath: result.relPath });
        }

        res.writeHead(404);
        return res.end('Not Found');
      } catch (e) {
        const status = e.statusCode || 500;
        if (status >= 500) console.error('[Postmark] 图片接口异常:', e);
        return sendJson(res, status, {
          error: e.message || String(e),
          conflict: Boolean(e.conflict),
          fileName: e.fileName || '',
        });
      }
    }

    // ---------- 应用信息（关于页：版本 / 运行环境 / 数据目录） ----------
    if (urlPath === '/api/app-info') {
      let pkg = {};
      try {
        pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      } catch (e) { /* 读不到 package.json 时只回运行环境 */ }
      return sendJson(res, 200, {
        name: pkg.productName || pkg.name || 'postmark-system',
        version: pkg.version || '',
        description: pkg.description || '',
        license: pkg.license || '',
        author: typeof pkg.author === 'string' ? pkg.author : '',
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        paths: {
          root,
          base: resolveBaseDir(),
          output: resolveOutputDir(),
          images: resolveImagesDir(),
          data: paths.resolveDataDir(),
          db: Db.getDbPath() || paths.resolveDbPath(),
        },
      });
    }

    // 产出目录文件列表（镜像 /api/base-files）
    if (urlPath === '/api/output-files') {
      return sendJson(res, 200, listCsv(resolveOutputDir()));
    }

    // 爬取产出 CSV: /output/* 映射到解析后的可写目录
    if (urlPath.startsWith('/output/')) {
      const rel = urlPath.slice('/output/'.length);
      const [prefix, outDir] = rel.startsWith('backup/') ? ['backup/', paths.dirs.backups]
        : rel.startsWith('_refstage/') ? ['_refstage/', path.join(paths.dirs.tmp, '_refstage')]
        : ['', resolveOutputDir()];
      const target = path.resolve(outDir, rel.slice(prefix.length));
      if (!target.startsWith(outDir + path.sep)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      if (/\.svg$/i.test(target)) res.setHeader('Content-Disposition', 'attachment');
      return sendFileStream(res, target);
    }

    // 已保存图片: /images/<子目录>/<文件名> 映射到解析后的图片目录
    if (urlPath.startsWith('/images/')) {
      const imgDir = path.resolve(resolveImagesDir());
      const target = path.resolve(imgDir, urlPath.slice('/images/'.length));
      if (target !== imgDir && !target.startsWith(imgDir + path.sep)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }

      if (!fs.existsSync(target)) {
        const legacyDir = resolveLegacyImagesDir();
        if (legacyDir) {
          const legacyRoot = path.resolve(legacyDir);
          const legacyTarget = path.resolve(legacyRoot, urlPath.slice('/images/'.length));
          if ((legacyTarget === legacyRoot || legacyTarget.startsWith(legacyRoot + path.sep))
              && fs.existsSync(legacyTarget)) {
            return sendFile(res, legacyTarget);
          }
        }
      }

      return sendFile(res, target);
    }

    // API: 列出 base 目录下的网点 CSV 文件
    if (urlPath === '/api/base-files') {
      return sendJson(res, 200, listCsv(resolveBaseDir()));
    }

    // 网点 CSV: /base/* 映射到解析后的 base 目录（可写副本优先）
    if (urlPath.startsWith('/base/')) {
      const baseDir = path.resolve(resolveBaseDir());
      const target = path.resolve(baseDir, urlPath.slice('/base/'.length));
      if (!target.startsWith(baseDir + path.sep)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      return sendFile(res, target);
    }

    const safePath = path.normalize(urlPath).replace(/^(\.\.(\/|\\|$))+/, '');
    // Windows 会把首页的 / 规范化为反斜杠，先映射到具体文件再做目录校验。
    let filePath = path.join(root, safePath === path.sep ? 'index.html' : safePath);

    // 静态文件不能绕过业务接口直接读取数据库、密钥或会话。
    const resolved = path.resolve(filePath);
    const relative = path.relative(paths.dirs.root, resolved);
    const topDir = path.relative(root, resolved).split(path.sep)[0].toLowerCase();
    if (['data', 'images', 'output', '.userdata'].includes(topDir) || !resolved.startsWith(path.resolve(root) + path.sep) ||
        (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    // 如果是目录，尝试 index.html
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      filePath = path.join(resolved, 'index.html');
    }

    if (path.basename(filePath).toLowerCase() === 'index.html') {
      return sendIndexHtml(res, filePath);
    }

    sendFile(res, filePath);
  };
}

/**
 * 创建（但不启动）HTTP 服务器。
 * @param {{root?:string, packagedExeDir?:string}} [opts]
 */
function createServer(opts) {
  const options = opts || {};
  const root = options.root || path.join(__dirname);
  const paths = createPaths({ root, packagedExeDir: options.packagedExeDir });

  // 爬虫引擎的目录配置（必须在任何爬虫接口被调用前注入）
  CrawlerEngine.configure({
    outputDir: paths.resolveOutputDir(),
    baseDir: paths.resolveBaseDir(),
    cacheDir: paths.dirs.coords,
    tmpDir: paths.dirs.tmp,
    sessionsDir: paths.dirs.sessions,
    logDir: paths.dirs.logs,
  });

  // 图片目录配置（必须在任何 /api/images/* 被调用前注入）
  const imagesDir = paths.resolveImagesDir();

  // 备份目录配置（必须在任何 /api/backup/* 被调用前注入）
  Backup.configure({
    rootDir: paths.root,
    backupDir: paths.dirs.backups,
    tmpDir: paths.dirs.tmp,
    outputDir: paths.resolveOutputDir(),
    imagesDir,
    legacyImagesDir: paths.resolveLegacyImagesDir(),
    keep: Number(process.env.POSTMARK_BACKUP_KEEP) || undefined,
  });
  // 上次异常退出可能留下半截暂存目录：启动时清一遍
  try { Backup.pruneStaging(); } catch (e) { /* 清理失败不影响启动 */ }

  // 数据库配置：启动时打开 data/postmark.db 并跑 schema 迁移。
  // 数据库打不开（例如 Node 缺少 node:sqlite）不阻止启动：前端会回退 localStorage，
  // 原数据不丢；错误留给 /api/db/* 与关于页显示。
  try {
    Db.configure({ dbPath: options.dbPath || paths.resolveDbPath() });
  } catch (e) {
    console.error('[Postmark] 数据库初始化失败，将回退浏览器本地数据:', e && e.message ? e.message : e);
  }

  const server = http.createServer(createRequestHandler(paths));
  server.__postmarkPaths = paths;              // 供测试脚本检查解析结果
  server.on('close', () => {
    try { Db.close(); } catch (e) { /* ignore */ }
  });
  return server;
}

/**
 * 启动服务器。
 * @param {{root?:string, packagedExeDir?:string, host?:string, port?:number,
 *          onListening?:function}} [opts]
 * @returns {Promise<{server:http.Server, port:number, host:string, root:string, paths:object}>}
 */
function start(opts) {
  const options = opts || {};
  const host = options.host || DEFAULT_HOST;
  const port = options.port === undefined ? DEFAULT_PORT : options.port;

  return new Promise((resolve, reject) => {
    const server = createServer(options);

    // 端口被占用时**不切换到随机端口**：Local Storage 按 origin 隔离，
    // 换端口等于换一份数据，用户会以为记录丢了。这里直接报错，由调用方决定怎么办。
    server.once('error', (err) => {
      server.removeAllListeners('error');
      reject(err);
    });

    server.listen(port, host, () => {
      const actual = server.address().port;
      server.removeAllListeners('error');
      resolve({
        server,
        port: actual,
        host,
        root: server.__postmarkPaths.root,
        paths: server.__postmarkPaths,
      });
      if (typeof options.onListening === 'function') options.onListening(actual);
    });
  });
}

/** 停止服务器（未启动时静默返回） */
function stop(server) {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      server.close(() => resolve());
    } catch (e) {
      resolve();
    }
  });
}

module.exports = {
  DEFAULT_HOST,
  DEFAULT_PORT,
  setupConsoleEncoding,
  createServer,
  start,
  stop,
  // 供测试/复用
  createPaths,
  MIME,
};

// ---- CLI 直跑：node server.js ----
if (require.main === module) {
  setupConsoleEncoding();

  const argv = process.argv.slice(2);
  const readArg = (name) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : '';
  };

  const host = readArg('host') || process.env.POSTMARK_HOST || DEFAULT_HOST;
  const portArg = readArg('port') || process.env.POSTMARK_PORT;
  const port = portArg ? Number(portArg) : DEFAULT_PORT;
  const root = readArg('root') || path.join(__dirname);

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`[Postmark] 端口不合法: ${portArg}`);
    process.exit(1);
  }

  start({ root, host, port }).then(({ server, port: actual }) => {
    console.log('============================================================');
    console.log(` 新一代集邮管理系统 — 本地服务器`);
    console.log(` 根目录: ${root}`);
    console.log(` 地址  : http://${host}:${actual}`);
    console.log(' 按 Ctrl+C 停止');
    console.log('============================================================');

    const shutdown = () => {
      stop(server).then(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }).catch((err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`[Postmark] 端口 ${port} 已被占用。`);
      console.error('           若已有本应用在运行，直接打开上面的地址即可；');
      console.error('           否则请先关闭它，或用 --port=<其它端口> 启动（注意：');
      console.error('           换端口会使浏览器里的既有记录不可见）。');
    } else {
      console.error('[Postmark] 启动失败:', err && err.message ? err.message : err);
    }
    process.exit(1);
  });
}
