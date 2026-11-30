/**
 * CSV 文本对比 — 替代外部 txt_compare.exe
 * ======================================
 * 依赖: fs、iconv-lite（项目已有）
 *
 * 为什么重写
 * ----------
 * 原来的「对比并更新 base」依赖 Windows 可执行文件 txt_compare.exe，
 * 打包时要 asarUnpack、非 Windows 平台无法运行，输出还是 GBK 编码。
 * 这里用纯 JS 做同样的事：按行、按字符比较两个 CSV，产出可直接放进报告的文本。
 *
 * 口径
 * ----
 * - 自动识别 UTF-8（含 BOM）与 GBK，按各自编码解码后比较；
 * - 行号按文件位置对齐（与 txt_compare 一致），不猜「移动」；
 * - 行内容不同时，标出第一个差异字符，并给出差异片段的 HEX；
 * - 行尾符不同也算差异（CRLF / LF / CR 分开标注）；
 * - 差异明细最多列 MAX_DETAIL_LINES 条，超出后只计数，避免报告膨胀到几十 MB。
 */

'use strict';

const fs = require('fs');
const iconv = require('iconv-lite');
const { TextDecoder } = require('util');

const MAX_DETAIL_LINES = 2000;
const MAX_HEX_BYTES = 48;

function decodeBuffer(buf) {
  if (!buf || buf.length === 0) return { text: '', encoding: 'utf-8' };
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    return { text: buf.slice(3).toString('utf8'), encoding: 'utf-8' };
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return { text, encoding: 'utf-8' };
  } catch (e) {
    return { text: iconv.decode(buf, 'gbk'), encoding: 'gbk' };
  }
}

function splitLines(text) {
  const lines = [];
  const re = /([^\r\n]*)(\r\n|\n|\r|$)/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (match[0] === '' && match.index >= text.length) break;
    lines.push({ body: match[1], eol: match[2] || '' });
    if (!match[2]) break;
  }
  return lines;
}

function eolLabel(eol) {
  if (eol === '\r\n') return '<CR><LF>';
  if (eol === '\n') return '<LF>';
  if (eol === '\r') return '<CR>';
  return '<EOF>';
}

function visibleText(value) {
  return String(value == null ? '' : value)
    .replace(/\t/g, '<TAB>')
    .replace(/\x1b/g, '<ESC>')
    .replace(/\x00/g, '<NUL>');
}

function hexOf(text, encoding, start, length) {
  const segment = String(text || '').slice(start, start + length);
  let bytes;
  try {
    bytes = iconv.encode(segment, encoding);
  } catch (e) {
    bytes = Buffer.from(segment, 'utf8');
  }
  if (bytes.length > MAX_HEX_BYTES) bytes = bytes.slice(0, MAX_HEX_BYTES);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join(' ');
}

/** 第一个不同字符的下标；完全相同返回 -1 */
function firstDiffIndex(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return i;
  }
  return a.length === b.length ? -1 : len;
}

function diffSegment(a, b, start) {
  // 从差异点往后找公共后缀，避免把整行都标成差异
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return { a: a.slice(start, endA), b: b.slice(start, endB) };
}

function compareBuffers(buf1, buf2, opts) {
  const options = opts || {};
  const left = decodeBuffer(buf1);
  const right = decodeBuffer(buf2);
  const lines1 = splitLines(left.text);
  const lines2 = splitLines(right.text);
  const total = Math.max(lines1.length, lines2.length);
  const detail = [];
  let diffLines = 0;
  let onlyLeft = 0;
  let onlyRight = 0;

  for (let i = 0; i < total; i++) {
    const a = lines1[i];
    const b = lines2[i];
    const sameBody = a && b ? a.body === b.body : false;
    const sameEol = a && b ? a.eol === b.eol : false;
    if (a && b && sameBody && sameEol) continue;

    diffLines++;
    if (!a) onlyRight++;
    if (!b) onlyLeft++;

    if (detail.length >= MAX_DETAIL_LINES) continue;

    const lineNo = i + 1;
    const parts = [];
    parts.push(`第[${lineNo} / ${total}]行`);

    if (!a || !b) {
      parts.push(!a ? '文件1 缺少该行' : '文件2 缺少该行');
      if (a) parts.push(`文件1 : ${visibleText(a.body)}${eolLabel(a.eol)}`);
      if (b) parts.push(`文件2 : ${visibleText(b.body)}${eolLabel(b.eol)}`);
    } else if (!sameBody) {
      const start = firstDiffIndex(a.body, b.body);
      parts.push(`第[${start + 1}]个字符开始有差异`);
      const seg = diffSegment(a.body, b.body, start);
      parts.push(`文件1 : ${visibleText(a.body)}${eolLabel(a.eol)}`);
      parts.push(`文件2 : ${visibleText(b.body)}${eolLabel(b.eol)}`);
      parts.push(`差异 : 文件1「${visibleText(seg.a)}」 → 文件2「${visibleText(seg.b)}」`);
      parts.push(`文件1(HEX) : ${hexOf(a.body, left.encoding, start, Math.max(seg.a.length, 1))}`);
      parts.push(`文件2(HEX) : ${hexOf(b.body, right.encoding, start, Math.max(seg.b.length, 1))}`);
    } else {
      parts.push(`行尾符不同：${eolLabel(a.eol)} → ${eolLabel(b.eol)}`);
      parts.push(`文件1 : ${visibleText(a.body)}${eolLabel(a.eol)}`);
      parts.push(`文件2 : ${visibleText(b.body)}${eolLabel(b.eol)}`);
    }
    detail.push(parts.join('\n'));
  }

  const lines = [];
  lines.push('比较结果输出：');
  lines.push('='.repeat(80));
  if (diffLines === 0) {
    lines.push('在指定检查条件下完全一致.');
  } else {
    if (detail.length > 0) lines.push(detail.join('\n\n'));
    if (diffLines > detail.length) {
      lines.push(`\n（差异行过多，仅显示前 ${detail.length} 条；其余 ${diffLines - detail.length} 条只计数。）`);
    }
    lines.push('');
    lines.push('='.repeat(80));
    lines.push(`在指定检查条件下共${diffLines}行有差异.`);
    if (onlyLeft || onlyRight) {
      lines.push(`其中：文件1 多出 ${onlyLeft} 行，文件2 多出 ${onlyRight} 行。`);
    }
    lines.push('说明：行号按两个文件的行位置对齐；行内容与行尾符都参与比较。');
  }
  lines.push('='.repeat(80));
  lines.push(`编码：文件1 ${left.encoding.toUpperCase()}，文件2 ${right.encoding.toUpperCase()}`);
  if (options.note) lines.push(String(options.note));
  return {
    text: lines.join('\n'),
    identical: diffLines === 0,
    diffLines,
    onlyLeft,
    onlyRight,
  };
}

/**
 * 比较两个 CSV 文件。
 * @param {string} file1
 * @param {string} file2
 * @returns {{text:string, identical:boolean, diffLines:number, onlyLeft:number, onlyRight:number}}
 */
function compareFiles(file1, file2) {
  const buf1 = fs.readFileSync(file1);
  const buf2 = fs.readFileSync(file2);
  return compareBuffers(buf1, buf2);
}

module.exports = {
  compareFiles,
  compareBuffers,
  decodeBuffer,
  splitLines,
  MAX_DETAIL_LINES,
};
