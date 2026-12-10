/**
 * 轻提示 — 右下角 toast
 * ======================
 * 全应用共用一个实现：window.showToast(message, kind, opts)
 *
 *   kind: 'info' | 'success' | 'error' | 'achievement'
 *   opts: { duration?: number, onClick?: function }
 *
 * 为什么单独一个文件
 * ------------------
 * js/image-editor.js 早就在调 window.showToast，但一直没有实现（调用处有兜底）。
 * 成就解锁也需要一个不打断录入的提示，顺手补成通用组件。
 *
 * 约定
 * ----
 *   - 最多同时 3 条，超出先移除最旧的；
 *   - 4 秒自动消失，鼠标悬停暂停；
 *   - 不联网、不依赖其它模块。
 */
(function () {
  'use strict';

  const MAX_VISIBLE = 3;
  const DEFAULT_DURATION = 4000;

  let stack = null;

  function ensureStack() {
    if (stack && document.body.contains(stack)) return stack;
    stack = document.createElement('div');
    stack.className = 'toast-stack';
    stack.setAttribute('role', 'status');
    stack.setAttribute('aria-live', 'polite');
    document.body.appendChild(stack);
    return stack;
  }

  function dismiss(item) {
    if (!item || !item.parentNode) return;
    item.classList.remove('is-in');
    item.classList.add('is-out');
    setTimeout(() => {
      if (item.parentNode) item.parentNode.removeChild(item);
    }, 200);
  }

  function showToast(message, kind, opts) {
    const text = String(message == null ? '' : message).trim();
    if (!text) return null;

    const box = ensureStack();
    while (box.children.length >= MAX_VISIBLE) {
      box.removeChild(box.firstElementChild);
    }

    const options = opts || {};
    const item = document.createElement('div');
    item.className = 'toast-item' + (kind ? ` toast-${kind}` : '');

    const icon = document.createElement('span');
    icon.className = 'toast-ico';
    icon.textContent = kind === 'achievement' ? '★' : (kind === 'error' ? '!' : 'i');
    icon.setAttribute('aria-hidden', 'true');

    const body = document.createElement('span');
    body.className = 'toast-text';
    body.textContent = text;

    item.appendChild(icon);
    item.appendChild(body);

    if (typeof options.onClick === 'function') {
      item.classList.add('is-clickable');
      item.addEventListener('click', () => {
        try { options.onClick(); } finally { dismiss(item); }
      });
    }

    box.appendChild(item);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => item.classList.add('is-in'));
    } else {
      item.classList.add('is-in');
    }

    let timer = setTimeout(() => dismiss(item), Number(options.duration) || DEFAULT_DURATION);
    item.addEventListener('mouseenter', () => {
      clearTimeout(timer);
      timer = null;
    });
    item.addEventListener('mouseleave', () => {
      if (timer) return;
      timer = setTimeout(() => dismiss(item), 1500);
    });

    return item;
  }

  window.showToast = showToast;
})();
