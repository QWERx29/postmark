/**
 * 主题管理 — 浅色 / 深色 / 跟随系统
 * ================================
 * 依赖: 无
 *
 * 约定
 * ----
 * 1. 模式存在 localStorage.postmark_theme，取值 auto | light | dark；
 *    页面 <head> 里的内联脚本先按同一规则写一次 data-theme，避免首屏闪白。
 * 2. 所有颜色都由 css/style.css 顶部的 CSS 变量承载；深色覆盖写在
 *    css/theme-dark.css，选择器统一以 html[data-theme="dark"] 开头。
 * 3. 图表（ECharts）不读 CSS 变量，用 window.ChartTheme.color(name) 取色；
 *    切换主题时派发 postmark-theme-changed，由各页面自行重绘。
 */
(function () {
  'use strict';

  const KEY = 'postmark_theme';
  const MODES = ['auto', 'light', 'dark'];
  const MODE_LABEL = { auto: '跟随系统', light: '浅色', dark: '深色' };

  const listeners = [];
  let currentMode = 'auto';
  let media = null;

  function systemPrefersDark() {
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function resolveTheme(mode) {
    if (mode === 'dark') return 'dark';
    if (mode === 'light') return 'light';
    return systemPrefersDark() ? 'dark' : 'light';
  }

  function readStoredMode() {
    // P0-A：数据库模式优先读数据库设置（首屏值由服务端同步注入 window.__POSTMARK_SETTINGS__）
    if (window.PostmarkDB && typeof window.PostmarkDB.isDb === 'function' && window.PostmarkDB.isDb()) {
      try {
        const dbValue = window.PostmarkDB.getSetting(KEY);
        if (MODES.includes(dbValue)) return dbValue;
      } catch (e) { /* 回退 localStorage */ }
    }
    try {
      const value = localStorage.getItem(KEY);
      return MODES.includes(value) ? value : 'auto';
    } catch (e) {
      return 'auto';
    }
  }

  function updateToggleButton() {
    const btn = document.getElementById('btn-theme-toggle');
    if (!btn) return;
    const label = MODE_LABEL[currentMode] || MODE_LABEL.auto;
    btn.title = `外观：${label}（点击切换）`;
    btn.setAttribute('aria-label', `外观：${label}，点击切换`);
    btn.dataset.themeMode = currentMode;
  }

  function apply(mode, persist, silent) {
    currentMode = MODES.includes(mode) ? mode : 'auto';
    const theme = resolveTheme(currentMode);
    document.documentElement.dataset.themeMode = currentMode;
    document.documentElement.dataset.theme = theme;
    if (persist) {
      if (window.PostmarkDB && typeof window.PostmarkDB.isDb === 'function' && window.PostmarkDB.isDb()) {
        try { window.PostmarkDB.setSetting(KEY, currentMode); } catch (e) { /* 忽略 */ }
      } else {
        try { localStorage.setItem(KEY, currentMode); } catch (e) { /* 隐私模式忽略 */ }
      }
    }
    updateToggleButton();
    if (silent) return theme;
    listeners.forEach((cb) => {
      try { cb(theme, currentMode); } catch (e) { console.warn('[Theme] 监听器执行失败:', e); }
    });
    window.dispatchEvent(new CustomEvent('postmark-theme-changed', {
      detail: { theme, mode: currentMode },
    }));
    return theme;
  }

  function setMode(mode) {
    return apply(mode, true);
  }

  function cycle() {
    const idx = MODES.indexOf(currentMode);
    return setMode(MODES[(idx + 1) % MODES.length]);
  }

  function init() {
    currentMode = readStoredMode();
    // 内联脚本已经写过一次；这里再写一次，保证 <head> 脚本缺失时也正确。
    // 初始化不派发 postmark-theme-changed：此时 app.js 的图表初始化可能还没完成。
    apply(currentMode, false, true);

    media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (media) {
      const onChange = () => { if (currentMode === 'auto') apply('auto', false); };
      if (typeof media.addEventListener === 'function') media.addEventListener('change', onChange);
      else if (typeof media.addListener === 'function') media.addListener(onChange);
    }

    const btn = document.getElementById('btn-theme-toggle');
    if (btn) btn.addEventListener('click', cycle);
  }

  // ============================================================
  // 图表取色（ECharts 的 option 里不能直接用 CSS 变量）
  // ============================================================
  const CHART_COLORS = {
    light: {
      text: '#333333',
      text2: '#555555',
      text3: '#666666',
      text4: '#888888',
      text5: '#999999',
      text6: '#aaaaaa',
      border: '#ffffff',
      surface: '#ffffff',
      surface2: '#fafafa',
      axis: '#dddddd',
      split: '#f0f0f0',
      // 网点类型用色：与 css/style.css 的 --accent / --info / --danger / --warn / --themed / --fake 一致，改色时两处同步
      accent: '#00991A',
      info: '#1976d2',
      danger: '#d33',
      warn: '#b26a00',
      themed: '#00796b',
      fake: '#7b1fa2',
    },
    dark: {
      text: '#dfe6e0',
      text2: '#c3ccc5',
      text3: '#aab5ac',
      text4: '#8d998f',
      text5: '#7c887e',
      text6: '#6b766d',
      border: '#1c211e',
      surface: '#1c211e',
      surface2: '#202622',
      axis: '#3a443d',
      split: '#2a312c',
      accent: '#35c759',
      info: '#6cb6ff',
      danger: '#ff7b72',
      warn: '#e6b45c',
      themed: '#4db6ac',
      fake: '#ce93d8',
    },
  };

  const ChartTheme = {
    /** 当前图表色；name 见 CHART_COLORS，未命中时退回正文色 */
    color(name) {
      const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
      return CHART_COLORS[theme][name] || CHART_COLORS[theme].text;
    },
    isDark() {
      return document.documentElement.dataset.theme === 'dark';
    },
    /** 供 option 整体展开：...ChartTheme.textStyle('text5') */
    textStyle(name, extra) {
      return Object.assign({ color: this.color(name || 'text') }, extra || {});
    },
  };

  window.ThemeManager = {
    init,
    setMode,
    cycle,
    getMode() { return currentMode; },
    getTheme() { return document.documentElement.dataset.theme || 'light'; },
    modes: MODES.slice(),
    labels: Object.assign({}, MODE_LABEL),
    onChange(cb) { if (typeof cb === 'function') listeners.push(cb); },
  };
  window.ChartTheme = ChartTheme;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
