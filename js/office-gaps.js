/**
 * 收藏查缺。网点覆盖沿用分布图的日戳口径，逐种收藏只认实际记录。
 * 手工考证独立于参考库和收藏，不随参考库刷新覆盖。
 */
const OfficeGaps = (() => {
  'use strict';

  const kinds = Object.keys(WishStore.TARGET_LABEL);
  const labels = { collected: '已收集', missing: '确认存在但未收集', absent: '确认没有', unknown: '存在情况未知' };
  const KEY = 'postmark_office_gap_notes';

  // 邮编会更正，不把它纳入考证键。港澳台沿用参考库的省 + 局名口径。
  function officeKey(po) {
    return WishStore.officeKey(po.regionOffice ? { province: po.province, name: po.name } : po);
  }

  function readNotes() {
    const raw = PostmarkDB.getPref(KEY);
    if (!raw) return {};
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('无法读取查缺依据');
    return data;
  }

  async function saveNote(po, field, value) {
    const apply = () => {
      const notes = readNotes();
      const key = officeKey(po);
      const entry = { ...notes[key] };
      if (value) entry[field] = value;
      else delete entry[field];
      if (Object.keys(entry).length) notes[key] = entry;
      else delete notes[key];
      PostmarkDB.setPref(KEY, JSON.stringify(notes));
    };
    if (PostmarkDB.isDb()) await PostmarkDB.commitBatch(apply);
    else apply();
  }

  // 各表只读一次。直接逐行调用 OfficeLinks.associations 会为每个参考网点重读所有表。
  function evidenceIndex() {
    const records = RecordStore.getAll();
    const collected = OfficeRefs.collectedIndex(records);
    const offices = OfficeLinks.getAll();
    const byId = new Map(offices.map(o => [o.id, o]));
    const officesByCode = new Map(offices.filter(o => o.code).map(o => [o.code, o]));
    const byCode = new Map();
    const bySource = new Map();
    const snapshots = [];
    const add = (index, key, item) => {
      if (!key) return;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(item);
    };

    function link(item, kind, text) {
      if (!kinds.includes(kind)) return;
      const office = byId.get(item.officeId) || officesByCode.get(item.officeCode);
      const code = String(office?.code || item.officeCode || '').trim();
      const evidence = { kind, text };
      const name = office?.name || item.officeName || item.printOffice;
      const province = office?.province || item.province;
      if (/^\d{8}$/.test(code)) add(byCode, code, evidence);
      if (!office && !code) add(bySource, item.sourceRecordId, evidence);
      if (name && province) {
        snapshots.push({
          province, postOffice: name, city: office?.city || item.city,
          district: office?.district || item.district, evidence,
        });
      }
    }

    MeterStore.getAll().forEach(m => link(m, 'meter',
      ['邮资机戳', m.printOffice, m.meterNo, m.printDate, m.id].filter(Boolean).join(' · ')));
    ScenicStore.getAll().forEach(s => link(s, s.kind,
      [WishStore.TARGET_LABEL[s.kind], s.name, s.cancelDate, s.id].filter(Boolean).join(' · ')));
    const linkedOffices = OfficeRefs.collectedIndex(snapshots);

    return po => {
      const hits = collected.find(po);
      const sources = Object.fromEntries(kinds.map(k => [k, []]));
      const linked = new Set(linkedOffices.find(po).map(r => r.evidence));
      hits.forEach(r => {
        const kind = r.status === 'delivery' ? 'delivery' : 'ordinary';
        sources[kind].push([r.postOffice, r.cancelDate || '日期未填', r.institutionCode, r.id].filter(Boolean).join(' · '));
        const code = String(r.institutionCode || '').trim();
        if (!r.instCodePending) (byCode.get(code) || []).forEach(e => linked.add(e));
        (bySource.get(r.id) || []).forEach(e => linked.add(e));
      });
      linked.forEach(e => sources[e.kind].push(e.text));
      return { records: hits, sources };
    };
  }

  function build(offices) {
    const evidenceFor = evidenceIndex();
    const wishes = WishStore.officeIndex();
    const notes = readNotes();
    return offices.map(po => {
      const note = notes[officeKey(po)] || {};
      const { records, sources } = evidenceFor(po);
      const states = {};
      for (const kind of kinds) {
        const manual = note[kind]?.state;
        states[kind] = sources[kind].length ? 'collected'
          : manual === 'missing' || manual === 'absent' ? manual : 'unknown';
      }
      return {
        po, note, records, sources, states, wishes: wishes.find(po),
        missing: kinds.filter(k => states[k] === 'missing'),
      };
    });
  }

  function wishText(w) {
    return [WishStore.STATUS_LABEL[w.status], WishStore.requestText(w)].filter(Boolean).join(' · ');
  }

  function basis(row, kind) {
    const note = row.note[kind];
    const lines = row.sources[kind].slice();
    if (note) {
      const label = note.state === 'missing' ? '确认存在' : labels[note.state] || labels.unknown;
      lines.push(['人工记录', label, note.text, note.date].filter(Boolean).join(' · '));
    }
    return lines;
  }

  // 空数组表示不指定戳种的网点级愿望，null 表示没有能新增的目标。
  function targets(row, mode, kind) {
    if (row.note.declined) return null;
    if (mode !== 'office' && row.missing.length) {
      const wanted = row.missing.filter(k => !kind || k === kind);
      const remaining = WishStore.remainingTargets(row.wishes, wanted);
      return remaining.length ? remaining : null;
    }
    return mode !== 'kind' && !row.records.length && !row.wishes.length ? [] : null;
  }

  return { kinds, labels, build, basis, targets, saveNote, wishText };
})();
