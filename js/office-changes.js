/**
 * 同源对比的个人影响报告。预览只在当前会话中使用，确认写入 base 后，
 * 才用实际应用的那份差异推进关注状态并保存与本人有关的行。
 */
const OfficeChanges = (() => {
  'use strict';

  const KEY = 'postmark_office_changes';
  const reasons = ['疑似撤销', '暂停装修', '迁址', '待开业', '特殊收藏价值', '等待新戳'];

  function state() {
    const raw = PostmarkDB.getPref(KEY);
    return raw ? JSON.parse(raw) : { watches: [], batches: [] };
  }

  async function update(edit) {
    function write() {
      const data = state();
      const result = edit(data);
      const raw = JSON.stringify(data);
      PostmarkDB.setPref(KEY, raw);
      if (!PostmarkDB.isDb() && PostmarkDB.getPref(KEY) !== raw) {
        throw new Error('本地空间不足或不可写');
      }
      return result;
    }
    const result = PostmarkDB.isDb() ? await PostmarkDB.commitBatch(write) : write();
    window.dispatchEvent(new CustomEvent('postmark-office-changes'));
    return result;
  }

  function compact(s) {
    return String(s || '').normalize('NFKC').replace(/\s/g, '');
  }

  // 仅状态尾注可无条件忽略。其他括注、机构后缀的差别保留为核对依据。
  function nameOf(po) {
    return PODatabase.cleanOfficeName(compact(po.postOffice || po.name))
      .replace(/(\((暂停营业|假期营业)\))+$/, '');
  }

  function lookupKey(po) {
    const name = nameOf(po).replace(/\([^)]*\)/g, '');
    const core = name.replace(/(邮政营业厅|邮政服务中心|邮政便民服务点|邮政代办所|代办所|邮电支局|邮电所|营业所|邮政支局|邮政所|邮政营业|邮政|支局)$/, '') || name;
    return po.province && core ? compact(po.province) + '|' + core : '';
  }

  function city(po) {
    return PostmarkData.normalizeMunicipalityCity(compact(po.province), compact(po.city));
  }

  // 留下原始市名用于报告，同时复用网点检索的邮编纠错口径。
  function snapshot(source, cols) {
    if (!cols) return null;
    const [province, rawCity, district, name, a, b] = cols;
    const parsed = source === 'post' && PODatabase._parsePostRow(cols);
    return { source, province, rawCity, city: parsed?.city || rawCity, district, name,
      ...(source === 'post' ? { postalCode: a, address: b } : { services: a, detailLink: b }) };
  }

  function fromDetail(po) {
    return snapshot(po.source, [po.province, po.city, po.district, po.name,
      ...(po.source === 'post' ? [po.postalCode, po.address] : [po.services, po.detailLink])
    ].map(v => v || ''));
  }

  function identity(po) {
    return [po.source, compact(po.province), city(po), compact(po.district), nameOf(po)].join('|');
  }

  function sameValue(a, b) {
    return a && b && identity(a) === identity(b) && a.name === b.name &&
      a.address === b.address && a.postalCode === b.postalCode &&
      a.services === b.services && a.detailLink === b.detailLink;
  }

  function findWatch(data, po) {
    const candidates = data.watches.filter(w => identity(w.po) === identity(po));
    const exact = candidates.find(w => sameValue(w.po, po));
    if (exact || candidates.length !== 1) return exact;
    // 同区同名但地址或备案链接不同的网点，不能把另一个网点的关注当成当前关注。
    const other = candidates[0].po;
    if (po.address && other.address && po.address !== other.address) return null;
    if (po.detailLink && other.detailLink && po.detailLink !== other.detailLink) return null;
    return candidates[0];
  }

  function saveWatch(po, id, reason, note) {
    return update(data => {
      if (id) {
        const watch = data.watches.find(w => w.id === id);
        if (!watch) throw new Error('关注已取消，请重新打开详情');
        // 编辑说明不应把上一次确认的状态覆盖成预览库里的状态。
        Object.assign(watch, { reason, note });
      } else {
        const item = fromDetail(po);
        if (findWatch(data, item)) throw new Error('该网点已关注，请重新打开详情');
        const id = 'watch_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        data.watches.push({ id, po: item, reason, note, missing: !!po.historical });
      }
    });
  }

  function cancel(id) {
    return update(data => {
      data.watches = data.watches.filter(w => w.id !== id);
    });
  }

  function buildIndex(watches) {
    const index = new Map();
    function add(kind, item, po) {
      const k = lookupKey(po);
      if (!k) return;
      if (!index.has(k)) index.set(k, []);
      index.get(k).push({ kind, item, po });
    }
    for (const r of RecordStore.getAll()) if (r.status !== 'fake') add('record', r, r);
    for (const w of WishStore.getAll()) add('wish', w, w);
    for (const w of watches) add('watch', w, w.po);
    return index;
  }

  // 同名异区不匹配。缺字段时只作线索，不能自动迁移关注。
  function matchSide(po, target) {
    const a = city(po), b = city(target);
    const d = compact(po.district), e = compact(target.district);
    if (d && e && d !== e) return null;
    if (a && b && a !== b && compact(po.rawCity) !== b) return null;
    if (!a || !b || !d || !e) return '区划不完整';
    if (a !== b) return '市名校正后不一致';
    if (nameOf(po) !== nameOf(target)) return '仅名称主干相同';
    return '';
  }

  function status(po) {
    if (!po) return '';
    if (/\(已?撤销\)/.test(compact(po.name))) return '撤销';
    if (/\((暂停|暂停营业|停业|假期暂停|装修中|临时停业|停用|歇业)\)/.test(compact(po.name))) return '暂停';
    if (/\(假期营业\)/.test(compact(po.name))) return '假期营业';
    return '正常';
  }

  function labels(before, after, categories, watches) {
    if (!after) return ['疑似撤下'];
    const tags = (categories || []).filter(s => !s.startsWith('⚠') && s !== '营业状态变化');
    const now = status(after);
    if (!before && now !== '撤销') {
      tags.unshift(watches.some(w => w.missing || status(w.previous) === '撤销') ? '重新出现' : '新增');
    }
    if (now !== '正常') tags.unshift(now);
    else if (status(before) === '暂停') tags.unshift('复业');
    else if (status(before) && status(before) !== now) tags.unshift('营业状态变化');
    return tags.length ? tags : ['营业状态变化'];
  }

  function matchRow(diff, index) {
    const { source, prefix, level, categories } = diff;
    const before = snapshot(source, diff.before);
    const after = snapshot(source, diff.after);
    const hits = new Map();
    for (const po of [before, after]) {
      if (!po) continue;
      for (const target of index.get(lookupKey(po)) || []) {
        if (target.kind === 'watch' && target.po.source !== source) continue;
        const reason = matchSide(po, target.po);
        if (reason === null) continue;
        if (!hits.has(target) || !reason) hits.set(target, reason);
      }
    }
    if (!hits.size) return null;
    const review = new Set();
    if (diff.ambiguous) review.add('同区重名');
    if ([before, after].some(po => po && (!po.province || !po.city || !po.district || !nameOf(po)))) {
      review.add('网点信息不完整');
    }
    if (level === 'suspected') review.add('名称相似配对');
    if (level === 'postcode') review.add('按邮编配对');
    if (categories?.some(s => s.startsWith('⚠'))) review.add('多项同时变化');
    const links = [], watches = [], codes = new Set();
    for (const [{ kind, item }, reason] of hits) {
      const { id } = item;
      if (kind === 'watch') {
        if (after ? !item.missing && sameValue(item.po, after) : item.missing) continue;
        if (before && !sameValue(item.po, before)) review.add('与上次关注状态不符');
        watches.push({ id, reason: item.reason, previous: item.po, missing: item.missing });
      } else {
        const record = kind === 'record';
        const label = record ? [item.postOffice, item.cancelDate, item.institutionCode]
          : [item.name, WishStore.STATUS_LABEL[item.status]];
        links.push({ kind, id, label: label.filter(Boolean).join(' · ') });
        if (record && !item.instCodePending && /^\d{8}$/.test(item.institutionCode)) codes.add(item.institutionCode);
      }
      if (reason) review.add(reason);
    }
    if (!links.length && !watches.length) return null;
    if (codes.size > 1) review.add('关联了多个机构号');
    if (watches.length > 1) review.add('关联了多个关注');
    return { source, prefix, before, after, labels: labels(before, after, categories, watches),
      links, watches, review: [...review], handled: false, read: false };
  }

  function fingerprint(row) {
    return JSON.stringify([row.prefix, row.before, row.after, row.review, row.links, row.watches]);
  }

  function build(result, watches, preview) {
    if (!result.impactRows?.length) return { at: result.impactAt, rows: [] };
    const index = buildIndex(watches);
    if (!index.size) return { at: result.impactAt, rows: [] };
    const rows = [];
    const byWatch = new Map();
    for (const diff of result.impactRows) {
      const row = matchRow(diff, index);
      if (!row) continue;
      rows.push(row);
      for (const hit of row.watches) {
        if (!byWatch.has(hit.id)) byWatch.set(hit.id, []);
        byWatch.get(hit.id).push(row);
      }
    }
    for (const matches of byWatch.values()) {
      if (matches.length > 1) for (const row of matches) row.review.push('同一关注有多个候选');
    }
    if (preview) {
      const handled = new Map();
      for (const row of preview.rows) {
        const key = fingerprint(row);
        if (!handled.has(key)) handled.set(key, []);
        handled.get(key).push(row.handled);
      }
      for (const row of rows) row.handled = handled.get(fingerprint(row))?.shift() || false;
    }
    return { at: result.impactAt, rows };
  }

  function preview(result) {
    return build(result, state().watches);
  }

  function follow(watch, row) {
    if (row.after) watch.po = row.after;
    watch.missing = !row.after;
    watch.pending = null;
  }

  function appliedBatch(job, plan) {
    return { ...build(job.result, state().watches, plan), id: job.id, receivedAt: Date.now() };
  }

  function saveBatch(batch) {
    return update(data => {
      const saved = data.batches.find(b => b.id === batch.id);
      if (saved) return saved;
      // 重试仍使用更新当时的快照，不能把新关注补进旧报告，也不能倒退已跟进的状态。
      const newer = new Set();
      for (const b of data.batches) {
        if (b.receivedAt < batch.receivedAt) break;
        for (const row of b.rows) for (const hit of row.watches) newer.add(hit.id);
      }
      const watches = new Map(data.watches.map(w => [w.id, w]));
      for (const row of batch.rows) {
        for (const hit of row.watches) {
          const watch = watches.get(hit.id);
          if (!watch || newer.has(hit.id) || !sameValue(watch.po, hit.previous) || watch.missing !== hit.missing) continue;
          if (row.review.length) watch.pending = batch.id;
          else follow(watch, row);
        }
      }
      if (batch.rows.length) {
        data.batches.unshift(batch);
        data.batches.sort((a, b) => b.receivedAt - a.receivedAt);
      }
      return batch;
    });
  }

  function act(batch, index, action, watchId) {
    function edit(data) {
      const row = (batch.id ? data.batches.find(b => b.id === batch.id) : batch)?.rows[index];
      if (!row) throw new Error('找不到这条变更，请重新打开报告');
      if (action === 'handle') row.handled = !row.handled;
      else if (action === 'read') row.read = true;
      else {
        const watch = data.watches.find(w => w.id === watchId);
        const hit = row.watches.find(w => w.id === watchId);
        if (!watch || watch.pending !== batch.id || !hit || hit.decision) {
          throw new Error('该关注已发生变化，请查看最新报告');
        }
        if (action === 'follow') {
          if (row.after && data.watches.some(w => w.id !== watch.id && sameValue(w.po, row.after))) {
            throw new Error('新网点已单独关注，请先在管理关注中核对');
          }
          follow(watch, row);
        }
        hit.decision = action;
        if (row.watches.every(w => w.decision)) row.read = true;
      }
    }
    if (batch.id) return update(edit);
    edit();
  }

  return { state, reasons, fromDetail, findWatch, saveWatch, cancel, preview, appliedBatch, saveBatch, act };
})();
