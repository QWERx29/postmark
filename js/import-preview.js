/** 日戳记录导入。文件行按原顺序推演，筛选和翻页只改变显示范围。 */
const ImportPreview = (function () {
  'use strict';

  const $ = id => document.getElementById('ri-' + id);
  const overlay = document.getElementById('import-preview-overlay');
  const pageSize = 25;
  const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const note = text => text ? `<div class="ri-note">${esc(text)}</div>` : '';
  const warning = text => text ? `<div class="maint-warn">${esc(text)}</div>` : '';
  const labels = {
    id: 'ID', province: '省', city: '市', district: '区县', postOffice: '邮局名称',
    postalCode: '邮编', institutionCode: '机构号', instCodePending: '机构号待核', status: '状态',
    cancelDate: '盖销日期', stamps: '日戳', stampNumbers: '戳号', material: '材质',
    scenicNames: '风景日戳', hasScenicPostmark: '有风景日戳', hasPostageMeter: '有邮资机',
    meterModel: '邮资机型号', meterNo: '邮资机编号', meterHeader: '表头', meterLowerRing: '下环',
    photos: '图片路径', photoKinds: '图片戳种', photoStopped: '停用图片', notes: '备注',
    createdAt: '录入时间', origInstCode: '原始号码', latitude: '纬度', longitude: '经度',
    coordSource: '定位来源', coordCheckedAt: '坐标核验时间', wishId: '愿望 ID',
  };
  const statuses = { open: '营业', closed: '已撤销', themed: '主题邮局', temporary: '临时邮局', delivery: '投递部', fake: '假邮局' };
  let active = null;

  function field(key, v) {
    if (v == null || v === '') return '空';
    if (key === 'status' && Object.hasOwn(statuses, v)) return statuses[v];
    if (key === 'stamps' && Array.isArray(v)) return v.map(stamp =>
      typeof stamp === 'object' && stamp ? [stamp.number || '无戳号', stamp.material].filter(Boolean).join(' / ') : String(stamp)
    ).join('、') || '无';
    if (typeof v === 'boolean') return v ? '是' : '否';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }

  function details(record, before, title = before ? '覆盖差异' : '全部字段') {
    const keys = new Set([...Object.keys(record), ...Object.keys(before || {})]);
    const lines = [];
    for (const key of keys) {
      if (before && JSON.stringify(before[key]) === JSON.stringify(record[key])) continue;
      if (Array.isArray(record.stamps) && (!before || Array.isArray(before.stamps))
          && (key === 'stampNumbers' || key === 'material')) continue;
      const label = Object.hasOwn(labels, key) ? labels[key] : key;
      const old = before ? esc(field(key, before[key])) + ' → ' : '';
      lines.push(`<div><b>${esc(label)}</b> ${old}${esc(field(key, record[key]))}</div>`);
    }
    if (!lines.length) return note('字段无变化');
    return `<details${before && lines.length <= 3 ? ' open' : ''}><summary>${title}（${lines.length}）</summary>${lines.join('')}</details>`;
  }

  function describe(s, target) {
    const r = target.record;
    return [target.source == null ? '库内' : '文件第 ' + s.items[target.source].line + ' 行',
      r.postOffice, r.cancelDate || '日期未填', RecordStore.formatStamps(r) || '未填戳号与材质',
      r.institutionCode || '缺机构号', target.origin?.startsWith('db:') ? r.id : ''].filter(Boolean).join(' · ');
  }

  function renderRow(s, row) {
    const i = row.index;
    const item = s.items[i];
    const record = row.record || item.record || {};
    const line = item.line;
    const info = [record.province, record.city, record.district, record.postalCode].filter(Boolean).join(' / ');
    const summary = [record.cancelDate || '日期未填', record.institutionCode || '缺机构号',
      record.institutionCode && record.instCodePending ? '待核号不参与按号查重' : ''].filter(Boolean).join(' · ');
    const input = `<strong>${esc(record.postOffice || '未填名称')}</strong>${note(info)}${note(summary)}
      ${!row.error ? note(RecordStore.formatStamps(record) || '未填戳号与材质') + details(record) : ''}${note(item.lookup)}`;
    const start = `<tr data-index="${i}"><td>${line}${s.format === 'json' ? note('第 ' + (i + 1) + ' 项') : ''}</td><td>${input}</td>`;
    if (row.error) return start + `<td>${warning('无效行 · ' + row.error)}</td><td>不导入</td></tr>`;
    const reasons = [];
    if (row.dbId) reasons.push('库内 ID');
    if (row.dbCode) reasons.push('库内机构号');
    if (row.dbName) reasons.push('库内同地区同名网点');
    if (row.fileId != null) reasons.push(`文件第 ${s.items[row.fileId].line} 行 ID`);
    if (row.fileCode != null) reasons.push(`文件第 ${s.items[row.fileCode].line} 行机构号`);
    if (row.fileName != null) reasons.push(`文件第 ${s.items[row.fileName].line} 行同地区同名网点`);
    const title = row.duplicate ? warning('疑似重复 · ' + (reasons.join('、') || '与前面拟导入的记录匹配')) : '<strong class="ri-new">新增候选</strong>';
    const target = row.target;
    const locked = s.busy || s.job ? 'disabled' : '';
    const option = (key, name, selected, disabled) =>
      `<option value="${esc(key)}" ${selected ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${esc(name)}</option>`;
    const picker = row.targets.length > 1
      ? `<select data-target class="form-select" aria-label="第 ${line} 行对照记录" ${locked}>
          ${option('', '先选择对照记录', !target)}
          ${row.targets.map(t => option(t.key, describe(s, t), target === t)).join('')}</select>` : '';
    const earlier = row.fileId ?? row.fileCode ?? row.fileName;
    const compare = target ? note('对照 · ' + describe(s, target)) + note(row.stampMatch) + details(row.merged, target.record)
      : row.targets.length ? note('有多条候选，选定对照记录后可查看差异并决定是否覆盖。')
      : earlier != null ? note('原文件行已跳过或另存，仅供对照。') + details(record, s.plan.rows[earlier].record, '原文件差异')
      : row.inDb ? note('当前没有可覆盖的重复记录，可作为新记录导入。') : '';
    const pending = item.record.institutionCode && !record.institutionCode ? warning('机构号格式无效，将留空待核') : '';
    return start + `<td>${title}${warning(row.warning)}${pending}
        ${row.codeConflict ? warning('ID 和机构号指向不同记录，请核对对照对象。') : ''}
        ${row.missingDate ? warning('盖销日期不全，请人工判断') : ''}
        ${row.preserveCode ? note('覆盖时保留对照记录的已核实机构号') : ''}
        ${!row.duplicate && row.otherDay ? note('另有不同日期的盖销，可独立导入 · ' + describe(s, row.otherDay)) : ''}
        ${picker}${compare}</td>
      <td><select class="form-select" data-action aria-label="第 ${line} 行处理方式" ${locked}>
        ${row.duplicate || row.missingDate || row.action === 'review' ? option('review', '待选择', row.action === 'review') : ''}
        ${option('skip', '跳过', row.action === 'skip')}
        ${option('new', row.duplicate ? '作为新记录' : '新增', row.action === 'new')}
        ${row.duplicate ? option('overwrite', '覆盖', row.action === 'overwrite', !target) : ''}
      </select>${row.action === 'overwrite' ? warning('保留对照记录 ID') : ''}</td></tr>`;
  }

  function report(p) {
    return [p.unresolved && `待选择 ${p.unresolved} 行`, `新增 ${p.added} 条`, `覆盖库内 ${p.updated} 条`, p.replaced && `文件内替代 ${p.replaced} 行`,
      p.unchanged && `无变化 ${p.unchanged} 行`, `跳过 ${p.skipped} 行`, `无效 ${p.invalid} 行`].filter(Boolean).join('，');
  }

  const pending = row => !row.error && !row.record.institutionCode && RecordStore.needsInstCheck(row.record);

  function matches(row, filter) {
    if (!filter) return true;
    if (filter === 'invalid') return !!row.error;
    if (row.error) return false;
    if (filter === 'pending') return pending(row);
    if (filter === 'new') return !row.duplicate;
    if (filter === 'review') return row.action === 'review';
    if (filter === 'write') return row.action === 'new' || row.action === 'overwrite';
    return !!row[filter];
  }

  function render(reset = false) {
    const s = active;
    if (!s?.plan) return;
    const p = s.plan;
    const locked = !!(s.busy || s.job);
    const filter = $('filter').value;
    const rows = p.rows.filter(row => matches(row, filter));
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    s.page = Math.max(1, Math.min(pages, s.page));
    const visible = rows.slice((s.page - 1) * pageSize, s.page * pageSize);
    const missing = p.rows.filter(row => pending(row) && row.action !== 'skip').length;
    $('scope').textContent = `${s.name} · 共 ${p.total} 行，新增候选 ${p.total - p.duplicates - p.invalid}，疑似重复 ${p.duplicates}（库内 ${p.rows.filter(r => r.inDb).length}，文件内 ${p.rows.filter(r => r.inFile).length}，可重叠），无效 ${p.invalid}。`;
    $('count').textContent = `当前 ${rows.length} 行 · 第 ${s.page} / ${pages} 页`;
    $('prev').disabled = s.page === 1;
    $('next').disabled = s.page === pages;
    $('lookup').textContent = `补查缺失机构号（${missing}）`;
    $('lookup').disabled = locked || !missing;
    $('stop').hidden = !s.job;
    $('reset').disabled = locked || !s.choices.some(Boolean);
    $('save').disabled = locked || !!p.unresolved || !(p.added + p.updated);
    $('save').textContent = p.unresolved ? `待选择（${p.unresolved}）` : '确认导入';
    $('close').disabled = $('cancel').disabled = !!s.saving;
    $('result').textContent = '全部页 · ' + report(p);
    $('rows').innerHTML = visible.map(row => renderRow(s, row)).join('') || '<tr><td colspan="4">当前筛选下没有记录</td></tr>';
    if (reset) $('scroll').scrollTop = 0;
  }

  function options(s) {
    return { choices: s.choices, errors: s.items.map(item => item.error), lookedUp: s.items.map(item => item.matched) };
  }

  function refresh(s) {
    s.plan = RecordStore.planImport(s.items.map(item => item.record), options(s));
    for (const row of s.plan.rows) {
      if (row.warning) s.choices[row.index] = { action: 'review' };
    }
    render();
  }

  async function open(format, file, onSaved) {
    if (active) return;
    const s = active = { name: file.name, format, onSaved, choices: [], page: 1, busy: true };
    $('filter').value = $('scope').textContent = $('count').textContent = $('result').textContent = '';
    $('message').textContent = '正在本机解析文件…';
    $('stop').hidden = true;
    for (const id of ['lookup', 'reset', 'save', 'prev', 'next']) $(id).disabled = true;
    $('close').disabled = $('cancel').disabled = false;
    overlay.classList.add('active');
    $('close').focus();
    try {
      s.items = await RecordImport.read(format, file);
      if (active !== s) return;
      s.snapshot = JSON.stringify(RecordStore.getAll());
      $('message').textContent = '疑似重复或缺日期的行需要逐行选择，可筛选「待选择」集中处理。筛选不改变导入范围，跳过和无效行不参与补查。';
      s.busy = false;
      refresh(s);
      $('scroll').scrollTop = 0;
    } catch (e) {
      if (active !== s) return;
      close();
      await Dialog.alert('读取文件失败，' + e.message);
    }
  }

  function close() {
    if (!active) return false;
    if (active.saving) return true;
    active.job?.abort();
    active = null;
    overlay.classList.remove('active');
    $('rows').replaceChildren();
    return true;
  }

  async function lookup() {
    const s = active;
    if (!s?.plan || s.busy || s.job) return;
    const groups = new Map();
    for (const row of s.plan.rows.filter(pending)) {
      if (row.action === 'skip') continue;
      const group = InstCheck.groupFor(groups, row.record);
      group.indices ??= [];
      group.indices.push(row.index);
    }
    if (!groups.size) return;
    const ok = await Dialog.confirm(`将按地区和名称向 11185 查询全部页拟导入的缺号网点，共 ${groups.size} 组。已撤销网点、临时邮局、假邮局和港澳台网点不参与补查。已跳过和无效的行也会排除。\n仅采用唯一匹配，补齐后重新判重。不会提交导入。`);
    if (!ok || active !== s || s.busy || s.job) return;
    const job = s.job = new AbortController();
    render();
    const all = [...groups.values()];
    let message = '';
    try {
      await InstCheck.query(all, job.signal, (done, text) => {
        if (active === s && !job.signal.aborted) $('message').textContent = `补查 ${done} / ${all.length} 组 · ${text}`;
      }, null, { persist: false });
      if (active !== s || job.signal.aborted) return;
      let matched = 0;
      for (const group of all) {
        const result = group.result;
        if (!result) continue;
        for (const i of group.indices) {
          const item = s.items[i];
          if (result.kind !== 'unique') {
            item.lookup = result.message || (result.kind === 'multiple' ? '多个候选，留空待核' : '未匹配，留空待核');
            continue;
          }
          const c = result.candidates[0];
          const addr = String(c.address || '').replace(/\s+/g, '');
          const { province, city, district } = group.input;
          const region = OrgCode.regionFromAddress(province, addr);
          if ((c.province && c.province !== province) || !addr.includes(district || city)
              || (city && region.city && region.city !== city) || OrgCode.mismatch(c.code, item.record.postalCode)) {
            item.lookup = '候选地区或邮编不符，留空待核';
            continue;
          }
          const rec = { ...item.record, institutionCode: c.code };
          delete rec.instCodePending;
          const coords = RecordStore.lookupCoords(c);
          if (coords && RecordStore.canFillCoords(rec)) {
            Object.assign(rec, coords, { coordSource: 'lookup', coordCheckedAt: new Date(result.at).toISOString() });
          }
          item.record = rec;
          item.matched = true;
          item.lookup = ['11185 补查', c.name, c.address].filter(Boolean).join(' · ');
          matched++;
          // 新号码可能改变重复关系，已补齐的行恢复默认处理，避免沿用旧的覆盖选择。
          delete s.choices[i];
        }
      }
      const failed = all.filter(g => !g.result || InstCheck.failed(g.result)).length;
      message = `已补齐 ${matched} 行并重新判重。${failed ? failed + ' 组失败或未查询，可稍后再补查。' : ''}请核对全部页的处理方式。`;
    } catch (e) {
      message = '补查中断，' + e.message;
    } finally {
      if (active === s && s.job === job) {
        s.job = null;
        $('message').textContent = job.signal.aborted ? '已取消本次补查，预览保持不变。' : message;
        refresh(s);
      }
    }
  }

  async function save() {
    const s = active;
    if (!s?.plan || s.plan.unresolved || s.busy || s.job) return;
    s.busy = true;
    render();
    let result;
    try {
      const ok = await Dialog.confirm(`确认导入全部页的选择？\n${report(s.plan)}。\n覆盖将保留原 ID，图片路径仅作引用，不会复制原图。`);
      if (!ok || active !== s) return;
      s.saving = true;
      $('message').textContent = '正在写入记录…';
      render();
      result = await RecordStore.importRecords(s.items.map(item => item.record), { preview: s.plan, snapshot: s.snapshot });
    } catch (e) {
      $('message').textContent = '未能确认导入，请先检查数据和库中记录。';
      await Dialog.alert('导入失败，' + e.message);
    } finally {
      s.saving = s.busy = false;
      if (active === s && !result) render();
    }
    if (!result) return;
    close();
    s.onSaved();
    await Dialog.alert('导入完成，' + report(result) + '。');
  }

  $('rows').onchange = e => {
    const s = active;
    if (!s || s.busy || s.job) return;
    const i = Number(e.target.closest('tr').dataset.index);
    const row = s.plan.rows[i];
    if (e.target.hasAttribute('data-target')) {
      s.choices[i] = { action: 'review', target: e.target.value };
    } else {
      s.choices[i] = { action: e.target.value, target: row.target?.key };
    }
    refresh(s);
  };
  $('filter').onchange = () => { active.page = 1; render(true); };
  $('prev').onclick = () => { active.page--; render(true); };
  $('next').onclick = () => { active.page++; render(true); };
  $('reset').onclick = () => { active.choices = []; refresh(active); };
  $('lookup').onclick = lookup;
  $('stop').onclick = () => active?.job?.abort();
  $('save').onclick = save;
  $('cancel').onclick = $('close').onclick = close;
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

  return { open, close };
})();
