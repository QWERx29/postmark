#!/usr/bin/env node
/**
 * 探测 11185「我的寄出邮件」接口
 * ================================
 * 目标接口（需要登录态）：
 *
 *   POST https://dey.11185.cn/ZxptRestDeyWECHAT/dey/wechat/queryMySendMails
 *
 * 该接口由网关（瑞数动态防护）保护：匿名请求会返回 HTTP 412 + JS 挑战页，
 * 只带 Authorization 也可能仍是 412。本脚本只负责按抓包到的头原样复放，
 * 不做任何反爬绕过。
 *
 * 用法（PowerShell）：
 *   $env:DEY_TOKEN = '<抓包得到的 Authorization 值>'
 *   $env:DEY_COOKIE = '<抓包得到的 Cookie>'          # 可选，通常需要
 *   node scripts/probe-sent-mails.js
 *
 *   # 指定请求体 / 方法 / 额外头
 *   node scripts/probe-sent-mails.js --body '{"pageNo":1,"pageSize":10}'
 *   node scripts/probe-sent-mails.js --method GET --body ''
 *   node scripts/probe-sent-mails.js --header 'scene: 123' --header 'X-Foo: bar'
 *
 * 说明：
 *   - token 默认原样放进 Authorization；若抓包里是 `Bearer xxx` 的格式，
 *     把整串（含 Bearer）都传给 DEY_TOKEN，或加 --bearer。
 *   - 日志里只显示 token 前 6 位，避免把凭据写进终端历史/截图。
 *   - 响应会解 gzip / deflate / br；状态码和正文都会打印，便于判断是
 *     网关拦截（412 + $_ts）还是应用层返回（JSON）。
 */

'use strict';

const https = require('https');
const zlib = require('zlib');

const HOST = 'dey.11185.cn';
const API_PATH = '/ZxptRestDeyWECHAT/dey/wechat/queryMySendMails';
const TIMEOUT_MS = 20000;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/130.0 Safari/537.36';

// ==================== 参数 ====================

function parseArgs(argv) {
  const opts = {
    method: 'POST',
    body: '{}',
    token: process.env.DEY_TOKEN || '',
    cookie: process.env.DEY_COOKIE || '',
    bearer: false,
    headers: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--method') opts.method = String(argv[++i] || 'POST').toUpperCase();
    else if (a === '--body') opts.body = argv[++i] == null ? '' : String(argv[++i]);
    else if (a === '--token') opts.token = String(argv[++i] || '');
    else if (a === '--cookie') opts.cookie = String(argv[++i] || '');
    else if (a === '--bearer') opts.bearer = true;
    else if (a === '--header') {
      const raw = String(argv[++i] || '');
      const idx = raw.indexOf(':');
      if (idx > 0) opts.headers.push([raw.slice(0, idx).trim(), raw.slice(idx + 1).trim()]);
    } else if (a === '--help' || a === '-h') {
      opts.help = true;
    }
  }
  return opts;
}

function mask(value) {
  const s = String(value || '');
  if (!s) return '(空)';
  return s.length <= 10 ? s.slice(0, 2) + '***' : s.slice(0, 6) + '…(' + s.length + ' 字符)';
}

// ==================== 请求 ====================

function request(opts) {
  return new Promise((resolve, reject) => {
    const hasBody = opts.method !== 'GET' && opts.method !== 'HEAD' && opts.body !== '';
    const payload = hasBody ? Buffer.from(opts.body, 'utf8') : null;

    const headers = {
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Accept-Encoding': 'gzip, deflate, br',
      'User-Agent': UA,
      Referer: 'https://dey.11185.cn/web',
      Origin: 'https://dey.11185.cn',
    };
    if (opts.token) headers.Authorization = opts.bearer ? `Bearer ${opts.token}` : opts.token;
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (payload) {
      headers['Content-Type'] = 'application/json;charset=UTF-8';
      headers['Content-Length'] = payload.length;
    }
    for (const [name, value] of opts.headers) headers[name] = value;

    const req = https.request(
      { host: HOST, path: API_PATH, method: opts.method, timeout: TIMEOUT_MS, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let buffer = Buffer.concat(chunks);
          const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
          try {
            if (encoding.includes('gzip')) buffer = zlib.gunzipSync(buffer);
            else if (encoding.includes('deflate')) buffer = zlib.inflateSync(buffer);
            else if (encoding.includes('br')) buffer = zlib.brotliDecompressSync(buffer);
          } catch (e) {
            // 解压失败就按原文打印
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: buffer.toString('utf8'),
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ==================== 入口 ====================

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('用法: node scripts/probe-sent-mails.js [--method POST] [--body JSON]');
    console.log('       [--token <Authorization>] [--cookie <Cookie>] [--bearer] [--header "K: V"]');
    console.log('也可以先用环境变量 DEY_TOKEN / DEY_COOKIE 传凭据。');
    return;
  }

  console.log('POST ' + HOST + API_PATH);
  console.log('  method : ' + opts.method);
  console.log('  token  : ' + mask(opts.token) + (opts.bearer ? ' (Bearer)' : ''));
  console.log('  cookie : ' + (opts.cookie ? mask(opts.cookie) : '(未提供)'));
  console.log('  body   : ' + (opts.body || '(空)'));

  let res;
  try {
    res = await request(opts);
  } catch (e) {
    console.error('请求失败: ' + (e.message || e));
    process.exitCode = 1;
    return;
  }

  console.log('');
  console.log('HTTP ' + res.status);
  console.log('content-type : ' + (res.headers['content-type'] || ''));
  console.log('set-cookie   : ' + (res.headers['set-cookie'] ? '(已下发，见下方正文判断)' : '(无)'));

  const text = res.text || '';
  const isChallenge = res.status === 412 || /_ts\s*=|r='m'/.test(text);
  if (isChallenge) {
    console.log('');
    console.log('判定: 被网关的动态防护拦截（412 / 瑞数挑战页），请求没有进入业务层。');
    console.log('      仅凭 Authorization 不够时，需要同时带上抓包时的 Cookie（动态令牌）。');
    console.log('      若抓包里的 Cookie 已过期，需要重新抓一次再试。');
  } else {
    console.log('');
    console.log('判定: 已进入业务层，响应正文如下。');
  }

  console.log('');
  console.log('---------- 响应正文（前 4000 字符） ----------');
  console.log(text.slice(0, 4000));
  if (text.length > 4000) console.log('\n…（已截断，共 ' + text.length + ' 字符）');
}

main();
