/**
 * 外部链接 — Tauri 桌面版下把 http(s) 外链交给系统默认浏览器
 * ==========================================
 * WebView2 不处理 target="_blank" 的新窗口请求（wry 默认直接拒绝），webview 里的
 * 外链（如网点详情的「在邮管局网站查看」）点击没有反应。桌面版在这里拦截指向
 * 外部站点的链接点击，改调本地服务的 /api/open-external 路由（src-tauri/src/server.rs）
 * 打开默认浏览器；浏览器模式保持原生行为，不拦截。
 *
 * 为什么走 HTTP 而不是 Tauri IPC：页面由本地服务同源提供（http://127.0.0.1:19876），
 * Tauri 把 navigate 后的 http 来源视为「远程」，对自定义命令 open_external 返回
 * "Command open_external not allowed by ACL"（无 capability 放行远程来源）。
 *
 * 失败自诊：IPC 桥缺失、命令返回错误或调用超时时，用 Dialog.alert 提示具体原因，
 * 不再静默失败，便于区分「运行的页面/程序过旧」与 IPC 链路故障。
 */
(function () {
  'use strict';

  const INVOKE_TIMEOUT_MS = 4000;

  function isDesktop() {
    return !!(window.__POSTMARK_TAURI__ || window.__TAURI__);
  }

  function errText(err) {
    if (err == null) return '未知错误';
    if (typeof err === 'string') return err;
    if (typeof err.message === 'string' && err.message) return err.message;
    try { return JSON.stringify(err); } catch (e) { return String(err); }
  }

  function failNotice(reason, detail) {
    try { console.error('[external-link] ' + reason, detail); } catch (e) { /* 忽略 */ }
    let text = '打开外部链接失败（' + reason + '）';
    if (detail) text += '：' + detail;
    text += '。请确认运行的是最新构建，完全退出程序后重新启动再试。';
    try {
      if (typeof Dialog !== 'undefined' && Dialog && typeof Dialog.alert === 'function') {
        Dialog.alert(text);
      }
    } catch (e) { /* Dialog 不可用时仅控制台记录 */ }
  }

  function openExternal(url) {
    // 桌面外壳：交给本地服务的 /api/open-external 路由打开系统默认浏览器。页面与服务
    // 同源（http://127.0.0.1:19876），走 HTTP 而非 Tauri IPC——Tauri 把 navigate 后的
    // http 来源当作「远程」，会对 open_external 命令返回 "not allowed by ACL"。
    fetch('/api/open-external', {
      method: 'POST',
      body: url,
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' }
    }).then(function (res) {
      if (res.ok) return;
      // 非 2xx：把服务端的说明文字带给用户（如同源校验失败、URL 不受支持）。
      res.text().then(
        function (text) { failNotice('本地服务拒绝打开', text || ('HTTP ' + res.status)); },
        function () { failNotice('本地服务拒绝打开', 'HTTP ' + res.status); }
      );
    }, function () {
      // fetch 本身被拒（同源下不应发生）：退回 Tauri IPC 兜底。
      invokeViaTauri(url);
    });
  }

  // Tauri IPC 兜底：仅当上面的 HTTP 路由本身调用失败时使用。
  function invokeViaTauri(url) {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') {
      // 桌面外壳应注入此桥；缺失说明页面不是由桌面外壳加载，或是旧页面。
      failNotice('页面缺少 Tauri IPC 桥', 'window.__TAURI_INTERNALS__.invoke 不存在');
      window.open(url, '_blank');
      return;
    }
    let settled = false;
    const timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      failNotice('IPC 调用超时', 'open_external 调用 ' + (INVOKE_TIMEOUT_MS / 1000) + ' 秒未返回');
      window.open(url, '_blank');
    }, INVOKE_TIMEOUT_MS);
    internals.invoke('open_external', { url: url }).then(
      function () {
        settled = true;
        clearTimeout(timer);
      },
      function (err) {
        settled = true;
        clearTimeout(timer);
        failNotice('命令返回错误', errText(err));
        window.open(url, '_blank');
      }
    );
  }

  document.addEventListener('click', function (event) {
    if (!isDesktop() || event.button !== 0) return;
    const target = event.target;
    const anchor = target && typeof target.closest === 'function'
      ? target.closest('a[href]') : null;
    if (!anchor) return;
    const protocol = (anchor.protocol || '').toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:') return;
    // 指向本地服务自身的链接不拦截。
    try {
      if (anchor.origin === location.origin) return;
    } catch (err) {
      return;
    }
    // 不再因 defaultPrevented 跳过：若已有处理器取消了这次点击，原生跳转同样失效，
    // 接管并用外部浏览器打开才是让链接可用的唯一途径。
    event.preventDefault();
    openExternal(anchor.href);
  });
})();
