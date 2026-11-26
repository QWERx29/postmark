/**
 * Markdown 备注渲染
 * ==================
 * 日戳 / 邮资机戳 / 国际退信等记录的「备注」允许按 Markdown 书写，
 * 这里提供一套不依赖第三方库的轻量渲染：
 *   - 块级：段落、标题、无序 / 有序列表、引用、围栏代码块、分隔线
 *   - 行内：行内代码、链接、自动链接、粗体、斜体、删除线、反斜杠转义
 *
 * 安全约定
 * --------
 * 渲染前先整体转义 HTML，再在转义后的文本上套 Markdown 规则，
 * 因此备注里的 <script>、onerror= 之类只会当普通文字显示；
 * 链接只放行 http(s) / mailto 与站内相对地址，javascript: / data: 一律不生成 <a>。
 * 备注原文仍按 Markdown 源码保存，导出的 CSV / Excel / JSON 不受影响。
 *
 * 对外接口
 * --------
 *   Markdown.render(text)        → 块级 HTML（详情 / 画廊 / 表单预览）
 *   Markdown.hasSyntax(text)     → 是否含有 Markdown 语法（决定要不要显示预览）
 *   Markdown.preview(textarea)   → 在备注框下方挂实时预览，返回 update 函数
 *   Markdown.refresh(textarea)   → 程序回填备注后手动刷新预览
 */
