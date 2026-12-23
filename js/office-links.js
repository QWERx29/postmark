/**
 * 网点关联（风景/文化日戳专用，P2-03-01）
 * =========================================
 * 每条记录 = 一个「归属网点」：
 * { id, code(8 位机构号), name, province, city, district, createdAt, updatedAt }
 *
 * 关联口径：日戳记录 → 网点（officeId 稳定引用）；网点编号/名称/行政区
 * 是录入当时的快照，之后网点被改名或删除，不影响已有日戳的展示。
 * 本模块只负责网点的读写与稳定关联，不包含任何界面。
 *
 * 依赖：window.PostmarkDB（SQLite 桥；不可用时退回 localStorage）、attachTrash（回收站）
 */
(function () {
  'use strict';

  const OFFICE_STORE_KEY = 'postmark_office_links';
  const OFFICE_TRASH_KEY = 'postmark_trash_offices';

  const OfficeLinks = {
    _dbMode() {
      return typeof window !== 'undefined' && window.PostmarkDB
        && typeof window.PostmarkDB.isDb === 'function' && window.PostmarkDB.isDb();
    },

    _load() {
      if (this._dbMode()) {
        try {
          return window.PostmarkDB.load('offices').map(r => this._normalize(r));
        } catch (e) {
          return [];
        }
      }
      try {
        const raw = localStorage.getItem(OFFICE_STORE_KEY);
        if (!raw) return [];
        const list = JSON.parse(raw);
        if (!Array.isArray(list)) return [];
        return list.map(r => this._normalize(r));
      } catch (e) {
        return [];
      }
    },

    _save(list) {
      if (this._dbMode()) {
        window.PostmarkDB.save('offices', list);
        return;
      }
      localStorage.setItem(OFFICE_STORE_KEY, JSON.stringify(list));
    },

    _genId() {
      return 'of_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    },

    _normalize(rec) {
      const r = { ...rec };
      if (!r.id || !/^[A-Za-z0-9_-]+$/.test(String(r.id))) r.id = this._genId();
      ['code', 'name', 'province', 'city', 'district'].forEach(f => {
        r[f] = r[f] == null ? '' : String(r[f]).trim();
      });
      r.code = r.code.replace(/\s+/g, '');
      r.createdAt = r.createdAt || new Date().toISOString();
      r.updatedAt = r.updatedAt || r.createdAt;
      return r;
    },

    getAll() {
      return this._load().slice().sort((a, b) => {
        const c = String(a.code || '').localeCompare(String(b.code || ''), 'zh-Hans-CN', { numeric: true });
        if (c !== 0) return c;
        return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN');
      });
    },

    getById(id) {
      if (!id) return null;
      return this._load().find(r => r.id === id) || null;
    },

    /** 按机构号（8 位）找网点；机构号在网点表内唯一 */
    getByCode(code) {
      const c = String(code || '').replace(/\s+/g, '');
      if (!c) return null;
      return this._load().find(r => r.code === c) || null;
    },

    count() {
      return this._load().length;
    },

    /**
     * 新增网点。机构号重复时返回 null（调用方提示，不静默覆盖）。
     * @param {{code:string,name:string,province?:string,city?:string,district?:string}} record
     */
    add(record) {
      const rec = this._normalize({
        ...record,
        id: record.id || this._genId(),
        createdAt: record.createdAt || new Date().toISOString(),
      });
      if (!rec.code) return null;
      const list = this._load();
      if (list.some(r => r.code === rec.code)) return null;
      rec.updatedAt = new Date().toISOString();
      list.push(rec);
      this._save(list);
      this._notifyChange();
      return rec;
    },

    /** 更新网点；不允许借 update 改 id / createdAt / 机构号（机构号改动会让已有日戳编号前缀对不上） */
    update(id, updates) {
      const list = this._load();
      const idx = list.findIndex(r => r.id === id);
      if (idx === -1) return null;
      const patch = { ...updates };
      delete patch.id;
      delete patch.createdAt;
      delete patch.code;
      list[idx] = this._normalize({ ...list[idx], ...patch, id });
      list[idx].updatedAt = new Date().toISOString();
      this._save(list);
      this._notifyChange();
      return list[idx];
    },

    /**
     * 找到或建立网点：按机构号优先，其次按名称+行政区。
     * 已存在则复用其 id；不存在则新建。
     * @returns {object|null} 网点记录
     */
    ensure(record) {
      const code = String(record.code || '').replace(/\s+/g, '');
      if (code) {
        const hit = this.getByCode(code);
        if (hit) return hit;
      }
      if (!code || !String(record.name || '').trim()) return null;
      return this.add({
        code,
        name: record.name,
        province: record.province,
        city: record.city,
        district: record.district,
      });
    },

    /** 删除网点（先移入回收站，30 天内可在「数据安全 → 回收站」恢复） */
    remove(id) {
      const list = this._load();
      const idx = list.findIndex(r => r.id === id);
      if (idx === -1) return false;
      if (this._trashBin) {
        try {
          this._trashBin.add(list[idx]);
        } catch (e) {
          console.warn('[OfficeLinks] 网点未能写入回收站:', e);
        }
      }
      list.splice(idx, 1);
      this._save(list);
      this._notifyChange();
      return true;
    },

    replaceAll(list) {
      const arr = (Array.isArray(list) ? list : []).map(r => this._normalize(r));
      this._save(arr);
      this._notifyChange();
      return arr.length;
    },

    _changeListeners: [],
    onChange(cb) {
      if (typeof cb === 'function') this._changeListeners.push(cb);
    },
    _notifyChange() {
      this._changeListeners.forEach(cb => {
        try { cb(); } catch (e) { console.error('[OfficeLinks] 变更回调出错:', e); }
      });
    },

    /**
     * P2-03-05 网点级统一关联查询。
     * 给定网点（officeId 或 officeCode 至少一个），收集该网点关联的全部内容：
     *   - 普通日戳：RecordStore 按 institutionCode === officeCode（记录无 officeId）
     *   - 邮资机戳：MeterStore 按 officeId 或 officeCode
     *   - 风景 / 文化日戳：ScenicStore 按 officeId 或 officeCode
     *   - 图片：ImageLinks（网点级登记）+ 记录 photos，按 relPath 去重（同网点同图只一份）
     * 迁移前兼容读取旧字段：记录上 hasPostageMeter / hasScenicPostmark 标记但尚未进入新模块的，
     * 分别列入 legacyMeters / legacyScenics 供详情只读展示；不猜测跨网点关系。
     * 重开详情时重新调用即可读到最新状态（各 Store 同步读取）。
     * @param {object} officeRef - { officeId?, officeCode? }，至少一个非空
     * @returns {object|null} { records, meters, scenics, images, legacyMeters, legacyScenics } 或 null（无标识）
     */
    associations(officeRef) {
      const officeId = officeRef && officeRef.officeId ? String(officeRef.officeId) : '';
      const officeCode = officeRef && officeRef.officeCode
        ? String(officeRef.officeCode).replace(/\s+/g, '') : '';
      if (!officeId && !officeCode) return null;

      const normCode = (v) => String(v == null ? '' : v).replace(/\s+/g, '');
      const matchOffice = (item) => {
        if (!item) return false;
        if (officeId && item.officeId && String(item.officeId) === officeId) return true;
        if (officeCode && item.officeCode && normCode(item.officeCode) === officeCode) return true;
        return false;
      };

      const out = { records: [], meters: [], scenics: [], images: [], legacyMeters: [], legacyScenics: [] };

      // 普通日戳：按 institutionCode 匹配（记录无 officeId）；排除假邮局
      if (officeCode && typeof RecordStore !== 'undefined' && typeof RecordStore.getAll === 'function') {
        try {
          out.records = RecordStore.getAll().filter((r) =>
            r && r.status !== 'fake' && normCode(r.institutionCode) === officeCode);
        } catch (e) { console.warn('[OfficeLinks] 关联查询日戳记录失败:', e); }
      }

      // 邮资机戳：MeterStore 按 officeId 或 officeCode
      if (typeof MeterStore !== 'undefined' && typeof MeterStore.getAll === 'function') {
        try { out.meters = MeterStore.getAll().filter((m) => matchOffice(m)); }
        catch (e) { console.warn('[OfficeLinks] 关联查询邮资机戳失败:', e); }
      }

      // 风景 / 文化日戳：ScenicStore 按 officeId 或 officeCode
      if (typeof ScenicStore !== 'undefined' && typeof ScenicStore.getAll === 'function') {
        try { out.scenics = ScenicStore.getAll().filter((s) => matchOffice(s)); }
        catch (e) { console.warn('[OfficeLinks] 关联查询风景文化日戳失败:', e); }
      }

      // 图片：ImageLinks 网点级登记 + 记录 photos，按 relPath 去重（同网点同图只展示一次）
      const imageMap = new Map();
      if (typeof ImageLinks !== 'undefined' && typeof ImageLinks.getAll === 'function') {
        try {
          ImageLinks.getAll().forEach((l) => {
            if (l && l.relPath && matchOffice(l) && !imageMap.has(l.relPath)) {
              imageMap.set(l.relPath, {
                relPath: l.relPath, kind: l.kind || '', stampKind: l.stampKind || '', stopped: Boolean(l.stopped),
                name: l.name || '', source: 'link',
              });
            }
          });
        } catch (e) { console.warn('[OfficeLinks] 关联查询图片登记失败:', e); }
      }
      out.records.forEach((r) => {
        const photos = Array.isArray(r.photos) ? r.photos : [];
        const kinds = (r.photoKinds && typeof r.photoKinds === 'object') ? r.photoKinds : {};
        const stoppedMap = (r.photoStopped && typeof r.photoStopped === 'object') ? r.photoStopped : {};
        photos.forEach((relPath) => {
          if (relPath && !imageMap.has(relPath)) {
            imageMap.set(relPath, {
              relPath, kind: kinds[relPath] || '', stopped: Boolean(stoppedMap[relPath]),
              name: '', source: 'record',
            });
          }
        });
      });
      out.images = Array.from(imageMap.values());

      // 旧字段兼容：记录上标记但尚未进入新模块的邮资机戳 / 风景文化日戳（只读展示，不猜测）
      const migratedMeterIds = new Set(out.meters.map((m) => m.sourceRecordId).filter(Boolean));
      const migratedScenicIds = new Set(out.scenics.map((s) => s.sourceRecordId).filter(Boolean));
      out.records.forEach((r) => {
        if (r.hasPostageMeter && !migratedMeterIds.has(r.id)) {
          const bits = [r.meterModel, r.meterNo, r.meterHeader, r.meterLowerRing].filter(Boolean);
          out.legacyMeters.push({ recordId: r.id, text: bits.join(' · ') || '已标记邮资机戳' });
        }
        if (r.hasScenicPostmark && !migratedScenicIds.has(r.id) && Array.isArray(r.scenicNames)) {
          const names = r.scenicNames.filter(Boolean);
          if (names.length) out.legacyScenics.push({ recordId: r.id, names });
        }
      });

      return out;
    },
  };

  window.OfficeLinks = OfficeLinks;

  if (typeof attachTrash === 'function') {
    attachTrash(OfficeLinks, { key: OFFICE_TRASH_KEY, name: 'OfficeLinks' });
  }
})();
