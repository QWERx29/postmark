/**
 * 关于页 — 版本 / 运行环境 / 数据目录 / 外观
 * ==========================================
 * 依赖: ThemeManager（js/theme.js）、服务端 /api/app-info
 *
 * 页面本身由 app.js 控制显隐（侧边栏「关于」/ 返回按钮），
 * 这里只负责拉取信息、渲染，以及外观模式按钮的选中态。
 */
const AboutPage = (function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  let info = null;
  let loading = null;
  let initialized = false;

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value == null || value === '' ? '—' : String(value);
  }

  function runtimeLabel() {
    if (window.electronAPI && window.electronAPI.isElectron) return 'Electron 桌面版';
    if (window.__TAURI__
        || /Tauri/i.test(navigator.userAgent || '')
        || /(^|\.)tauri\.localhost$/i.test(location.hostname || '')) return 'Tauri 桌面版';
    return '浏览器模式';
  }

  function platformLabel(value) {
    const map = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
    return map[value] || value || '—';
  }

  function render() {
    if (!info) return;
    const version = info.version ? `v${info.version}` : '';
    setText('about-version', version || '版本未知');
    setText('about-app-version', version || '—');
    setText('about-desc', info.description || '本地集邮记录管理。');
    setText('about-runtime', runtimeLabel());
    setText('about-node', info.node || '—');
    setText('about-platform', `${platformLabel(info.platform)} · ${info.arch || '—'}`);

    const paths = info.paths || {};
    setText('about-path-root', paths.root);
    setText('about-path-base', paths.base);
    setText('about-path-output', paths.output);
    setText('about-path-images', paths.images);
    setText('about-path-data', paths.data);
    setText('about-path-db', paths.db);

    const license = info.license ? `${info.license} License` : '';
    const author = info.author ? `作者：${info.author}` : '';
    setText('about-license', [license, author].filter(Boolean).join(' · ') || '—');

    if (version) document.title = `新一代集邮管理系统 ${version}`;
  }

  async function load(force) {
    if (info && !force) { render(); return info; }
    if (loading) return loading;

    loading = (async () => {
      try {
        const res = await fetch('/api/app-info', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        info = await res.json();
      } catch (e) {
        console.warn('[About] 读取应用信息失败:', e);
        info = null;
        setText('about-app-version', '读取失败');
        setText('about-desc', '无法读取 package.json 或服务端信息。');
      } finally {
        loading = null;
      }
      render();
      return info;
    })();

    return loading;
  }

  function updateThemeButtons() {
    const mode = window.ThemeManager ? ThemeManager.getMode() : 'auto';
    document.querySelectorAll('.theme-choice-btn').forEach((btn) => {
      const active = btn.dataset.themeMode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function init() {
    if (initialized) return;
    initialized = true;

    const page = $('about-page');
    const back = $('btn-about-back');
    if (back) {
      back.addEventListener('click', () => {
        if (window.AppNav && typeof window.AppNav.showOverview === 'function') {
          window.AppNav.showOverview();
        } else if (page) {
          page.hidden = true;
        }
      });
    }

    document.querySelectorAll('.theme-choice-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (window.ThemeManager) ThemeManager.setMode(btn.dataset.themeMode || 'auto');
        updateThemeButtons();
      });
    });

    if (window.ThemeManager) ThemeManager.onChange(updateThemeButtons);
    updateThemeButtons();
  }

  function show() {
    init();
    const content = $('app-content');
    // 关于页是内容区的绝对定位覆盖层：先把滚动位置归零，避免它跟着上一页的滚动偏移
    if (content) content.scrollTop = 0;
    const page = $('about-page');
    if (page) page.hidden = false;
    updateThemeButtons();
    load(false);
    // 「数据更新」原来在顶栏，随 StatsView.update 刷新；现在挂在关于页里，
    // 打开时补一次，否则参考库刚刷新过、还没重算统计时这里会是旧值。
    if (typeof StatsView !== 'undefined' && typeof StatsView.renderUpdateTime === 'function') {
      StatsView.renderUpdateTime();
    }
  }

  function hide() {
    const page = $('about-page');
    if (page) page.hidden = true;
  }

  function isVisible() {
    const page = $('about-page');
    return !!(page && !page.hidden);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  return { show, hide, isVisible, load, render };
})();

window.AboutPage = AboutPage;
