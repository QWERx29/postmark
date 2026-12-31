/**
 * 邮资机图片与网点关联（P2-03-04）
 * =========================================
 * 每条记录 = 一条「图片 → 网点」关联：
 * { id, relPath(图片文件相对路径), name, officeId, officeCode, officeName,
 *   kind(record=日戳 / meter=邮资机 / scenic=风景文化), stampKind(戳种类子类 id，可空),
 *   stopped, sortOrder, createdAt, updatedAt }
 *
 * 关联口径：一张图片关联一个网点（officeId 稳定引用），一个网点可挂多张图片。
 * 网点机构号/名称是关联当时的快照，之后网点被改名或删除，不影响已有关联的展示。
 * 解除关联只清空 officeId/code/name，保留图片文件与记录。
 * P2-03-06：旧记录 photos/photoKinds/photoStopped 经 migrateFromRecords() 手动迁移为网点级登记，
 * 源记录字段原样保留；画廊同时展示旧引用与新关联，按 (relPath, officeId) 去重。
 * 本模块只负责图片关联的读写，不包含任何界面。
 *
 * 依赖：window.PostmarkDB（SQLite 桥；不可用时退回 localStorage）、attachTrash（回收站）
 */
(function () {
  'use strict';

  const IMAGE_STORE_KEY = 'postmark_images';
  const IMAGE_TRASH_KEY = 'postmark_trash_images';

  const ImageLinks = {
    _dbMode() {
      return typeof window !== 'undefined' && window.PostmarkDB
        && typeof window.PostmarkDB.isDb === 'function' && window.PostmarkDB.isDb();
    },

    _load() {
      if (this._dbMode()) {
        try {
          return window.PostmarkDB.load('images').map(r => this._normalize(r));
        } catch (e) {
          return [];
        }
      }
      try {
        const raw = localStorage.getItem(IMAGE_STORE_KEY);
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
        window.PostmarkDB.save('images', list);
        return;
      }
      localStorage.setItem(IMAGE_STORE_KEY, JSON.stringify(list));
    },

    _genId() {
      return 'img_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    },

    _normalize(rec) {
      const r = { ...rec };
      if (!r.id || !/^[A-Za-z0-9_-]+$/.test(String(r.id))) r.id = this._genId();
      ['relPath', 'name', 'officeId', 'officeCode', 'officeName', 'kind', 'stampKind'].forEach(f => {
        r[f] = r[f] == null ? '' : String(r[f]).trim();
      });
      r.stopped = !!r.stopped;
      const n = +r.sortOrder;
      r.sortOrder = Number.isFinite(n) ? n : 0;
      r.createdAt = r.createdAt || new Date().toISOString();
      r.updatedAt = r.updatedAt || r.createdAt;
      return r;
    },

    /** 全部关联：先按 sortOrder 升序，同序号按创建时间升序 */
    getAll() {
      return this._load().slice().sort((a, b) => {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      });
    },

    getById(id) {
      if (!id) return null;
      return this._load().find(r => r.id === id) || null;
    },

    /** 按图片文件相对路径找关联（用于去重/查引用）；同一路径可能对应多条（挂到不同网点） */
    getByRelPath(relPath) {
      const p = String(relPath || '').trim();
      if (!p) return [];
      return this._load().filter(r => r.relPath === p);
    },

    /** 某网点下的图片关联 */
    getByOffice(officeId) {
      const o = String(officeId || '').trim();
      if (!o) return [];
      return this._load().filter(r => r.officeId === o);
    },

    /** 未挂接的图片（officeId 为空） */
    getUnlinked() {
      return this._load().filter(r => !r.officeId);
    },

    count() {
      return this._load().length;
    },

    /**
     * 新增图片关联。同一 (relPath, officeId) 已存在时返回 null（调用方提示，不静默覆盖）。
     * @param {{relPath:string, officeId?:string, kind?:string, name?:string, stopped?:boolean, sortOrder?:number}} record
     */
    add(record) {
      const rec = this._normalize({
        ...record,
        id: record.id || this._genId(),
        createdAt: record.createdAt || new Date().toISOString(),
      });
      if (!rec.relPath) return null;
      const list = this._load();
      if (list.some(r => r.relPath === rec.relPath && r.officeId === rec.officeId)) return null;
      rec.updatedAt = new Date().toISOString();
      list.push(rec);
      this._save(list);
      this._notifyChange();
      return rec;
    },

    /** 更新图片关联；不允许借 update 改 id / createdAt */
    update(id, updates) {
      const list = this._load();
      const idx = list.findIndex(r => r.id === id);
      if (idx === -1) return null;
      const patch = { ...updates };
      delete patch.id;
      delete patch.createdAt;
      list[idx] = this._normalize({ ...list[idx], ...patch, id });
      list[idx].updatedAt = new Date().toISOString();
      this._save(list);
      this._notifyChange();
      return list[idx];
    },

    /** 关联网点：写入 officeId 及机构号/名称快照。office 为 OfficeLinks 记录 */
    linkOffice(id, office) {
      if (!office || !office.id) return null;
      return this.update(id, {
        officeId: office.id,
        officeCode: office.code || '',
        officeName: office.name || '',
      });
    },

    /** 解除关联：清空网点关联（officeId/code/name），保留图片文件与记录 */
    unlink(id) {
      return this.update(id, { officeId: '', officeCode: '', officeName: '' });
    },

    /** 删除图片关联（先移入回收站，30 天内可在「数据安全 → 回收站」恢复）；不删除图片文件 */
    remove(id) {
      const list = this._load();
      const idx = list.findIndex(r => r.id === id);
      if (idx === -1) return false;
      if (this._trashBin) {
        try {
          this._trashBin.add(list[idx]);
        } catch (e) {
          console.warn('[ImageLinks] 图片关联未能写入回收站:', e);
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

    /**
     * P2-03-06：把旧日戳 / 邮资机记录里的图片引用迁移为网点级图片登记。
     * - 日戳记录：按 institutionCode 经 OfficeLinks 解析网点；戳种类 receipt/computer/delivery/temporary → kind=record，
     *   scenic/culture → kind=scenic，stampKind 记戳种类 id（扩展子类，适配风景/文化日戳栏）。
     * - 邮资机记录：kind=meter；网点先经 sourceRecordId 回源记录机构号解析，再按 printOffice 名称唯一匹配。
     * - 幂等：按 (relPath, officeId) 去重，已存在则复用、不覆盖；kind 冲突列入 conflicts 待确认，不覆盖已有标签。
     * - 解析不到网点的图片列入 pending（特殊记录，留给用户手动挂接），不自动建未关联登记。
     * - 不删除、不改写源记录的 photos / photoKinds / photoStopped。
     * @returns {{scanned:number, added:number, reused:number, pending:Array, conflicts:Array}}
     */
    migrateFromRecords() {
      const result = { scanned: 0, added: 0, reused: 0, pending: [], conflicts: [] };

      const officeByCode = (code) => {
        const c = String(code || '').trim();
        if (!c || typeof OfficeLinks === 'undefined' || typeof OfficeLinks.getByCode !== 'function') return null;
        const o = OfficeLinks.getByCode(c);
        return o && o.id ? o : null;
      };
      const officeByName = (name) => {
        const n = String(name || '').trim();
        if (!n || typeof OfficeLinks === 'undefined' || typeof OfficeLinks.getAll !== 'function') return null;
        const matches = OfficeLinks.getAll().filter((o) => String(o.name || '').trim() === n);
        return matches.length === 1 ? matches[0] : null;
      };
      const classify = (kindId) => {
        const k = String(kindId || '').trim();
        if (k === 'scenic' || k === 'culture') return { kind: 'scenic', stampKind: k };
        return { kind: 'record', stampKind: k };
      };

      const register = (relPath, office, kind, stampKind, stopped, source) => {
        const p = String(relPath || '').trim();
        if (!p) return;
        result.scanned++;
        const oid = office && office.id ? office.id : '';
        const existing = this.getByRelPath(p).filter((r) => (r.officeId || '') === oid);
        if (existing.length) {
          const ex = existing[0];
          if (kind && ex.kind && ex.kind !== kind) {
            result.conflicts.push({ relPath: p, officeId: oid, existingKind: ex.kind, newKind: kind, source: source });
          }
          result.reused++;
          return;
        }
        const rec = this.add({
          relPath: p,
          name: p.split('/').pop() || p,
          officeId: oid,
          officeCode: office ? (office.code || '') : '',
          officeName: office ? (office.name || '') : '',
          kind: kind,
          stampKind: stampKind || '',
          stopped: !!stopped,
        });
        if (rec) result.added++; else result.reused++;
      };

      if (typeof RecordStore !== 'undefined' && typeof RecordStore.getAll === 'function') {
        RecordStore.getAll().forEach((rec) => {
          const photos = Array.isArray(rec.photos) ? rec.photos : [];
          const office = officeByCode(rec.institutionCode || '');
          photos.forEach((relPath) => {
            const kindId = rec.photoKinds && rec.photoKinds[relPath] ? rec.photoKinds[relPath] : '';
            const stopped = !!(rec.photoStopped && rec.photoStopped[relPath]);
            const cls = classify(kindId);
            if (office) {
              register(relPath, office, cls.kind, cls.stampKind, stopped, 'record:' + (rec.id || ''));
            } else {
              result.pending.push({ relPath: relPath, source: 'record:' + (rec.id || ''), officeCode: rec.institutionCode || '', stampKind: cls.stampKind });
            }
          });
        });
      }

      if (typeof MeterStore !== 'undefined' && typeof MeterStore.getAll === 'function') {
        MeterStore.getAll().forEach((rec) => {
          const photos = Array.isArray(rec.photos) ? rec.photos : [];
          let office = null;
          if (rec.sourceRecordId && typeof RecordStore !== 'undefined' && typeof RecordStore.getById === 'function') {
            const src = RecordStore.getById(rec.sourceRecordId);
            if (src) office = officeByCode(src.institutionCode || '');
          }
          if (!office) office = officeByName(rec.printOffice || '');
          photos.forEach((relPath) => {
            if (office) {
              register(relPath, office, 'meter', '', false, 'meter:' + (rec.id || ''));
            } else {
              result.pending.push({ relPath: relPath, source: 'meter:' + (rec.id || ''), printOffice: rec.printOffice || '' });
            }
          });
        });
      }

      return result;
    },

    _changeListeners: [],
    onChange(cb) {
      if (typeof cb === 'function') this._changeListeners.push(cb);
    },
    _notifyChange() {
      this._changeListeners.forEach(cb => {
        try { cb(); } catch (e) { console.error('[ImageLinks] 变更回调出错:', e); }
      });
    },
  };

  window.ImageLinks = ImageLinks;

  if (typeof attachTrash === 'function') {
    attachTrash(ImageLinks, { key: IMAGE_TRASH_KEY, name: 'ImageLinks' });
    // 旧版图片回收站只写 localStorage。迁移标记和补入的数据同批提交，保留原始副本。
    if (ImageLinks._dbMode() && !window.PostmarkDB.getSetting('postmark_image_trash_migrated')) {
      try {
        const legacy = JSON.parse(localStorage.getItem(IMAGE_TRASH_KEY) || '[]');
        if (Array.isArray(legacy) && legacy.length) {
          ImageLinks.mergeTrash(legacy);
          window.PostmarkDB.setSetting('postmark_image_trash_migrated', '1');
        }
      } catch (e) {
        console.warn('[ImageLinks] 旧图片回收站未迁移', e);
      }
    }
  }
})();
