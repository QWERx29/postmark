/** 机构号核验。按地区和原名共享查询证据，每条藏品独立选择和确认。 */
const InstCheck = (function () {
  'use strict';

  const cachePrefix = 'inst_check_v1_';
  const ttl = 7 * 86400000;
  const clean = v => String(v ?? '').trim();
  const compact = v => clean(v).replace(/\s+/g, '');
  const validCode = v => /^\d{8}$/.test(v);
  const keyOf = r => JSON.stringify([r.province, r.city, r.district, r.postOffice ?? r.name].map(compact));
  const current = at => Number.isFinite(at) && at <= Date.now() && Date.now() - at < ttl;
  const failed = result => ['throttled', 'failed'].includes(result?.kind);

  // 两种核验共用名称缓存。原始号码或已核实号码的反查结果使用独立键。
  function groupFor(groups, record, code = '', radius = 0) {
    const base = keyOf(record);
    const key = code ? 'code:' + code : base + (radius ? '|radius=' + radius : '');
    if (!groups.has(key)) {
      const [province, city, district, name] = code ? [] : JSON.parse(base);
      const input = code ? { code, name: code } : { province, city, district, name };
      if (radius) input.radius = radius;
      groups.set(key, { key, input, result: null, rows: [] });
    }
    return groups.get(key);
  }

  function create(ids) {
    const records = RecordStore.getAll();
    const byId = new Map(records.map(r => [r.id, r]));
    const groups = new Map();
    const rows = [];
    for (const id of new Set(ids)) {
      const record = byId.get(id);
      if (!RecordStore.needsInstCheck(record)) continue;
      const group = groupFor(groups, record);
      const row = { record, original: JSON.stringify(record), group, pick: '', selected: false, csv: null };
      rows.push(row);
      group.rows.push(row);
    }
    return { groups, rows, index: buildIndex(records) };
  }

  function setResult(group, result) {
    group.result = result;
    for (const row of group.rows) {
      if (row.pick === 'csv') continue;
      row.pick = result?.kind === 'unique' ? '0' : '';
      row.selected = false;
    }
  }

  // IndexedDB 仅作可重建缓存，网络异常、限流和无效响应不入库。
  async function loadCache(groups, signal) {
    if (!groups.size) return;
    const entries = await IdbKV.entries(cachePrefix);
    if (signal.aborted) return;
    const expired = [];
    for (const [key, result] of entries) {
      if (!current(result?.at) || !['unique', 'multiple', 'miss'].includes(result.kind)
          || !Array.isArray(result.candidates) || result.candidates.some(c => !c || typeof c.code !== 'string')
          || (result.kind === 'unique' && result.candidates.length !== 1)) {
        expired.push(key);
        continue;
      }
      const group = groups.get(key.slice(cachePrefix.length));
      if (group) setResult(group, { ...result, cached: true });
    }
    if (expired.length) await IdbKV.del(expired);
  }

  function classify(data) {
    const at = Date.now();
    const base = { at, candidates: [], tried: (data?.tried || []).join('、'), message: clean(data?.message) };
    if (data?.ok !== true) {
      return { ...base, kind: data?.reason === 'throttled' ? 'throttled' : 'failed',
        message: base.message || '查询接口未返回有效数据' };
    }
    if (data.matched && !validCode(clean(data.orgCode))) {
      return { ...base, kind: 'failed', message: '11185 返回的机构号不是 8 位数字' };
    }
    const candidates = data.matched ? [data] : (data.candidates || []);
    const kind = data.matched ? 'unique' : data.reason === 'ambiguous' ? 'multiple' : 'miss';
    return { ...base, kind, candidates: candidates.map(c => ({
      code: clean(c.orgCode), name: clean(c.orgName), address: clean(c.orgAddress), province: clean(c.provName),
      latitude: c.latitude, longitude: c.longitude,
    })) };
  }

  function delay(ms, signal) {
    return new Promise(resolve => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      }
      signal.addEventListener('abort', done, { once: true });
    });
  }

  /** 只在用户发起后联网。连续限流时停止整批，保留未查询项。 */
  async function query(groups, signal, progress, cacheError, { persist = true } = {}) {
    let done = 0;
    for (const group of groups) {
      if (signal.aborted) break;
      const { input } = group;
      setResult(group, null);
      progress(done, `正在查询 ${input.name || '未填名称'}`);
      // 强制重查前淘汰旧结果，避免失败后下次打开仍把旧证据当作新结果。
      // 导入预览只在内存补号，取消时不改工作台缓存。
      if (persist) {
        try { await IdbKV.del(cachePrefix + group.key); } catch (e) { cacheError(); }
      }
      if (signal.aborted) break;
      let result;
      if (!input.code && !input.city && !input.district) {
        result = classify({ ok: true, message: '缺少市或区县，请先补全地区' });
      } else {
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const options = { signal, fresh: true };
            result = classify(input.code
              ? await OrgCode.lookupByCode(input.code, options)
              : await OrgCode.lookup(input, options));
          } catch (e) {
            result = classify({ ok: false, message: e.message });
          }
          if (signal.aborted) return;
          if (result.kind !== 'throttled' || attempt === 2) break;
          const seconds = 2 ** (attempt + 1);
          progress(done, `${input.name} 触发限流，${seconds} 秒后重试（${attempt + 1}/2）`);
          await delay(seconds * 1000, signal);
          if (signal.aborted) return;
        }
      }
      setResult(group, result);
      done++;
      if (persist && !failed(result)) {
        try { await IdbKV.set(cachePrefix + group.key, result); } catch (e) { cacheError(); }
      }
      if (signal.aborted) break;
      if (result.kind === 'throttled') {
        progress(done, '连续限流，已停止本批查询。稍后可重试失败项并继续查询剩余网点。');
        return;
      }
      progress(done, done === groups.length ? '本批查询结束，请核对后勾选' : '正在查询');
      if (done < groups.length) await delay(400, signal);
    }
  }

  // 一遍建索引，避免每个候选都扫描全库。与 OfficeLinks.associations 一样同时认 ID 和机构号。
  function buildIndex(records) {
    const codes = new Map();
    const sources = new Map();
    const paths = new Map();
    const offices = new Map();
    function bucket(code) {
      if (!codes.has(code)) codes.set(code, {
        offices: [], records: [], images: 0, meters: 0, scenics: 0, inconsistent: false,
      });
      return codes.get(code);
    }
    function link(map, key, code) {
      if (!key || !code) return;
      if (!map.has(key)) map.set(key, new Set());
      map.get(key).add(code);
    }
    for (const r of records) {
      const code = compact(r.institutionCode);
      if (code) bucket(code).records.push(r);
    }
    if (!PostmarkDB.isDb()) return { codes, sources, paths };
    for (const office of PostmarkDB.load('offices')) {
      const code = compact(office.code);
      offices.set(office.id, code);
      if (code) bucket(code).offices.push(office);
    }
    for (const table of ['images', 'meters', 'scenics']) {
      for (const item of PostmarkDB.load(table)) {
        const direct = compact(item.officeCode);
        const linked = offices.get(item.officeId);
        for (const code of new Set([direct, linked].filter(Boolean))) {
          const entry = bucket(code);
          entry[table]++;
          if ((item.officeId && linked !== code) || (direct && direct !== code)) entry.inconsistent = true;
          if (table === 'images') link(paths, item.relPath, code);
          else link(sources, item.sourceRecordId, code);
        }
      }
    }
    return { codes, sources, paths };
  }

  function summary(bucket) {
    if (!bucket) return '无关联';
    return `网点 ${bucket.offices.length} · 日戳 ${bucket.records.length} · 图片 ${bucket.images} · 机戳 ${bucket.meters} · 风景/文化 ${bucket.scenics}`;
  }

  function candidate(row) {
    if (row.pick === 'csv') return row.csv;
    if (!row.pick || !['unique', 'multiple'].includes(row.group.result?.kind)) return null;
    return row.group.result.candidates[Number(row.pick)];
  }

  function inspect(row, index) {
    const r = row.record;
    const before = compact(r.institutionCode);
    const old = index.codes.get(before);
    const choice = candidate(row);
    const code = choice?.code;
    const target = index.codes.get(code);
    const warnings = [];
    const reasons = [];
    const links = [`原号 · ${summary(old)}`];
    if (choice && before !== code) links.push(`新号 · ${summary(target)}`);
    if (choice) {
      if (!validCode(code)) reasons.push('候选机构号格式无效');
      if (!current(choice.at ?? row.group.result?.at)) reasons.push('证据已过期，请重新查询或读入 CSV');
      const { province, city, district, name } = row.group.input;
      if (!province || !(city || district) || !name) reasons.push('地区或网点名称不完整');
      if (row.pick !== 'csv') {
        const address = compact(choice.address);
        const region = OrgCode.regionFromAddress(province, address);
        if (!address.includes(district || city) || (choice.province && compact(choice.province) !== province)
            || (region.city && city && region.city !== city)) reasons.push('候选地址与记录地区不符');
        if (!choice.province || !address.includes(city) || compact(choice.name) !== name) warnings.push('请核对名称与完整地址');
        if (row.group.result.kind === 'multiple') warnings.push('多候选，需逐条选择');
      } else warnings.push('CSV 人工校正，未联网核对');
      if (OrgCode.mismatch(code, r.postalCode)) warnings.push('机构号前六位与邮编不符');
      if (target) {
        const other = [...target.offices, ...target.records].find(x =>
          x.status === 'fake' || keyOf(x) !== row.group.key);
        if (other) reasons.push(`该号已用于其他网点：${[other.province, other.city, other.district, other.postOffice || other.name].filter(Boolean).join(' / ') || other.id}`);
        if (target.offices.length > 1 || target.inconsistent) reasons.push('该号的网点登记或关联不一致');
        if (!target.offices.length && (target.images || target.meters || target.scenics)) {
          reasons.push('该号已有图片或戳类关联，但缺少网点登记');
        }
      }
      if (before !== code) {
        if (old && (old.offices.length || old.images || old.meters || old.scenics)) warnings.push('旧号的网点级关联仍留在旧号下');
        const bound = new Set(index.sources.get(r.id));
        for (const path of Array.isArray(r.photos) ? r.photos : []) {
          for (const c of index.paths.get(path) || []) bound.add(c);
        }
        bound.delete(code);
        if (bound.size) warnings.push(`本记录的图片或戳类还关联 ${[...bound].join('、')}，不会迁移`);
      }
    }
    return { choice, links, warnings, reasons, allowed: !!choice && !reasons.length };
  }

  // 确认前和实际写入前都用最新数据核对。新冲突整批退回，用户重新勾选。
  function plan(rows, records) {
    const index = buildIndex(records);
    const byId = new Map(records.map(r => [r.id, r]));
    const assigned = new Map();
    const changes = new Map();
    for (const row of rows) {
      const { record, group } = row;
      const live = byId.get(record.id);
      if (!RecordStore.needsInstCheck(live) || JSON.stringify(live) !== row.original) {
        throw new Error(`${record.postOffice} 已变化，请重新打开工作台`);
      }
      const check = inspect(row, index);
      if (!check.allowed) throw new Error(`${record.postOffice}：${check.reasons.join('，') || '请选择候选'}`);
      const { code, name, address } = check.choice;
      if (assigned.has(code) && assigned.get(code) !== group.key) {
        throw new Error(`所选记录中不同网点使用了同一机构号 ${code}，请分别核对`);
      }
      assigned.set(code, group.key);
      changes.set(record.id, {
        code, name, address, source: row.pick === 'csv' ? 'CSV' : '11185',
        checkedAt: check.choice.at ?? group.result.at, warnings: check.warnings, links: check.links,
      });
    }
    return changes;
  }

  // 兼容 scripts/export-problem-records.js 和 scripts/apply-problem-fixes.js 的人工校正列。
  function exportCsv(rows) {
    const headers = ['序号', '分类', '省', '市', '区', '邮局名称', '邮编', '原机构号', '现机构号',
      '11185机构号', '校正后机构号', '校正后邮编', '追加备注', '处理说明', '现有备注', '批次', '记录id'];
    const data = rows.map(({ record: r, group }, i) => {
      const info = group.result;
      return [i + 1, '待核', r.province, r.city, r.district, r.postOffice, r.postalCode, r.institutionCode,
        r.institutionCode, info?.kind === 'unique' ? info.candidates[0].code : '', '', '', '',
        info?.message || '', r.notes, '', r.id];
    });
    return ExportUtils.downloadCsv('机构号待核-' + ExportUtils.fileDate() + '.csv', headers, data);
  }

  function readCsv(text, rows) {
    const [header, ...lines] = PODatabase.parseCSV(text.replace(/^\uFEFF/, ''));
    const fields = ['记录id', '现机构号', '校正后机构号', '省', '市', '区', '邮局名称', '邮编'];
    for (const field of fields) {
      if (!header || header.filter(x => x === field).length !== 1) throw new Error(`缺少或重复列「${field}」`);
    }
    const byId = new Map(rows.map(row => [row.record.id, row]));
    const edits = new Map();
    const at = Date.now();
    for (const [i, line] of lines.entries()) {
      const get = key => line[header.indexOf(key)] || '';
      const code = get('校正后机构号');
      if (!code) continue;
      const id = get('记录id');
      const row = byId.get(id);
      const r = row?.record;
      const location = [get('省'), get('市'), get('区'), get('邮局名称')].map(compact);
      if (line.length !== header.length || !validCode(code) || !row || edits.has(row)
          || get('现机构号') !== clean(r.institutionCode) || get('邮编') !== clean(r.postalCode)
          || JSON.stringify(location) !== row.group.key) {
        throw new Error(`第 ${i + 1} 条校正数据无效、重复、已变更或不在待核范围。请保留原列与前导零，重新核对。`);
      }
      edits.set(row, { at, code, name: r.postOffice, address: '' });
    }
    return edits;
  }

  return { create, groupFor, loadCache, query, failed, current, inspect, plan, exportCsv, readCsv };
})();
