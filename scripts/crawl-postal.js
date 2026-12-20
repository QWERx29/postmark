#!/usr/bin/env node
'use strict';
// 通过运行中的桌面版提交作业，产出目录和批次日期由 Rust 服务确定。
const { request } = require('./lib/desktop-api');

async function runAll(args) {
  const { jobId } = await request('/api/postal/crawl/start', args);
  let cursor = 0;
  for (;;) {
    const job = await request('/api/postal/crawl/status?job=' + encodeURIComponent(jobId) + '&cursor=' + cursor);
    for (const line of job.logs) console.log(line);
    if (job.state !== 'running') {
      if (job.error) console.error(job.error);
      if (job.outputDir) console.log(job.outputDir);
      return { ok: job.state === 'done' };
    }
    cursor = job.cursor;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

function printHelp() {
  console.log(`港澳台网点采集

用法:
  node scripts/crawl-postal.js [选项]

选项:
  --only=hk,mo,tw,agencytw   只跑指定站点
  --delay=<秒>               请求间隔（默认 0.4）
  --timeout=<秒>             单次请求超时（默认 30）
  --attempts=<n>             最大尝试次数（默认 3）
  --dry-run                  只采集校验，不写 CSV
  --help                     显示帮助

输出:
  data/exports/posthk-YYYYMMDD.csv    地区,局名,代号,地址
  data/exports/postmo-YYYYMMDD.csv    名称,地址
  data/exports/posttw-YYYYMMDD.csv    邮递区号,局名,电脑局名,地址
  data/exports/agencytw-YYYYMMDD.csv  邮递区号,局名,地址,管辖邮局

说明:
  请先打开桌面版，CLI 仅发起采集；base 更新确认仅在应用内抓取结束后弹出。
`);
}

function parseArgs(argv) {
  const args = {};
  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') {
      args.help = true;
      continue;
    }
    if (raw === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    const m = /^--([a-z-]+)=(.*)$/.exec(raw);
    if (!m) {
      throw new Error(`无法识别的参数: ${raw}`);
    }
    const key = m[1];
    const value = m[2];
    if (key === 'only') args.only = value;
    else if (key === 'delay') args.delay = Math.max(0, Number(value));
    else if (key === 'timeout') args.timeout = Math.max(1, Number(value));
    else if (key === 'attempts') args.attempts = Math.max(1, parseInt(value, 10) || 3);
    else throw new Error(`未知参数: --${key}`);
  }
  return args;
}

(async () => {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    printHelp();
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    printHelp();
    return;
  }

  const result = await runAll(args);
  process.exitCode = result.ok ? 0 : 1;
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exitCode = 1;
});
