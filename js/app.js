/**
 * 主应用 — 协调地图、统计面板、数据录入
 * =======================================
 * 依赖: MapView, StatsView, PostmarkData, RecordStore, EntryForm
 */

(async function () {

  // P0-A：等数据库客户端就绪（启动数据已在 dbclient.js 加载时同步拉取）
  if (typeof PostmarkDB !== 'undefined' && PostmarkDB.ready) await PostmarkDB.ready();

  const $ = (id) => document.getElementById(id);

  // ============================================================
  // DOM 引用
  // ============================================================
  const loadingEl = $('loading-overlay');
  const btnBack = $('btn-zoom-back');
  const mapTitle = $('map-title');

  // ============================================================
  // 记录数据损坏提示
  // ------------------------------------------------------------
  // _load 解析失败时不会静默返回空数组：原始串留在 postmark_records_corrupt，
  // 这里给出导出 / 恢复入口；用户处理完之前 RecordStore._save 拒绝覆盖。
  // ============================================================
  (function initCorruptionBanner() {
    const banner = $('corruption-banner');
    if (!banner || typeof RecordStore === 'undefined' || typeof RecordStore.getCorruption !== 'function') return;
    // 先触发一次读取，损坏标记才会在这里出现（其它模块可能还没调用过 getAll）
    try { RecordStore.getAll(); } catch (e) { /* _load 内部已处理 */ }
    const corruption = RecordStore.getCorruption();
    if (!corruption) return;

    const detail = $('corruption-banner-detail');
    if (detail) {
      detail.textContent = corruption.preserved
        ? `原始数据已另存（${corruption.key}），处理完之前不会写入新记录。`
        : '存储空间不足，原始数据未能另存；请先导出，处理完之前不会写入新记录。';
    }
    banner.hidden = false;

    const btnExport = $('btn-corruption-export');
    const btnRecover = $('btn-corruption-recover');
    const btnIgnore = $('btn-corruption-ignore');

    if (btnExport) {
      btnExport.addEventListener('click', async () => {
        if (!corruption.raw) { await Dialog.alert('没有可导出的原始数据。'); return; }
        try {
          const blob = new Blob([corruption.raw], { type: 'application/json;charset=utf-8' });
          await ExportUtils.downloadBlob(blob, `postmark-records-corrupt-${new Date().toISOString().slice(0, 10)}.json`);
        } catch (e) {
          await Dialog.alert('导出失败：' + (e && e.message ? e.message : e));
        }
      });
    }

    if (btnRecover) {
      btnRecover.addEventListener('click', () => {
        const nav = $('btn-show-maintenance');
        if (nav) nav.click();
      });
    }

    if (btnIgnore) {
      btnIgnore.addEventListener('click', async () => {
        const ok = await Dialog.confirm(
          '忽略后，当前记录列表按空数据处理；一旦保存新记录，就会覆盖原来的存储内容。\n\n'
          + (corruption.preserved
            ? '原始数据仍保留在 postmark_records_corrupt 中，可从「导出原始数据」取回。'
            : '原始数据没有另存成功，忽略后可能无法恢复。')
        );
        if (!ok) return;
        RecordStore.acknowledgeCorruption();
        banner.hidden = true;
      });
    }

    // 从备份恢复成功（replaceAll / mergeAll）后，损坏标记会被清掉，提示条随之收起
    if (typeof RecordStore.onChange === 'function') {
      RecordStore.onChange(() => {
        if (!RecordStore.getCorruption()) banner.hidden = true;
      });
    }
  })();

  // ============================================================
  // 侧边栏：折叠 / 展开 + 导航高亮
  // ============================================================
  const SIDEBAR_KEY = 'postmark_sidebar_collapsed';
  const appShell = $('app-shell');
  const btnSidebarToggle = $('btn-sidebar-toggle');
  // 组内页面按钮都带 data-page，参与高亮；分组标题没有 data-page，不参与
  const navItems = Array.from(document.querySelectorAll('#sidebar .nav-item[data-page]'));
  const postalNavToggle = $('btn-toggle-postal');
  const postalSubnav = $('postal-subnav');

  /** 侧边栏可折叠二级导航（港澳台网点）默认收起；父项与普通 nav-item 同款 */
  function setNavExpanded(toggle, subnav, expanded) {
    if (!toggle || !subnav) return;
    toggle.setAttribute('aria-expanded', String(!!expanded));
    subnav.hidden = !expanded;
  }

  function setPostalNavExpanded(expanded) {
    setNavExpanded(postalNavToggle, postalSubnav, expanded);
  }

  /** 折叠状态只落在 #app-shell 的类上，布局与动画都在 CSS 里 */
  function setSidebarCollapsed(collapsed, persist) {
    appShell.classList.toggle('sidebar-collapsed', collapsed);
    btnSidebarToggle.setAttribute('aria-expanded', String(!collapsed));
    btnSidebarToggle.title = collapsed ? '展开侧边栏' : '折叠侧边栏';
    // 通知分组折叠逻辑：折叠态与展开态的 aria-expanded 含义不同（flyout vs 组内列表）
    document.dispatchEvent(new CustomEvent('postmark-sidebar-toggled'));
    if (persist) {
      try { window.PostmarkDB.setPref(SIDEBAR_KEY, collapsed ? '1' : '0'); } catch (e) { /* 隐私模式忽略 */ }
    }
  }

  /** 高亮当前页面；pageKey 传 null 表示不高亮任何项（正常情况下总会有值） */
  function setActiveNav(pageKey) {
    navItems.forEach(el => {
      el.classList.toggle('active', !!pageKey && el.dataset.page === pageKey);
    });
  }

  (function initSidebar() {
    let stored = null;
    try { stored = window.PostmarkDB.getPref(SIDEBAR_KEY); } catch (e) { /* ignore */ }
    // 窄屏默认折叠，否则抽屉会直接盖住内容
    const collapsed = stored === null ? window.innerWidth <= 900 : stored === '1';
    setSidebarCollapsed(collapsed, false);
    // 二级菜单默认收起（港澳台网点）
    setPostalNavExpanded(false);
    // 启动即地图总览
    setActiveNav('overview');
  })();

  /**
   * 侧边栏分组：点标题展开 / 收起，展开状态写进 localStorage。
   * 子项常驻可见（收起时整块 hidden），切换页面不会把组收回去——
   * 只有用户自己点标题才会变。窄屏折叠整个侧边栏走的是另一套类。
   *
   * 宽屏折叠后侧边栏变成 56px 图标栏，组内页面改由 flyout 承载：
   * 悬停 / 键盘聚焦由 CSS 管，触屏没有 hover，靠点标题加 .open 固定住。
   * 两种情况都要处理，所以点击时先看侧边栏是否处于折叠态。
   */
  const NAV_GROUP_KEY = 'postmark_nav_groups';

  (function initNavGroups() {
    const toggles = Array.from(document.querySelectorAll('#sidebar .nav-group-toggle'));
    if (!toggles.length) return;

    let saved = {};
    try { saved = JSON.parse(window.PostmarkDB.getPref(NAV_GROUP_KEY) || '{}') || {}; } catch (e) { saved = {}; }

    /** 宽屏折叠 = 56px 图标栏；窄屏折叠是抽屉移出视口，不参与 flyout 逻辑 */
    const isRailMode = () => appShell.classList.contains('sidebar-collapsed')
      && window.matchMedia('(min-width: 901px)').matches;

    const closeAllFlyouts = except => {
      document.querySelectorAll('#sidebar .nav-group').forEach(group => {
        if (group === except) return;
        group.classList.remove('open');
      });
    };

    const persist = () => {
      const state = {};
      toggles.forEach(toggle => {
        const body = document.getElementById(toggle.getAttribute('aria-controls'));
        if (body) state[body.id] = !body.hidden;
      });
      try { window.PostmarkDB.setPref(NAV_GROUP_KEY, JSON.stringify(state)); } catch (e) { /* 隐私模式忽略 */ }
    };

    /**
     * 图标栏里所有组的面板都由 CSS 的 :hover / .open 控制显隐，
     * 不能留着 hidden 属性（[hidden] 会跟 hover 规则打架，也误导读屏）。
     * 回到展开态时再按用户存下的状态恢复。
     */
    const applyBodies = () => {
      const rail = isRailMode();
      toggles.forEach(toggle => {
        const body = document.getElementById(toggle.getAttribute('aria-controls'));
        if (!body) return;
        if (rail) {
          body.hidden = false;
          return;
        }
        const open = Object.prototype.hasOwnProperty.call(saved, body.id)
          ? saved[body.id] !== false
          : true;
        body.hidden = !open;
      });
    };

    toggles.forEach(toggle => {
      const body = document.getElementById(toggle.getAttribute('aria-controls'));
      if (!body) return;
      const group = toggle.parentElement;
      toggle.addEventListener('click', (event) => {
        if (isRailMode()) {
          // 图标栏里点标题 = 开合这个组的 flyout，不动展开状态
          event.stopPropagation();
          const open = !group.classList.contains('open');
          closeAllFlyouts(group);
          group.classList.toggle('open', open);
          toggle.setAttribute('aria-expanded', String(open));
          // 收起时移开焦点，否则 :focus-within 会继续把面板撑开，点击看起来没反应
          if (!open) toggle.blur();
          return;
        }
        const open = body.hidden;
        body.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        saved[body.id] = open;
        persist();
      });

      // 选中 flyout 里的页面后收起面板；焦点留在按钮上会让 :focus-within 继续撑开
      body.addEventListener('click', (event) => {
        const item = event.target.closest('.nav-item');
        if (!item || item.classList.contains('nav-parent')) return;
        // 只有图标栏的 flyout 需要收；展开态下 aria-expanded 表示组是否展开，不能动
        if (!isRailMode()) return;
        group.classList.remove('open');
        toggle.setAttribute('aria-expanded', 'false');
        item.blur();
      });
    });

    // 点到侧边栏以外就收起固定住的 flyout
    document.addEventListener('pointerdown', (event) => {
      if (!event.target.closest('#sidebar')) closeAllFlyouts(null);
    });

    // 折叠 / 展开切换后 flyout 状态要清掉，否则重新展开时 aria-expanded 会停在错误值
    const syncAria = () => {
      closeAllFlyouts(null);
      applyBodies();
      toggles.forEach(toggle => {
        // 图标栏里 aria-expanded 表示 flyout 是否打开，刚同步时一定是关着的
        if (isRailMode()) {
          toggle.setAttribute('aria-expanded', 'false');
          return;
        }
        const body = document.getElementById(toggle.getAttribute('aria-controls'));
        if (body) toggle.setAttribute('aria-expanded', String(!body.hidden));
      });
    };
    document.addEventListener('postmark-sidebar-toggled', syncAria);
    // initSidebar 在本函数之前跑，启动时若侧边栏是折叠态，事件已经发过了，这里补一次
    syncAria();

    // 跨过 900px 断点时折叠态的含义会变（抽屉 ↔ 图标栏），hidden 与 aria 都要重算
    const mq = window.matchMedia('(min-width: 901px)');
    const onBreakpoint = () => syncAria();
    if (mq.addEventListener) mq.addEventListener('change', onBreakpoint);
    else if (mq.addListener) mq.addListener(onBreakpoint);
  })();

  // ============================================================
  // 关于页：盖在内容区上方，不参与各页面的显隐互斥
  // ============================================================
  function showAboutPage() {
    if (typeof AboutPage !== 'undefined') AboutPage.show();
    setActiveNav('about');
  }

  function hideAboutPage() {
    if (typeof AboutPage !== 'undefined' && AboutPage.isVisible()) AboutPage.hide();
  }

  // ============================================================
  // 成就页：与「关于」一样是覆盖层，不参与各页面的显隐互斥
  // ------------------------------------------------------------
  // 覆盖层内部自己滚动、自己管 tab，所以不用改各页面的 show / hide；
  // 点到别的导航项时在这里统一收起。
  // ============================================================
  function showAchievementsPage() {
    if (typeof AchievementPage !== 'undefined') AchievementPage.show();
    setActiveNav('achievements');
  }

  function hideAchievementsPage() {
    if (typeof AchievementPage !== 'undefined' && AchievementPage.isVisible()) AchievementPage.hide();
  }

  function updateAchievementsDot() {
    if (typeof AchievementPage !== 'undefined' && AchievementPage.updateDot) {
      AchievementPage.updateDot();
    }
  }

  /** 侧边栏「愿望清单」红点：待寄 / 已寄超期条数 */
  function updateWishBadge() {
    const badge = $('wish-nav-badge');
    if (!badge) return;
    let n = 0;
    try {
      n = (typeof WishStore !== 'undefined' && typeof WishStore.stats === 'function')
        ? WishStore.stats().overdueTotal
        : 0;
    } catch (e) {
      n = 0;
    }
    badge.hidden = n === 0;
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.title = `${n} 条求戳超期（待寄 > 30 天 / 已寄 > 60 天）`;
  }

  navItems.forEach((el) => {
    el.addEventListener('click', () => {
      // 点到其它导航项时收起关于页；关于项自己由下面的监听打开
      if (el.dataset.page && el.dataset.page !== 'about') hideAboutPage();
      // 成就页同理：点到别的页面就收起
      if (el.dataset.page && el.dataset.page !== 'achievements') hideAchievementsPage();
    });
  });

  $('btn-show-about').addEventListener('click', showAboutPage);
  $('btn-show-achievements').addEventListener('click', showAchievementsPage);
  $('btn-achievements-back').addEventListener('click', () => {
    hideAchievementsPage();
    showOverviewPage();
  });

  // 统计页的「年度总结」按钮：收起统计页，直接打开成就页的年度总结 tab，
  // 年份沿用统计页日历下拉框当前选中的年份。
  window.addEventListener('postmark-open-year-summary', (event) => {
    const year = event && event.detail ? event.detail.year : '';
    if (statisticsPageOpen) hideStatisticsPage();
    if (typeof AchievementPage !== 'undefined') AchievementPage.show({ tab: 'year', year });
    setActiveNav('achievements');
  });

  if (postalNavToggle && postalSubnav) {
    postalNavToggle.addEventListener('click', () => {
      setNavExpanded(
        postalNavToggle,
        postalSubnav,
        postalNavToggle.getAttribute('aria-expanded') !== 'true'
      );
    });
  }

  btnSidebarToggle.addEventListener('click', () => {
    setSidebarCollapsed(!appShell.classList.contains('sidebar-collapsed'), true);
    // 侧边栏宽度动画结束后，统计页的 ECharts 需要按新宽度重算
    if (typeof StatisticsPage !== 'undefined' && StatisticsPage.isVisible()) {
      setTimeout(() => StatisticsPage.resize(), 260);
    }
    if (typeof OfficeMapPage !== 'undefined' && OfficeMapPage.isVisible()) {
      setTimeout(() => OfficeMapPage.resize(), 260);
    }
  });

  // ============================================================
  // 地图标题 / 返回按钮
  // ============================================================
  function showMapMessage(message) {
    if (typeof showToast === 'function') showToast(message, 'info');
    else console.info('[Map]', message);
  }

  function updateMapChrome(state) {
    const name = state.city
      ? state.city.name
      : (state.province ? state.province.name : '');
    mapTitle.textContent = name
      ? `${name} — 邮局日戳收集进度`
      : '全国邮局日戳收集进度';

    if (state.level === 'nation') {
      btnBack.disabled = true;
      btnBack.textContent = '← 返回全国';
      btnBack.title = '返回全国视图';
    } else if (state.level === 'province') {
      btnBack.disabled = false;
      btnBack.textContent = '← 返回全国';
      btnBack.title = '返回全国视图';
    } else {
      btnBack.disabled = false;
      btnBack.textContent = `← 返回${state.province ? state.province.name : '上一级'}`;
      btnBack.title = state.province ? `返回${state.province.name}` : '返回上一级';
    }

    // 统计面板随地图当前层级联动：全国省份 -> 省内城市/直辖市区县 -> 市区县。
    StatsView.update(
      state.level,
      state.province ? state.province.adcode : null,
      state.city ? state.city.adcode : null,
      {
        districts: state.districts || [],
        sortBy: state.colorMode === 'count' ? 'count' : 'rate',
      }
    );
  }

  // ============================================================
  // 刷新所有视图
  // ============================================================
  /**
   * 只刷新统计面板。
   * 排名表的「总计」取自参考库里的邮政官网网点数，参考库一变就要重算；
   * 地图的数量模式与网点总数无关，覆盖比例模式的分母来自参考库，
   * 由 refreshMapIfCoverage() 单独触发重绘。
   */
  function refreshStatsOnly() {
    const state = MapView.getViewState();
    StatsView.update(
      state.level,
      state.province ? state.province.adcode : null,
      state.city ? state.city.adcode : null,
      {
        districts: state.districts || [],
        sortBy: state.colorMode === 'count' ? 'count' : 'rate',
      }
    );
  }

  /** 覆盖比例模式依赖参考库分母，参考库变化后重绘地图 */
  function refreshMapIfCoverage() {
    if (typeof MapView === 'undefined') return;
    // 即使当前是数量模式也要作废覆盖率快照，避免之后切回覆盖模式时沿用旧分母
    if (typeof MapView.invalidateCoverage === 'function') MapView.invalidateCoverage();
    if (typeof MapView.getColorMode === 'function' && MapView.getColorMode() === 'coverage') {
      MapView.refresh({ keepCoverage: true });
    }
  }

  function refreshAllViews(options) {
    refreshStatsOnly();
    MapView.refresh(options);
  }

  /** 统计页可见时才重绘，隐藏时留到下次进入页面再汇总 */
  function refreshStatisticsIfVisible() {
    if (typeof StatisticsPage !== 'undefined' && StatisticsPage.isVisible()) {
      StatisticsPage.refresh();
    }
  }

  // ============================================================
  // 地图回调
  // ============================================================
  MapView.onProvinceClick(async (adcode, name) => {
    const ok = await MapView.drillToProvince(adcode);
    if (!ok) showMapMessage(`「${name}」暂无地图数据`);
  });

  MapView.onCityClick(async (adcode, name, provinceAdcode) => {
    const ok = await MapView.drillToCity(provinceAdcode, adcode);
    if (!ok) showMapMessage(`「${name}」暂无下级区县边界`);
  });

  MapView.onMapReady((state) => {
    updateMapChrome(state);
  });

  btnBack.addEventListener('click', async () => {
    await MapView.goBack();
  });

  // ============================================================
  // 数据录入按钮
  // ============================================================
  $('btn-add-record').addEventListener('click', () => EntryForm.open());
  $('btn-add-record-fab').addEventListener('click', () => EntryForm.open());

  // ============================================================
  // 记录变化时刷新
  // ============================================================
  RecordStore.onChange(() => {
    refreshAllViews();
    refreshStatisticsIfVisible();
    if (recordsPageOpen) renderRecordsTable(recordsSearch.value);
    // 新增/修改记录后，港澳台查询页的「已收集」标绿要立即跟着变
    if (postalSearchPageOpen && typeof PostalPage !== 'undefined') PostalPage.refreshSearch();
    // 成就：任一张表变化都排一次评估（内部 debounce 300ms）
    if (typeof Achievements !== 'undefined') Achievements.scheduleEvaluate();
  });

  // 邮资机戳 / 邮件 / 国际退信也有自己的数据表，统计页打开时跟着刷新
  function onAuxTableChanged() {
    refreshStatisticsIfVisible();
    if (typeof Achievements !== 'undefined') Achievements.scheduleEvaluate();
  }
  if (typeof MeterStore !== 'undefined' && typeof MeterStore.onChange === 'function') {
    MeterStore.onChange(onAuxTableChanged);
  }
  if (typeof MailStore !== 'undefined' && typeof MailStore.onChange === 'function') {
    MailStore.onChange(onAuxTableChanged);
  }
  if (typeof ReturnStore !== 'undefined' && typeof ReturnStore.onChange === 'function') {
    ReturnStore.onChange(onAuxTableChanged);
  }
  // 愿望清单：统计页的求戳漏斗与徽章都读这张表
  if (typeof WishStore !== 'undefined' && typeof WishStore.onChange === 'function') {
    WishStore.onChange(() => {
      onAuxTableChanged();
      updateWishBadge();
    });
  }

  // 港澳台抓取完成/重新载入后，首页排名表的「总计」要跟着变
  window.addEventListener('postal-data-changed', () => {
    refreshStatsOnly();
    refreshMapIfCoverage();
    refreshStatisticsIfVisible();
    if (postalSearchPageOpen && typeof PostalPage !== 'undefined') PostalPage.refreshSearch();
    if (typeof Achievements !== 'undefined') Achievements.scheduleEvaluate();
  });

  // ============================================================
  // 成就解锁：红点 + 轻提示
  // ------------------------------------------------------------
  // 首次评估（本地还没有任何解锁记录）由 achievements.js 静默处理，
  // 这里只接「之后新解锁」的情况，批量导入会合并成一条提示。
  // ============================================================
  if (typeof Achievements !== 'undefined' && typeof Achievements.onUnlock === 'function') {
    // 红点跟状态走：首次静默解锁不会触发 onUnlock，但会触发 onChange
    if (typeof Achievements.onChange === 'function') {
      Achievements.onChange(updateAchievementsDot);
    }
    Achievements.onUnlock((badges) => {
      updateAchievementsDot();
      if (typeof AchievementPage !== 'undefined' && AchievementPage.isVisible()) {
        AchievementPage.refresh();
      }
      if (!badges || !badges.length) return;
      if (typeof window.showToast !== 'function') return;
      const names = badges.map(b => b.title).join('、');
      const text = badges.length === 1
        ? `解锁成就：${names}`
        : `本次解锁 ${badges.length} 个成就：${names}`;
      window.showToast(text, 'achievement', {
        onClick: () => {
          const nav = $('btn-show-achievements');
          if (nav) nav.click();
        },
      });
    });
    updateAchievementsDot();
  }

  // ============================================================
  // 记录列表独立页面 + 批量编辑
  // ============================================================
  let recordsPageOpen = false;
  let batchModalOpen = false;
  let toolsPageOpen = false;
  let activeToolPage = null;
  let poSearchPageOpen = false;
  let crawlerPageOpen = false;
  let postalSearchPageOpen = false;
  let postalCrawlerPageOpen = false;
  let mailPageOpen = false;
  let scenicPageOpen = false;
  let meterPageOpen = false;
  let galleryPageOpen = false;
  let statisticsPageOpen = false;
  let maintenancePageOpen = false;
  let officeMapPageOpen = false;
  let tripPageOpen = false;
  let wishlistPageOpen = false;
  const toolsPage = $('tools-page');
  const poSearchPage = $('po-search-page');
  const crawlerPage = $('crawler-page');
  const postalSearchPage = $('postal-search-page');
  const postalCrawlerPage = $('postal-crawler-page');
  const mailPage = $('mail-page');
  const scenicPage = $('scenic-page');
  const meterPage = $('meter-page');
  const galleryPage = $('gallery-page');
  const statisticsPage = $('statistics-page');
  const maintenancePage = $('maintenance-page');
  const officeMapPage = $('office-map-page');
  const tripPage = $('trip-page');
  const wishlistPage = $('wishlist-page');
  const mailPageTitle = $('mail-page-title');
  const mailPlaceholderTitle = $('mail-placeholder-title');
  const mailPlaceholderCard = $('mail-placeholder-card');
  const mailTrackCard = $('mail-track-card');
  const mailListCard = $('mail-list-card');
  const mailReturnCard = $('mail-return-card');
  const mailQueryContext = $('mail-query-context');
  const mailQueryActions = $('mail-query-actions');
  const btnMailQueryDelivered = $('btn-mail-query-delivered');
  const recordsPage = $('records-page');
  const recordsTbody = $('records-tbody');
  // 表头表体已合成一张表，滚动容器改成外层 wrapper（表头 sticky 吸顶）
  const recordsTbodyScroll = $('records-table-wrapper');
  const recordsSearch = $('f-records-search');
  const recordsProvince = $('f-records-province');
  const recordsCity = $('f-records-city');
  const recordsDistrict = $('f-records-district');
  const recordsPager = $('records-pager');
  const recordsPagerInfo = $('records-pager-info');
  const btnRecordsPrev = $('btn-records-prev');
  const btnRecordsNext = $('btn-records-next');
  const recordsSort = $('f-records-sort');
  const btnRecordsSortDir = $('btn-records-sort-dir');
  const btnRecordsAdvanced = $('btn-records-advanced');
  const recordsFilterBadge = $('records-filter-badge');
  const btnRecordsFilterClear = $('btn-records-filter-clear');
  const recordsFilterOverlay = $('records-filter-overlay');
  const rfStatus = $('rf-status');
  const rfDateFrom = $('rf-date-from');
  const rfDateTo = $('rf-date-to');
  const rfHasPhotos = $('rf-has-photos');
  const rfHasMeter = $('rf-has-meter');
  const rfHasScenic = $('rf-has-scenic');
  const pendingInst = $('records-pending-inst');
  const rfGroup = $('rf-group');
  const btnRecordsTags = $('btn-records-tags');
  const rfTags = $('rf-tags');
  const rfTagMode = $('rf-tag-mode');
  const rfDateMode = $('rf-date-mode');
  const rfSchemeName = $('rf-scheme-name');
  const rfSchemeSave = $('rf-scheme-save');
  const rfSchemeList = $('rf-scheme-list');
  const schemeRenameOverlay = $('scheme-rename-overlay');
  const schemeRenameInput = $('scheme-rename-input');
  const schemeRenameClose = $('scheme-rename-close');
  const schemeRenameCancel = $('scheme-rename-cancel');
  const schemeRenameOk = $('scheme-rename-ok');
  const tagManagerOverlay = $('tag-manager-overlay');
  const tagManagerList = $('tag-manager-list');
  /** 「全部记录」每页条数（分页展示，不再累加） */
  const RECORDS_PAGE_SIZE = 20;
  let recordsPageNo = 1;
  let recordsTotalPages = 1;
  /** 离开页面时记下列表滚动位置，切回来再恢复（配合筛选 / 页码一起保持原貌） */
  let recordsScrollTop = 0;
  let filterProvince = '';
  let filterCity = '';
  let filterDistrict = '';
  /** 当前汇总视图的分组（点击汇总行时按索引取回，避免把省名塞进 HTML 属性） */
  let recordsGroupsCache = [];
  /** 汇总视图最多画多少行，县级分组可能上千组 */
  const RECORDS_GROUP_MAX_ROWS = 300;
  /** 排序：created | cancel | office | inst；方向 asc | desc */
  let recordsSortKey = 'created';
  let recordsSortDir = 'desc';
  /** 高级筛选（与工具栏的省 / 市 / 县、关键字同时生效） */
  const advancedFilter = {
    status: '',
    dateFrom: '',
    dateTo: '',
    hasPhotos: false,
    hasMeter: false,
    hasScenic: false,
    /** 已选标签（全部需在记录 tags 中；空数组表示不按标签筛选） */
    tags: [],
    /** 多个标签同时选中时的匹配方式：any 任一 | all 全部 */
    tagMode: 'any',
    /**
     * 日期范围方式：fixed 固定日期（用 dateFrom / dateTo）
     * 或 thisYear / lastYear / last30Days（套用或筛选时按当天重新计算）。
     */
    dateMode: 'fixed',
    /**
     * 列表汇总视图：'' | province | city | district。
     * 只改变列表怎么渲染，不参与记录过滤；概览卡的「覆盖省级 / 地级 / 县级」用它下钻。
     */
    group: '',
  };
  const RECORDS_SORT_PREF_KEY = 'postmark_records_sort';
  /** 邮局类型 / 状态 → 中文（列表搜索与导出共用） */
  const RECORD_STATUS_LABEL = {
    open: '营业',
    delivery: '投递部',
    closed: '已撤销',
    themed: '主题邮局',
    temporary: '临时邮局',
    fake: '假邮局',
  };
  /**
   * 「全部记录」列表里的状态小标签：营业（含未填状态）不贴，其余状态在邮局名后
   * 贴一个与「假邮局」同形的小标签；颜色见 css/style.css 的 .rec-status-tag.is-*。
   * 标签文字取 RECORD_STATUS_LABEL，这里只补悬停说明。
   */
  const RECORD_STATUS_TAG_TITLE = {
    delivery: '投递部：只办理投递，不办理营业',
    closed: '已撤销：该网点已经撤并',
    themed: '主题邮局：设在景区、以主题文化为特色',
    temporary: '临时邮局：临时设立、有使用期限的网点',
    fake: '仍在营业，但不在网点参考库',
  };

  /** 列表用状态标签 HTML；营业或未知状态返回空串 */
  function recordStatusTag(status) {
    const key = status || 'open';
    const title = RECORD_STATUS_TAG_TITLE[key];
    if (!title) return '';
    return `<span class="rec-status-tag is-${key}" title="${escAttr(title)}">${RECORD_STATUS_LABEL[key]}</span>`;
  }
  /** 列表里邮局名称后的标签小字（最多显示 3 个，其余用 +N 概括，悬停看全） */
  function recordTagsHtml(rec) {
    const tags = RecordStore.getTags(rec);
    if (tags.length === 0) return '';
    const shown = tags.slice(0, 3);
    const more = tags.length - shown.length;
    const full = escAttr(tags.join('、'));
    return `<span class="rec-tags" title="标签：${full}">` + shown.map((t) => (
      `<span class="rec-tag">${escHtml(t)}</span>`
    )).join('') + (more > 0 ? `<span class="rec-tag">+${more}</span>` : '') + '</span>';
  }
  /** 把逗号 / 顿号 / 分号 / 换行分隔的标签文本拆成去重后的数组（与录入表单同一套分隔符） */
  function splitTagNames(raw) {
    const out = [];
    String(raw == null ? '' : raw).split(/[,，、;；\n]+/).forEach((part) => {
      const name = part.trim();
      if (name && !out.includes(name)) out.push(name);
    });
    return out;
  }
  const batchOverlay = $('batch-overlay');
  const batchCountLabel = $('batch-count-label');

  // 批量编辑 DOM
  const bf = {};
  /** 批量编辑确认框里的字段名（数据字段 → 中文） */
  const BATCH_FIELD_LABEL = {
    province: '省',
    city: '市',
    district: '县/区',
    cancelDate: '盖销日期',
    material: '材质',
    notes: '备注',
    status: '邮局类型/状态',
    institutionCode: '机构号',
    tags: '标签',
  };
  function cacheBatchDoms() {
    bf.province   = $('bf-province');
    bf.city       = $('bf-city');
    bf.district   = $('bf-district');
    bf.districtContainer = $('bf-district-container');
    bf.cancelDate = $('bf-cancelDate');
    bf.material   = $('bf-material');
    bf.notes      = $('bf-notes');
    bf.status     = $('bf-status');
    bf.institutionCode = $('bf-institutionCode');
    bf.tags       = $('bf-tags');
    bf.tagsMode   = $('bf-tags-mode');
  }

  function showRecordsPage() {
    if (tripPageOpen) hideTripPage();
    recordsPageOpen = true;
    // 收起其它页面（侧边栏随时可点，这里必须保证同一时刻只有一个页面）
    if (statisticsPageOpen) hideStatisticsPage();
    if (toolsPageOpen) hideToolsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    if (wishlistPageOpen) hideWishlistPage();
    // 隐藏主视图，显示记录页
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    recordsPage.style.display = 'flex';
    // 填充省份筛选下拉
    const provs = PostmarkData.getAllProvinces();
    recordsProvince.innerHTML = '<option value="">全部省份</option>';
    provs.forEach(p => {
      recordsProvince.innerHTML += `<option value="${p.name}">${p.name}</option>`;
    });
    recordsProvince.value = filterProvince || '';
    // 填充城市筛选下拉
    populateRecordsCity();
    // 填充区县筛选下拉
    populateRecordsDistrict();
    // 不重置页码和滚动位置：从别的页面切回来时保持上次的筛选与浏览位置
    renderRecordsTable(recordsSearch.value.trim());
    if (recordsTbodyScroll) recordsTbodyScroll.scrollTop = recordsScrollTop;
    setActiveNav('records');
  }

  function populateRecordsCity() {
    recordsCity.innerHTML = '<option value="">全部城市</option>';
    if (recordsProvince.value) {
      const cities = PostmarkData.getProvinceCityNames(recordsProvince.value);
      cities.forEach(c => {
        recordsCity.innerHTML += `<option value="${c}">${c}</option>`;
      });
      recordsCity.disabled = false;
    } else {
      recordsCity.disabled = true;
    }
    if (filterCity) recordsCity.value = filterCity;
  }

  function populateRecordsDistrict() {
    recordsDistrict.innerHTML = '<option value="">全部区县</option>';
    if (recordsCity.value) {
      const dists = PostmarkData.getDistricts(recordsCity.value);
      dists.forEach(d => {
        recordsDistrict.innerHTML += `<option value="${d}">${d}</option>`;
      });
      recordsDistrict.disabled = false;
    } else {
      recordsDistrict.disabled = true;
    }
    if (filterDistrict) recordsDistrict.value = filterDistrict;
  }

  /**
   * 离开「全部记录」页只收界面，不动筛选条件：
   * 关键字、省 / 市 / 县、高级筛选、页码、滚动位置都保留，切回来还是离开时的样子。
   * 要清空请用工具栏的「清除筛选」。
   */
  function hideRecordsPage() {
    recordsPageOpen = false;
    // 恢复主视图
    recordsPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    // 记住列表滚动位置（再次进入时恢复）
    if (recordsTbodyScroll) recordsScrollTop = recordsTbodyScroll.scrollTop;
    // 高级筛选是 fixed 遮罩，离开页面必须收起，否则会锁住滚动；筛选值本身留在 advancedFilter 里
    closeAdvancedFilter();
    setActiveNav('overview');
  }

  function getSelectedIds() {
    const checked = recordsTbody.querySelectorAll('.rec-select:checked');
    return Array.from(checked).map(cb => cb.dataset.id);
  }

  function updateBatchBar() {
    const ids = getSelectedIds();
    const bar = $('batch-bar');
    if (ids.length > 0) {
      bar.style.display = 'inline';
      $('batch-count').textContent = ids.length;
    } else {
      bar.style.display = 'none';
    }
  }

  /**
   * 「全部记录」分页：每页 RECORDS_PAGE_SIZE 条，只渲染当前页，避免一次插入大量 DOM；
   * 选择省份 / 搜索 / 排序变化时回到第一页，翻页时保留当前筛选条件。
   */
  // ---- 排序 / 高级筛选 / 搜索 ----
  function loadRecordsSortPref() {
    try {
      const raw = window.PostmarkDB.getPref(RECORDS_SORT_PREF_KEY);
      if (!raw) return;
      const pref = JSON.parse(raw);
      if (pref && ['created', 'cancel', 'office', 'inst'].includes(pref.key)) recordsSortKey = pref.key;
      if (pref && (pref.dir === 'asc' || pref.dir === 'desc')) recordsSortDir = pref.dir;
    } catch (e) { /* 隐私模式 / 脏数据：用默认排序 */ }
  }

  function saveRecordsSortPref() {
    try {
      window.PostmarkDB.setPref(RECORDS_SORT_PREF_KEY, JSON.stringify({ key: recordsSortKey, dir: recordsSortDir }));
    } catch (e) { /* 隐私模式忽略 */ }
  }

  /** 盖销日期统一成数字串（YYYYMMDDHH），用于排序与日期范围比较 */
  function recordDateDigits(rec) {
    return RecordStore.getStampDates(rec)[0] || '';
  }

  function dateInputToDigits(value) {
    return String(value == null ? '' : value).replace(/\D/g, '').slice(0, 8);
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  /**
   * 把高级筛选里的日期方式解析成具体的 YYYYMMDD 起止值。
   * fixed 用界面上的 dateFrom / dateTo；相对方式（今年 / 去年 / 最近 30 天）按
   * 当前日期实时计算，这样保存的常用方案下次套用时就是新的范围。
   */
  function resolveAdvancedDateRange() {
    const mode = advancedFilter.dateMode || 'fixed';
    const now = new Date();
    if (mode === 'thisYear') {
      return { from: `${now.getFullYear()}0101`, to: `${now.getFullYear()}1231` };
    }
    if (mode === 'lastYear') {
      const y = now.getFullYear() - 1;
      return { from: `${y}0101`, to: `${y}1231` };
    }
    if (mode === 'last30Days') {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
      const from = `${start.getFullYear()}${pad2(start.getMonth() + 1)}${pad2(start.getDate())}`;
      const to = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
      return { from, to };
    }
    return {
      from: dateInputToDigits(advancedFilter.dateFrom),
      to: dateInputToDigits(advancedFilter.dateTo),
    };
  }

  /** 搜索范围：邮局 / 机构号 / 邮编 / 省市区 / 备注 / 戳号材质 / 风景戳 / 邮资机 / 状态 */
  function recordHaystack(rec) {
    const stamps = (typeof RecordStore !== 'undefined' && typeof RecordStore.formatStamps === 'function')
      ? RecordStore.formatStamps(rec, ' ')
      : (Array.isArray(rec.stampNumbers) ? rec.stampNumbers.join(' ') : '');
    return [
      rec.province, rec.city, rec.district, rec.postOffice,
      rec.institutionCode, rec.postalCode, rec.notes,
      stamps, RecordStore.getStampDates(rec).map(d => d + ' ' + RecordStore.displayStampDate(d)).join(' '),
      Array.isArray(rec.scenicNames) ? rec.scenicNames.join(' ') : '',
      rec.meterModel, rec.meterNo, rec.meterHeader, rec.meterLowerRing,
      RECORD_STATUS_LABEL[rec.status] || '',
      Array.isArray(rec.tags) ? rec.tags.join(' ') : '',
    ].map((v) => String(v == null ? '' : v)).join(' ').toLowerCase();
  }

  function advancedFilterCount() {
    let n = 0;
    if (advancedFilter.status) n++;
    if (advancedFilter.dateMode && advancedFilter.dateMode !== 'fixed') n++;
    else {
      if (advancedFilter.dateFrom) n++;
      if (advancedFilter.dateTo) n++;
    }
    if (advancedFilter.hasPhotos) n++;
    if (advancedFilter.hasMeter) n++;
    if (advancedFilter.hasScenic) n++;
    if (advancedFilter.tags.length > 0) n++;
    return n;
  }

  function hasAnyRecordFilter() {
    return Boolean(
      filterProvince || filterCity || filterDistrict || pendingInst.checked
      || String(recordsSearch.value || '').trim()
      || advancedFilterCount() > 0
      // 汇总视图也算「当前视图不是默认状态」，让「清除筛选」能一键回到明细列表
      || advancedFilter.group
    );
  }

  /** 同步排序控件、高级筛选角标与「清除筛选」按钮 */
  function renderRecordsFilterUI() {
    if (recordsSort) recordsSort.value = recordsSortKey;
    if (btnRecordsSortDir) {
      btnRecordsSortDir.textContent = recordsSortDir === 'asc' ? '↑ 升序' : '↓ 降序';
      btnRecordsSortDir.title = recordsSortDir === 'asc' ? '当前升序，点击切换为降序' : '当前降序，点击切换为升序';
    }

    const advCount = advancedFilterCount();
    if (recordsFilterBadge) {
      recordsFilterBadge.hidden = advCount === 0;
      recordsFilterBadge.textContent = advCount;
      recordsFilterBadge.title = `已启用 ${advCount} 项高级筛选`;
    }
    if (btnRecordsAdvanced) btnRecordsAdvanced.classList.toggle('is-active', advCount > 0 || Boolean(advancedFilter.group));
    if (btnRecordsFilterClear) btnRecordsFilterClear.hidden = !hasAnyRecordFilter();
  }

  function sortRecords(list) {
    const dir = recordsSortDir === 'asc' ? 1 : -1;
    const key = recordsSortKey;

    const dates = key === 'cancel' ? new Map(list.map(r => [r, recordDateDigits(r)])) : null;
    return list.slice().sort((a, b) => {
      let va = '';
      let vb = '';
      if (key === 'cancel') {
        va = dates.get(a);
        vb = dates.get(b);
      } else if (key === 'office') {
        va = String(a.postOffice || '');
        vb = String(b.postOffice || '');
      } else if (key === 'inst') {
        va = String(a.institutionCode || '');
        vb = String(b.institutionCode || '');
      } else {
        va = String(a.createdAt || '');
        vb = String(b.createdAt || '');
      }

      // 空值永远排在最后，不受升降序影响
      if (!va && !vb) return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      if (!va) return 1;
      if (!vb) return -1;
      if (va === vb) return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));

      let cmp;
      if (key === 'office') cmp = va.localeCompare(vb, 'zh-Hans-CN');
      else if (key === 'inst') cmp = va.localeCompare(vb, 'zh-Hans-CN', { numeric: true });
      else cmp = va.localeCompare(vb);
      return cmp * dir;
    });
  }

  function filterRecords(all, filter) {
    const term = String(filter == null ? '' : filter).trim().toLowerCase();
    const range = resolveAdvancedDateRange();
    const from = range.from;
    const to = range.to;

    return all.filter(r => {
      // 省份 / 城市 / 区县
      if (filterProvince && r.province !== filterProvince) return false;
      if (filterCity && r.city !== filterCity) return false;
      if (filterDistrict && r.district !== filterDistrict) return false;
      // 高级筛选
      if (pendingInst.checked && !RecordStore.needsInstCheck(r)) return false;
      if (advancedFilter.status && (r.status || 'open') !== advancedFilter.status) return false;
      if (advancedFilter.hasPhotos && !(Array.isArray(r.photos) && r.photos.some(Boolean))) return false;
      if (advancedFilter.hasMeter && !r.hasPostageMeter) return false;
      if (advancedFilter.hasScenic
        && !r.hasScenicPostmark
        && !(Array.isArray(r.scenicNames) && r.scenicNames.some(Boolean))) return false;
      if (advancedFilter.tags.length > 0) {
        const recTags = RecordStore.getTags(r);
        const matched = advancedFilter.tagMode === 'all'
          ? advancedFilter.tags.every((t) => recTags.includes(t))
          : advancedFilter.tags.some((t) => recTags.includes(t));
        if (!matched) return false;
      }
      let searchable = r;
      if (from || to) {
        const matches = value => {
          const day = value.slice(0, 8);
          return (!from || day >= from) && (!to || day <= to);
        };
        if (!RecordStore.getStampDates(r).some(matches)) return false;
        // 联合筛选只在命中日期的戳项中搜索戳号、材质。原记录仍完整展示、导出。
        if (term) {
          const stamps = RecordStore.getStamps(r).map(s => ({
            ...s, cancelDates: s.cancelDates.filter(d => RecordStore.importDate(d) && matches(d))
          })).filter(s => s.cancelDates.length);
          if (stamps.length) searchable = { ...r, stamps };
        }
      }
      if (term && !recordHaystack(searchable).includes(term)) return false;
      return true;
    });
  }

  // ---- 汇总视图（按省 / 市 / 县分组） ----
  /**
   * 把筛选后的记录按省 / 市 / 县聚合。
   * 与概览卡口径一致：省 / 市 / 县各自去重后的数量，所以「按省汇总」的行数
   * 就是「覆盖省级」那个数字（未填写省份的记录单独归一组，不下钻）。
   *
   * @param {Array} list  已按当前筛选条件过滤的记录
   * @param {string} mode province | city | district
   * @returns {Array<{label:string, province:string, city:string, district:string,
   *                  count:number, officeCount:number}>}
   */
  function buildRecordGroups(list, mode) {
    const map = new Map();

    list.forEach((r) => {
      const province = String(r.province || '');
      const city = String(r.city || '');
      const district = String(r.district || '');

      let key;
      let label;
      let groupProvince = province;
      let groupCity = '';
      let groupDistrict = '';
      if (mode === 'city') {
        key = [province, city].join('|');
        label = [province, city].filter(Boolean).join(' · ');
        groupCity = city;
      } else if (mode === 'district') {
        key = [province, city, district].join('|');
        label = [province, city, district].filter(Boolean).join(' · ');
        groupCity = city;
        groupDistrict = district;
      } else {
        key = province;
        label = province;
      }

      let group = map.get(key);
      if (!group) {
        group = {
          label: label || '未填写',
          province: groupProvince,
          city: groupCity,
          district: groupDistrict,
          count: 0,
          offices: new Set(),
        };
        map.set(key, group);
      }
      group.count += 1;
      const office = String(r.postOffice || '');
      if (office) group.offices.add(office);
    });

    return Array.from(map.values())
      .map((g) => ({
        label: g.label,
        province: g.province,
        city: g.city,
        district: g.district,
        count: g.count,
        officeCount: g.offices.size,
      }))
      .sort((a, b) => (b.count - a.count) || a.label.localeCompare(b.label, 'zh-Hans-CN'));
  }

  /**
   * 渲染汇总视图：一行一组（名称 / 占比条 / 条数 / 网点数），点行下钻到明细。
   * 分页条在这里改成组数汇总，翻页按钮禁用（分组不翻页）。
   */
  function renderRecordsGroups(filtered) {
    const groups = buildRecordGroups(filtered, advancedFilter.group);
    recordsGroupsCache = groups;

    const selectAll = $('select-all');
    if (selectAll) selectAll.checked = false;

    if (!groups.length) {
      const wrapper = $('records-table-wrapper');
      if (wrapper) wrapper.style.removeProperty('--records-row-h');
      recordsTbody.innerHTML = `<tr><td colspan="9" style="text-align:center;color:var(--text-5);padding:20px;">暂无记录</td></tr>`;
      if (recordsPager) recordsPager.hidden = true;
      updateBatchBar();
      return;
    }

    const shown = groups.slice(0, RECORDS_GROUP_MAX_ROWS);

    recordsTbody.innerHTML = shown.map((g, i) => {
      const drillable = Boolean(g.province || g.city || g.district);
      return `<tr class="rec-group-row${drillable ? '' : ' is-static'}"
          data-group-index="${i}"${drillable ? ' tabindex="0"' : ''}
          title="${drillable ? `查看 ${escAttr(g.label)} 的 ${g.count} 条记录` : `${escAttr(g.label)}：没有可用的省 / 市 / 县，无法筛选`}">
        <td colspan="9">
          <div class="rec-group-cell">
            <span class="rec-group-name">${escHtml(g.label)}</span>
            <span class="rec-group-count">${g.count} 条</span>
            <span class="rec-group-sub">${g.officeCount} 个网点</span>
            <span class="rec-group-go">查看 →</span>
          </div>
        </td>
      </tr>`;
    }).join('');

    if (groups.length > shown.length) {
      recordsTbody.innerHTML += `<tr class="rec-group-more"><td colspan="9">
        还有 ${groups.length - shown.length} 组未显示，请先用省 / 市 / 县或关键字缩小范围
      </td></tr>`;
    }

    recordsTbody.querySelectorAll('.rec-group-row').forEach((tr) => {
      if (tr.classList.contains('is-static')) return;
      const group = recordsGroupsCache[Number(tr.dataset.groupIndex)];
      if (!group) return;
      const drill = () => drillIntoRecordGroup(group);
      tr.addEventListener('click', drill);
      tr.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
        e.preventDefault();
        drill();
      });
    });

    if (recordsPager) recordsPager.hidden = false;
    if (recordsPagerInfo) {
      recordsPagerInfo.textContent = `${groups.length} 组 · 共 ${filtered.length} 条记录 · 点击行查看明细`;
    }
    recordsTotalPages = 1;
    if (btnRecordsPrev) btnRecordsPrev.disabled = true;
    if (btnRecordsNext) btnRecordsNext.disabled = true;
    updateBatchBar();
    if (recordsTbodyScroll) recordsTbodyScroll.scrollTop = 0;
  }

  /** 点汇总行：收起汇总视图，把省 / 市 / 县筛选设成该组，直接看明细 */
  function drillIntoRecordGroup(group) {
    if (!group) return;
    filterProvince = group.province || '';
    filterCity = group.city || '';
    filterDistrict = group.district || '';
    advancedFilter.group = '';
    if (rfGroup) rfGroup.value = '';
    if (recordsProvince) recordsProvince.value = filterProvince;
    populateRecordsCity();
    populateRecordsDistrict();
    renderRecordsTable(recordsSearch.value.trim(), { reset: true });
  }

  function renderRecordsTable(filter, options) {
    const opts = options || {};
    if (opts.reset) recordsPageNo = 1;

    const all = RecordStore.getAll();
    const filtered = sortRecords(filterRecords(all, filter));
    renderRecordsFilterUI();
    const tableWrapper = $('records-table-wrapper');
    if (tableWrapper) tableWrapper.classList.toggle('is-grouped', Boolean(advancedFilter.group));

    // 汇总视图：不列记录，只列分组与条数，点行看明细
    if (advancedFilter.group) {
      if (tableWrapper) tableWrapper.style.removeProperty('--records-row-h');
      renderRecordsGroups(filtered);
      return;
    }

    const selectedIds = new Set(getSelectedIds());
    const COLSPAN = 9;
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / RECORDS_PAGE_SIZE));
    if (recordsPageNo > totalPages) recordsPageNo = totalPages;
    if (recordsPageNo < 1) recordsPageNo = 1;
    const start = (recordsPageNo - 1) * RECORDS_PAGE_SIZE;
    const visible = filtered.slice(start, start + RECORDS_PAGE_SIZE);

    if (total === 0) {
      if (tableWrapper) tableWrapper.style.removeProperty('--records-row-h');
      recordsTbody.innerHTML = `<tr><td colspan="${COLSPAN}" style="text-align:center;color:var(--text-5);padding:20px;">暂无记录</td></tr>`;
      renderRecordsPager(1, 1, 0);
      updateBatchBar();
      if (opts.reset && recordsTbodyScroll) recordsTbodyScroll.scrollTop = 0;
      return;
    }

    recordsTbody.innerHTML = visible.map(r => `
      <tr class="rec-row">
        <td style="width:32px;"><input type="checkbox" class="rec-select" data-id="${r.id}"${selectedIds.has(r.id) ? ' checked' : ''}></td>
        <td style="width:110px;font-family:monospace;font-size:11px;">${escHtml(r.institutionCode || '')}${RecordStore.needsInstCheck(r) ? '<span class="rec-status-tag is-pending">待核</span>' : ''}</td>
        <td style="width:150px;">${escHtml(r.province)}</td>
        <td style="width:150px;">${escHtml(r.city)}</td>
        <td style="width:150px;">${escHtml(r.district || '')}</td>
        <td>${escHtml(r.postOffice)}${recordStatusTag(r.status)}${recordTagsHtml(r)}</td>
        <td style="width:140px;">${RecordStore.dateSummary(r)}</td>
        <td style="width:140px;">${escHtml(RecordStore.formatStampNumbers(r)) || '-'}</td>
        <td style="width:100px;" class="rec-actions">
          <button class="btn-detail" data-id="${r.id}">详情</button>
          <button class="btn-edit" data-id="${r.id}">编辑</button>
          <button class="btn-del" data-id="${r.id}">删除</button>
        </td>
      </tr>
    `).join('');

    // 行内复选框事件
    recordsTbody.querySelectorAll('.rec-select').forEach(cb => {
      cb.addEventListener('change', updateBatchBar);
    });

    // 详情按钮（弹窗：照片 / 机戳字段）
    recordsTbody.querySelectorAll('.btn-detail').forEach(btn => {
      btn.addEventListener('click', () => {
        // 带上当前筛选 / 排序的 id 序列：详情里可以 ← / → 上下条翻
        if (typeof RecordDetail !== 'undefined') {
          RecordDetail.open(btn.dataset.id, { nav: currentRecordIdList });
        }
      });
    });

    // 编辑按钮
    recordsTbody.querySelectorAll('.btn-edit').forEach(btn => {
      btn.addEventListener('click', () => {
        const rec = RecordStore.getById(btn.dataset.id);
        if (rec) EntryForm.open(rec);
      });
    });

    // 删除按钮（移入回收站，30 天内可恢复）
    recordsTbody.querySelectorAll('.btn-del').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (await Dialog.confirm('确定删除此记录？\n\n记录会先移入回收站，30 天内可在「数据安全 → 回收站」恢复。')) {
          RecordStore.delete(btn.dataset.id);
          renderRecordsTable(recordsSearch.value);
        }
      });
    });

    // 全选框跟随当前可见行
    const selectAll = $('select-all');
    if (selectAll) {
      const boxes = Array.from(recordsTbody.querySelectorAll('.rec-select'));
      selectAll.checked = boxes.length > 0 && boxes.every(cb => cb.checked);
    }

    renderRecordsPager(recordsPageNo, totalPages, total);
    updateBatchBar();
    scheduleRecordsRowFit();

    // 筛选 / 搜索变化或翻页时回到列表顶部
    if ((opts.reset || opts.scrollTop) && recordsTbodyScroll) recordsTbodyScroll.scrollTop = 0;
  }

  /**
   * 当前「全部记录」筛选 + 排序后的 id 序列。
   * 详情弹窗的「上一条 / 下一条」每次现算，改完 / 删完记录也不会用到过期序列。
   */
  function currentRecordIdList() {
    return sortRecords(filterRecords(RecordStore.getAll(), recordsSearch.value.trim()))
      .map((r) => r.id);
  }

  // ============================================================
  // 「全部记录」行高自适应：一页 20 行正好铺满表格容器
  // ------------------------------------------------------------
  // 表格容器（#records-table-wrapper）撑满页面剩余高度。正常渲染后按
  // 「容器高度 - 表头高度」均分给满页的 RECORDS_PAGE_SIZE 行，写进
  // --records-row-h，由 css/style.css 的 #records-tbody tr.rec-row > td 应用。
  // 分母固定用满页条数，不按当前页实际行数：翻到最后一页只剩几行时
  // 行高与前面各页保持一致，不会被拉得特别高。
  // 不写死像素：窗口变矮时行高跟着收，低过默认行高就不再压，退回滚动。
  // 汇总视图 / 空态行不是 tr.rec-row，不吃这个变量。
  // ============================================================
  const RECORDS_ROW_MIN = 34;   // 低于默认行高就不再压，交给容器滚动
  let recordsRowFitRaf = 0;

  function fitRecordsRows() {
    if (!recordsTbodyScroll) return;
    const table = $('records-table');
    if (!table) return;
    const rows = recordsTbody.querySelectorAll('tr.rec-row');
    if (!rows.length) {
      recordsTbodyScroll.style.removeProperty('--records-row-h');
      return;
    }
    // 页面隐藏时容器高度为 0，不参与计算
    if (!recordsTbodyScroll.clientHeight) return;
    const head = table.tHead ? table.tHead.getBoundingClientRect().height : 0;
    // 留 2px 给表格外框 / 折叠边框的取整误差，避免刚好差一点冒出滚动条
    // clientHeight 已经扣掉横向滚动条，不用再减一次
    const avail = recordsTbodyScroll.clientHeight - head - 2;
    // 保留两位小数向下取整：20 行加起来正好等于可用高度，不留明显空白也不溢出
    const h = Math.floor((avail / RECORDS_PAGE_SIZE) * 100) / 100;
    if (h < RECORDS_ROW_MIN) {
      recordsTbodyScroll.style.removeProperty('--records-row-h');
      return;
    }
    recordsTbodyScroll.style.setProperty('--records-row-h', h + 'px');
  }

  function scheduleRecordsRowFit() {
    if (recordsRowFitRaf) return;
    recordsRowFitRaf = requestAnimationFrame(() => {
      recordsRowFitRaf = 0;
      if (recordsPageOpen) fitRecordsRows();
    });
  }

  // 容器高度会随窗口缩放 / 批量操作条撑出横向滚动条等变化，跟着重算
  if (typeof ResizeObserver !== 'undefined' && recordsTbodyScroll) {
    new ResizeObserver(scheduleRecordsRowFit).observe(recordsTbodyScroll);
  }

  /** 更新「全部记录」底部分页信息与上一页 / 下一页按钮 */
  function renderRecordsPager(page, totalPages, total) {
    if (!recordsPager || !recordsPagerInfo) return;
    recordsTotalPages = totalPages;

    if (total === 0) {
      recordsPager.hidden = true;
      return;
    }

    recordsPager.hidden = false;
    recordsPagerInfo.textContent = `第 ${page} / ${totalPages} 页 · 共 ${total} 条`;
    if (btnRecordsPrev) btnRecordsPrev.disabled = page <= 1;
    if (btnRecordsNext) btnRecordsNext.disabled = page >= totalPages;
  }

  function escHtml(s) {
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
  }

  /** 转义到 HTML 属性值里（escHtml 不处理引号） */
  function escAttr(s) {
    return escHtml(String(s == null ? '' : s)).replace(/"/g, '&quot;');
  }

  // ---- 批量编辑模态框 ----

  async function openBatchModal() {
    const ids = getSelectedIds();
    if (ids.length === 0) { await Dialog.alert('请先选择要编辑的记录'); return; }

    batchModalOpen = true;
    batchCountLabel.textContent = ids.length;
    batchOverlay.classList.add('active');
    document.body.style.overflow = 'hidden';

    // 填充省份下拉
    const provs = PostmarkData.getAllProvinces();
    bf.province.innerHTML = '<option value="">保持不变</option>';
    provs.forEach(p => {
      bf.province.innerHTML += `<option value="${p.name}">${p.name}</option>`;
    });
    bf.city.innerHTML = '<option value="">保持不变</option>';
    bf.city.disabled = true;
    bf.material.innerHTML = '<option value="">保持不变</option>';
    ['拨轮','字钉','回墨','储墨','光敏','其他'].forEach(m => {
      bf.material.innerHTML += `<option value="${m}">${m}</option>`;
    });
    bf.status.value = '';
    bf.institutionCode.value = '';
    bf.tags.value = '';
    bf.tagsMode.value = 'add';

    // 重置所有 toggle
    document.querySelectorAll('.batch-field-toggle').forEach(cb => {
      cb.checked = false;
    });
    disableBatchFields(true);
    if (typeof Markdown !== 'undefined') Markdown.refresh(bf.notes);
  }

  function closeBatchModal() {
    batchModalOpen = false;
    batchOverlay.classList.remove('active');
    document.body.style.overflow = '';
  }

  function disableBatchFields(disabled) {
    bf.province.disabled = disabled;
    bf.city.disabled = disabled;
    bf.district.disabled = disabled;
    bf.cancelDate.disabled = disabled;
    bf.material.disabled = disabled;
    bf.notes.disabled = disabled;
    bf.status.disabled = disabled;
    bf.institutionCode.disabled = disabled;
    bf.tags.disabled = disabled;
    bf.tagsMode.disabled = disabled;
  }

  function handleBatchToggle() {
    document.querySelectorAll('.batch-field-toggle').forEach(cb => {
      cb.addEventListener('change', () => {
        const field = cb.dataset.field;
        const el = $(`bf-${field}`);
        if (el) {
          el.disabled = !cb.checked;
          if (!cb.checked) el.value = '';
          // 备注框的 Markdown 预览要跟着启用 / 清空一起刷新
          if (typeof Markdown !== 'undefined') Markdown.refresh(el);
        }
        if (field === 'province' && !cb.checked) {
          bf.city.value = '';
          bf.city.disabled = true;
          resetBatchDistrict();
        }
        if (field === 'city' && !cb.checked) {
          resetBatchDistrict();
        }
        // 标签：启用 / 禁用输入框时，操作方式下拉框一起跟随
        if (field === 'tags' && bf.tagsMode) {
          bf.tagsMode.disabled = !cb.checked;
        }
      });
    });
  }

  /** 重置区县为文本输入 */
  function resetBatchDistrict() {
    bf.districtContainer.innerHTML = '<input type="text" id="bf-district" class="form-input" placeholder="保持不变" autocomplete="off" disabled>';
    bf.district = $('bf-district');
    bf.district.disabled = true;
  }

  // 批次编辑: 省→市联动 + 区县联动（在 cacheBatchDoms 后调用）
  function initBatchProvinceLink() {
    // 省→市
    bf.province.addEventListener('change', () => {
      const provName = bf.province.value;
      bf.city.innerHTML = '<option value="">保持不变</option>';
      bf.city.disabled = true;
      resetBatchDistrict();
      if (provName) {
        const cities = PostmarkData.getProvinceCityNames(provName);
        cities.forEach(c => {
          bf.city.innerHTML += `<option value="${c}">${c}</option>`;
        });
        bf.city.disabled = false;
      }
    });
    // 市→区县
    bf.city.addEventListener('change', () => {
      const cityName = bf.city.value;
      resetBatchDistrict();
      if (cityName) {
        const dists = PostmarkData.getDistricts(cityName);
        bf.districtContainer.innerHTML = '';
        if (dists.length > 0) {
          const sel = document.createElement('select');
          sel.id = 'bf-district';
          sel.className = 'form-select';
          sel.innerHTML = '<option value="">保持不变</option>';
          dists.forEach(d => {
            sel.innerHTML += `<option value="${d}">${d}</option>`;
          });
          sel.disabled = true;
          bf.districtContainer.appendChild(sel);
          bf.district = sel;
        } else {
          const inp = document.createElement('input');
          inp.id = 'bf-district';
          inp.type = 'text';
          inp.className = 'form-input';
          inp.placeholder = '保持不变';
          inp.autocomplete = 'off';
          inp.disabled = true;
          bf.districtContainer.appendChild(inp);
          bf.district = inp;
        }
      }
    });
  }

  // 批量提交
  $('f-batch-submit').addEventListener('click', async (e) => {
    e.preventDefault();
    const ids = getSelectedIds();
    if (ids.length === 0) { await Dialog.alert('没有选中的记录'); return; }

    // 收集修改字段
    const updates = {};
    /** 标签批量操作：{ mode: 'add'|'remove', names: string[] }；为空表示不改标签 */
    let batchTagOp = null;
    document.querySelectorAll('.batch-field-toggle:checked').forEach(cb => {
      const field = cb.dataset.field;
      if (field === 'tags') {
        const raw = String(bf.tags.value || '');
        const names = splitTagNames(raw);
        if (names.length > 0) {
          batchTagOp = { mode: bf.tagsMode.value === 'remove' ? 'remove' : 'add', names };
        }
        return;
      }
      const el = $(`bf-${field}`);
      if (!el) return;
      const val = el.value.trim();
      if (field === 'notes') {
        updates.notes = val;
      } else if (val !== '') {
        updates[field] = val;
      }
    });

    if (Object.keys(updates).length === 0 && !batchTagOp) {
      await Dialog.alert('请勾选要修改的字段并填写新值');
      return;
    }

    if (updates.institutionCode && !/^\d{8}$/.test(updates.institutionCode)) {
      await Dialog.alert('机构号必须为8位数字');
      if (bf.institutionCode) bf.institutionCode.focus();
      return;
    }

    if (updates.material && !updates.cancelDate && ids.some(id => {
      const stamps = RecordStore.getStamps(RecordStore.getById(id));
      return !stamps.length || stamps.some(s => !s.cancelDates.length || s.cancelDates.some(d => !RecordStore.importDate(d)));
    })) {
      return Dialog.alert('所选记录有缺少日期或日期异常的日戳，请先补齐日期再批量修改材质。');
    }
    if (updates.cancelDate) {
      updates.cancelDate = RecordStore.importDate(updates.cancelDate);
      if (!updates.cancelDate) return Dialog.alert('请填写有效的盖销日期，小时可留空');
    }
    const changedLabels = Object.keys(updates).map(k => BATCH_FIELD_LABEL[k] || k);
    if (batchTagOp) {
      changedLabels.push(`标签（${batchTagOp.mode === 'remove' ? '移除' : '添加'}：${batchTagOp.names.join('、')}）`);
    }
    if (!(await Dialog.confirm(`确定将更新 ${ids.length} 条记录的以下字段：\n${changedLabels.join('、')}？${updates.cancelDate ? '\n将用 ' + RecordStore.displayStampDate(updates.cancelDate) + ' 覆盖所选记录中每把日戳的全部日期。' : ''}`))) return;

    ids.forEach(id => {
      const rec = RecordStore.getById(id);
      if (!rec) return;
      const patch = { ...updates };
      // 手工指定的机构号视为已核实：清掉兜底码留下的「待核」标记
      if (patch.institutionCode != null) patch.instCodePending = undefined;
      // 材质与戳号绑定：批量改材质时，把这条记录的每一把日戳都改成该材质
      if (patch.material != null) {
        const material = patch.material;
        delete patch.material;
        const stamps = RecordStore.getStamps(rec);
        patch.stamps = stamps.length
          ? stamps.map(s => ({ ...s, material }))
          : [{ number: '', material }];
      }
      if (patch.cancelDate && patch.stamps) {
        patch.stamps = patch.stamps.map(s => ({ ...s, cancelDates: [patch.cancelDate] }));
      }
      if (batchTagOp) {
        const current = RecordStore.getTags(rec);
        if (batchTagOp.mode === 'remove') {
          patch.tags = current.filter(t => !batchTagOp.names.includes(t));
        } else {
          const next = current.slice();
          batchTagOp.names.forEach(name => {
            if (!next.includes(name)) next.push(name);
          });
          patch.tags = next;
        }
      }
      RecordStore.update(id, patch);
    });
    closeBatchModal();
    renderRecordsTable(recordsSearch.value);
  });

  // ---- 事件绑定 ----

  // 记录列表页面开关
  $('btn-show-records').addEventListener('click', showRecordsPage);
  $('btn-records-back').addEventListener('click', hideRecordsPage);
  pendingInst.addEventListener('change', () => renderRecordsTable(recordsSearch.value.trim(), { reset: true }));

  // ============================================================
  // 工具箱页面（首页 + 每页一个工具）
  // ============================================================
  function hideActiveToolPage() {
    if (!activeToolPage) return;
    activeToolPage.style.display = 'none';
    activeToolPage = null;
  }

  function showToolsPage() {
    if (tripPageOpen) hideTripPage();
    toolsPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    // 先把其它页面收起来（hide* 会把主视图恢复成可见），再隐藏主视图
    if (recordsPageOpen) hideRecordsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    hideActiveToolPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    toolsPage.style.display = 'flex';
    setActiveNav('tools');
  }

  /** 打开工具箱里的某个工具页；key 对应页面 id 的 tool-<key>-page */
  function showToolPage(key) {
    const page = $('tool-' + key + '-page');
    if (!page) return;

    toolsPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    hideActiveToolPage();

    activeToolPage = page;
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    toolsPage.style.display = 'none';
    page.style.display = 'flex';

    // 网点数据在启动后才从 base 目录导入，进入页面时重建「随机网点」的筛选下拉
    if (key === 'random' && typeof Tools !== 'undefined') Tools.refreshRandomPO();
    setActiveNav('tools');
  }

  function hideToolsPage() {
    toolsPageOpen = false;
    hideActiveToolPage();
    toolsPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    setActiveNav('overview');
  }

  $('btn-show-tools').addEventListener('click', showToolsPage);
  $('btn-tools-back').addEventListener('click', hideToolsPage);

  // 工具箱首页的入口卡片 → 对应工具页；工具页的返回按钮 → 工具箱首页
  document.querySelectorAll('#tools-page [data-tool]').forEach((el) => {
    el.addEventListener('click', () => showToolPage(el.dataset.tool));
  });
  document.querySelectorAll('[data-tool-back]').forEach((el) => {
    el.addEventListener('click', showToolsPage);
  });

  // ============================================================
  // 网点检索页面
  // ============================================================
  function showPOSearchPage() {
    if (tripPageOpen) hideTripPage();
    poSearchPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    poSearchPage.style.display = 'flex';
    // 网点数据在启动后才从 base 目录导入，进入页面时重新拉取筛选条件与结果
    if (typeof Tools !== 'undefined') Tools.refreshPOSearch();
    setActiveNav('po-search');
  }

  function hidePOSearchPage() {
    poSearchPageOpen = false;
    poSearchPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    // 高级筛选是 fixed 遮罩，离开页面必须收起，否则会锁住滚动并挡住界面
    if (window.Tools && typeof window.Tools.closePOSearchFilter === 'function') window.Tools.closePOSearchFilter();
    setActiveNav('overview');
  }

  $('btn-show-po-search').addEventListener('click', showPOSearchPage);
  $('btn-po-search-back').addEventListener('click', hidePOSearchPage);

  // ============================================================
  // 数据抓取页面
  // ============================================================
  function showCrawlerPage() {
    if (tripPageOpen) hideTripPage();
    crawlerPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    crawlerPage.style.display = 'flex';
    if (typeof CrawlerPage !== 'undefined') CrawlerPage.refresh();
    setActiveNav('crawler');
  }

  function hideCrawlerPage() {
    crawlerPageOpen = false;
    crawlerPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    // 只停 UI 轮询，后台作业继续跑；再次进入页面会重新拉取状态
    if (typeof CrawlerPage !== 'undefined') CrawlerPage.suspend();
    setActiveNav('overview');
  }

  $('btn-show-crawler').addEventListener('click', showCrawlerPage);
  $('btn-crawler-back').addEventListener('click', hideCrawlerPage);

  // ============================================================
  // 港澳台网点 · 网点查询 / 数据抓取
  // ============================================================
  function showPostalSearchPage() {
    if (tripPageOpen) hideTripPage();
    postalSearchPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    setPostalNavExpanded(true);
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    postalSearchPage.style.display = 'flex';
    if (typeof PostalPage !== 'undefined') PostalPage.refreshSearch();
    setActiveNav('postal-search');
  }

  function hidePostalSearchPage() {
    postalSearchPageOpen = false;
    postalSearchPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    // 高级筛选是 fixed 遮罩，离开页面必须收起，否则会锁住滚动并挡住界面
    if (typeof PostalPage !== 'undefined' && typeof PostalPage.closeFilter === 'function') PostalPage.closeFilter();
    setActiveNav('overview');
  }

  function showPostalCrawlerPage() {
    if (tripPageOpen) hideTripPage();
    postalCrawlerPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    setPostalNavExpanded(true);
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    postalCrawlerPage.style.display = 'flex';
    if (typeof PostalPage !== 'undefined') PostalPage.refreshCrawler();
    setActiveNav('postal-crawler');
  }

  function hidePostalCrawlerPage() {
    postalCrawlerPageOpen = false;
    postalCrawlerPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    // 后台状态轮询继续，服务端作业完成时仍会刷新查询与首页统计；
    // 再次进入页面只刷新文件列表与状态展示。
    if (typeof PostalPage !== 'undefined') PostalPage.suspend();
    setActiveNav('overview');
  }

  $('btn-show-postal-search').addEventListener('click', showPostalSearchPage);
  $('btn-postal-search-back').addEventListener('click', hidePostalSearchPage);
  $('btn-show-postal-crawler').addEventListener('click', showPostalCrawlerPage);
  $('btn-postal-crawler-back').addEventListener('click', hidePostalCrawlerPage);

  // ============================================================
  // 风景/文化日戳页面（占位；后续按 P2-03-01 接入独立数据）
  // ============================================================
  function showScenicPage() {
    if (tripPageOpen) hideTripPage();
    scenicPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    scenicPage.style.display = 'flex';
    if (typeof ScenicList !== 'undefined') ScenicList.show();
    setActiveNav('scenic');
  }

  function hideScenicPage() {
    scenicPageOpen = false;
    scenicPage.style.display = 'none';
    if (typeof ScenicList !== 'undefined') ScenicList.hide();
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    setActiveNav('overview');
  }

  $('btn-show-scenic').addEventListener('click', showScenicPage);
  $('btn-scenic-back').addEventListener('click', hideScenicPage);

  // ============================================================
  // 邮资机戳页面（独立数据表，与日戳记录互不影响）
  // ============================================================
  function showMeterPage() {
    if (tripPageOpen) hideTripPage();
    meterPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    meterPage.style.display = 'flex';
    if (typeof MeterList !== 'undefined') MeterList.show();
    setActiveNav('meter');
  }

  function hideMeterPage() {
    meterPageOpen = false;
    meterPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    if (typeof MeterList !== 'undefined') MeterList.closeForm();
    setActiveNav('overview');
  }

  $('btn-show-meter').addEventListener('click', showMeterPage);
  $('btn-meter-back').addEventListener('click', hideMeterPage);

  // ============================================================
  // 邮戳图片页面（照片画廊）
  // ============================================================
  function showGalleryPage() {
    if (tripPageOpen) hideTripPage();
    galleryPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    galleryPage.style.display = 'flex';
    // 图片来自日戳记录，进入页面时按最新记录重建画廊
    if (typeof GalleryPage !== 'undefined') GalleryPage.show();
    setActiveNav('gallery');
  }

  function hideGalleryPage() {
    galleryPageOpen = false;
    galleryPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    // 详情 / 高级筛选都是 fixed 遮罩，离开页面时必须一起收起，否则会锁住滚动
    if (typeof GalleryPage !== 'undefined') {
      if (typeof GalleryPage.closeFilter === 'function') GalleryPage.closeFilter();
      if (typeof GalleryPage.closeDetail === 'function') GalleryPage.closeDetail();
    }
    setActiveNav('overview');
  }

  $('btn-show-gallery').addEventListener('click', showGalleryPage);
  $('btn-gallery-back').addEventListener('click', hideGalleryPage);

  // ============================================================
  // 统计页面（多图表数据看板）
  // ============================================================
  function showStatisticsPage() {
    if (tripPageOpen) hideTripPage();
    statisticsPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    statisticsPage.style.display = 'flex';
    // 进入页面时重新汇总，保证看到的是当前数据
    if (typeof StatisticsPage !== 'undefined') StatisticsPage.show();
    setActiveNav('statistics');
  }

  function hideStatisticsPage() {
    statisticsPageOpen = false;
    statisticsPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    if (typeof StatisticsPage !== 'undefined') StatisticsPage.hide();
    setActiveNav('overview');
  }

  $('btn-show-statistics').addEventListener('click', showStatisticsPage);
  $('btn-statistics-back').addEventListener('click', hideStatisticsPage);

  // ============================================================
  // 网点分布页面（独立地图，看网点分布 / 补坐标）
  // ============================================================
  let returnFromOfficeMap = null;
  function showOfficeMapPage(target) {
    if (tripPageOpen) hideTripPage();
    officeMapPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    officeMapPage.style.display = 'flex';
    returnFromOfficeMap = target?.onReturn || null;
    if (typeof OfficeMapPage !== 'undefined') OfficeMapPage.show(target?.po);
    setActiveNav('office-map');
  }

  function hideOfficeMapPage() {
    returnFromOfficeMap = null;
    officeMapPageOpen = false;
    officeMapPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    if (typeof OfficeMapPage !== 'undefined') OfficeMapPage.hide();
    setActiveNav('overview');
  }

  function backFromOfficeMap() {
    const resume = returnFromOfficeMap;
    hideOfficeMapPage();
    if (resume) {
      showWishlistPage();
      resume();
    }
  }

  window.addEventListener('postmark-locate-office', e => showOfficeMapPage(e.detail));
  $('btn-show-office-map').addEventListener('click', () => showOfficeMapPage());
  $('btn-office-map-back').addEventListener('click', backFromOfficeMap);

  // ============================================================
  // 行程规划页面
  // ============================================================
  function showTripPage() {
    tripPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    tripPage.style.display = 'flex';
    if (typeof TripPlan !== 'undefined') TripPlan.refresh();
    setActiveNav('trip');
  }

  function hideTripPage() {
    tripPageOpen = false;
    tripPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    setActiveNav('overview');
  }

  $('btn-show-trip').addEventListener('click', showTripPage);
  $('btn-trip-back').addEventListener('click', hideTripPage);

  // ============================================================
  // 数据安全页面（备份 / 恢复 / 图片管理 / 回收站）
  // ============================================================
  function showMaintenancePage() {
    if (tripPageOpen) hideTripPage();
    maintenancePageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    maintenancePage.style.display = 'flex';
    if (typeof MaintenancePage !== 'undefined') {
      MaintenancePage.show({ selected: getSelectedIds, filtered: currentRecordIdList });
    }
    setActiveNav('maintenance');
  }

  function hideMaintenancePage() {
    maintenancePageOpen = false;
    maintenancePage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    if (typeof MaintenancePage !== 'undefined') MaintenancePage.hide();
    setActiveNav('overview');
  }

  $('btn-show-maintenance').addEventListener('click', showMaintenancePage);
  $('btn-maintenance-back').addEventListener('click', hideMaintenancePage);

  // ============================================================
  // 地图总览页面（侧边栏第一项）
  // ============================================================
  function showOverviewPage() {
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    if (wishlistPageOpen) hideWishlistPage();
    if (tripPageOpen) hideTripPage();
    // 收起动作会把主视图恢复回来，这里再统一亮一次总览
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    setActiveNav('overview');
  }

  $('btn-show-overview').addEventListener('click', showOverviewPage);

  // 关于页的「返回」走这里：先收起覆盖层，再回到总览
  window.AppNav = {
    showOverview() {
      hideAboutPage();
      showOverviewPage();
    },

    /**
     * 全局搜索 / 其它模块跳到「邮件管理」的某个视图。
     * @param {string} pageKey mail / mail-pending / mail-transit / mail-delivered /
     *                         mail-query / mail-return
     */
    showMail(pageKey) {
      showMailPage(pageKey);
    },

    /**
     * 全局搜索 / 外部模块跳到「全部记录」并按条件筛选。
     * 与工具栏筛选同一套口径：先写入模块级筛选变量，再走 showRecordsPage()。
     * @param {Object} [opts]
     * @param {string} [opts.query]     关键字（与列表搜索框同一口径）
     * @param {string} [opts.province]  省名（PostmarkData 全名）
     * @param {string} [opts.city]
     * @param {string} [opts.district]
     * @param {string} [opts.status]    open / delivery / closed / themed / temporary / fake
     * @param {boolean} [opts.hasPhotos]
     * @param {boolean} [opts.hasMeter]
     * @param {boolean} [opts.hasScenic]
     * @param {boolean} [opts.pendingInst]
     * @param {string} [opts.dateFrom]  YYYY-MM-DD 或 YYYYMMDD
     * @param {string} [opts.dateTo]
     * @param {string} [opts.group]     汇总视图：province / city / district（不分组留空）
     * @param {string[]} [opts.tags]    标签筛选（空数组表示不按标签筛选）
     * @param {string} [opts.tagMode]   多标签匹配方式：any（默认，任一）| all（全部）
     */
    showRecords(opts) {
      const o = opts || {};
      filterProvince = o.province || '';
      filterCity = o.city || '';
      filterDistrict = o.district || '';
      advancedFilter.group = o.group || '';
      advancedFilter.status = o.status || '';
      advancedFilter.dateFrom = o.dateFrom || '';
      advancedFilter.dateTo = o.dateTo || '';
      advancedFilter.dateMode = o.dateMode === 'thisYear' || o.dateMode === 'lastYear' || o.dateMode === 'last30Days'
        ? o.dateMode : 'fixed';
      advancedFilter.hasPhotos = Boolean(o.hasPhotos);
      advancedFilter.hasMeter = Boolean(o.hasMeter);
      advancedFilter.hasScenic = Boolean(o.hasScenic);
      advancedFilter.tags = Array.isArray(o.tags) ? o.tags.slice() : [];
      advancedFilter.tagMode = o.tagMode === 'all' ? 'all' : 'any';
      pendingInst.checked = Boolean(o.pendingInst);

      // 成就 / 关于是覆盖层，不参与页面互斥，这里手动收起
      hideAchievementsPage();
      hideAboutPage();
      showRecordsPage();
      recordsSearch.value = o.query == null ? '' : String(o.query);
      renderRecordsTable(recordsSearch.value.trim(), { reset: true });
    },
  };

  // ============================================================
  // 概览卡 / 省份排名下钻
  // ------------------------------------------------------------
  // 卡片上的数字是聚合口径（总条数 / 覆盖省 / 市 / 县），点进去用「全部记录」的
  // 汇总视图把这些数字展开；排名行按该省筛「全部记录」。
  // ============================================================
  const OVERVIEW_DRILL = {
    records: {},
    province: { group: 'province' },
    city: { group: 'city' },
    district: { group: 'district' },
  };

  function openOverviewDrill(target) {
    const opts = OVERVIEW_DRILL[target];
    if (!opts) return;
    window.AppNav.showRecords(opts);
  }

  Array.from(document.querySelectorAll('#overview .ov-item[data-ov]')).forEach((item) => {
    item.addEventListener('click', () => openOverviewDrill(item.dataset.ov));
    item.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      e.preventDefault();
      openOverviewDrill(item.dataset.ov);
    });
  });

  // 排名表每次 StatsView.update 都会重建行，所以用事件委托
  const statsBody = $('stats-body');
  if (statsBody) {
    const openRankRow = (tr) => {
      if (!tr || !tr.dataset.province) return;
      const opts = { province: tr.dataset.province };
      if (tr.dataset.city) opts.city = tr.dataset.city;
      if (tr.dataset.district) opts.district = tr.dataset.district;
      window.AppNav.showRecords(opts);
    };
    statsBody.addEventListener('click', (e) => {
      const tr = e.target.closest('tr.rank-row');
      if (tr) openRankRow(tr);
    });
    statsBody.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      const tr = e.target.closest('tr.rank-row');
      if (!tr) return;
      e.preventDefault();
      openRankRow(tr);
    });
  }

  // ============================================================
  // 主题切换：图表不读 CSS 变量，切换后按新配色重绘
  // ============================================================
  window.addEventListener('postmark-theme-changed', () => {
    refreshAllViews({ keepCoverage: true });
    refreshStatisticsIfVisible();
    if (typeof OfficeMapPage !== 'undefined' && OfficeMapPage.isVisible()) {
      OfficeMapPage.refresh();
    }
  });

  // ============================================================
  // 邮件管理页面
  //   mail                         → 收发邮件：待发 / 在途 / 妥收 用标签页切换
  //   mail-pending / -transit / -delivered → 同一页并直接落到对应标签
  //   mail-query                   → 17TRACK 单号查询
  //   mail-return                  → 国际退信（独立一张表）
  // ============================================================
  const MAIL_ROUTES = {
    'mail':           { kind: 'list', status: '',          label: '收发邮件' },
    'mail-pending':   { kind: 'list', status: 'pending',   label: '待发' },
    'mail-transit':   { kind: 'list', status: 'transit',   label: '在途' },
    'mail-delivered': { kind: 'list', status: 'delivered', label: '妥收' },
    'mail-query':     { kind: 'track',                     label: '查询' },
    'mail-return':    { kind: 'return',                    label: '国际退信' },
  };

  // ---- 17TRACK 查询联动：从邮件列表带单号过来，并允许手动回写「妥收」 ----
  let mailQueryRecordId = '';

  function clearMailQueryContext() {
    mailQueryRecordId = '';
    if (mailQueryContext) {
      mailQueryContext.hidden = true;
      mailQueryContext.textContent = '';
    }
    if (mailQueryActions) mailQueryActions.hidden = true;
    if (btnMailQueryDelivered) btnMailQueryDelivered.hidden = true;
  }

  function setMailQueryContext(detail) {
    const d = detail || {};
    const rec = d.id && typeof MailStore !== 'undefined' ? MailStore.getById(d.id) : null;
    mailQueryRecordId = rec ? rec.id : '';

    if (!mailQueryContext) return;
    if (!rec && !d.mailNo) {
      clearMailQueryContext();
      return;
    }

    const status = rec ? (MailStore.STATUS_LABEL[rec.status] || rec.status) : '';
    mailQueryContext.hidden = false;
    mailQueryContext.textContent = rec
      ? `来自邮件记录：${rec.mailNo || '无号码'} · ${status}${rec.sendDate ? ` · 发出 ${rec.sendDate}` : ''}`
      : (d.sourceLabel ? `来自${d.sourceLabel}：${d.mailNo}` : `查询单号：${d.mailNo}`);

    const canWriteBack = Boolean(rec && rec.status !== 'delivered');
    if (mailQueryActions) mailQueryActions.hidden = !canWriteBack;
    if (btnMailQueryDelivered) btnMailQueryDelivered.hidden = !canWriteBack;
  }

  window.addEventListener('postmark-query-mail', (e) => {
    const detail = (e && e.detail) || {};
    showMailPage('mail-query');
    const input = $('YQNum');
    if (input) input.value = detail.mailNo || '';
    setMailQueryContext(detail);

    setTimeout(() => {
      if (!detail.mailNo) return;
      if (typeof window.doTrack !== 'function') {
        if (mailQueryContext) {
          mailQueryContext.textContent += '（17TRACK 组件未加载，请检查网络后重试）';
        }
        return;
      }
      try {
        window.doTrack();
      } catch (err) {
        console.warn('[Mail] 17TRACK 查询失败:', err);
      }
    }, 400);
  });

  // ---- 愿望清单 ↔ 邮件 ↔ 日戳：跨页面跳转与预填 ----
  // 列表页只发事件，页面切换与表单打开统一在这里做，避免各页互相直接操作 DOM。
  window.addEventListener('postmark-compose-mail', (e) => {
    const detail = (e && e.detail) || {};
    const wish = detail.wishId && typeof WishStore !== 'undefined' ? WishStore.getById(detail.wishId) : null;
    if (!wish) return;
    showMailPage('mail-pending');
    setTimeout(() => {
      if (typeof MailList !== 'undefined') MailList.openFromWish(wish);
    }, 60);
  });

  window.addEventListener('postmark-open-mail', (e) => {
    const detail = (e && e.detail) || {};
    const rec = detail.id && typeof MailStore !== 'undefined' ? MailStore.getById(detail.id) : null;
    if (!rec) return;
    const route = rec.status === 'transit' ? 'mail-transit'
      : (rec.status === 'delivered' ? 'mail-delivered' : 'mail-pending');
    showMailPage(route);
    setTimeout(() => {
      if (typeof MailList !== 'undefined') MailList.openForm(rec);
    }, 60);
  });

  window.addEventListener('postmark-open-wish', (e) => {
    const detail = (e && e.detail) || {};
    if (!detail.id || typeof WishStore === 'undefined' || !WishStore.getById(detail.id)) return;
    showWishlistPage();
    setTimeout(() => {
      if (typeof WishList !== 'undefined') WishList.openDetail(detail.id);
    }, 60);
  });

  if (btnMailQueryDelivered) {
    btnMailQueryDelivered.addEventListener('click', async () => {
      if (!mailQueryRecordId || typeof MailStore === 'undefined') return;
      const rec = MailStore.getById(mailQueryRecordId);
      if (!rec) { await Dialog.alert('邮件记录已不存在。'); clearMailQueryContext(); return; }
      if (!(await Dialog.confirm(
        `确认「${rec.mailNo || '该邮件'}」已经妥收？\n\n`
        + '这会把邮件状态回写为「妥收」；17TRACK 的结果本身不会被保存。'
      ))) return;
      MailStore.setStatus(mailQueryRecordId, 'delivered');
      // 与邮件列表一致：求戳信妥收后把关联愿望推进到已寄
      const updatedMail = MailStore.getById(mailQueryRecordId);
      if (updatedMail && typeof WishStore !== 'undefined' && WishStore.applyMailStatus) {
        WishStore.applyMailStatus(updatedMail);
      }
      await Dialog.alert('已标记为妥收。');
      setMailQueryContext({ id: mailQueryRecordId, mailNo: rec.mailNo });
    });
  }

  function showMailPage(pageKey) {
    const route = MAIL_ROUTES[pageKey];
    if (!route) return;
    mailPageOpen = true;
    if (wishlistPageOpen) hideWishlistPage();
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';

    // 列表三个状态共用一个页面，标题固定为「收发邮件」；状态由卡片里的标签页表示
    const label = route.kind === 'list' ? '收发邮件' : route.label;
    mailPageTitle.textContent = `邮件管理 · ${label}`;
    mailPage.style.display = 'flex';

    // 卡片互斥：国际退信 / 列表 / 17TRACK 查询 / 占位
    mailListCard.style.display = 'none';
    mailReturnCard.style.display = 'none';
    mailTrackCard.style.display = 'none';
    mailPlaceholderCard.style.display = 'none';

    if (route.kind === 'list') {
      mailListCard.style.display = '';
      if (typeof MailList !== 'undefined') {
        // 从侧边栏进来（route.status 为空）时沿用上次停留的标签
        if (route.status) MailList.show(route.status);
        else if (typeof MailList.showLast === 'function') MailList.showLast();
        else MailList.show('pending');
      }
    } else if (route.kind === 'return') {
      mailReturnCard.style.display = '';
      if (typeof ReturnList !== 'undefined') ReturnList.show();
    } else if (route.kind === 'track') {
      // 查询组件是 index.html 里的 17TRACK externalcall.js 组件（#YQNum / doTrack() / #YQContainer）
      mailTrackCard.style.display = '';
      clearMailQueryContext();
    } else {
      mailPlaceholderCard.style.display = '';
      mailPlaceholderTitle.textContent = `${label} 功能暂未开发`;
    }
    // 高亮当前实际打开的那一页（国际退信 / 查询 各有自己的入口）；
    // 待发 / 在途 / 妥收 三个状态没有独立入口，回落到「收发邮件」
    const hasOwnEntry = navItems.some(el => el.dataset.page === pageKey);
    setActiveNav(hasOwnEntry ? pageKey : 'mail');
  }

  function hideMailPage() {
    mailPageOpen = false;
    mailPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    clearMailQueryContext();
    setActiveNav('overview');
  }

  navItems.forEach(el => {
    const key = el.dataset.page;
    if (key && MAIL_ROUTES[key]) {
      el.addEventListener('click', () => showMailPage(key));
    }
  });
  $('btn-mail-back').addEventListener('click', hideMailPage);

  // ============================================================
  // 愿望清单页面（独立数据表：要去信求戳的邮局）
  // ============================================================
  function showWishlistPage() {
    if (tripPageOpen) hideTripPage();
    wishlistPageOpen = true;
    if (recordsPageOpen) hideRecordsPage();
    if (toolsPageOpen) hideToolsPage();
    if (statisticsPageOpen) hideStatisticsPage();
    if (poSearchPageOpen) hidePOSearchPage();
    if (crawlerPageOpen) hideCrawlerPage();
    if (postalSearchPageOpen) hidePostalSearchPage();
    if (postalCrawlerPageOpen) hidePostalCrawlerPage();
    if (mailPageOpen) hideMailPage();
    if (scenicPageOpen) hideScenicPage();
    if (meterPageOpen) hideMeterPage();
    if (galleryPageOpen) hideGalleryPage();
    if (maintenancePageOpen) hideMaintenancePage();
    if (officeMapPageOpen) hideOfficeMapPage();
    $('main-container').style.display = 'none';
    $('btn-add-record-fab').style.display = 'none';
    wishlistPage.style.display = 'flex';
    const appContent = $('app-content');
    if (appContent) appContent.scrollTop = 0;
    if (typeof WishList !== 'undefined') WishList.show();
    setActiveNav('wishlist');
  }

  function hideWishlistPage() {
    wishlistPageOpen = false;
    wishlistPage.style.display = 'none';
    $('main-container').style.display = '';
    $('btn-add-record-fab').style.display = '';
    if (typeof WishList !== 'undefined') {
      WishList.closeDetail();
      WishList.closeForm();
    }
    setActiveNav('overview');
  }

  $('btn-show-wishlist').addEventListener('click', showWishlistPage);
  $('btn-wishlist-back').addEventListener('click', hideWishlistPage);

  $('btn-refresh').addEventListener('click', () => {
    refreshAllViews();
    refreshStatisticsIfVisible();
    if (officeMapPageOpen && typeof OfficeMapPage !== 'undefined') OfficeMapPage.refresh();
    if (wishlistPageOpen && typeof WishList !== 'undefined') WishList.render();
    if (recordsPageOpen) renderRecordsTable(recordsSearch.value, { reset: true });
    if (typeof AchievementPage !== 'undefined' && AchievementPage.isVisible()) AchievementPage.refresh();
  });

  recordsSearch.addEventListener('input', () => {
    renderRecordsTable(recordsSearch.value.trim(), { reset: true });
  });

  // ---- 排序 ----
  if (recordsSort) {
    recordsSort.addEventListener('change', () => {
      recordsSortKey = recordsSort.value;
      saveRecordsSortPref();
      renderRecordsTable(recordsSearch.value.trim(), { reset: true });
    });
  }
  if (btnRecordsSortDir) {
    btnRecordsSortDir.addEventListener('click', () => {
      recordsSortDir = recordsSortDir === 'asc' ? 'desc' : 'asc';
      saveRecordsSortPref();
      renderRecordsTable(recordsSearch.value.trim(), { reset: true });
    });
  }

  // ---- 高级筛选 ----
  /** 渲染高级筛选里的标签勾选列表；当前已选但已不存在的标签不显示 */
  function renderRfTagList() {
    if (!rfTags) return;
    const all = RecordStore.listTagCounts();
    const selected = new Set(advancedFilter.tags);
    if (all.length === 0) {
      rfTags.innerHTML = '<span class="tag-filter-empty">还没有任何标签，先在记录里添加标签</span>';
      return;
    }
    rfTags.innerHTML = all.map((item) => {
      const checked = selected.has(item.name);
      return `<label class="tag-filter-option${checked ? ' is-checked' : ''}">`
        + `<input type="checkbox" value="${escAttr(item.name)}"${checked ? ' checked' : ''}>`
        + `<span>${escHtml(item.name)}</span>`
        + `<span class="tag-filter-count">${item.count}</span>`
        + '</label>';
    }).join('');
    rfTags.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const label = cb.closest('.tag-filter-option');
        if (label) label.classList.toggle('is-checked', cb.checked);
      });
    });
  }

  function readRfSelectedTags() {
    if (!rfTags) return [];
    return Array.from(rfTags.querySelectorAll('input[type="checkbox"]:checked')).map((cb) => cb.value);
  }

  function openAdvancedFilter() {
    if (!recordsFilterOverlay) return;
    if (rfStatus) rfStatus.value = advancedFilter.status || '';
    if (rfDateFrom) rfDateFrom.value = advancedFilter.dateFrom || '';
    if (rfDateTo) rfDateTo.value = advancedFilter.dateTo || '';
    if (rfDateMode) rfDateMode.value = advancedFilter.dateMode || 'fixed';
    syncRfDateModeFields();
    if (rfHasPhotos) rfHasPhotos.checked = advancedFilter.hasPhotos;
    if (rfHasMeter) rfHasMeter.checked = advancedFilter.hasMeter;
    if (rfHasScenic) rfHasScenic.checked = advancedFilter.hasScenic;
    if (rfGroup) rfGroup.value = advancedFilter.group || '';
    if (rfTagMode) rfTagMode.value = advancedFilter.tagMode === 'all' ? 'all' : 'any';
    if (rfSchemeName) rfSchemeName.value = '';
    renderRfTagList();
    renderRfSchemeList();
    recordsFilterOverlay.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  function closeAdvancedFilter() {
    if (!recordsFilterOverlay) return false;
    const wasOpen = recordsFilterOverlay.classList.contains('active');
    recordsFilterOverlay.classList.remove('active');
    if (!schemeRenameOverlay || !schemeRenameOverlay.classList.contains('active')) {
      document.body.style.overflow = '';
    }
    return wasOpen;
  }

  /** 相对日期方式下禁用界面上的固定起止日期输入（它们不再参与筛选） */
  function syncRfDateModeFields() {
    const relative = Boolean(rfDateMode && rfDateMode.value && rfDateMode.value !== 'fixed');
    if (rfDateFrom) rfDateFrom.disabled = relative;
    if (rfDateTo) rfDateTo.disabled = relative;
  }

  function resetAdvancedFilterForm() {
    if (rfStatus) rfStatus.value = '';
    if (rfDateFrom) rfDateFrom.value = '';
    if (rfDateTo) rfDateTo.value = '';
    if (rfDateMode) rfDateMode.value = 'fixed';
    syncRfDateModeFields();
    if (rfHasPhotos) rfHasPhotos.checked = false;
    if (rfHasMeter) rfHasMeter.checked = false;
    if (rfHasScenic) rfHasScenic.checked = false;
    if (rfGroup) rfGroup.value = '';
    if (rfTagMode) rfTagMode.value = 'any';
    if (rfTags) rfTags.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.checked = false;
      const label = cb.closest('.tag-filter-option');
      if (label) label.classList.remove('is-checked');
    });
  }

  function applyAdvancedFilter() {
    advancedFilter.status = rfStatus ? rfStatus.value : '';
    advancedFilter.dateFrom = rfDateFrom ? rfDateFrom.value : '';
    advancedFilter.dateTo = rfDateTo ? rfDateTo.value : '';
    advancedFilter.dateMode = rfDateMode ? rfDateMode.value : 'fixed';
    advancedFilter.hasPhotos = Boolean(rfHasPhotos && rfHasPhotos.checked);
    advancedFilter.hasMeter = Boolean(rfHasMeter && rfHasMeter.checked);
    advancedFilter.hasScenic = Boolean(rfHasScenic && rfHasScenic.checked);
    advancedFilter.group = rfGroup ? rfGroup.value : '';
    advancedFilter.tags = readRfSelectedTags();
    advancedFilter.tagMode = rfTagMode && rfTagMode.value === 'all' ? 'all' : 'any';

    // 起止颠倒时自动交换，避免用户得到空结果却不知道为什么（相对日期方式不用界面起止值）
    if (advancedFilter.dateMode === 'fixed'
      && advancedFilter.dateFrom && advancedFilter.dateTo
      && advancedFilter.dateFrom > advancedFilter.dateTo) {
      const tmp = advancedFilter.dateFrom;
      advancedFilter.dateFrom = advancedFilter.dateTo;
      advancedFilter.dateTo = tmp;
    }

    closeAdvancedFilter();
    renderRecordsTable(recordsSearch.value.trim(), { reset: true });
  }

  /** 清除所有筛选（省 / 市 / 县、关键字、高级筛选） */
  function clearAllRecordFilters() {
    filterProvince = '';
    filterCity = '';
    filterDistrict = '';
    advancedFilter.group = '';
    if (recordsProvince) recordsProvince.value = '';
    if (recordsCity) { recordsCity.innerHTML = '<option value="">全部城市</option>'; recordsCity.disabled = true; }
    if (recordsDistrict) { recordsDistrict.innerHTML = '<option value="">全部区县</option>'; recordsDistrict.disabled = true; }
    if (recordsSearch) recordsSearch.value = '';
    pendingInst.checked = false;
    advancedFilter.status = '';
    advancedFilter.dateFrom = '';
    advancedFilter.dateTo = '';
    advancedFilter.dateMode = 'fixed';
    advancedFilter.hasPhotos = false;
    advancedFilter.hasMeter = false;
    advancedFilter.hasScenic = false;
    advancedFilter.tags = [];
    advancedFilter.tagMode = 'any';
    resetAdvancedFilterForm();
    renderRecordsTable('', { reset: true });
  }

  if (btnRecordsAdvanced) btnRecordsAdvanced.addEventListener('click', openAdvancedFilter);
  if (btnRecordsFilterClear) btnRecordsFilterClear.addEventListener('click', clearAllRecordFilters);

  // ---- 常用筛选条件（保存 / 套用 / 更新 / 重命名 / 删除） ----
  const FILTER_SCHEMES_KEY = 'postmark_record_filter_schemes';
  const RELATIVE_DATE_MODES = ['thisYear', 'lastYear', 'last30Days'];
  const DATE_MODE_LABEL = {
    fixed: '固定日期',
    thisYear: '今年',
    lastYear: '去年',
    last30Days: '最近 30 天',
  };
  /** 当前打开的重命名方案 id（null 表示未打开） */
  let schemeRenameId = null;

  function loadFilterSchemes() {
    try {
      const raw = window.PostmarkDB && typeof window.PostmarkDB.getPref === 'function'
        ? window.PostmarkDB.getPref(FILTER_SCHEMES_KEY) : null;
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.filter((s) => s && s.id && s.name && s.filter) : [];
    } catch (e) { return []; }
  }

  function saveFilterSchemes(list) {
    try {
      if (!window.PostmarkDB || typeof window.PostmarkDB.setPref !== 'function') return false;
      window.PostmarkDB.setPref(FILTER_SCHEMES_KEY, JSON.stringify(Array.isArray(list) ? list : []));
      return true;
    } catch (e) { return false; }
  }

  function normalizeDateInputValue(value) {
    const d = dateInputToDigits(value);
    if (d.length !== 8) return '';
    return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  }

  function isValidDateInputValue(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!m) return false;
    const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
    const dt = new Date(y, mo - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
  }

  /** 当前生效的筛选条件（不含汇总显示方式和分页 / 勾选项） */
  function currentFilterSnapshot() {
    const dateMode = RELATIVE_DATE_MODES.includes(advancedFilter.dateMode) ? advancedFilter.dateMode : 'fixed';
    return {
      query: String(recordsSearch ? recordsSearch.value || '' : '').trim(),
      province: filterProvince || '',
      city: filterCity || '',
      district: filterDistrict || '',
      status: advancedFilter.status || '',
      dateMode,
      dateFrom: normalizeDateInputValue(advancedFilter.dateFrom),
      dateTo: normalizeDateInputValue(advancedFilter.dateTo),
      hasPhotos: Boolean(advancedFilter.hasPhotos),
      hasMeter: Boolean(advancedFilter.hasMeter),
      hasScenic: Boolean(advancedFilter.hasScenic),
      pendingInst: Boolean(pendingInst && pendingInst.checked),
      tags: Array.isArray(advancedFilter.tags) ? advancedFilter.tags.slice() : [],
      tagMode: advancedFilter.tagMode === 'all' ? 'all' : 'any',
    };
  }

  function filterSnapshotIsEmpty(f) {
    if (!f) return true;
    return !f.query && !f.province && !f.city && !f.district && !f.status
      && (f.dateMode || 'fixed') === 'fixed' && !f.dateFrom && !f.dateTo
      && !f.hasPhotos && !f.hasMeter && !f.hasScenic && !f.pendingInst
      && !(Array.isArray(f.tags) && f.tags.length > 0);
  }

  /** 保存 / 更新方案时取弹窗里当前填写的条件（与工具栏的地区、关键词一起） */
  function dialogFilterSnapshot() {
    const base = currentFilterSnapshot();
    const dateMode = rfDateMode && RELATIVE_DATE_MODES.includes(rfDateMode.value) ? rfDateMode.value : 'fixed';
    let dateFrom = normalizeDateInputValue(rfDateFrom ? rfDateFrom.value : '');
    let dateTo = normalizeDateInputValue(rfDateTo ? rfDateTo.value : '');
    if (dateMode === 'fixed' && dateFrom && dateTo && dateFrom > dateTo) {
      const tmp = dateFrom; dateFrom = dateTo; dateTo = tmp;
    }
    return {
      ...base,
      status: rfStatus ? rfStatus.value : base.status,
      dateMode,
      dateFrom: dateMode === 'fixed' ? dateFrom : '',
      dateTo: dateMode === 'fixed' ? dateTo : '',
      hasPhotos: Boolean(rfHasPhotos && rfHasPhotos.checked),
      hasMeter: Boolean(rfHasMeter && rfHasMeter.checked),
      hasScenic: Boolean(rfHasScenic && rfHasScenic.checked),
      tags: readRfSelectedTags(),
      tagMode: rfTagMode && rfTagMode.value === 'all' ? 'all' : 'any',
    };
  }

  /** 方案摘要文本（用于列表显示） */
  function schemeSummary(f) {
    const parts = [];
    if (f.query) parts.push(`关键词「${f.query}」`);
    const region = [f.province, f.city, f.district].filter(Boolean).join(' / ');
    if (region) parts.push(region);
    if (f.status) parts.push(`状态：${RECORD_STATUS_LABEL[f.status] || f.status}`);
    const mode = f.dateMode || 'fixed';
    if (mode !== 'fixed') parts.push(`日期：${DATE_MODE_LABEL[mode] || mode}`);
    else if (f.dateFrom || f.dateTo) parts.push(`日期：${f.dateFrom || '…'} ~ ${f.dateTo || '…'}`);
    if (f.hasPhotos) parts.push('有照片');
    if (f.hasMeter) parts.push('有邮资机');
    if (f.hasScenic) parts.push('有风景 / 文化日戳');
    if (f.pendingInst) parts.push('待核机构号');
    if (Array.isArray(f.tags) && f.tags.length > 0) {
      parts.push(`标签：${f.tags.join('、')}（${f.tagMode === 'all' ? '全部' : '任一'}）`);
    }
    return parts.length ? parts.join('；') : '无筛选条件';
  }

  function renderRfSchemeList() {
    if (!rfSchemeList) return;
    const list = loadFilterSchemes();
    if (list.length === 0) {
      rfSchemeList.innerHTML = '<div class="saved-filter-empty">还没有保存的筛选方案。设置好条件后在上方输入名称保存。</div>';
      return;
    }
    rfSchemeList.innerHTML = list.map((s) => (
      `<div class="saved-filter-row" data-scheme-id="${escAttr(s.id)}">`
      + `<div class="saved-filter-info">`
      + `<div class="saved-filter-name">${escHtml(s.name)}</div>`
      + `<div class="saved-filter-desc">${escHtml(schemeSummary(s.filter || {}))}</div>`
      + '</div>'
      + '<div class="saved-filter-actions">'
      + '<button type="button" class="btn-small saved-filter-apply">套用</button>'
      + '<button type="button" class="btn-small saved-filter-update">更新</button>'
      + '<button type="button" class="btn-small saved-filter-rename">重命名</button>'
      + '<button type="button" class="btn-small btn-danger saved-filter-delete">删除</button>'
      + '</div>'
      + '</div>'
    )).join('');
    rfSchemeList.querySelectorAll('.saved-filter-row').forEach((row) => {
      const id = row.dataset.schemeId;
      row.querySelector('.saved-filter-apply').addEventListener('click', () => applyFilterScheme(id));
      row.querySelector('.saved-filter-update').addEventListener('click', () => updateFilterScheme(id));
      row.querySelector('.saved-filter-rename').addEventListener('click', () => openSchemeRename(id));
      row.querySelector('.saved-filter-delete').addEventListener('click', () => deleteFilterScheme(id));
    });
  }

  async function saveCurrentFilterScheme() {
    const name = String(rfSchemeName ? rfSchemeName.value || '' : '').trim();
    if (!name) {
      await Dialog.alert('请输入方案名称');
      if (rfSchemeName) rfSchemeName.focus();
      return;
    }
    if (name.length > 60) { await Dialog.alert('方案名称不能超过 60 个字'); return; }
    const snapshot = dialogFilterSnapshot();
    if (filterSnapshotIsEmpty(snapshot)) {
      await Dialog.alert('当前没有任何筛选条件，请先设置条件再保存');
      return;
    }
    const list = loadFilterSchemes();
    const existing = list.find((s) => s.name === name);
    if (existing) {
      if (!(await Dialog.confirm(`已有名为「${name}」的方案，是否用当前条件覆盖它？`))) return;
      existing.filter = snapshot;
      existing.updatedAt = Date.now();
    } else {
      list.push({
        id: 'sf_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name,
        filter: snapshot,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
    if (!saveFilterSchemes(list)) { await Dialog.alert('保存失败：无法写入设置'); return; }
    if (rfSchemeName) rfSchemeName.value = '';
    renderRfSchemeList();
    if (typeof window.showToast === 'function') window.showToast(`已保存筛选方案「${name}」`);
  }

  async function applyFilterScheme(id) {
    const list = loadFilterSchemes();
    const scheme = list.find((s) => s.id === id);
    if (!scheme) { await Dialog.alert('该方案已不存在'); renderRfSchemeList(); return; }
    const raw = scheme.filter || {};
    const f = {
      query: String(raw.query || '').trim(),
      province: String(raw.province || ''),
      city: String(raw.city || ''),
      district: String(raw.district || ''),
      status: String(raw.status || ''),
      dateMode: RELATIVE_DATE_MODES.includes(raw.dateMode) ? raw.dateMode : 'fixed',
      dateFrom: isValidDateInputValue(raw.dateFrom) ? raw.dateFrom : '',
      dateTo: isValidDateInputValue(raw.dateTo) ? raw.dateTo : '',
      hasPhotos: Boolean(raw.hasPhotos),
      hasMeter: Boolean(raw.hasMeter),
      hasScenic: Boolean(raw.hasScenic),
      pendingInst: Boolean(raw.pendingInst),
      tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t)) : [],
      tagMode: raw.tagMode === 'all' ? 'all' : 'any',
    };
    const warnings = [];
    // 校验地区：省不存在则连同市 / 区一起忽略
    const provs = (typeof PostmarkData !== 'undefined' && PostmarkData.getAllProvinces) ? PostmarkData.getAllProvinces() : [];
    const provNames = provs.map((p) => p.name);
    if (f.province && !provNames.includes(f.province)) {
      warnings.push(`省份「${f.province}」已失效`);
      f.province = ''; f.city = ''; f.district = '';
    }
    if (f.city) {
      const cities = f.province && PostmarkData.getProvinceCityNames ? PostmarkData.getProvinceCityNames(f.province) : [];
      if (!cities.includes(f.city)) {
        warnings.push(`城市「${f.city}」在${f.province ? '「' + f.province + '」' : '当前省份'}中已失效`);
        f.city = ''; f.district = '';
      }
    }
    if (f.district) {
      const dists = f.city && PostmarkData.getDistricts ? PostmarkData.getDistricts(f.city) : [];
      if (!dists.includes(f.district)) {
        warnings.push(`区县「${f.district}」在${f.city ? '「' + f.city + '」' : '当前城市'}中已失效`);
        f.district = '';
      }
    }
    if (f.status && !RECORD_STATUS_LABEL[f.status]) {
      warnings.push(`状态「${f.status}」已失效`);
      f.status = '';
    }
    if (raw.dateMode && !['fixed', ...RELATIVE_DATE_MODES].includes(raw.dateMode)) {
      warnings.push('日期方式已失效，已按固定日期处理');
    }
    if (raw.dateFrom && !isValidDateInputValue(raw.dateFrom)) warnings.push('起始日期无效，已忽略');
    if (raw.dateTo && !isValidDateInputValue(raw.dateTo)) warnings.push('结束日期无效，已忽略');
    // 校验标签：只保留当前仍存在的标签
    const existingTags = new Set(RecordStore.listTagCounts().map((t) => t.name));
    const keptTags = f.tags.filter((t) => existingTags.has(t));
    const droppedTags = f.tags.filter((t) => !existingTags.has(t));
    if (droppedTags.length > 0) {
      warnings.push(`标签「${droppedTags.join('、')}」已不存在`);
    }
    f.tags = keptTags;

    // 写回当前筛选状态
    filterProvince = f.province;
    filterCity = f.city;
    filterDistrict = f.district;
    if (recordsSearch) recordsSearch.value = f.query;
    pendingInst.checked = f.pendingInst;
    advancedFilter.status = f.status;
    advancedFilter.dateMode = f.dateMode;
    advancedFilter.dateFrom = f.dateFrom;
    advancedFilter.dateTo = f.dateTo;
    advancedFilter.hasPhotos = f.hasPhotos;
    advancedFilter.hasMeter = f.hasMeter;
    advancedFilter.hasScenic = f.hasScenic;
    advancedFilter.tags = f.tags;
    advancedFilter.tagMode = f.tagMode;
    advancedFilter.group = '';

    if (recordsProvince) recordsProvince.value = filterProvince;
    populateRecordsCity();
    populateRecordsDistrict();
    closeAdvancedFilter();
    renderRecordsTable(recordsSearch ? recordsSearch.value.trim() : '', { reset: true });

    if (warnings.length > 0) {
      await Dialog.alert(`方案「${scheme.name}」已套用，但以下条件已失效并被忽略：\n${warnings.join('\n')}`);
    } else if (typeof window.showToast === 'function') {
      window.showToast(`已套用筛选方案「${scheme.name}」`);
    }
  }

  async function updateFilterScheme(id) {
    const list = loadFilterSchemes();
    const scheme = list.find((s) => s.id === id);
    if (!scheme) { await Dialog.alert('该方案已不存在'); renderRfSchemeList(); return; }
    const snapshot = dialogFilterSnapshot();
    if (filterSnapshotIsEmpty(snapshot)) { await Dialog.alert('当前没有任何筛选条件，无法更新方案'); return; }
    if (!(await Dialog.confirm(`用当前筛选条件更新方案「${scheme.name}」？`))) return;
    scheme.filter = snapshot;
    scheme.updatedAt = Date.now();
    if (!saveFilterSchemes(list)) { await Dialog.alert('更新失败：无法写入设置'); return; }
    renderRfSchemeList();
    if (typeof window.showToast === 'function') window.showToast(`已更新筛选方案「${scheme.name}」`);
  }

  function openSchemeRename(id) {
    const list = loadFilterSchemes();
    const scheme = list.find((s) => s.id === id);
    if (!scheme) return;
    schemeRenameId = id;
    if (schemeRenameInput) schemeRenameInput.value = scheme.name;
    if (schemeRenameOverlay) {
      schemeRenameOverlay.classList.add('active');
      document.body.style.overflow = 'hidden';
      if (schemeRenameInput) { schemeRenameInput.focus(); schemeRenameInput.select(); }
    }
  }

  function closeSchemeRename() {
    if (!schemeRenameOverlay || !schemeRenameOverlay.classList.contains('active')) return false;
    schemeRenameOverlay.classList.remove('active');
    schemeRenameId = null;
    if (!recordsFilterOverlay || !recordsFilterOverlay.classList.contains('active')) {
      document.body.style.overflow = '';
    }
    return true;
  }

  async function confirmSchemeRename() {
    if (!schemeRenameId) return;
    const name = String(schemeRenameInput ? schemeRenameInput.value || '' : '').trim();
    if (!name) { await Dialog.alert('请输入方案名称'); if (schemeRenameInput) schemeRenameInput.focus(); return; }
    if (name.length > 60) { await Dialog.alert('方案名称不能超过 60 个字'); return; }
    const list = loadFilterSchemes();
    const scheme = list.find((s) => s.id === schemeRenameId);
    if (!scheme) { await Dialog.alert('该方案已不存在'); closeSchemeRename(); renderRfSchemeList(); return; }
    if (list.some((s) => s.id !== scheme.id && s.name === name)) {
      await Dialog.alert(`已有名为「${name}」的方案，请换一个名称`);
      return;
    }
    scheme.name = name;
    scheme.updatedAt = Date.now();
    if (!saveFilterSchemes(list)) { await Dialog.alert('重命名失败：无法写入设置'); return; }
    closeSchemeRename();
    renderRfSchemeList();
    if (typeof window.showToast === 'function') window.showToast(`已重命名为「${name}」`);
  }

  async function deleteFilterScheme(id) {
    const list = loadFilterSchemes();
    const scheme = list.find((s) => s.id === id);
    if (!scheme) { await Dialog.alert('该方案已不存在'); renderRfSchemeList(); return; }
    if (!(await Dialog.confirm(`删除筛选方案「${scheme.name}」？\n只删除保存的条件，不会删除任何记录。`))) return;
    const next = list.filter((s) => s.id !== id);
    if (!saveFilterSchemes(next)) { await Dialog.alert('删除失败：无法写入设置'); return; }
    renderRfSchemeList();
    if (typeof window.showToast === 'function') window.showToast(`已删除筛选方案「${scheme.name}」`);
  }

  if (rfDateMode) rfDateMode.addEventListener('change', syncRfDateModeFields);
  if (rfSchemeSave) rfSchemeSave.addEventListener('click', saveCurrentFilterScheme);
  if (rfSchemeName) {
    rfSchemeName.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); saveCurrentFilterScheme(); }
    });
  }
  if (schemeRenameOk) schemeRenameOk.addEventListener('click', confirmSchemeRename);
  if (schemeRenameCancel) schemeRenameCancel.addEventListener('click', closeSchemeRename);
  if (schemeRenameClose) schemeRenameClose.addEventListener('click', closeSchemeRename);
  if (schemeRenameOverlay) {
    schemeRenameOverlay.addEventListener('click', (e) => {
      if (e.target === schemeRenameOverlay) closeSchemeRename();
    });
  }
  if (schemeRenameInput) {
    schemeRenameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); confirmSchemeRename(); }
    });
  }

  // ---- 标签管理（重命名 / 合并 / 移除） ----
  function openTagManager() {
    if (!tagManagerOverlay) return;
    renderTagManagerList();
    tagManagerOverlay.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  function closeTagManager() {
    if (!tagManagerOverlay) return false;
    const wasOpen = tagManagerOverlay.classList.contains('active');
    tagManagerOverlay.classList.remove('active');
    document.body.style.overflow = '';
    return wasOpen;
  }

  function renderTagManagerList() {
    if (!tagManagerList) return;
    const all = RecordStore.listTagCounts();
    if (all.length === 0) {
      tagManagerList.innerHTML = '<div class="tag-manager-empty">还没有任何标签。可以在录入或编辑记录时添加标签。</div>';
      return;
    }
    tagManagerList.innerHTML = all.map((item) => (
      `<div class="tag-manager-row" data-tag-name="${escAttr(item.name)}">`
      + `<span class="tag-manager-name">${escHtml(item.name)}</span>`
      + `<span class="tag-manager-count">${item.count} 条</span>`
      + `<input type="text" class="form-input tag-manager-input" placeholder="新标签名（输入已有标签即合并）" autocomplete="off">`
      + '<button type="button" class="btn-small tag-manager-rename">重命名 / 合并</button>'
      + '<button type="button" class="btn-small btn-danger tag-manager-remove">移除</button>'
      + '</div>'
    )).join('');
    tagManagerList.querySelectorAll('.tag-manager-row').forEach((row) => {
      const from = row.dataset.tagName;
      const input = row.querySelector('.tag-manager-input');
      row.querySelector('.tag-manager-rename').addEventListener('click', () => renameOrMergeTag(from, input));
      row.querySelector('.tag-manager-remove').addEventListener('click', () => removeTagFromAll(from));
      if (input) {
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            renameOrMergeTag(from, input);
          }
        });
      }
    });
  }

  async function renameOrMergeTag(from, input) {
    const to = String(input && input.value || '').trim();
    if (!to) { await Dialog.alert('请输入新标签名'); if (input) input.focus(); return; }
    if (to === from) { await Dialog.alert('新标签名与原标签相同'); return; }
    const counts = RecordStore.listTagCounts();
    const fromItem = counts.find((c) => c.name === from);
    const toItem = counts.find((c) => c.name === to);
    const affected = fromItem ? fromItem.count : 0;
    const merged = toItem ? toItem.count : 0;
    if (affected === 0) { await Dialog.alert('该标签已不存在'); renderTagManagerList(); return; }
    const msg = merged > 0
      ? `将把 ${affected} 条记录上的「${from}」合并为「${to}」。\n其中 ${merged} 条记录原本已有「${to}」，合并后同一记录只保留一个。\n不影响备注、照片与专题成员，也不会删除任何藏品。`
      : `将把 ${affected} 条记录上的「${from}」重命名为「${to}」。\n不影响备注、照片与专题成员，也不会删除任何藏品。`;
    if (!(await Dialog.confirm(msg))) return;
    const result = RecordStore.mergeTag(from, to);
    // 高级筛选里选中的旧标签跟着改名；目标标签若已选中则去重
    if (advancedFilter.tags.includes(from)) {
      const next = [];
      advancedFilter.tags.forEach((t) => {
        const name = t === from ? to : t;
        if (!next.includes(name)) next.push(name);
      });
      advancedFilter.tags = next;
      if (recordsPageOpen) renderRecordsTable(recordsSearch.value.trim());
    }
    renderTagManagerList();
    if (typeof window.showToast === 'function') {
      window.showToast(`已更新 ${result.affected} 条记录的标签`);
    }
  }

  async function removeTagFromAll(name) {
    const counts = RecordStore.listTagCounts();
    const item = counts.find((c) => c.name === name);
    const affected = item ? item.count : 0;
    if (affected === 0) { await Dialog.alert('该标签已不存在'); renderTagManagerList(); return; }
    if (!(await Dialog.confirm(
      `将从 ${affected} 条记录上移除标签「${name}」。\n记录本身、备注、照片与专题成员都不受影响。`
    ))) return;
    const removed = RecordStore.removeTag(name);
    // 已选的筛选标签被移除后，同步清理筛选条件
    const before = advancedFilter.tags.length;
    advancedFilter.tags = advancedFilter.tags.filter((t) => t !== name);
    renderTagManagerList();
    if (advancedFilter.tags.length !== before && recordsPageOpen) {
      renderRecordsTable(recordsSearch.value.trim());
    }
    if (typeof window.showToast === 'function') {
      window.showToast(`已从 ${removed} 条记录移除标签「${name}」`);
    }
  }

  if (btnRecordsTags) btnRecordsTags.addEventListener('click', openTagManager);
  if (tagManagerOverlay) {
    tagManagerOverlay.addEventListener('click', (e) => {
      if (e.target === tagManagerOverlay) closeTagManager();
    });
  }
  const tagManagerCloseBtn = $('tag-manager-close');
  if (tagManagerCloseBtn) tagManagerCloseBtn.addEventListener('click', closeTagManager);

  const rfCloseBtn = $('rf-close');
  const rfCancelBtn = $('rf-cancel');
  const rfResetBtn = $('rf-reset');
  const rfApplyBtn = $('rf-apply');
  if (rfCloseBtn) rfCloseBtn.addEventListener('click', closeAdvancedFilter);
  if (rfCancelBtn) rfCancelBtn.addEventListener('click', closeAdvancedFilter);
  if (rfResetBtn) rfResetBtn.addEventListener('click', resetAdvancedFilterForm);
  if (rfApplyBtn) rfApplyBtn.addEventListener('click', applyAdvancedFilter);
  if (recordsFilterOverlay) {
    recordsFilterOverlay.addEventListener('click', (e) => {
      if (e.target === recordsFilterOverlay) closeAdvancedFilter();
    });
  }

  loadRecordsSortPref();
  renderRecordsFilterUI();

  recordsProvince.addEventListener('change', () => {
    filterProvince = recordsProvince.value;
    filterCity = '';
    filterDistrict = '';
    populateRecordsCity();
    populateRecordsDistrict();
    renderRecordsTable(recordsSearch.value.trim(), { reset: true });
  });

  recordsCity.addEventListener('change', () => {
    filterCity = recordsCity.value;
    filterDistrict = '';
    populateRecordsDistrict();
    renderRecordsTable(recordsSearch.value.trim(), { reset: true });
  });

  recordsDistrict.addEventListener('change', () => {
    filterDistrict = recordsDistrict.value;
    renderRecordsTable(recordsSearch.value.trim(), { reset: true });
  });

  if (btnRecordsPrev) {
    btnRecordsPrev.addEventListener('click', () => {
      if (recordsPageNo <= 1) return;
      recordsPageNo -= 1;
      renderRecordsTable(recordsSearch.value.trim(), { scrollTop: true });
    });
  }

  if (btnRecordsNext) {
    btnRecordsNext.addEventListener('click', () => {
      if (recordsPageNo >= recordsTotalPages) return;
      recordsPageNo += 1;
      renderRecordsTable(recordsSearch.value.trim(), { scrollTop: true });
    });
  }

  // 全选
  $('select-all').addEventListener('change', function () {
    recordsTbody.querySelectorAll('.rec-select').forEach(cb => cb.checked = this.checked);
    updateBatchBar();
  });

  // 批量编辑按钮
  $('btn-batch-edit').addEventListener('click', openBatchModal);

  // 批量删除（移入回收站；删除前自动落一份数据快照）
  $('btn-batch-delete').addEventListener('click', async () => {
    const ids = getSelectedIds();
    if (ids.length === 0) return;
    if (!(await Dialog.confirm(
      `确定把选中的 ${ids.length} 条记录移入回收站？\n\n30 天内可在「数据安全 → 回收站」恢复。`
    ))) return;
    if (typeof MaintenancePage !== 'undefined') {
      await MaintenancePage.snapshotBeforeDestructive('before-batch-delete');
    }
    ids.forEach(id => RecordStore.delete(id));
    renderRecordsTable(recordsSearch.value);
  });

  // 批次模态框关闭
  $('f-batch-close').addEventListener('click', closeBatchModal);
  $('f-batch-cancel').addEventListener('click', closeBatchModal);
  batchOverlay.addEventListener('click', (e) => {
    if (e.target === batchOverlay) closeBatchModal();
  });

  // 键盘
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // 全局搜索面板自己处理 Esc：这里先让出，避免把背后的页面也切走
      if (window.GlobalSearch && typeof window.GlobalSearch.isOpen === 'function' && window.GlobalSearch.isOpen()) return;
      // 录入表单 / 图片编辑器 / 自定义对话框都是独立模态层：
      // Esc 应由它们自己处理，不能顺手把背后的页面也切走。
      if (document.querySelector('#form-overlay.active, #image-editor-overlay.active, #dialog-overlay.active')) return;
      if (closeSchemeRename()) return;
      if (WishPicker.back()) return;
      if (window.OfficeRefDialog && OfficeRefDialog.close()) return;
      // 地图定位弹窗叠在记录详情 / 网点分布页之上
      if (window.CoordDialog && window.CoordDialog.close()) return;
      if (CoordBatch.close()) return;
      if (ImportPreview.close()) return;
      // 报告弹窗叠在页面之上，Esc 应先收起它，而不是把整个「数据抓取」页也关掉
      if (window.CrawlerPage && window.CrawlerPage.closeReport()) return;
      // 邮件「新增 / 编辑」表单同理
      if (window.MailList && window.MailList.closeForm()) return;
      // 国际退信：详情弹窗叠在列表之上，先收它，再收「新增 / 编辑」表单
      if (window.ReturnList && window.ReturnList.closeDetail()) return;
      if (window.ReturnList && window.ReturnList.closeForm()) return;
      // 愿望清单：详情弹窗叠在列表之上，先收它，再收「新增 / 编辑」表单
      if (window.WishList && window.WishList.closeDetail()) return;
      if (window.WishList && window.WishList.closeForm()) return;
      // 邮资机戳同理
      if (window.MeterList && window.MeterList.closeForm()) return;
      // 风景/文化日戳同理
      if (window.ScenicList && window.ScenicList.closeForm()) return;
      // 网点详情叠在「网点检索」页之上
      if (window.Tools && window.Tools.closePODetail()) return;
      // 网点检索的高级筛选弹窗叠在页面上
      if (window.Tools && typeof window.Tools.closePOSearchFilter === 'function' && window.Tools.closePOSearchFilter()) return;
      // 邮戳图片：高级筛选叠在画廊页之上，先收它；详情再叠在页面上
      if (window.GalleryPage && window.GalleryPage.closeFilter && window.GalleryPage.closeFilter()) return;
      if (window.GalleryPage && window.GalleryPage.closeDetail()) return;
      // 数据安全页里的挂接 / 预览弹窗叠在页面上
      if (window.MaintenancePage && window.MaintenancePage.closeModal()) return;
      // 记录详情弹窗 / 高级筛选弹窗（历史弹窗叠在详情之上，先收它）
      if (window.RecordDetail && window.RecordDetail.closeHistory && window.RecordDetail.closeHistory()) return;
      if (window.RecordDetail && window.RecordDetail.close()) return;
      if (closeDataIO()) return;
      if (closeTagManager()) return;
      if (closeAdvancedFilter()) return;
      // 港澳台网点查询的高级筛选弹窗（叠在网点查询页之上）
      if (typeof PostalPage !== 'undefined' && typeof PostalPage.closeFilter === 'function' && PostalPage.closeFilter()) return;
      if (batchModalOpen) closeBatchModal();
      else if (toolsPageOpen) hideToolsPage();
      else if (poSearchPageOpen) hidePOSearchPage();
      else if (crawlerPageOpen) hideCrawlerPage();
      else if (postalSearchPageOpen) hidePostalSearchPage();
      else if (postalCrawlerPageOpen) hidePostalCrawlerPage();
      else if (mailPageOpen) hideMailPage();
      else if (scenicPageOpen) hideScenicPage();
      else if (meterPageOpen) hideMeterPage();
      else if (galleryPageOpen) hideGalleryPage();
      else if (statisticsPageOpen) hideStatisticsPage();
      else if (officeMapPageOpen) backFromOfficeMap();
      else if (tripPageOpen) hideTripPage();
      else if (maintenancePageOpen) hideMaintenancePage();
      else if (wishlistPageOpen) hideWishlistPage();
      else if (recordsPageOpen) hideRecordsPage();
    }
  });

  /** 光标是否落在输入类控件里（方向键要留给它们移动光标 / 调整数值） */
  function isTextEntryTarget(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
    if (el.tagName !== 'INPUT') return false;
    // 复选框 / 单选框 / 按钮上的方向键没有原生含义，可以放心翻页
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file'].includes(
      String(el.type || '').toLowerCase()
    );
  }

  // 「全部记录」：← / → 翻上一页 / 下一页。
  // 详情弹窗打开时由 record-detail.js 接管（在列表序列里翻记录），这里整体让位；
  // 汇总视图不翻页，筛选 / 导入导出 / 批量编辑等模态层打开时也不动列表。
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (!recordsPageOpen) return;
    if (advancedFilter.group) return;
    if (document.querySelector('.modal-overlay.active, .record-detail-overlay.active, .record-photo-overlay.active')) return;
    if (isTextEntryTarget(e.target)) return;

    const target = recordsPageNo + (e.key === 'ArrowRight' ? 1 : -1);
    if (target < 1 || target > recordsTotalPages) return;
    e.preventDefault();
    recordsPageNo = target;
    renderRecordsTable(recordsSearch.value.trim(), { scrollTop: true });
  });

  // ============================================================
  // 导出 / 导入 / 清空
  // ============================================================
  // 「导入 / 导出」合并成一个按钮，具体动作在弹窗里选。
  // 导出范围跟随列表：勾选了记录就只导出勾选的，否则导出当前筛选结果。

  const dataIoOverlay = $('data-io-overlay');
  const dataIoScope = $('data-io-scope');

  /** 当前导出范围：选中优先，其次筛选结果，最后全部 */
  function getExportRecords() {
    const all = RecordStore.getAll();
    const ids = getSelectedIds();
    if (ids.length > 0) {
      const byId = new Map(all.map((r) => [r.id, r]));
      return ids.map((id) => byId.get(id)).filter(Boolean);
    }
    if (hasAnyRecordFilter()) return sortRecords(filterRecords(all, recordsSearch.value.trim()));
    return all;
  }

  function dataIoScopeText() {
    const all = RecordStore.getAll();
    const ids = getSelectedIds();
    if (ids.length > 0) return `已选中 ${ids.length} 条：导出只包含勾选的记录。`;
    if (hasAnyRecordFilter()) {
      const n = filterRecords(all, recordsSearch.value.trim()).length;
      return `当前筛选结果 ${n} 条（共 ${all.length} 条）：导出只包含筛选后的记录。`;
    }
    return `未勾选记录，也没有筛选：导出全部 ${all.length} 条。`;
  }

  function openDataIO() {
    if (!dataIoOverlay) return;
    if (dataIoScope) dataIoScope.textContent = dataIoScopeText();
    const empty = getExportRecords().length === 0;
    dataIoOverlay.querySelectorAll('[data-io^="export-"]').forEach((btn) => {
      btn.disabled = empty;
    });
    dataIoOverlay.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  function closeDataIO() {
    if (!dataIoOverlay) return false;
    const wasOpen = dataIoOverlay.classList.contains('active');
    dataIoOverlay.classList.remove('active');
    document.body.style.overflow = '';
    return wasOpen;
  }

  async function exportRecordsJson(records) {
    if (records.length === 0) { await Dialog.alert('暂无数据可导出'); return; }
    return ExportUtils.downloadJson(`postmark-records-${new Date().toISOString().slice(0, 10)}.json`, records);
  }

  // ---- 全字段导出：Excel / CSV ----
  // 逐把戳号 / 材质 / 盖销日期各自占列，图片路径、邮资机、风景戳、状态都导出。

  /** 盖销日期导出为 YYYY.MM.DD.HH（可读，且 Excel 导入能还原小时） */
  function fmtExportDate(val) {
    const s = String(val == null ? '' : val);
    if (/^\d{10}$/.test(s)) {
      return `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6, 8)}.${s.slice(8, 10)}`;
    }
    return s;
  }

  function fmtExportTime(val) {
    if (!val) return '';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return String(val);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function buildRecordExport(records) {
    const maxStamps = records.reduce((m, r) => Math.max(m, RecordStore.getStamps(r).length), 1);
    const headers = [
      '省', '市', '县/区', '邮局名称', '邮政编码', '机构号',
      '邮局类型/状态', '盖销日期',
    ];
    for (let i = 1; i <= maxStamps; i++) headers.push(`戳号${i}`, `材质${i}`, `盖销日期${i}`);
    headers.push('邮资机型号', '邮资机编号', '表头', '下环', '风景日戳', '图片路径', '备注', '录入时间');
    // 待核占位号也是 8 位。仅在需要时追加标记列，保留旧表的列序。
    const includePending = records.some(r => r.instCodePending === true);
    if (includePending) headers.push('机构号待核');

    const rows = records.map((r) => {
      const stamps = RecordStore.getStamps(r);
      const row = [
        r.province || '',
        r.city || '',
        r.district || '',
        r.postOffice || '',
        r.postalCode || '',
        r.institutionCode || '',
        RECORD_STATUS_LABEL[r.status] || r.status || '',
        fmtExportDate(r.cancelDate),
      ];
      for (let i = 0; i < maxStamps; i++) {
        const s = stamps[i];
        row.push(s ? (s.number || '无戳号') : '', s ? (s.material || '') : '',
          s ? s.cancelDates.map(d => RecordStore.importDate(d) ? RecordStore.displayStampDate(d) : d).join('；') : '');
      }
      row.push(
        r.hasPostageMeter ? (r.meterModel || '') : '',
        r.hasPostageMeter ? (r.meterNo || '') : '',
        r.hasPostageMeter ? (r.meterHeader || '') : '',
        r.hasPostageMeter ? (r.meterLowerRing || '') : '',
        Array.isArray(r.scenicNames) ? r.scenicNames.join('、') : '',
        Array.isArray(r.photos) ? r.photos.join('; ') : '',
        r.notes || '',
        fmtExportTime(r.createdAt)
      );
      if (includePending) row.push(r.instCodePending ? '是' : '');
      return row;
    });

    return { headers, rows };
  }

  async function exportRecordsExcel(records) {
    if (records.length === 0) { await Dialog.alert('暂无数据可导出'); return; }
    if (typeof ExportUtils === 'undefined') { await Dialog.alert('导出组件未加载，请刷新页面'); return; }
    try {
      const { headers, rows } = buildRecordExport(records);
      ExportUtils.downloadXlsx(
        `日戳记录-${ExportUtils.fileDate()}.xlsx`,
        '日戳记录',
        headers,
        rows
      );
    } catch (e) {
      await Dialog.alert('导出 Excel 失败: ' + e.message);
    }
  }

  async function exportRecordsCsv(records) {
    if (records.length === 0) { await Dialog.alert('暂无数据可导出'); return; }
    if (typeof ExportUtils === 'undefined') { await Dialog.alert('导出组件未加载，请刷新页面'); return; }
    const { headers, rows } = buildRecordExport(records);
    ExportUtils.downloadCsv(`日戳记录-${ExportUtils.fileDate()}.csv`, headers, rows);
  }

  // ---- Excel 导入模板 ----
  // 模板和导出文件共用 js/record-import.js 的列名映射。
  const EXCEL_TEMPLATE_HEADERS = [
    '省', '市', '县', '邮局名称', '邮政编码', '机构号', '盖销日期',
    '戳号1', '材质1', '盖销日期1', '邮局类型/状态',
    '邮资机型号', '邮资机编号', '表头', '下环', '风景日戳', '备注',
  ];
  const EXCEL_TEMPLATE_EXAMPLE = [
    '北京市', '北京市', '西城区', '中南海邮政支局', '100017', '10001701', '2026.09.30.15',
    '1', '拨轮', '2026.09.30.15；2026.10.01.--', '营业',
    '', '', '', '', '', '示例行，导入前请删除',
  ];
  const EXCEL_TEMPLATE_NOTES = [
    ['列名', '是否必填', '说明'],
    ['省', '必填', '与参考库一致的省名，例如：北京市 / 河北省 / 香港特别行政区'],
    ['市', '必填', '地级市名；直辖市与省名相同'],
    ['县', '选填', '县 / 区 / 县级市名'],
    ['邮局名称', '必填', '例如：中南海邮政支局'],
    ['邮政编码', '必填', '6 位数字'],
    ['机构号', '选填', '8 位数字，可在预览中按名称补查，查不到则留空待核'],
    ['盖销日期', '旧模板必填', '旧格式共用日期。逐把填写时可留空，记录日期自动取最早日期。'],
    ['戳号1', '选填', '空号可写无戳号'],
    ['材质1', '选填', '拨轮 / 字钉 / 回墨 / 储墨 / 光敏 / 其他'],
    ['盖销日期1', '必填', '多个日期用分号分隔。支持 2026.09.30.15、2026093015、2026-09-30，小时可省略或填 --'],
    ['邮局类型/状态', '选填', '营业 / 投递部 / 已撤销 / 主题邮局 / 临时邮局 / 假邮局（营业但不在参考库）；留空按营业'],
    ['风景日戳', '选填', '多个名称用顿号或逗号分隔'],
    ['备注', '选填', '自由文本'],
    [],
    ['提示', '', '更多日戳请继续添加「戳号2、材质2、盖销日期2」等成组列。'],
  ];

  async function downloadExcelTemplate() {
    if (typeof ExportUtils === 'undefined') { await Dialog.alert('导出组件未加载，请刷新页面'); return; }
    try {
      ExportUtils.downloadXlsx(
        '日戳导入模板.xlsx',
        '日戳记录',
        EXCEL_TEMPLATE_HEADERS,
        [EXCEL_TEMPLATE_EXAMPLE],
        { extraSheets: [{ name: '填写说明', aoa: EXCEL_TEMPLATE_NOTES }] }
      );
    } catch (e) {
      await Dialog.alert('生成模板失败: ' + e.message);
    }
  }

  // ---- 导入 / 导出弹窗 ----
  if ($('btn-data-io')) {
    $('btn-data-io').addEventListener('click', openDataIO);
  }
  if (dataIoOverlay) {
    const dataIoClose = $('data-io-close');
    if (dataIoClose) dataIoClose.addEventListener('click', closeDataIO);
    dataIoOverlay.addEventListener('click', (e) => {
      if (e.target === dataIoOverlay) closeDataIO();
    });

    dataIoOverlay.querySelectorAll('[data-io]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.io;
        // 导入 / 模板：先收起弹窗再触发文件选择或下载
        if (action === 'import-json') {
          closeDataIO();
          $('f-import-file').click();
          return;
        }
        if (action === 'import-excel') {
          closeDataIO();
          $('f-import-excel-file').click();
          return;
        }
        if (action === 'import-csv') {
          closeDataIO();
          $('f-import-csv-file').click();
          return;
        }
        if (action === 'excel-template') {
          closeDataIO();
          await downloadExcelTemplate();
          return;
        }

        const records = getExportRecords();
        closeDataIO();
        if (action === 'export-json') await exportRecordsJson(records);
        else if (action === 'export-excel') await exportRecordsExcel(records);
        else if (action === 'export-csv') await exportRecordsCsv(records);
      });
    });
  }

  // 三种格式共用本地预览。选文件仅解析，联网补号与最终导入分别由用户触发。
  for (const format of ['json', 'excel', 'csv']) {
    const input = $(format === 'json' ? 'f-import-file' : 'f-import-' + format + '-file');
    input.addEventListener('change', e => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) ImportPreview.open(format, file, () => renderRecordsTable(recordsSearch.value, { reset: true }));
    });
  }

  // ============================================================
  // 清空
  // ============================================================
  $('btn-clear-records').addEventListener('click', async () => {
    if (!(await Dialog.confirm(
      '确定清空所有日戳记录？\n\n清空前会自动保存一份数据快照到 data/backups/，'
      + '但快照只含数据、不含图片；重要数据请先用「数据安全 → 打包备份」做整包备份。'
    ))) return;
    if (!(await Dialog.confirm('再次确认：清空所有日戳记录？'))) return;

    if (typeof MaintenancePage !== 'undefined') {
      const snap = await MaintenancePage.snapshotBeforeDestructive('before-clear');
      if (!snap && !(await Dialog.confirm('快照保存失败，仍要继续清空吗？'))) return;
    }

    RecordStore.clear();
    renderRecordsTable('', { reset: true });
  });

  // 初始化批量编辑模块
  cacheBatchDoms();
  if (typeof Markdown !== 'undefined' && bf.notes) Markdown.preview(bf.notes);
  handleBatchToggle();
  initBatchProvinceLink();

  // ============================================================
  // 启动时从 base 目录自动导入网点数据
  // ============================================================
  const BASE_SIG_KEY = 'poref_base_signature';
  // 港澳台 base 文件与大陆 post*/spb* 字段不同，不能交给 PODatabase 导入
  const POSTAL_BASE_FILES = new Set([
    'posthk+base.csv', 'postmo+base.csv', 'posttw+base.csv', 'agencytw+base.csv',
  ]);

  /**
   * 拉取 base/base_old.csv（历史归档，单一文件、POST/SPB 混排）。
   * 没有这个文件返回 null —— 调用方据此把参考库的历史部分清空，
   * 保证归档视图与 base 目录始终一致。
   */
  async function fetchBaseOldBuffer() {
    try {
      const r = await fetch('/base/' + encodeURIComponent('base_old.csv'));
      if (!r.ok) return null;
      return await r.arrayBuffer();
    } catch (e) {
      console.error('[PO] 拉取 base_old.csv 失败:', e);
      return null;
    }
  }

  async function importBaseData() {
    // 1. 获取 base 目录文件列表
    let files;
    try {
      const res = await fetch('/api/base-files');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      files = await res.json();
    } catch (e) {
      return { error: '无法读取 base 目录: ' + e.message };
    }

    // 只认大陆网点数据文件（post*/spb*）；base_old.csv 与港澳台 +base 文件单独处理
    const dataFiles = (Array.isArray(files) ? files : []).filter((f) => {
      const lower = String(f.name || '').toLowerCase();
      if (POSTAL_BASE_FILES.has(lower)) return false;
      return lower.startsWith('post') || lower.startsWith('spb');
    });

    // base 目录确认为空 → 参考库同步清空，保持与 base 完全一致
    if (dataFiles.length === 0) {
      const prev = PODatabase.count();
      await PODatabase.clear();
      await PODatabase.importHistory(await fetchBaseOldBuffer());
      localStorage.removeItem(BASE_SIG_KEY);
      return {
        empty: true, cleared: prev,
        total: PODatabase.count(), historyTotal: PODatabase.historyCount(),
      };
    }
    files = dataFiles;

    // 2. 签名校验：文件未变化且已有数据则跳过，避免重复导入
    //    刚从旧版 localStorage 方案升级上来时 IndexedDB 是空的，此时不能信任
    //    旧签名（它可能只对应搬过来的那几个省），必须强制重新导入一次。
    //    上一次是「对比快照」时同样要重建：快照只是提交前的样子，base 才是准的。
    const sig = files.map(f => `${f.name}:${f.size}:${f.mtime}`).join('|');
    const prevSig = localStorage.getItem(BASE_SIG_KEY);
    if (prevSig === sig && PODatabase.count() > 0 &&
        !PODatabase.legacyUpgrade() && !PODatabase.isProvisional()) {
      return {
        skipped: true, files: files.length,
        total: PODatabase.count(), historyTotal: PODatabase.historyCount(),
      };
    }

    // 3. 拉取并解析每个 CSV
    const buffers = [];
    for (const f of files) {
      const lower = f.name.toLowerCase();
      let sourceType = null;
      if (lower.startsWith('post')) sourceType = 'post';
      else if (lower.startsWith('spb')) sourceType = 'spb';
      if (!sourceType) continue;
      try {
        const r = await fetch('/base/' + encodeURIComponent(f.name));
        if (!r.ok) continue;
        buffers.push({ buffer: await r.arrayBuffer(), sourceType, name: f.name });
      } catch (e) {
        console.error('[PO] 拉取网点文件失败:', f.name, e);
      }
    }

    if (buffers.length === 0) {
      return { error: 'base 目录下没有可导入的网点 CSV 文件' };
    }

    // 4. 批量导入 — replace 模式：参考库完全跟随 base 目录，
    //    上一版本的数据 (含已被删除的省份/网点) 不再保留
    try {
      const result = await PODatabase.importCSVBulk(buffers, undefined, { mode: 'replace' });
      // 历史归档单独一份：base_old.csv 存在就导入，不存在就清空历史。
      // 归档失败不该把「当前库已经导入成功」报成整体失败，所以单独兜一层。
      let historyTotal = PODatabase.historyCount();
      try {
        historyTotal = await PODatabase.importHistory(await fetchBaseOldBuffer());
      } catch (e) {
        console.error('[PO] 导入历史归档失败（当前库不受影响）:', e);
      }
      localStorage.setItem(BASE_SIG_KEY, sig);
      return {
        imported: result.imported,
        files: buffers.length,
        total: result.stats.totalCount,
        errors: result.errors.length,
        historyTotal,
      };
    } catch (e) {
      return { error: e.message };
    }
  }

  // ============================================================
  // 启动
  // ============================================================
  try {
    // 先水合 PO 参考库（IndexedDB → 内存镜像），之后所有查询 API 都是同步的
    await PODatabase.ready();

    // 港澳台四份 CSV 独立于 base 参考库；先载入，首页排名表才能拿到实际总数
    if (typeof PostalStore !== 'undefined') {
      try {
        await PostalStore.ready();
      } catch (e) {
        console.error('[Postal] 港澳台网点数据载入失败:', e);
      }
    }

    // 初始化表单
    EntryForm.init();
    updateWishBadge();

    // 妥收邮件自动清理：寄出超过 60 天的妥收邮件直接删除，只保留累计清理条数
    if (typeof MailStore !== 'undefined' && typeof MailStore.purgeExpiredDelivered === 'function') {
      try {
        const purged = MailStore.purgeExpiredDelivered();
        if (purged > 0) {
          console.info(`[Mail] 已自动清理 ${purged} 封妥收超过 ${MailStore.DELIVERED_KEEP_DAYS} 天的邮件`);
        }
      } catch (e) {
        console.warn('[Mail] 自动清理妥收邮件失败:', e);
      }
    }

    // 初始化统计面板
    StatsView.init();

    // 初始化地图 (异步加载 GeoJSON)
    await MapView.init();

    // 隐藏加载遮罩
    loadingEl.classList.remove('active');

    // 更新统计数据
    StatsView.update('nation', null, null, {
      sortBy: MapView.getColorMode() === 'count' ? 'count' : 'rate',
    });

    // 成就：参考库与港澳台数据就绪后静默评估一次（首次不弹提示，只留红点）
    if (typeof Achievements !== 'undefined') Achievements.scheduleEvaluate();
  } catch (err) {
    console.error('应用初始化失败:', err);
    loadingEl.querySelector('p').textContent = '加载失败: ' + err.message;
    loadingEl.querySelector('.spinner').style.display = 'none';
  }

  // 启动自动快照：把数据 dump 到 data/backups/（保留最近 N 份）。
  // 不阻塞界面；失败只在控制台留一条日志，不影响应用使用。
  // 数据损坏时不自动快照：此时读到的是空表，写进去反而会掩盖真正可恢复的旧快照。
  const startupCorruption = typeof RecordStore !== 'undefined' && typeof RecordStore.getCorruption === 'function'
    ? RecordStore.getCorruption()
    : null;
  if (!startupCorruption && typeof MaintenancePage !== 'undefined') {
    MaintenancePage.autoSnapshotOnStart();
  }

  // 启动时自动导入 base 目录网点数据，完成后弹窗提示
  importBaseData().then(async (result) => {
    // 参考库已更新 → 排名表的「总计」（邮政官网网点数）跟着重算
    refreshStatsOnly();
    refreshMapIfCoverage();
    refreshStatisticsIfVisible();
    // 参考库换过之后成就的完成度要重算（只补不删）
    if (typeof Achievements !== 'undefined') Achievements.scheduleEvaluate();

    const stats = PODatabase.getStats();
    const postCount = stats.provinces.reduce((s, p) => s + p.postCount, 0);
    const spbCount = stats.provinces.reduce((s, p) => s + p.spbCount, 0);
    const total = stats.totalCount;
    const hist = PODatabase.historyCount();
    const histNote = hist ? `其中历史归档 ${hist} 条。` : '';

    let msg;
    if (result.error) {
      msg = '网点数据导入失败：' + result.error;
    } else if (result.empty) {
      msg = result.cleared > 0
        ? `base 目录下已无网点数据文件，参考库已同步清空（原有 ${result.cleared} 条）。`
        : 'base 目录下没有网点数据文件，无法自动导入。';
      if (hist) msg += `\n历史归档 ${hist} 条已保留。`;
    } else if (result.skipped) {
      msg = `网点数据已更新，当前共 ${total} 条（POST ${postCount} / SPB ${spbCount}）` + histNote;
    } else {
      msg = `已从 base 目录覆盖导入网点数据：本次 ${result.imported} 条，当前共 ${total} 条（POST ${postCount} / SPB ${spbCount}）` +
        histNote;
      if (result.errors > 0) msg += `\n（另有 ${result.errors} 条解析错误）`;
    }
    await Dialog.alert(msg);
  });

})();