(function () {
  'use strict';

  const ESCAPE_MAP = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ESCAPE_MAP[ch]);
  }

  /**
   * 链接白名单：http(s) / mailto / 站内相对地址。
   * 传进来的 url 已经过 HTML 转义，这里只判断协议，不再二次转义（否则 & 会被转两遍）。
   */
  function safeUrl(raw) {
    const url = String(raw == null ? '' : raw).trim();
    if (!url) return '';
    if (/^(?:https?:\/\/|mailto:)/i.test(url)) return url;
    if (/^(?:\/(?!\/)|\.{1,2}\/|#)/.test(url)) return url;
    return '';
  }

  function linkTag(href, text) {
    return '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + text + '</a>';
  }

  /**
   * 行内渲染。
   * 先转义，再把「代码 / 链接 / 转义字符」换成占位符，
   * 这样后面的强调规则不会改到 <a href> 里的下划线、星号。
   */
  function renderInline(src) {
    const tokens = [];
    const stash = (html) => {
      const key = '\u0001MD' + tokens.length + '\u0001';
      tokens.push(html);
      return key;
    };

    let s = escapeHtml(src);

    // 行内代码（内容已经转义，直接放进 <code>）
    s = s.replace(/`([^`\n]+)`/g, (m, code) => stash('<code>' + code + '</code>'));

    // 反斜杠转义：\* \_ \[ 等保留字面字符
    s = s.replace(/\\([\\`*_{}\[\]()#+\-.!~>|])/g, (m, ch) => stash(escapeHtml(ch)));

    // 图片：按链接处理，避免留下半截 "!<a>" 语法
    s = s.replace(/!\[([^\]\n]*)\]\(\s*([^\s)]+)(?:\s+&quot;[^&]*&quot;)?\s*\)/g, (m, alt, url) => {
      const href = safeUrl(url);
      if (!href) return m;
      return stash(linkTag(href, alt || '图片'));
    });

    // 链接 [文字](地址 "可选标题")
    s = s.replace(/\[([^\]\n]+)\]\(\s*([^\s)]+)(?:\s+&quot;[^&]*&quot;)?\s*\)/g, (m, text, url) => {
      const href = safeUrl(url);
      if (!href) return m;
      return stash(linkTag(href, text));
    });

    // 自动链接 <https://...>
    s = s.replace(/&lt;((?:https?:\/\/|mailto:)[^\s]+?)&gt;/gi, (m, url) => {
      const href = safeUrl(url);
      if (!href) return m;
      return stash(linkTag(href, url));
    });

    // 强调：先粗斜体 / 粗体 / 删除线，再斜体
    // 粗体用非贪婪匹配，允许里面再套 *斜体* 或行内代码
    s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, (m, text) => '<strong><em>' + text + '</em></strong>');
    s = s.replace(/___([^_\n]+)___/g, (m, text) => '<strong><em>' + text + '</em></strong>');
    s = s.replace(/\*\*([^\n]+?)\*\*/g, (m, text) => '<strong>' + text + '</strong>');
    s = s.replace(/__([^\n]+?)__/g, (m, text) => '<strong>' + text + '</strong>');
    s = s.replace(/~~([^~\n]+)~~/g, (m, text) => '<del>' + text + '</del>');
    s = s.replace(/\*([^*\n]+)\*/g, (m, text) => '<em>' + text + '</em>');
    s = s.replace(/(^|[^\w])_([^_\n]+)_(?=$|[^\w])/g, (m, pre, text) => pre + '<em>' + text + '</em>');

    // 占位符可能互相嵌套（例如链接文字里带行内代码），循环还原到没有为止
    let out = s;
    for (let guard = 0; guard < 20 && /\u0001MD\d+\u0001/.test(out); guard++) {
      out = out.replace(/\u0001MD(\d+)\u0001/g, (m, idx) => tokens[Number(idx)] || '');
    }
    return out;
  }

  const UL_ITEM = /^\s{0,8}[-*+][ \t]+(.*)$/;
  const OL_ITEM = /^\s{0,8}\d+[.)][ \t]+(.*)$/;
  const HR = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;

  function isBlockStart(line) {
    return /^\s{0,3}(?:#{1,6}\s|>|[-*+][ \t]|\d+[.)][ \t]|```|~~~)/.test(line)
      || HR.test(line);
  }

  /** 块级渲染：返回连续 HTML，不额外插入换行（textContent 保持原文） */
  function render(src) {
    const text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
    const lines = text.split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (!line.trim()) { i++; continue; }

      // 围栏代码块
      const fence = line.match(/^\s{0,3}(`{3,}|~{3,})[^\n]*$/);
      if (fence) {
        const marker = fence[1][0];
        const minLen = fence[1].length;
        const code = [];
        i++;
        while (i < lines.length) {
          const close = lines[i].match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
          if (close && close[1][0] === marker && close[1].length >= minLen) { i++; break; }
          code.push(lines[i]);
          i++;
        }
        out.push('<pre><code>' + escapeHtml(code.join('\n')) + '</code></pre>');
        continue;
      }

      // 标题
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/);
      if (heading) {
        const level = heading[1].length;
        out.push('<h' + level + '>' + renderInline(heading[2]) + '</h' + level + '>');
        i++;
        continue;
      }

      // 分隔线
      if (HR.test(line)) {
        out.push('<hr>');
        i++;
        continue;
      }

      // 引用：整段引用递归渲染
      if (/^\s{0,3}>/.test(line)) {
        const quote = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
          i++;
        }
        out.push('<blockquote>' + render(quote.join('\n')) + '</blockquote>');
        continue;
      }

      // 无序 / 有序列表（多级缩进压平为同级，备注通常用不到深层嵌套）
      if (UL_ITEM.test(line) || OL_ITEM.test(line)) {
        const ordered = OL_ITEM.test(line);
        const itemRe = ordered ? OL_ITEM : UL_ITEM;
        const items = [];
        while (i < lines.length) {
          const m = lines[i].match(itemRe);
          if (!m) break;
          items.push(m[1]);
          i++;
          // 松散列表：空行之后仍是同类型列表项就继续
          if (i < lines.length && !lines[i].trim()) {
            let j = i;
            while (j < lines.length && !lines[j].trim()) j++;
            if (j < lines.length && itemRe.test(lines[j])) i = j;
            else break;
          }
        }
        const tag = ordered ? 'ol' : 'ul';
        out.push('<' + tag + '>' + items.map((t) => '<li>' + renderInline(t) + '</li>').join('') + '</' + tag + '>');
        continue;
      }

      // 段落：连续非空行，遇到块级起点就停
      const para = [];
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
        para.push(lines[i]);
        i++;
      }
      if (para.length === 0) {
        // 兜底：本行像块级起点却没被上面的规则接住，按普通文字输出，避免死循环
        para.push(line);
        i++;
      }
      out.push('<p>' + para.map((l) => renderInline(l)).join('<br>') + '</p>');
    }

    return out.join('');
  }

  /** 备注里是否含有值得预览的 Markdown 语法（纯单行文字不显示预览） */
  function hasSyntax(src) {
    const s = String(src == null ? '' : src);
    if (!s.trim()) return false;
    return /(?:^|\n)\s{0,3}(?:#{1,6}\s|>|[-*+][ \t]|\d+[.)][ \t]|```|~~~)/.test(s)
      || /(?:^|\n)\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})\s*(?:\n|$)/.test(s)
      || /(\*\*|__|~~|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\))/.test(s)
      || /(^|[^\w])_[^_\n]+_(?=$|[^\w])/.test(s)
      || /\*[^*\n]+\*/.test(s)
      || s.indexOf('\n') !== -1;
  }

  /**
   * 在备注框下方挂一个实时预览块。
   * 预览只在备注含 Markdown 语法时出现，纯文字备注不额外占地方。
   * @returns {function(): void} 手动刷新函数（程序回填 textarea.value 后调用）
   */
  function preview(textarea) {
    if (!textarea) return function () {};

    let wrap = textarea.nextElementSibling;
    if (!wrap || !wrap.classList || !wrap.classList.contains('md-notes-preview')) {
      wrap = document.createElement('div');
      wrap.className = 'md-notes-preview';
      wrap.hidden = true;

      const label = document.createElement('div');
      label.className = 'md-notes-preview-label';
      label.textContent = 'Markdown 预览';
      label.title = '支持 **粗体**、*斜体*、~~删除线~~、`代码`、- 列表、1. 编号、> 引用、[文字](链接)';

      const body = document.createElement('div');
      body.className = 'md-body md-notes-preview-body';

      wrap.appendChild(label);
      wrap.appendChild(body);
      if (textarea.parentNode) textarea.parentNode.insertBefore(wrap, textarea.nextSibling);
    }

    const body = wrap.querySelector('.md-notes-preview-body');
    const update = function () {
      const text = String(textarea.value == null ? '' : textarea.value).trim();
      if (!body) return;
      if (textarea.disabled || !text || !hasSyntax(text)) {
        body.innerHTML = '';
        wrap.hidden = true;
        return;
      }
      body.innerHTML = render(text);
      wrap.hidden = false;
    };

    if (!textarea.__mdPreviewBound) {
      textarea.__mdPreviewBound = true;
      textarea.addEventListener('input', update);
      textarea.addEventListener('change', update);
    }
    textarea.__mdPreviewUpdate = update;
    update();
    return update;
  }

  /** 程序回填备注后刷新预览（编辑记录 / 恢复草稿 / 重置表单） */
  function refresh(textarea) {
    if (textarea && typeof textarea.__mdPreviewUpdate === 'function') {
      textarea.__mdPreviewUpdate();
    }
  }

  window.Markdown = {
    render,
    hasSyntax,
    preview,
    refresh,
  };
})();
