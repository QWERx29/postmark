/** 参考库挑选和收藏查缺共用一张表。地图及后续对比报告可单独调用 previewOffices。 */
const WishPicker = (() => {
  'use strict';

  const $ = id => document.getElementById('wp-' + id);
  const PAGE_SIZE = 40;
  const { kinds, labels } = OfficeGaps;
  const kindName = WishStore.TARGET_LABEL;
  const shortState = { collected: '已收集', missing: '待收集', absent: '确认没有', unknown: '未知' };
  const selected = new Set();
  let active = false;
  let busy = false;
  let fromList = false;
  let rows = [];
  let matches = [];
  let page = 0;
  let detail = null;
  let drafts = [];

  function esc(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function region(po) {
    return [...new Set([po.province, po.city, po.district].filter(Boolean))].join(' / ');
  }

  function officeLabel(po) {
    return `<strong>${esc(po.name)}</strong><div class="wp-meta">${esc(region(po))}</div>`;
  }

  function panel(id, title) {
    ['list', 'evidence', 'confirm'].forEach(name => { $(name).hidden = id !== name; });
    $('title').textContent = title;
    $('overlay').classList.add('active');
    active = true;
  }

  function close() {
    if (!active || busy) return;
    active = false;
    $('overlay').classList.remove('active');
    rows = matches = drafts = [];
    selected.clear();
    detail = null;
    $('rows').replaceChildren();
    $('drafts').replaceChildren();
    $('sources').replaceChildren();
  }

  function back() {
    if (!active) return false;
    if (busy) return true;
    if (!fromList || !$('list').hidden) close();
    else {
      panel('list', '收藏查缺清单');
      detail = null;
      drafts = [];
    }
    return true;
  }

  async function run(task) {
    if (busy) return;
    busy = true;
    $('overlay').classList.add('is-busy');
    try { await task(); }
    catch (error) { await Dialog.alert(error.message || String(error)); }
    finally {
      busy = false;
      $('overlay').classList.remove('is-busy');
    }
  }

  function fill(id, names, placeholder) {
    const el = $(id);
    const previous = el.value;
    const values = [...new Set(names.filter(Boolean))];
    el.replaceChildren();
    if (placeholder) el.add(new Option(placeholder, ''));
    values.forEach(name => el.add(new Option(name, name)));
    if (values.includes(previous)) el.value = previous;
    el.disabled = !values.length;
  }

  function fillDistricts() {
    const city = $('city').value;
    fill('district', city ? rows.filter(r => r.po.city === city).map(r => r.po.district) : [], '全部区县');
  }

  function loadProvince() {
    const offices = OfficeRefs.referenceOffices({ province: $('province').value });
    rows = OfficeGaps.build(offices);
    fill('city', offices.map(po => po.city), '全部城市');
    fillDistricts();
    filter(true);
  }

  function open(mode) {
    if (active || busy) return;
    run(async () => {
      await Promise.all([PODatabase.ready(), PostalStore.ready()]);
      const provinces = PODatabase.getDataProvinces().filter(p => p.postCount > 0).map(p => p.name);
      fill('province', provinces.concat(PostalStore.getAll().map(p => p.province)));
      if (!$('province').value) {
        await Dialog.alert('暂无当前网点数据，请先在网点检索页检查参考库。');
        return;
      }
      fromList = true;
      $('mode').value = mode;
      $('kind').value = '';
      $('wished').checked = false;
      $('declined').checked = true;
      $('search').value = '';
      loadProvince();
      panel('list', '收藏查缺清单');
      $('search').focus();
    });
  }

  function filter(reset) {
    if (reset) {
      selected.clear();
      page = 0;
    }
    const mode = $('mode').value;
    $('kind').hidden = mode !== 'kind';
    const kind = mode === 'kind' ? $('kind').value : '';
    const city = $('city').value;
    const district = $('district').value;
    const query = $('search').value.trim().toLowerCase();
    let missing = 0;
    matches = rows.filter(row => {
      const { po, wishes, note } = row;
      if (city && po.city !== city || district && po.district !== district) return false;
      if ($('wished').checked && wishes.length || $('declined').checked && note.declined) return false;
      if (query && ![po.name, po.address, po.postalCode].some(v => v?.toLowerCase().includes(query))) return false;
      if (mode === 'office' && row.records.length) return false;
      const count = kind ? Number(row.missing.includes(kind)) : row.missing.length;
      if (mode === 'kind' && !count) return false;
      missing += count;
      row.targets = OfficeGaps.targets(row, mode, kind);
      return true;
    });
    if (selected.size) {
      const eligible = new Set(matches.filter(r => r.targets).map(r => OfficeRefs.matchKey(r.po)));
      for (const key of selected) if (!eligible.has(key)) selected.delete(key);
    }
    $('count').textContent = `${matches.length} 个网点 · ${missing} 项确认缺戳`;
    const hints = {
      all: '点击戳种查看依据或核定是否存在。有确认缺项时优先补求，其他未收集网点可不指定戳种。',
      office: '仅列没有日戳记录的网点，已在清单中的网点不可重复加入。补求具体戳种请切换到按戳种查缺。',
      kind: '仅列确认存在且未收集的戳种。未知和确认没有均不计入缺项，预览时自动排除已求的戳种。',
    };
    $('hint').textContent = hints[mode] + ' 勾选可跨页，改变筛选会清空勾选。';
    render();
  }

  function currentRows() {
    return matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  }

  function updateSelection() {
    const available = currentRows().filter(r => r.targets);
    const count = available.filter(r => selected.has(OfficeRefs.matchKey(r.po))).length;
    $('page-check').disabled = !available.length;
    $('page-check').checked = count > 0 && count === available.length;
    $('page-check').indeterminate = count > 0 && count !== available.length;
    $('clear').disabled = $('preview').disabled = !selected.size;
    $('preview').textContent = `预览加入愿望（${selected.size}）`;
  }

  function render() {
    const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    page = Math.max(0, Math.min(page, pages - 1));
    $('prev').disabled = page === 0;
    $('next').disabled = page + 1 >= pages;
    $('page').textContent = `${page + 1} / ${pages} 页`;
    $('export').disabled = !matches.length;
    $('empty').hidden = !!matches.length;
    $('empty').textContent = rows.length ? '没有匹配的网点，可调整筛选或取消排除条件。' : '当前省份没有有效网点。';
    $('rows').innerHTML = currentRows().map((row, i) => {
      const { po, records, states, wishes, note, targets } = row;
      const checked = selected.has(OfficeRefs.matchKey(po));
      const button = (field, text, title = '查看依据', state = '') =>
        `<button type="button" class="wp-cell ${state}" data-field="${field}" title="${esc(title)}">${esc(text)}</button>`;
      const statuses = [...new Set(wishes.map(w => WishStore.STATUS_LABEL[w.status]))].join('、');
      const blocked = note.declined ? '请先恢复收集' : wishes.length ? '已有愿望或没有其他缺项' : '没有可补求的目标';
      return `<tr data-row="${i}">
        <td><input type="checkbox" aria-label="选择${esc(po.name)}" title="${targets ? '加入预览' : blocked}"
          ${checked ? 'checked' : ''} ${targets ? '' : 'disabled'}></td>
        <td>${officeLabel(po)}${note.declined ? '<span class="wp-meta">已放弃收集</span>' : ''}</td>
        <td>${esc(po.postalCode || '—')}<div class="wp-meta">${esc(po.address || '待补地址')}</div></td>
        <td>${button('office', records.length ? '已收集' : '未收集', '查看日戳记录', records.length ? 'collected' : '')}</td>
        ${kinds.map(k => `<td>${button(k, shortState[states[k]], kindName[k] + ' · ' + labels[states[k]] + '，点击核定', states[k])}</td>`).join('')}
        <td>${button('wishes', statuses || '未求戳', wishes.map(OfficeGaps.wishText).join('\n') || '查看求戳情况')}</td>
        <td><button type="button" class="btn-small" data-field="map">地图</button>
          <button type="button" class="btn-small" data-field="decline">${note.declined ? '恢复收集' : '放弃收集'}</button></td>
      </tr>`;
    }).join('');
    $('scroll').scrollTop = 0;
    updateSelection();
  }

  function evidence(row, field) {
    const manual = kinds.includes(field);
    const title = manual ? kindName[field] + ' · ' + labels[row.states[field]]
      : field === 'office' ? '网点收藏' : '求戳情况';
    panel('evidence', title);
    detail = { row, field };
    const lines = manual ? OfficeGaps.basis(row, field)
      : field === 'office' ? row.sources.ordinary.concat(row.sources.delivery)
        : row.wishes.map(w => [OfficeGaps.wishText(w), w.sendDate, w.replyDate, w.address].filter(Boolean).join(' · '));
    const hint = manual ? '未找到该戳种的收藏或人工依据，存在情况未知。'
      : field === 'office' ? '按日戳记录匹配，排除假邮局。机戳、风景和文化日戳分别列出。'
        : '未找到同一网点的愿望。';
    $('sources').innerHTML = officeLabel(row.po) + `<p class="wp-meta">${esc(row.po.address || '待补地址')}</p>`
      + (lines.length ? `<ul>${lines.map(line => `<li>${esc(line)}</li>`).join('')}</ul>` : `<p>${hint}</p>`);
    $('manual').hidden = $('save').hidden = !manual;
    if (manual) {
      $('state').value = row.note[field]?.state || 'unknown';
      $('note').value = row.note[field]?.text || '';
    }
    $('evidence').scrollTop = 0;
  }

  function refreshList() {
    const scroll = $('scroll').scrollTop;
    rows = OfficeGaps.build(rows.map(row => row.po));
    filter(false);
    panel('list', '收藏查缺清单');
    $('scroll').scrollTop = scroll;
  }

  async function saveEvidence() {
    const { row, field } = detail;
    const state = $('state').value;
    const text = $('note').value.trim();
    if (!text && state !== 'unknown') {
      await Dialog.alert('请填写确认该戳种存在或没有的依据。');
      $('note').focus();
      return;
    }
    await OfficeGaps.saveNote(row.po, field, text ? { state, text, date: wishToday() } : null);
    refreshList();
  }

  async function toggleDeclined(row) {
    if (!row.note.declined && !(await Dialog.confirm(
      `放弃收集「${row.po.name}」？原有收藏和愿望会保留。取消勾选「排除放弃收集」后可恢复。`
    ))) return;
    await OfficeGaps.saveNote(row.po, 'declined', !row.note.declined);
    refreshList();
  }

  async function exportTable() {
    if (!matches.length) return;
    const format = await Dialog.choice(`导出当前筛选的全部 ${matches.length} 个网点及各戳种依据`, [
      { value: 'xlsx', label: 'Excel (.xlsx)', primary: true },
      { value: 'csv', label: 'CSV (.csv)' },
      { value: 'cancel', label: '取消' },
    ]);
    if (!['csv', 'xlsx'].includes(format)) return;
    const headers = ['省份', '市', '区县', '网点', '邮编', '地址', '网点收藏', ...Object.values(kindName),
      '求戳状态及内容', '放弃收集', ...kinds.map(k => kindName[k] + '依据')];
    const data = matches.map(row => {
      const { po, states } = row;
      return [po.province, po.city, po.district, po.name, po.postalCode, po.address,
        row.records.length ? '已收集' : '未收集', ...kinds.map(k => labels[states[k]]),
        row.wishes.map(OfficeGaps.wishText).join('\n') || '未求戳', row.note.declined ? '是' : '否',
        ...kinds.map(k => OfficeGaps.basis(row, k).join('\n'))];
    });
    const name = '收藏查缺表-' + ExportUtils.fileDate();
    if (format === 'xlsx') await ExportUtils.downloadXlsx(name + '.xlsx', '收藏查缺表', headers, data);
    else await ExportUtils.downloadCsv(name + '.csv', headers, data);
  }

  function locate(row) {
    const keys = [...selected];
    const oldPage = page;
    const top = $('scroll').scrollTop;
    const onReturn = () => {
      fromList = true;
      loadProvince();
      page = oldPage;
      keys.forEach(key => selected.add(key));
      filter(false);
      panel('list', '收藏查缺清单');
      $('scroll').scrollTop = top;
    };
    close();
    window.dispatchEvent(new CustomEvent('postmark-locate-office', { detail: { po: row.po, onReturn } }));
  }

  // 草稿只存本次选择，退回或关闭时不会创建愿望。按戳种可再删减本次所求。
  function preview(chosen) {
    drafts = chosen.filter(r => r.targets).map(row => ({
      po: row.po, kinds: row.targets, wishes: row.wishes,
    }));
    if (!drafts.length) {
      Dialog.alert('没有可新增的目标。请检查是否已收集、放弃收集或已有相同愿望。');
      return;
    }
    panel('confirm', '预览加入愿望');
    const missing = drafts.filter(d => !d.po.address?.trim()).length;
    $('summary').textContent = `可加入 ${drafts.length} 个网点，已跳过 ${chosen.length - drafts.length} 个。每个网点创建一条待寄愿望。`
      + (missing ? `其中 ${missing} 个缺少地址，请补充或取消勾选。` : '');
    $('drafts').innerHTML = drafts.map(({ po, kinds, wishes }) => {
      const wanted = kinds.map(k =>
        `<label class="crawler-check"><input type="checkbox" value="${k}" checked> ${kindName[k]}</label>`).join('');
      return `<tr>
        <td><input type="checkbox" class="wp-include" checked aria-label="加入${esc(po.name)}"></td>
        <td>${officeLabel(po)}</td>
        <td>${wanted || '网点求戳（不指定戳种）'}
          ${wishes.map(w => `<div class="wp-meta">已有愿望 · ${esc(OfficeGaps.wishText(w))}</div>`).join('')}</td>
        <td>${esc(po.postalCode || '—')}</td>
        <td><input type="text" class="form-input" value="${esc(po.address)}" placeholder="请补充详细地址" aria-label="${esc(po.name)}的地址"></td>
      </tr>`;
    }).join('');
    $('drafts').closest('.wp-scroll').scrollTop = 0;
    updatePreview();
  }

  function updatePreview() {
    const count = $('drafts').querySelectorAll('.wp-include:checked').length;
    $('submit').textContent = `确认加入 ${count} 条愿望`;
    $('submit').disabled = !count;
  }

  async function submit() {
    const choices = [];
    for (const [i, tr] of Array.from($('drafts').rows).entries()) {
      if (!tr.querySelector('.wp-include').checked) continue;
      const draft = drafts[i];
      const address = tr.querySelector('.form-input');
      const kinds = Array.from(tr.querySelectorAll('label input:checked'), box => box.value);
      if (!address.value.trim()) {
        await Dialog.alert(`请为「${draft.po.name}」补充详细地址，或取消勾选该网点。`);
        address.focus();
        return;
      }
      if (draft.kinds.length && !kinds.length) {
        await Dialog.alert(`请为「${draft.po.name}」选择至少一种戳，或取消勾选该网点。`);
        tr.querySelector('label input').focus();
        return;
      }
      choices.push({ po: draft.po, kinds, address: address.value.trim() });
    }
    if (!choices.length) return;

    const added = await WishStore.addOfficeTargets(() => {
      const latest = OfficeGaps.build(choices.map(choice => choice.po));
      return choices.flatMap((choice, i) => {
        const row = latest[i];
        if (row.note.declined) return [];
        if (!choice.kinds.length) return row.records.length ? [] : [choice];
        const kinds = choice.kinds.filter(k => row.states[k] === 'missing');
        return kinds.length ? [{ ...choice, kinds }] : [];
      });
    });
    const message = `已加入 ${added.length} 条待寄愿望，跳过 ${choices.length - added.length} 条`;
    if (fromList) {
      selected.clear();
      refreshList();
    } else {
      active = false;
      $('overlay').classList.remove('active');
    }
    drafts = [];
    $('drafts').replaceChildren();
    window.showToast(message, added.length ? 'success' : 'info');
  }

  function previewOffices(offices) {
    if (busy || active) return;
    fromList = false;
    run(() => {
      const current = OfficeGaps.build(offices);
      current.forEach(row => { row.targets = OfficeGaps.targets(row, 'office'); });
      preview(current);
    });
  }

  $('kind').add(new Option('全部缺项', ''));
  kinds.forEach(k => $('kind').add(new Option(kindName[k], k)));
  $('close').addEventListener('click', close);
  $('overlay').addEventListener('click', e => { if (e.target === $('overlay')) back(); });
  $('evidence-back').addEventListener('click', back);
  $('cancel').addEventListener('click', back);
  $('save').addEventListener('click', () => run(saveEvidence));
  $('export').addEventListener('click', () => run(exportTable));
  $('preview').addEventListener('click', () => preview(matches.filter(r => selected.has(OfficeRefs.matchKey(r.po)))));
  $('drafts').addEventListener('change', updatePreview);
  $('submit').addEventListener('click', () => run(submit));
  $('prev').addEventListener('click', () => { page--; render(); });
  $('next').addEventListener('click', () => { page++; render(); });
  $('clear').addEventListener('click', () => { selected.clear(); render(); });
  $('province').addEventListener('change', () => {
    $('city').value = $('district').value = '';
    run(loadProvince);
  });
  $('city').addEventListener('change', () => {
    $('district').value = '';
    fillDistricts();
    filter(true);
  });
  ['district', 'mode', 'kind', 'wished', 'declined'].forEach(id => {
    $(id).addEventListener('change', () => filter(true));
  });
  $('search').addEventListener('input', () => filter(true));
  $('rows').addEventListener('click', e => {
    const button = e.target.closest('[data-field]');
    if (!button || busy) return;
    const row = currentRows()[Number(button.closest('tr').dataset.row)];
    const field = button.dataset.field;
    if (field === 'map') locate(row);
    else if (field === 'decline') run(() => toggleDeclined(row));
    else evidence(row, field);
  });
  function select(row, checked) {
    const key = OfficeRefs.matchKey(row.po);
    if (checked) selected.add(key);
    else selected.delete(key);
  }
  $('page-check').addEventListener('change', e => {
    currentRows().filter(r => r.targets).forEach(row => select(row, e.target.checked));
    render();
  });
  $('rows').addEventListener('change', e => {
    select(currentRows()[Number(e.target.closest('tr').dataset.row)], e.target.checked);
    updateSelection();
  });

  return { open, previewOffices, back };
})();
