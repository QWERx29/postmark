/* 列表行高自适应：每页固定条数（由页面传入 pageSize，默认 20），按可用高度把行分摊铺满，不在页面内滚动。
   - 单表页面：wrap 的高度包含表头，需扣掉表头高度。
   - 拆分表头/表体的邮件列表：传 scroll（#mail-tbody-scroll），可用高度就是它的可视高度。
   - 高度不足以放下完整内容时给 wrap 加 is-compact-rows，由样式隐藏次要一行。 */
(function () {
  'use strict';

  function fitRows(wrap, tbody, options) {
    if (!wrap || !tbody) return 0;
    var opts = options || {};
    var rows = tbody.querySelectorAll('tr');
    if (!rows.length) {
      wrap.classList.remove('is-compact-rows');
      wrap.style.removeProperty('--panel-row-h');
      return 0;
    }
    var pageSize = opts.pageSize || 20;
    var scroll = opts.scroll || null;
    var available;
    if (scroll) {
      available = scroll.clientHeight - 1;
    } else {
      var head = wrap.tHead;
      if (!wrap.clientHeight || !head) return 0;
      available = wrap.clientHeight - head.getBoundingClientRect().height - 1;
    }
    if (!(available > 0)) return 0;
    var rowH = Math.floor((available / pageSize) * 100) / 100;
    wrap.style.setProperty('--panel-row-h', rowH + 'px');
    wrap.classList.toggle('is-compact-rows', rowH < 39);
    return rowH;
  }

  window.PanelTable = { fitRows: fitRows };
})();
