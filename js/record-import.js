/** 日戳导入。文件只解析到内存，记录和行号分开保管，预览信息不写进藏品。 */
const RecordImport = (function () {
  'use strict';

  const columns = {
    '省': 'province', '省份': 'province', '省/自治区/直辖市': 'province',
    '市': 'city', '城市': 'city', '县': 'district', '区': 'district', '县/区': 'district', '区/县': 'district',
    '邮局名称': 'postOffice', '邮局': 'postOffice', '名称': 'postOffice',
    '邮政编码': 'postalCode', '邮编': 'postalCode', '机构号': 'institutionCode', '机构号待核': 'instCodePending',
    '盖销日期': 'cancelDate', '日期': 'cancelDate', '戳号': 'stampNumbers', '材质': 'material',
    '邮资机型号': 'meterModel', '邮资机编号': 'meterNo', '编号': 'meterNo', '表头': 'meterHeader', '下环': 'meterLowerRing',
    '风景日戳': 'scenicNames', '风景日戳名称': 'scenicNames', '文化日戳': 'scenicNames',
    '备注': 'notes', '状态': 'status', '邮局状态': 'status', '邮局类型/状态': 'status',
    '图片路径': 'photos', '录入时间': 'createdAt', '记录ID': 'id', 'id': 'id',
  };
  const statuses = new Map([
    ['营业', 'open'], ['已撤销', 'closed'], ['投递部', 'delivery'], ['主题邮局', 'themed'],
    ['临时邮局', 'temporary'], ['假邮局', 'fake'], ['是', 'closed'], ['true', 'closed'], ['1', 'closed'],
    ['否', 'open'], ['false', 'open'], ['0', 'open'],
  ]);
  const clean = v => String(v ?? '').trim();
  function dateValue(value) {
    const date = RecordStore.importDate(value);
    if (date) return date;
    throw new Error('盖销日期无效，请检查年月日和小时');
  }

  function mapHeader(header) {
    if (header.error || !Array.isArray(header.cells)) throw new Error(header.error || '未读到表头，请更新配套服务');
    const fields = new Set();
    const mapped = header.cells.map(value => {
      const name = clean(value);
      const stamp = name.match(/^(戳号|材质|盖销日期)([1-9]\d*)$/);
      const key = stamp ? name : Object.hasOwn(columns, name) ? columns[name] : null;
      if (!key) return null;
      if (fields.has(key)) throw new Error('表头重复，请先核对列「' + name + '」');
      fields.add(key);
      return stamp ? { index: Number(stamp[2]), field: stamp[1] === '戳号' ? 'number' : stamp[1] === '材质' ? 'material' : 'cancelDates' } : { field: key };
    });
    if (!fields.has('province') || !fields.has('postOffice')) throw new Error('表头需包含「省」和「邮局名称」，请参考导出文件或 Excel 模板');
    if (mapped.some(m => m?.index) && (fields.has('stampNumbers') || fields.has('material'))) {
      throw new Error('请勿混用编号戳号列和模板中的「戳号 / 材质」列');
    }
    return mapped;
  }

  function readCells(record, cells, mapped) {
    if (cells.length !== mapped.length) throw new Error(`列数不符，表头 ${mapped.length} 列，本行 ${cells.length} 列`);
    const stamps = new Map();
    mapped.forEach((m, i) => {
      const raw = cells[i];
      const text = clean(raw);
      if (!m || !text) return;
      if (m.index) {
        if (!stamps.has(m.index)) stamps.set(m.index, { number: '', material: '' });
        if (m.field === 'cancelDates') {
          stamps.get(m.index).cancelDates = text.split(/[；;]/).map(v => v.trim());
        } else stamps.get(m.index)[m.field] = text;
        return;
      }
      const key = m.field;
      if (key === 'stampNumbers') record[key] = text.split(/[,，、\s]+/).filter(Boolean);
      else if (key === 'scenicNames') record[key] = text.split(/[,，、]/).map(clean).filter(Boolean);
      else if (key === 'photos') record[key] = text.split(/;\s*/).map(clean).filter(Boolean);
      else if (key === 'cancelDate') record[key] = dateValue(raw);
      else if (key === 'instCodePending') {
        if (/^(是|待核|true|1)$/i.test(text)) record.instCodePending = true;
        else if (!/^(否|false|0)$/i.test(text)) throw new Error('机构号待核列请填写是或否');
      }
      else if (key === 'status') {
        const status = statuses.get(text) || text;
        if (!['open', 'delivery', 'closed', 'themed', 'temporary', 'fake'].includes(status)) {
          throw new Error('未知邮局状态 ' + text);
        }
        record.status = status;
      } else if (key === 'createdAt') {
        const date = new Date(text.replace(/^(\d{4}-\d\d-\d\d) /, '$1T'));
        if (!Number.isFinite(date.getTime())) throw new Error('录入时间无效');
        record.createdAt = date.toISOString();
      } else if (typeof raw === 'number' && (key === 'postalCode' || key === 'institutionCode') && /^\d+$/.test(text)) {
        record[key] = text.padStart(key === 'postalCode' ? 6 : 8, '0');
      } else record[key] = key === 'notes' ? String(raw) : text;
    });
    for (const m of mapped) {
      if (m?.field === 'cancelDates' && stamps.has(m.index) && !stamps.get(m.index).cancelDates) {
        throw new Error('请填写盖销日期' + m.index);
      }
    }
    if (stamps.size) record.stamps = [...stamps.keys()].sort((a, b) => a - b).map(i => stamps.get(i));
    if (record.scenicNames?.length) record.hasScenicPostmark = true;
    if (record.meterModel || record.meterNo || record.meterHeader || record.meterLowerRing) record.hasPostageMeter = true;
  }

  function validate(record) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('记录必须是对象');
    if (record.id != null && (typeof record.id !== 'string' || (record.id && !record.id.trim()))) {
      throw new Error('记录 ID 应为非空文本');
    }
    if (record.cancelDate != null) record.cancelDate = clean(record.cancelDate) ? dateValue(record.cancelDate) : "";
    if (record.postalCode != null && clean(record.postalCode) && !/^\d{6}$/.test(clean(record.postalCode))) {
      throw new Error('邮编应为 6 位数字');
    }
    if (record.photos != null && (!Array.isArray(record.photos) || record.photos.some(p =>
      typeof p !== 'string' || !p.trim() || /:|^[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p)))) {
      throw new Error('图片路径须为 images 下的相对路径');
    }
    for (const field of ['stamps', 'scenicNames']) {
      if (record[field] != null && !Array.isArray(record[field])) throw new Error(field + ' 应为数组');
    }
    for (const [i, s] of (record.stamps || []).entries()) {
      if (s && typeof s === 'object' && Object.hasOwn(s, 'cancelDates')) {
        if (!Array.isArray(s.cancelDates) || !s.cancelDates.length || s.cancelDates.some(v => !RecordStore.importDate(v))) {
          throw new Error('第 ' + (i+1) + ' 把日戳的盖销日期缺失或无效');
        }
      } else if (!record.cancelDate) throw new Error('第 ' + (i+1) + ' 把日戳缺少盖销日期');
    }
    const stamps = RecordStore.getStamps(record);
    if (!stamps.length && !record.cancelDate) throw new Error('请填写盖销日期');
    if (!stamps.length && record.cancelDate) stamps.push({ number: '', material: '', cancelDates: [record.cancelDate] });
    if (stamps.length) {
      record.stamps = stamps;
      record.cancelDate = RecordStore.getStampDates(record)[0];
    }
  }

  async function read(format, file) {
    const data = await ExportUtils.importFile(format, file, { preview: true });
    if (!Array.isArray(data) || !data.length) throw new Error('文件里没有记录');
    if (!data.every(row => Number.isInteger(row?.line))) throw new Error('未读到文件行号，请使用配套版本的本地服务');
    const mapped = format === 'json' ? null : mapHeader(data.shift());
    if (!data.length) throw new Error('文件只有表头，没有数据行');
    return data.map(({ line, cells, record, error }) => {
      const item = { line, record: mapped ? {} : record, error, lookup: '' };
      if (!error) {
        try {
          if (mapped) readCells(item.record, cells, mapped);
          validate(item.record);
        } catch (e) { item.error = e.message; }
      }
      return item;
    });
  }

  return { read };
})();
