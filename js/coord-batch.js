/** 网点分布 · 批量补坐标。仅预览 11185 的 GCJ-02 原值，底图换算留给 OfficeMapPage。 */
const CoordBatch = (function () {
  'use strict';

  const $ = id => document.getElementById('cb-' + id);
  const overlay = document.getElementById('coord-batch-overlay');
  const pageSize = 20;
  const compact = v => String(v ?? '').replace(/\s+/g, '');
  const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const note = text => text ? `<span class="cb-note">${esc(text)}</span>` : '';
  let active = null;

  function lookupCode(r) {
    const original = String(r.origInstCode || '').trim();
    if (/^\d{8}$/.test(original)) return original;
    // 已撤销网点免核，仍需排除待核占位号和无效号码。
    const code = String(r.institutionCode || '').trim();
    return !r.instCodePending && /^\d{8}$/.test(code) ? code : '';
  }

  function prepareRow(record, groups) {
    const row = { record, original: JSON.stringify(record), selected: false, code: lookupCode(record) };
    if (!RecordStore.canFillCoords(record)) {
      row.skip = record.status === 'fake' ? '假邮局，请单独定位' : '保留原定位';
      return row;
    }
    if (row.code) row.byCode = InstCheck.groupFor(groups, record, row.code);
    if (compact(record.province) && (compact(record.city) || compact(record.district))
        && compact(record.postOffice).length >= 2) {
      // 网点分布按区县全量匹配，不受默认半径限制（服务端上限 1000 km）。
      row.byName = InstCheck.groupFor(groups, record, '', 1000000);
    }
    if (!row.byCode && !row.byName) row.skip = '缺少可用号码或地区、名称';
    return row;
  }

  function attachGroups(s) {
    // 同一网点同时有可靠号码和待核记录时，可以共享按名称查到的候选。
    // 有号码的记录仍须逐条比对号码，有原始号码时优先按原始号码反查。
    const pendingNames = new Set(s.rows.filter(r => !r.skip && !r.code).map(r => r.byName));
    for (const row of s.rows) {
      if (row.skip) continue;
      const named = row.byName?.result;
      const reusable = ['unique', 'multiple'].includes(named?.kind)
        && named.candidates.some(c => c.code === row.code && option(row, c).coords);
      const shared = !named && pendingNames.has(row.byName) && !row.record.origInstCode;
      row.group = row.byCode || row.byName;
      if ((reusable || shared) && !row.byCode?.result) row.group = row.byName;
      row.group.rows.push(row);
      s.groups.set(row.group.key, row.group);
    }
  }

  function option(row, c) {
    const coords = RecordStore.lookupCoords(c);
    if (!coords) return { reason: '坐标缺失或无效' };
    if (!/^\d{8}$/.test(c.code) || (row.code && row.code !== c.code)) return { reason: '机构号不符' };
    const r = row.record;
    const [province, city, district, name] = [r.province, r.city, r.district, r.postOffice].map(compact);
    const address = compact(c.address);
    const region = OrgCode.regionFromAddress(province, address);
    if ((province && c.province && province !== compact(c.province))
        || (city && region.city && city !== region.city)
        || (district && region.district && district !== region.district)) {
      return { reason: '地区冲突' };
    }
    const matchedArea = (city || district) && address.includes(district || city);
    if (!row.code && !matchedArea) return { reason: '地址无法对应地区' };
    const warnings = [];
    if (!province || !c.province || !matchedArea || (city && !address.includes(city))) warnings.push('请核对地区');
    if (!name || compact(c.name) !== name) warnings.push('名称有差异');
    if (OrgCode.mismatch(c.code, r.postalCode)) warnings.push('机构号前六位与邮编不符');
    if (r.status === 'closed') warnings.push('已撤销，请核对历史位置');
    return { coords, warning: warnings.join('，') };
  }

  function assess(row) {
    if (row.skip) return { kind: 'skip', text: row.skip };
    const result = row.group?.result;
    if (!result) return { kind: 'waiting', text: '待查询' };
    if (!InstCheck.current(result.at)) return { kind: 'unavailable', text: '结果已过期，请重查' };
    if (InstCheck.failed(result)) {
      return { kind: 'failed', text: result.kind === 'throttled' ? '接口限流' : '查询失败' };
    }
    if (result.kind === 'miss') return { kind: 'unavailable', text: '没有匹配网点' };
    if (row.assessed !== result) {
      row.assessed = result;
      row.options = result.candidates.map(c => option(row, c));
      row.chosen = null;
    }
    const options = row.options;
    if (!options.some(o => o.coords)) return { kind: 'unavailable', text: '无可用坐标', options };
    // 多个候选即便只有一个坐标有效也留给用户选择。
    const unique = result.kind === 'unique' && options.length === 1 && !options[0].warning;
    const pick = unique ? 0 : row.chosen;
    return {
      kind: unique ? 'ready' : 'choose', options, pick, coords: options[pick]?.coords,
      text: unique ? '唯一匹配' : (pick != null ? '已选择候选' : result.kind === 'multiple' ? '多个候选，请选择' : '请核对后选择'),
    };
  }

  function renderRow(row, i, locked) {
    const r = row.record;
    const info = assess(row);
    const result = row.group?.result;
    const area = [r.province, r.city, r.district].filter(Boolean).join(' / ');
    const old = [r.longitude, r.latitude].map(v => String(v ?? '').trim() || '—').join(', ');
    const way = row.group?.input.code ? '按号 ' + row.code : '按地区和名称';
    const stamp = result ? `${result.cached ? '缓存' : '查询'} · ${new Date(result.at).toLocaleString('zh-CN', { hour12: false })}` : '';
    const choices = (info.options || []).map((o, n) => {
      const c = result.candidates[n];
      const position = o.coords ? `${o.coords.longitude}, ${o.coords.latitude}` : o.reason;
      const radio = info.kind === 'choose' && o.coords
        ? `<input type="radio" name="cb-choice-${i}" value="${n}" ${info.pick === n ? 'checked' : ''} ${locked ? 'disabled' : ''}>`
        : '';
      return `<label class="cb-candidate">${radio}<span><strong>${esc(position)}</strong>
        ${esc([c.code, c.name].filter(Boolean).join(' · '))}${note(c.address)}
        ${o.warning ? `<span class="maint-warn">${esc(o.warning)}</span>` : ''}</span></label>`;
    }).join('');
    return `<tr data-row="${i}" class="${row.selected ? 'cb-selected' : ''}">
      <td><input type="checkbox" aria-label="回填 ${esc(r.postOffice)} ${esc(r.id)}" ${row.selected ? 'checked' : ''}
        ${locked || (!info.coords && !row.selected) ? 'disabled' : ''}></td>
      <td><strong>${esc(r.postOffice || '未填名称')}</strong>${note(area)}
        ${note(`${r.cancelDate || '日期未填'} · ${r.institutionCode || '无机构号'}${r.instCodePending ? '（待核）' : ''}`)}
        ${note([r.origInstCode && '原始号码 ' + r.origInstCode, r.postalCode && '邮编 ' + r.postalCode].filter(Boolean).join(' · '))}
        ${note('原坐标 ' + old)}${note('ID ' + r.id)}</td>
      <td>${row.skip ? '—' : note(way) + note(stamp) + note(result?.message) + choices}</td>
      <td><div class="${info.kind === 'ready' ? 'cb-ready' : 'cb-result'}">${esc(info.text)}</div>
        <button type="button" class="btn-small" data-locate ${locked ? 'disabled' : ''}>单独定位</button></td>
    </tr>`;
  }

  function availableGroups(s) {
    return [...s.groups.values()].filter(g => g.rows.some(row => !row.skip));
  }

  function render(reset = false) {
    const s = active;
    if (!s) return;
    const locked = !!(s.busy || s.job);
    const groups = availableGroups(s);
    const todo = groups.filter(g => !InstCheck.current(g.result?.at)).length;
    const filter = $('filter').value;
    const list = s.rows.filter(row => !filter || (filter === 'selected' ? row.selected : assess(row).kind === filter));
    const selected = s.rows.filter(row => row.selected).length;
    const pages = Math.max(1, Math.ceil(list.length / pageSize));
    s.page = Math.min(pages, Math.max(1, s.page));
    s.visible = list.slice((s.page - 1) * pageSize, s.page * pageSize);
    const writable = PostmarkDB.isDb();
    $('scope').textContent = `当前地图筛选范围共 ${s.rows.length} 条，${groups.length} 组查询。坐标按经度、纬度显示（GCJ-02）。`
      + (writable ? '仅补空缺，不修改机构号。' : '当前仅可预览或单独定位，批量保存需使用 SQLite。');
    $('run').disabled = locked || !todo;
    $('run').textContent = `查询剩余网点（${todo}）`;
    $('retry').disabled = locked || !groups.some(g => InstCheck.failed(g.result));
    $('refresh').disabled = locked || !groups.length;
    $('stop').disabled = !s.job;
    $('prev').disabled = s.page === 1;
    $('next').disabled = s.page === pages;
    $('select').disabled = locked || (filter !== '' && filter !== 'ready')
      || !list.some(row => !row.selected && assess(row).kind === 'ready');
    $('clear').disabled = locked || !selected;
    $('save').disabled = locked || !selected || !writable;
    $('save').textContent = `确认回填（${selected}）`;
    $('close').disabled = $('cancel').disabled = !!s.saving;
    $('count').textContent = `共 ${list.length} 条 · 第 ${s.page} / ${pages} 页`;
    $('rows').innerHTML = s.visible.map((row, i) => renderRow(row, i, locked)).join('')
      || '<tr><td colspan="4">当前条件下没有记录</td></tr>';
    if (reset) $('results').scrollTop = 0;
  }

  function cacheError(s) {
    if (s === active) $('cache').textContent = '本地缓存不可用，仍可联网查询。';
  }

  async function open(records) {
    if (active) return;
    const lookups = new Map();
    const rows = records.map(r => prepareRow(r, lookups));
    const s = active = { rows, groups: new Map(), page: 1, busy: true, life: new AbortController() };
    $('filter').value = $('cache').textContent = '';
    $('bar').hidden = true;
    $('status').textContent = '正在读取本地核验结果…';
    overlay.classList.add('active');
    render(true);
    $('close').focus();
    try { await InstCheck.loadCache(lookups, s.life.signal); } catch (e) { cacheError(s); }
    if (active !== s) return;
    attachGroups(s);
    s.busy = false;
    const cached = availableGroups(s).filter(g => g.result).length;
    $('status').textContent = `已复用 ${cached} 组近 7 天的核验结果。点击查询才会请求 11185。`;
    render();
  }

  function close() {
    const s = active;
    if (!s) return false;
    if (s.saving) return true;
    active = null;
    s.life.abort();
    s.job?.abort();
    overlay.classList.remove('active');
    $('rows').replaceChildren();
    return true;
  }

  function stop() {
    const s = active;
    if (!s?.job) return;
    s.job.abort();
    s.job = null;
    $('status').textContent = '查询已取消，已完成的候选仍可核对。没有写入坐标。';
    render();
  }

  async function query(mode) {
    const s = active;
    if (!s || s.busy || s.job) return;
    const groups = availableGroups(s).filter(g => mode === 'all' || (mode === 'retry'
      ? InstCheck.failed(g.result) : !InstCheck.current(g.result?.at)));
    if (!groups.length) return;
    if (mode === 'all' && !await Dialog.confirm(`重新查询全部 ${groups.length} 组网点？已重查的候选和勾选将被重置。`)) return;
    if (active !== s || s.job) return;
    const job = s.job = new AbortController();
    $('bar').hidden = false;
    const progress = (done, text) => {
      if (job.signal.aborted || s.job !== job) return;
      $('bar').firstElementChild.style.width = (100 * done / groups.length) + '%';
      $('status').textContent = `${done} / ${groups.length} 组 · ${text}`;
      render();
    };
    try {
      await InstCheck.query(groups, job.signal, progress, () => {
        if (!job.signal.aborted) cacheError(s);
      });
    } catch (e) {
      if (!job.signal.aborted) $('status').textContent = '查询中断，' + e.message;
    } finally {
      if (active === s && s.job === job) {
        s.job = null;
        render();
      }
    }
  }

  function plan(s, rows, records) {
    if (active !== s) throw new Error('预览已关闭');
    const live = new Map(records.map(r => [r.id, r]));
    const changes = new Map();
    for (const row of rows) {
      const r = live.get(row.record.id);
      const info = assess(row);
      if (!row.selected || !info.coords || !RecordStore.canFillCoords(r) || JSON.stringify(r) !== row.original) {
        throw new Error(`${row.record.postOffice || row.record.id} 的记录或候选已变化，请重新核对。`);
      }
      changes.set(r.id, { ...info.coords, checkedAt: row.group.result.at });
    }
    return changes;
  }

  async function save() {
    const s = active;
    if (!s || s.busy || s.job) return;
    const selected = s.rows.filter(row => row.selected);
    if (!selected.length) return;
    s.busy = true;
    render();
    try {
      plan(s, selected, RecordStore.getAll());
      const outside = selected.length - s.visible.filter(row => row.selected).length;
      const ok = await Dialog.confirm(`确认回填 ${selected.length} 条记录的 11185 坐标？${outside ? '其中 ' + outside + ' 条不在当前页。' : ''}\n机构号和待核标记保持不变。`);
      if (!ok || active !== s) return;
      s.saving = true;
      $('status').textContent = '正在保存坐标…';
      render();
      const count = await RecordStore.confirmMissingCoords(records => plan(s, selected, records));
      s.saving = false;
      close();
      window.showToast?.(`已为 ${count} 条记录补齐坐标`, 'success');
    } catch (e) {
      if (active === s) {
        $('status').textContent = '请检查记录和候选后重试。';
        await Dialog.alert('未能确认回填，' + e.message);
      }
    } finally {
      if (active === s) {
        s.busy = s.saving = false;
        render();
      }
    }
  }

  $('rows').onchange = e => {
    if (!active || active.busy || active.job) return;
    const row = active.visible[Number(e.target.closest('tr').dataset.row)];
    if (e.target.type === 'radio') {
      row.chosen = Number(e.target.value);
      row.selected = false;
    } else if (e.target.type === 'checkbox') row.selected = e.target.checked;
    render();
  };
  $('rows').onclick = e => {
    if (!active || active.busy || active.job || !e.target.closest('[data-locate]')) return;
    const row = active.visible[Number(e.target.closest('tr').dataset.row)];
    if (!CoordDialog.open(row.record.id)) Dialog.alert('记录已不存在，请重新打开批量补坐标。');
  };
  $('filter').onchange = () => { active.page = 1; render(true); };
  $('prev').onclick = () => { active.page--; render(true); };
  $('next').onclick = () => { active.page++; render(true); };
  $('select').onclick = () => {
    for (const row of active.rows) {
      if (assess(row).kind === 'ready') row.selected = true;
    }
    render();
  };
  $('clear').onclick = () => {
    active.rows.forEach(row => { row.selected = false; });
    render();
  };
  $('run').onclick = () => query('new');
  $('retry').onclick = () => query('retry');
  $('refresh').onclick = () => query('all');
  $('stop').onclick = stop;
  $('close').onclick = $('cancel').onclick = close;
  $('save').onclick = save;
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

  RecordStore.onChange(() => {
    const s = active;
    if (!s || s.saving) return;
    const live = new Map(RecordStore.getAll().map(r => [r.id, r]));
    for (const row of s.rows) {
      const current = live.get(row.record.id);
      if (JSON.stringify(current) === row.original) continue;
      row.selected = false;
      row.skip = RecordStore.getCoords(current) ? '已单独定位' : '记录已变化，请重新打开';
      if (current) row.record = current;
    }
    render();
  });

  return { open, close, isOpen: () => !!active };
})();
