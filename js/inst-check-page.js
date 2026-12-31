/** 数据安全 · 机构号核验。查询、读入 CSV 均只生成候选，勾选后另行确认。 */
const InstCheckPage = (function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const labels = {
    waiting: '未查询', unique: '唯一命中', multiple: '多个候选', miss: '无匹配',
    throttled: '限流', failed: '网络或接口失败',
  };
  const pageSize = 20;
  let active = null;

  function esc(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function time(value) {
    return new Date(value).toLocaleString('zh-CN', { hour12: false });
  }
  function location(r) {
    return [r.province, r.city, r.district].filter(Boolean).join(' / ');
  }
  function note(text, style = '') {
    return text ? `<div class="ic-note ${style}">${esc(text)}</div>` : '';
  }
  function results(row, index, locked) {
    const result = row.group.result;
    const type = result?.kind || 'waiting';
    const title = `<strong class="ic-${type}">${labels[type]}</strong>`;
    const stamp = result ? note(`${result.cached ? '本地缓存' : '本次核验'} · ${time(result.at)}`) : '';
    const details = result ? note(result.message) + note(result.tried && '检索词 · ' + result.tried) : '';
    function option(c, key) {
      const label = `${c.code || '无机构号'} · ${c.name || '未填名称'}`;
      const evidence = key === 'csv' ? 'CSV 人工校正 · ' + time(c.at) : [c.province, c.address].filter(Boolean).join(' / ');
      if (type === 'miss' && key !== 'csv') return note(label + ' · ' + evidence);
      return `<label class="ic-option">
        <input type="radio" name="ic-pick-${index}" value="${key}" ${row.pick === key ? 'checked' : ''} ${locked ? 'disabled' : ''}>
        <span>${esc(label)}${note(evidence)}</span></label>`;
    }
    return title + stamp + details + (row.csv ? option(row.csv, 'csv') : '')
      + (result?.candidates || []).map((c, n) => option(c, String(n))).join('');
  }

  function item(row, i, locked) {
    const r = row.record;
    const check = InstCheck.inspect(row, active.index);
    const disabled = locked || (!row.selected && !check.allowed);
    return `<tr data-row="${i}" class="${row.selected ? 'ic-selected' : ''}">
      <td><input type="checkbox" aria-label="写入 ${esc(r.postOffice)} ${esc(r.id)}" ${row.selected ? 'checked' : ''} ${disabled ? 'disabled' : ''}></td>
      <td><strong>${esc(r.postOffice || '未填名称')}</strong>
        ${note(location(r))}${note(`盖销 ${r.cancelDate || '未填'} · ID ${r.id}`)}
        ${note(`邮编 ${r.postalCode || '未填'} · 原号 ${r.institutionCode || '空'}`)}
      </td>
      <td>${results(row, i, locked)}</td>
      <td>${check.links.map(text => note(text)).join('')}
        ${check.warnings.map(text => note(text, 'ic-warn')).join('')}
        ${check.reasons.map(text => note('禁止写入 · ' + text, 'ic-error')).join('')}
        ${check.allowed ? `<strong>拟写入 ${esc(check.choice.code)}</strong>` : ''}
      </td></tr>`;
  }

  function logItem({ r, entry }) {
    return `<tr>
      <td>${esc(time(entry.at))}</td>
      <td>${esc(r.postOffice)}${note(location(r))}${note('ID ' + r.id)}</td>
      <td>${esc(entry.before || '空')} → <strong>${esc(entry.code)}</strong>${note('清除待核标记')}</td>
      <td>${esc(entry.source)} · ${esc(time(entry.checkedAt))}${note(entry.name)}${note(entry.address)}
        ${note(Array.isArray(entry.warnings) ? entry.warnings.join('；') : '', 'ic-warn')}</td>
    </tr>`;
  }

  function matches(row, filter, term) {
    const type = row.group.result?.kind || 'waiting';
    if (filter === 'selected' && !row.selected) return false;
    if (filter === 'csv' && !row.csv) return false;
    if (labels[filter] && filter !== type) return false;
    if (!term) return true;
    const r = row.record;
    return [r.id, r.postOffice, location(r), r.institutionCode, r.postalCode, row.csv?.code,
      ...(row.group.result?.candidates || []).map(c => c.code)].join(' ').toLowerCase().includes(term);
  }

  function render(reset = false) {
    const s = active;
    if (!s) return;
    const { rows, groups, log } = s;
    const locked = !!(s.busy || s.job);
    const selected = rows.filter(row => row.selected).length;
    const all = [...groups.values()];
    const todo = all.filter(g => !g.result || !InstCheck.current(g.result.at)).length;
    const retry = all.filter(g => InstCheck.failed(g.result)).length;
    $('ic-tools').hidden = !!log;
    $('ic-range').disabled = locked || !!log;
    $('ic-log').textContent = log ? '返回待核清单' : '变更日志';
    $('ic-log').disabled = locked;
    $('ic-scope').textContent = log ? '全部在库日戳的工作台核验记录，按写入时间倒序'
      : `${s.scope} · 待核 ${rows.length} 条 · ${groups.size} 组查询 · 失败或限流 ${retry} 组`;
    $('ic-run').disabled = locked || !todo;
    $('ic-run').textContent = `查询剩余网点（${todo}）`;
    $('ic-refresh').disabled = locked || !groups.size;
    $('ic-retry').disabled = locked || !retry;
    $('ic-stop').disabled = !s.job;
    $('ic-import').disabled = $('ic-export').disabled = locked || !rows.length;
    $('ic-clear').disabled = locked || !selected;
    $('ic-save').disabled = locked || !selected || !PostmarkDB.isDb();
    $('ic-save').textContent = `确认写入（${selected}）`;

    const filter = $('ic-filter').value;
    const term = $('ic-search').value.trim().toLowerCase();
    const list = log || rows.filter(row => matches(row, filter, term));
    const pages = Math.max(1, Math.ceil(list.length / pageSize));
    s.page = Math.max(1, Math.min(s.page, pages));
    s.visible = list.slice((s.page - 1) * pageSize, s.page * pageSize);
    $('ic-select').disabled = locked || !s.visible.length;
    $('ic-prev').disabled = s.page === 1;
    $('ic-next').disabled = s.page === pages;
    $('ic-count').textContent = `共 ${list.length} 条 · 第 ${s.page} / ${pages} 页`;
    const columns = log ? ['写入时间', '日戳记录', '机构号变更', '核验依据'] : ['写入', '记录与原值', '候选与依据', '关联与冲突'];
    $('ic-head').innerHTML = '<tr>' + columns.map(text => `<th>${text}</th>`).join('') + '</tr>';
    $('ic-body').innerHTML = s.visible.map((row, i) => log ? logItem(row) : item(row, i, locked)).join('')
      || `<tr><td colspan="4" class="ic-empty">${log ? '暂无核验日志' : rows.length ? '没有符合条件的记录' : '当前范围没有待核记录'}</td></tr>`;
    $('ic-scroll').classList.toggle('ic-log', !!log);
    if (reset) $('ic-scroll').scrollTop = 0;
  }

  function cacheError(s) {
    if (active === s) $('ic-cache-note').textContent = '本地缓存不可用或未能保存，请以页面结果为准。';
  }

  async function show(scopes, range = 'all') {
    hide();
    const control = $('ic-range');
    const selected = scopes?.selected?.() || [];
    control.querySelector('[value="selected"]').disabled = !selected.length;
    control.querySelector('[value="filtered"]').disabled = !scopes?.filtered;
    control.value = range;
    const ids = range === 'selected' ? selected : range === 'filtered' ? scopes.filtered()
      : RecordStore.getAll().map(r => r.id);
    const scope = control.selectedOptions[0].textContent;
    const s = active = { ...InstCheck.create(ids), scope, scopes, range, page: 1, busy: true, life: new AbortController() };
    $('ic-state').textContent = '正在读取本地缓存…';
    $('ic-progress').hidden = true;
    $('ic-cache-note').textContent = '';
    $('ic-filter').value = $('ic-search').value = '';
    render(true);
    try { await InstCheck.loadCache(s.groups, s.life.signal); } catch (e) { cacheError(s); }
    if (active !== s) return;
    s.busy = false;
    const count = [...s.groups.values()].filter(g => g.result).length;
    $('ic-state').textContent = `已载入 ${count} 组缓存。点击查询才会向 11185 发送地区和网点名称。`;
    if (!PostmarkDB.isDb()) $('ic-cache-note').textContent = '当前处于本地回退模式，请在 SQLite 模式下写入。';
    render();
  }

  function hide() {
    const s = active;
    if (!s) return false;
    active = null;
    s.life.abort();
    s.job?.abort();
    $('ic-body').replaceChildren();
    return true;
  }

  function cancel() {
    const s = active;
    if (!s?.job) return;
    s.job.abort();
    s.job = null;
    $('ic-state').textContent = '查询已取消。已完成的结果可供核对，未写入日戳记录。';
    render();
  }

  async function run(mode) {
    const s = active;
    if (!s || s.busy || s.job) return;
    const groups = [...s.groups.values()].filter(g => mode === 'all' || (mode === 'retry'
      ? InstCheck.failed(g.result) : !g.result || !InstCheck.current(g.result.at)));
    if (!groups.length) return;
    if (mode === 'all' && !(await Dialog.confirm(
      `将对工作台全部 ${groups.length} 组网点重新查询，替换原查询结果和对应的勾选。CSV 校正候选保留。继续吗？`
    ))) return;
    if (active !== s || s.job) return;
    const job = s.job = new AbortController();
    const bar = $('ic-progress');
    bar.hidden = false;
    bar.setAttribute('aria-valuemax', groups.length);
    const progress = (done, text) => {
      if (s.job !== job || job.signal.aborted) return;
      bar.setAttribute('aria-valuenow', done);
      bar.firstElementChild.style.width = (done * 100 / groups.length) + '%';
      $('ic-state').textContent = `${done} / ${groups.length} 组 · ${text}`;
      render();
    };
    try {
      await InstCheck.query(groups, job.signal, progress, () => {
        if (!job.signal.aborted) cacheError(s);
      });
    } catch (e) {
      if (s.job === job && !job.signal.aborted) $('ic-state').textContent = '查询中断，' + e.message;
    } finally {
      if (active === s && s.job === job) {
        s.job = null;
        render();
      }
    }
  }

  async function loadFile(file) {
    const s = active;
    if (!file || !s || s.busy || s.job) return;
    s.busy = true;
    render();
    try {
      const text = await file.text();
      if (active !== s) return;
      const edits = InstCheck.readCsv(text, s.rows);
      if (!edits.size) throw new Error('没有填写「校正后机构号」的记录');
      // 整份文件解析成功才替换上一份建议，避免上次填过、本次留空的号码继续被勾选。
      for (const row of s.rows) {
        if (row.pick === 'csv') {
          row.pick = row.group.result?.kind === 'unique' ? '0' : '';
          row.selected = false;
        }
        row.csv = null;
      }
      for (const [row, choice] of edits) {
        row.csv = choice;
        row.pick = 'csv';
        row.selected = false;
      }
      $('ic-state').textContent = `读入 ${edits.size} 条 CSV 校正建议。请逐条勾选，校正后邮编和追加备注列不在此处写入。`;
      $('ic-filter').value = 'csv';
      $('ic-search').value = '';
      s.page = 1;
    } catch (e) {
      if (active === s) await Dialog.alert('未读入 CSV，' + e.message);
    } finally {
      if (active === s) {
        s.busy = false;
        render(true);
      }
    }
  }

  async function save() {
    const s = active;
    if (!s || s.busy || s.job) return;
    const selected = s.rows.filter(row => row.selected);
    if (!selected.length) return;
    s.busy = true;
    render();
    try {
      const changes = InstCheck.plan(selected, RecordStore.getAll());
      const warningCount = [...changes.values()].filter(change => change.warnings.length).length;
      const hiddenCount = selected.length - s.visible.filter(row => row.selected).length;
      const ok = await Dialog.confirm([
        `确认更新所选 ${selected.length} 条记录的机构号并清除待核标记？`,
        hiddenCount ? `其中 ${hiddenCount} 条不在当前页。` : '',
        warningCount ? `有 ${warningCount} 条带核对提示，请确认已逐条查看。` : '',
        '原图、坐标、网点登记及关联戳类不会迁移或改名。可在变更日志查看原值。',
      ].filter(Boolean).join('\n'));
      if (!ok || active !== s) return;
      s.saving = true;
      $('ic-state').textContent = '正在保存核验结果与变更日志…';
      const count = await RecordStore.confirmInstCodes(records => {
        if (active !== s) throw new Error('已离开核验工作台');
        const latest = InstCheck.plan(selected, records);
        if (JSON.stringify([...latest]) !== JSON.stringify([...changes])) {
          throw new Error('关联或候选已变化，请重新打开工作台');
        }
        return latest;
      });
      if (active !== s) return;
      const pending = s.rows.filter(row => !row.selected);
      const next = InstCheck.create(pending.map(row => row.record.id));
      const old = new Map(pending.map(row => [row.record.id, row]));
      for (const row of next.rows) {
        const previous = old.get(row.record.id);
        if (previous.original !== row.original) continue;
        row.group.result = previous.group.result;
        row.csv = previous.csv;
        row.pick = previous.pick;
      }
      Object.assign(s, next);
      $('ic-state').textContent = `已写入 ${count} 条记录，可查看变更日志。`;
      $('ic-progress').hidden = true;
      $('ic-filter').value = '';
      window.showToast?.(`已核验 ${count} 条记录`, 'success');
    } catch (e) {
      if (active === s) {
        $('ic-state').textContent = '写入未获确认，请核对提示。';
        await Dialog.alert('未能确认写入，' + e.message);
      }
    } finally {
      if (active === s) {
        s.busy = s.saving = false;
        render();
      }
    }
  }

  $('ic-range').onchange = async e => {
    const s = active;
    if (!s) return;
    const range = e.target.value;
    e.target.value = s.range;
    if (s.busy || s.job || range === s.range) return;
    if (s.rows.some(r => r.csv || r.selected) && !await Dialog.confirm('切换范围将清空勾选和未写入的 CSV 校正建议，继续吗？')) return;
    if (active === s) show(s.scopes, range);
  };
  $('ic-run').onclick = () => run('new');
  $('ic-refresh').onclick = () => run('all');
  $('ic-retry').onclick = () => run('retry');
  $('ic-stop').onclick = cancel;
  $('ic-log').onclick = () => {
    if (active.log) active.log = null;
    else {
      active.log = RecordStore.getAll().flatMap(r => (Array.isArray(r.instCodeLog) ? r.instCodeLog : [])
        .filter(entry => entry?.at).map(entry => ({ r, entry })))
        .sort((a, b) => String(b.entry.at).localeCompare(String(a.entry.at)));
    }
    active.page = 1;
    render(true);
  };
  $('ic-prev').onclick = () => { active.page--; render(true); };
  $('ic-next').onclick = () => { active.page++; render(true); };
  $('ic-search').oninput = $('ic-filter').onchange = () => { active.page = 1; render(true); };
  $('ic-body').onchange = e => {
    if (!active || active.busy || active.job) return;
    const row = active.visible[Number(e.target.closest('tr').dataset.row)];
    if (e.target.type === 'radio') {
      row.pick = e.target.value;
      row.selected = false;
    } else if (e.target.type === 'checkbox') row.selected = e.target.checked;
    render();
  };
  $('ic-select').onclick = () => {
    for (const row of active.visible) {
      const check = InstCheck.inspect(row, active.index);
      if (check.allowed && !check.warnings.length && row.group.result?.kind === 'unique') row.selected = true;
    }
    render();
  };
  $('ic-clear').onclick = () => {
    active.rows.forEach(row => { row.selected = false; });
    render();
  };
  $('ic-save').onclick = save;
  $('ic-export').onclick = () => InstCheck.exportCsv(active.rows);
  $('ic-import').onclick = () => $('ic-file').click();
  $('ic-file').onchange = e => {
    const file = e.target.files[0];
    e.target.value = '';
    loadFile(file);
  };

  for (const store of [RecordStore, OfficeLinks, ImageLinks, MeterStore, ScenicStore]) {
    store.onChange(() => {
      if (!active || active.saving) return;
      show(active.scopes, active.range);
      window.showToast?.('记录或关联已变化，已刷新核验清单，请重新核对', 'info');
    });
  }
  return { show, hide, isVisible: () => !!active };
})();
