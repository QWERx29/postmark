/** 网点详情的关注表单、智能比较中的影响列表和已应用变更共用的视图。 */
const OfficeChangeView = (() => {
  'use strict';

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }

  function button(label, fn, cls = 'btn-small') {
    const btn = el('button', cls, label);
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      try {
        const result = fn();
        if (result?.then) {
          btn.disabled = true;
          try { await result; }
          finally { btn.disabled = false; }
        }
      }
      catch (err) { await Dialog.alert(err.message); }
    });
    return btn;
  }

  function select(options, label) {
    const node = el('select', 'form-select');
    node.setAttribute('aria-label', label);
    for (const [value, text] of options) node.add(new Option(text, value));
    return node;
  }

  function watchEditor(po, saved, onChange) {
    const box = el('div', 'office-watch');
    function draw() {
      const watch = saved || OfficeChanges.findWatch(OfficeChanges.state(), OfficeChanges.fromDetail(po));
      const why = select([['', '关注原因（可选）'], ...OfficeChanges.reasons.map(s => [s, s])], '关注原因');
      why.value = watch?.reason || '';
      const note = el('input', 'form-input');
      note.placeholder = '补充说明（可选）';
      note.setAttribute('aria-label', '关注说明');
      note.value = watch?.note || '';
      const save = button(watch ? '保存修改' : '关注网点', async () => {
        await OfficeChanges.saveWatch(po, watch?.id, why.value, note.value.trim());
        if (!onChange) draw();
        window.showToast(watch ? '已保存关注说明' : '已关注该网点', 'success');
      }, 'btn-primary');
      const fields = el('div', 'office-change-actions');
      fields.append(why, note, save);
      if (watch) fields.append(button('取消关注', async () => {
        if (!await Dialog.confirm('停止接收此网点的后续变化提醒？已有变更记录、收藏和愿望都会保留。')) return;
        await OfficeChanges.cancel(watch.id);
        (onChange || draw)();
      }, 'btn-secondary'));
      box.replaceChildren(el('strong', '', watch ? '已关注' : '关注网点变化'), fields);
      if (!onChange) box.append(el('small', '', '确认更新 base 后，首页会提示该来源的未读变化。'));
    }
    draw();
    return box;
  }

  function unread(row) {
    return row.watches.length && !row.read;
  }

  function needsReview(row, batch, data) {
    if (!row.review.length) return false;
    if (!batch.id || !row.watches.length) return !row.handled;
    return row.watches.some(hit => !hit.decision &&
      data.watches.some(w => w.id === hit.id && w.pending === batch.id));
  }

  function updateCounts() {
    const data = OfficeChanges.state();
    let alerts = 0, pending = 0;
    for (const batch of data.batches) {
      for (const row of batch.rows) {
        if (unread(row)) alerts++;
        if (!row.handled) pending++;
      }
    }
    const home = document.getElementById('btn-office-unread');
    home.hidden = !alerts;
    home.textContent = '关注变化 · ' + alerts + ' 条未读';
    document.getElementById('btn-compare-impact').textContent = '变更记录' + (pending ? ' · ' + pending + ' 待处理' : '');
    document.getElementById('btn-office-watches').textContent = '管理关注' + (data.watches.length ? ' · ' + data.watches.length : '');
  }

  function describe(po) {
    return [po.province, po.rawCity || po.city, po.district, po.name, po.postalCode,
      po.address, po.services, po.detailLink].filter(Boolean).join(' · ');
  }

  function valueLine(label, value) {
    const line = el('div', 'office-change-value');
    line.append(el('strong', '', label), el('span', '', value));
    return line;
  }

  function jump(link, close) {
    const record = link.kind === 'record';
    if (!(record ? RecordStore : WishStore).getById(link.id)) {
      return Dialog.alert('这条' + (record ? '日戳记录' : '愿望') + '已不存在。');
    }
    close();
    if (record) RecordDetail.open(link.id);
    else window.dispatchEvent(new CustomEvent('postmark-open-wish', { detail: { id: link.id } }));
  }

  function changeCard(batch, index, data, draw, close) {
    const row = batch.rows[index];
    const card = el('article', 'office-change-card');
    const head = el('div', 'office-change-actions');
    head.append(el('strong', '', row.labels.join(' · ')),
      el('span', '', [batch.at, row.source.toUpperCase(), row.prefix].join(' · ')));
    if (row.review.length) {
      const label = needsReview(row, batch, data) ? '待核' : '核对依据';
      head.append(el('strong', 'office-change-review', label + ' · ' + row.review.join('、')));
    }
    card.append(head,
      valueLine('变更前', row.before ? describe(row.before) : '原文件中未找到'),
      valueLine('变更后', row.after ? describe(row.after) : '新文件中未找到，尚不能确认撤销'));
    if (row.links.length) {
      const links = el('div', 'office-change-actions');
      for (const link of row.links) {
        const prefix = link.kind === 'record' ? '日戳' : '愿望';
        links.append(button(prefix + ' · ' + link.label, () => jump(link, close)));
      }
      card.append(links);
    }
    const act = async (action, id) => {
      await OfficeChanges.act(batch, index, action, id);
      draw();
    };
    for (const hit of row.watches) {
      const line = el('div', 'office-change-actions');
      const watch = data.watches.find(w => w.id === hit.id);
      line.append(el('span', '', '关注 · ' + (hit.reason ? hit.reason + ' · ' : '') +
        (hit.missing ? '上次未在当前库中 · ' : '') + describe(hit.previous)));
      if (batch.id && row.review.length) {
        if (hit.decision) line.append(el('strong', '', hit.decision === 'follow' ? '已确认同一网点' : '已排除'));
        else if (watch?.pending === batch.id) {
          line.append(button('确认同一网点', () => act('follow', hit.id)),
            button('不是此网点', () => act('exclude', hit.id)));
        } else line.append(el('small', '', watch ? '关注状态已更新' : '已取消关注'));
      }
      card.append(line);
    }
    const actions = el('div', 'office-change-actions');
    if (batch.id && row.watches.length) {
      actions.append(unread(row) ? button('标为已读', () => act('read')) : el('span', '', '已读'));
    }
    actions.append(button(row.handled ? '已处理 · 撤回' : '标记已处理', () => act('handle')));
    card.append(actions);
    return card;
  }

  // batch 为空时列出所有已应用的历史。预览支持独立标记，不能推进关注或产生提醒。
  function report({ batch, filter = 'all', close }) {
    const root = el('div', 'office-change-report');
    const choices = [['all', '全部变更'], ['todo', '未处理'], ['review', '待核'], ['watched', '关注变化']];
    if (!batch) choices.push(['unread', '未读关注变化'], ['manage', '管理关注']);
    const tabs = select(choices, '筛选变更');
    tabs.value = filter;
    const toolbar = el('div', 'office-change-actions');
    const list = el('div');
    const summary = el('span');
    const size = 25;
    let page = 0;
    const go = offset => {
      page += offset;
      draw();
      const scroller = root.closest('.rm-body');
      if (scroller) scroller.scrollTop = 0;
    };
    const prev = button('上一页', () => go(-1));
    const next = button('下一页', () => go(1));
    toolbar.append(tabs, summary, prev, next);
    tabs.addEventListener('change', () => go(-page));
    const preview = batch && !batch.id;
    const hint = el('p');
    const reportHint = preview
      ? '待确认方案 · 标记仅对本次方案有效。确认更新 base 后，内容相同的标记会保留，并生成关注提醒。'
      : '已应用变更 · 标记处理不会修改收藏或愿望。待核网点需确认身份后才会更新关注对象。';
    root.append(toolbar, hint, list);

    function draw() {
      const data = OfficeChanges.state();
      const manage = tabs.value === 'manage';
      hint.textContent = manage
        ? '按来源分别关注网点。取消关注会停止后续提醒，历史变化仍可在「关注变化」中查看。'
        : reportHint;
      const entries = [];
      if (manage) {
        entries.push(...data.watches);
      } else {
        const batches = batch ? [data.batches.find(b => b.id === batch.id) || batch] : data.batches;
        for (const b of batches) {
          b.rows.forEach((row, i) => {
            if (tabs.value === 'todo' && row.handled) return;
            if (tabs.value === 'review' && !needsReview(row, b, data)) return;
            if (tabs.value === 'watched' && !row.watches.length) return;
            if (tabs.value === 'unread' && !unread(row)) return;
            entries.push({ batch: b, index: i });
          });
        }
      }
      const pages = Math.max(1, Math.ceil(entries.length / size));
      page = Math.min(Math.max(0, page), pages - 1);
      summary.textContent = '共 ' + entries.length + ' 条 · ' + (page + 1) + ' / ' + pages + ' 页';
      prev.disabled = !page;
      next.disabled = page + 1 >= pages;
      list.replaceChildren();
      if (!entries.length) list.append(el('p', '', manage ? '还没有关注的网点。可在网点详情中添加。' : '没有符合条件的变更。'));
      for (const entry of entries.slice(page * size, (page + 1) * size)) {
        if (manage) {
          const card = el('article', 'office-change-card');
          card.append(valueLine(entry.po.source.toUpperCase(), describe(entry.po)),
            watchEditor(entry.po, entry, draw));
          list.append(card);
        } else {
          list.append(changeCard(entry.batch, entry.index, data, draw, close));
        }
      }
    }
    draw();
    return root;
  }

  window.addEventListener('postmark-office-changes', updateCounts);
  updateCounts();
  return { watchEditor, report };
})();
