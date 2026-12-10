#!/usr/bin/env node
/**
 * 生成市级 GeoJSON —— geo/<cityAdcode>_full.json
 * =================================================
 * 首页地图要支持「全国 → 省 → 市」三级下钻，市级视图需要每个地级市
 * 下辖区县的边界。这里从 DataV.GeoAtlas 把有下级的市逐个拉下来，
 * 文件名与现有省级文件保持一致（6 位行政区划代码）。
 *
 * 数据源
 * ------
 *   geo.datav.aliyun.com 现在会对批量请求返回 403，直连同一份数据的
 *   OSS 域名更稳定：
 *     https://datavmap-public.oss-cn-hangzhou.aliyuncs.com/areas_v3/bound/<adcode>_full.json
 *   脚本默认走 OSS，失败时再退回 API 域名。
 *
 * 只处理省级 GeoJSON 里 level=city 且 childrenNum>0 的市：
 *   - 直辖市 / 港澳的省级文件本身就是区县，不需要市级文件；
 *   - 东莞、中山、儋州、嘉峪关、济源、海南各县、新疆兵团市等
 *     childrenNum=0，没有下级区县边界，也不生成。
 *
 * 用法
 * ----
 *   node scripts/fetch-city-geo.js
 *   node scripts/fetch-city-geo.js --force
 *   node scripts/fetch-city-geo.js --dry-run
 *   node scripts/fetch-city-geo.js --concurrency=4 --delay=250
 *   node scripts/fetch-city-geo.js --source=api
 *
 * 已存在的合法文件默认跳过；--force 强制重下。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const GEO_DIR = path.join(ROOT, 'geo');

const OSS_ROOT = 'https://datavmap-public.oss-cn-hangzhou.aliyuncs.com/areas_v3/bound';
const API_ROOT = 'https://geo.datav.aliyun.com/areas_v3/bound';

// 这些省级文件不需要再拆市级：全国、台湾（无数据）、港澳（本身就是区县）
const SKIP_PROVINCE_CODES = new Set([100000, 710000, 810000, 820000]);
// 直辖市的下级就是区县，省级文件已经够用
const MUNICIPALITIES = new Set([110000, 120000, 310000, 500000]);

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function printHelp() {
  console.log([
    '用法: node scripts/fetch-city-geo.js [选项]',
    '',
    '选项:',
    '  --force              已存在的文件也重新下载',
    '  --dry-run            只列出要下载的市，不写文件',
    '  --concurrency=N      并发数，默认 4',
    '  --delay=MS           每个请求后的等待时间，默认 250ms',
    '  --source=oss|api     优先使用的数据源，默认 oss',
    '  -h, --help           显示帮助',
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = {
    force: false,
    dryRun: false,
    concurrency: 4,
    delay: 250,
    source: 'oss',
  };

  for (const arg of argv) {
    if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg.startsWith('--concurrency=')) {
      opts.concurrency = Math.max(1, Number(arg.slice('--concurrency='.length)) || 4);
    } else if (arg.startsWith('--delay=')) {
      opts.delay = Math.max(0, Number(arg.slice('--delay='.length)) || 0);
    } else if (arg.startsWith('--source=')) {
      const source = arg.slice('--source='.length);
      if (source !== 'oss' && source !== 'api') {
        throw new Error(`未知数据源: ${source}`);
      }
      opts.source = source;
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }

  return opts;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isValidGeo(geo) {
  return !!(geo
    && geo.type === 'FeatureCollection'
    && Array.isArray(geo.features)
    && geo.features.length > 0
    && geo.features.every(f => f && f.properties && f.properties.name));
}

/** 省级 GeoJSON → 需要市级文件的市（去重） */
function collectCityTargets() {
  const targets = [];
  const seen = new Set();

  for (const file of fs.readdirSync(GEO_DIR)) {
    const match = /^(\d{6})_full\.json$/.exec(file);
    if (!match) continue;

    const provinceCode = Number(match[1]);
    // 省级 adcode 以 0000 结尾；跳过全国 / 台湾 / 港澳 / 直辖市
    if (provinceCode % 10000 !== 0) continue;
    if (SKIP_PROVINCE_CODES.has(provinceCode) || MUNICIPALITIES.has(provinceCode)) continue;

    const geo = readJson(path.join(GEO_DIR, file));
    if (!geo || !Array.isArray(geo.features)) {
      console.warn(`[geo] 跳过无法解析的省级文件: ${file}`);
      continue;
    }

    for (const feature of geo.features) {
      const props = (feature && feature.properties) || {};
      const adcode = String(props.adcode || '');
      if (props.level !== 'city') continue;
      if (!/^\d{6}$/.test(adcode)) continue;
      if (!(Number(props.childrenNum) > 0)) continue;
      if (seen.has(adcode)) continue;

      seen.add(adcode);
      targets.push({ adcode, name: String(props.name || adcode) });
    }
  }

  return targets;
}

async function fetchJson(url, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const text = await resp.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('返回内容不是 JSON');
    }
    if (!isValidGeo(data)) throw new Error('FeatureCollection 为空或要素缺少名称');

    return { data, bytes: Buffer.byteLength(text) };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithRetry(adcode, opts) {
  const roots = opts.source === 'api' ? [API_ROOT, OSS_ROOT] : [OSS_ROOT, API_ROOT];
  let lastError = null;

  for (const root of roots) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await fetchJson(`${root}/${adcode}_full.json`);
      } catch (err) {
        lastError = err;
        if (attempt < 3) await sleep(opts.delay * attempt + 200);
      }
    }
  }

  throw lastError || new Error('下载失败');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targets = collectCityTargets();

  console.log(`[geo] 需要检查的市级行政区: ${targets.length}`);
  console.log(`[geo] 数据源: ${opts.source === 'api' ? API_ROOT : OSS_ROOT}`);
  if (opts.dryRun) console.log('[geo] dry-run：只列清单，不写文件');

  let cursor = 0;
  let existing = 0;
  let downloaded = 0;
  let totalBytes = 0;
  const failed = [];

  async function worker() {
    while (cursor < targets.length) {
      const target = targets[cursor++];
      const dest = path.join(GEO_DIR, `${target.adcode}_full.json`);

      if (!opts.force && fs.existsSync(dest)) {
        const current = readJson(dest);
        if (isValidGeo(current)) {
          existing++;
          continue;
        }
        // 已存在但损坏：当作缺失，重新下载
      }

      if (opts.dryRun) {
        console.log(`[dry-run] ${target.adcode} ${target.name}`);
        continue;
      }

      try {
        const { data, bytes } = await fetchWithRetry(target.adcode, opts);
        fs.writeFileSync(dest, JSON.stringify(data));
        downloaded++;
        totalBytes += bytes;
        console.log(`[geo] ${target.adcode} ${target.name} (${(bytes / 1024).toFixed(1)} KB)`);
      } catch (err) {
        failed.push(`${target.adcode} ${target.name}: ${err.message}`);
        console.warn(`[geo] 失败 ${target.adcode} ${target.name}: ${err.message}`);
      }

      if (opts.delay > 0) await sleep(opts.delay);
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency }, worker));

  console.log(
    `[geo] 完成：已有 ${existing}，下载 ${downloaded}，失败 ${failed.length}`
    + (downloaded > 0 ? `，本次写入 ${(totalBytes / 1048576).toFixed(2)} MiB` : '')
  );
  if (failed.length > 0) {
    console.log(failed.join('\n'));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[geo] ${err.message}`);
  process.exitCode = 1;
});
