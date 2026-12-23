/**
 * 风景/文化日戳存储（P2-03-01）
 * ==================================
 * 与「日戳记录」「邮资机戳」并列的独立数据表（scenics），无图片。
 *
 * 每条记录结构:
 * {
 *   id: string,            // 10 位日戳编号：前 8 位网点机构号 + 2 位序号
 *                          //   风景 01–40、文化 41–80（同机构号分别取最小未占用）；
 *                          //   81–99 为备用段，仅手填；编号可改可复用，只要求当前不重复
 *   kind: 'scenic'|'culture', // 风景 / 文化
 *   name: string,          // 戳名
 *   province, city, district: string, // 归属网点所在行政区（随网点带入，可改）
 *   officeId: string,      // 归属网点（OfficeLinks 的 id，稳定引用）
 *   officeCode: string,    // 网点机构号（8 位，快照）
 *   officeName: string,    // 网点名称（快照）
 *   cancelDate: string,    // 盖销日期 YYYYMMDDHH（选填；与日戳 / 邮资机戳打印日期同格式）
 *   notes: string,         // 备注（选填）
 *   createdAt, updatedAt: string // ISO 时间戳
 * }
 *
 * 依赖：OfficeLinks（网点）、PostmarkDB（SQLite 桥）、attachTrash（回收站）
 */
(function () {
  'use strict';

  const SCENIC_STORE_KEY = 'postmark_scenic_records';
  const SCENIC_TRASH_KEY = 'postmark_trash_scenics';
  /** 旧风景 / 文化数据后台迁移标记（P2-03-02）：值为 JSON 摘要，只标记「自动那一次」做过没有；
   *  去重本身靠 网点机构号 + 戳名，标记即使丢失也不会重复插入。 */
  const SCENIC_MIGRATE_KEY = 'postmark_scenic_migration';

  /** 自动编号段：风景 01–40，文化 41–80；81–99 为备用段仅手填 */
  const AUTO_RANGES = {
    scenic: { min: 1, max: 40 },
    culture: { min: 41, max: 80 },
  };
  const MANUAL_MIN = 81;
  const MANUAL_MAX = 99;

  function pad2(n) { return String(n).padStart(2, '0'); }

  const ScenicStore = {

    _dbMode() {
      return typeof window !== 'undefined' && window.PostmarkDB
        && typeof window.PostmarkDB.isDb === 'function' && window.PostmarkDB.isDb();
    },

    _load() {
      if (this._dbMode()) {
        try {
          return window.PostmarkDB.load('scenics').map(r => this._normalize(r));
        } catch (e) {
          return [];
        }
      }
      try {
        const raw = localStorage.getItem(SCENIC_STORE_KEY);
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
        window.PostmarkDB.save('scenics', list);
        return;
      }
      localStorage.setItem(SCENIC_STORE_KEY, JSON.stringify(list));
    },

    _normalize(rec) {
      const r = { ...rec };
      // id 即 10 位编号；非数字的历史脏数据不静默改写（导入时会被校验挡掉）
      r.id = r.id == null ? '' : String(r.id).replace(/\s+/g, '');
      r.kind = r.kind === 'culture' ? 'culture' : (r.kind === 'scenic' ? 'scenic' : '');
      this.FIELDS.forEach(f => {
        r[f] = r[f] == null ? '' : String(r[f]);
      });
      r.name = r.name.trim();
      r.officeCode = r.officeCode.replace(/\s+/g, '');
      // photos：图片相对路径数组（与日戳 / 邮资机戳一致）；非数组归空数组，逐项去空串
      const photos = Array.isArray(rec.photos) ? rec.photos : [];
      r.photos = photos.map(p => (p == null ? '' : String(p).trim())).filter(Boolean);
      r.createdAt = r.createdAt || new Date().toISOString();
      r.updatedAt = r.updatedAt || r.createdAt;
      return r;
    },

    FIELDS: ['name', 'province', 'city', 'district', 'officeId', 'officeCode', 'officeName', 'cancelDate', 'notes'],

    SORT_OPTIONS: [
      { key: 'id',          label: '编号' },
      { key: 'kind',        label: '种类' },
      { key: 'name',        label: '戳名' },
      { key: 'cancelDate',  label: '盖销日期' },
      { key: 'location',    label: '省 / 市 / 县' },
      { key: 'officeName',  label: '归属网点' },
      { key: 'createdAt',   label: '录入时间' },
    ],

    _sortValue(rec, key) {
      if (key === 'location') {
        return [rec.province, rec.city, rec.district].filter(Boolean).join('');
      }
      return String(rec[key] == null ? '' : rec[key]);
    },

    _sortList(list, key, dir) {
      const k = this.SORT_OPTIONS.some(o => o.key === key) ? key : 'id';
      const desc = dir !== 'asc';
      return list.slice().sort((a, b) => {
        const va = this._sortValue(a, k);
        const vb = this._sortValue(b, k);
        if (va !== vb) {
          if (!va) return 1;
          if (!vb) return -1;
          const c = va.localeCompare(vb, 'zh-Hans-CN', { numeric: true });
          return desc ? -c : c;
        }
        return String(a.id).localeCompare(String(b.id), 'zh-Hans-CN', { numeric: true });
      });
    },

    getSorted(key, dir) {
      return this._sortList(this._load(), key, dir);
    },

    // ==========================================================
    // 编号生成 / 校验
    // ==========================================================

    /** 编号段配置（界面提示用） */
    ID_RANGES: { scenic: { min: 1, max: 40 }, culture: { min: 41, max: 80 }, manualMin: 81, manualMax: 99 },

    /** 自动段内为某个机构号 + 种类取最小未占用编号；段内用尽返回 ''（界面提示改手填 81–99） */
    nextAutoId(kind, officeCode, excludeId) {
      const range = AUTO_RANGES[kind];
      const code = String(officeCode || '').replace(/\s+/g, '');
      if (!range || !/^\d{8}$/.test(code)) return '';
      const used = new Set(this._load().map(r => r.id).filter(id => id !== excludeId));
      for (let n = range.min; n <= range.max; n++) {
        const id = code + pad2(n);
        if (!used.has(id)) return id;
      }
      return '';
    },

    /** 编号是否属于该种类的自动段 */
    isAutoId(kind, id) {
      const range = AUTO_RANGES[kind];
      if (!range || !/^\d{10}$/.test(String(id || ''))) return false;
      const n = Number(String(id).slice(8));
      return n >= range.min && n <= range.max;
    },

    /** 编号是否在该机构号下已存在（可排除正在编辑的自身） */
    isIdTaken(id, excludeId) {
      const key = String(id || '').replace(/\s+/g, '');
      if (!key) return false;
      return this._load().some(r => r.id === key && r.id !== excludeId);
    },

    /**
     * 校验一条记录；返回错误文案（无错误返回 ''）。
     * @param {object} rec
     * @param {string} [editingId] 编辑时原编号（编号自身不算重复）
     */
    validate(rec, editingId) {
      const kind = rec && rec.kind;
      if (kind !== 'scenic' && kind !== 'culture') return '请选择种类（风景 / 文化）';
      if (!String(rec.name || '').trim()) return '请填写戳名';
      if (!rec.officeId && !rec.officeCode) return '请选择归属网点';
      if (!String(rec.province || '').trim() || !String(rec.city || '').trim()) return '请选择归属网点所在省 / 市';
      const id = String(rec.id || '').replace(/\s+/g, '');
      if (!/^\d{10}$/.test(id)) return '编号必须为 10 位数字（8 位网点机构号 + 2 位序号）';
      if (rec.officeCode && id.slice(0, 8) !== String(rec.officeCode).replace(/\s+/g, '')) {
        return '编号前 8 位须与归属网点机构号一致';
      }
      const n = Number(id.slice(8));
      if (kind === 'scenic' && !((n >= 1 && n <= 40) || (n >= MANUAL_MIN && n <= MANUAL_MAX))) {
        return '风景日戳编号序号须为 01–40（自动段）或 81–99（备用段）';
      }
      if (kind === 'culture' && !((n >= 41 && n <= 80) || (n >= MANUAL_MIN && n <= MANUAL_MAX))) {
        return '文化日戳编号序号须为 41–80（自动段）或 81–99（备用段）';
      }
      if (this.isIdTaken(id, editingId)) return `编号 ${id} 已被占用，请更换编号`;
      return '';
    },

    // ==========================================================
    // CRUD
    // ==========================================================

    getAll() {
      return this._sortList(this._load(), 'id', 'asc');
    },

    getById(id) {
      return this._load().find(r => r.id === id) || null;
    },

    count() {
      return this._load().length;
    },

    /** 新增；编号重复或字段不合法返回 null（界面会先 validate 并提示） */
    add(record) {
      const rec = this._normalize({
        ...record,
        createdAt: record.createdAt || new Date().toISOString(),
      });
      if (this.validate(rec, '') !== '') return null;
      const list = this._load();
      if (list.some(r => r.id === rec.id)) return null;
      rec.updatedAt = new Date().toISOString();
      list.push(rec);
      this._save(list);
      this._notifyChange();
      return rec;
    },

    /**
     * 更新记录；允许改编号（updates.id）。新编号与现有记录冲突返回 { conflict: true }。
     * @returns {object|{conflict:boolean}|null}
     */
    update(oldId, updates) {
      const list = this._load();
      const idx = list.findIndex(r => r.id === oldId);
      if (idx === -1) return null;
      const patch = { ...updates };
      delete patch.createdAt;
      const newId = patch.id == null ? oldId : String(patch.id).replace(/\s+/g, '');
      const candidate = this._normalize({ ...list[idx], ...patch, id: newId, createdAt: list[idx].createdAt });
      if (this.isIdTaken(newId, oldId)) return { conflict: true };
      const err = this.validate(candidate, oldId);
      if (err) return { error: err };
      candidate.updatedAt = new Date().toISOString();
      list[idx] = candidate;
      this._save(list);
      this._notifyChange();
      return candidate;
    },

    /** 删除（先移入回收站，30 天内可在「数据安全 → 回收站」恢复） */
    remove(id) {
      const list = this._load();
      const idx = list.findIndex(r => r.id === id);
      if (idx === -1) return false;
      if (this._trashBin) {
        try {
          this._trashBin.add(list[idx]);
        } catch (e) {
          console.warn('[ScenicStore] 记录未能写入回收站:', e);
        }
      }
      list.splice(idx, 1);
      this._save(list);
      this._notifyChange();
      return true;
    },

    clear() {
      if (this._dbMode()) {
        window.PostmarkDB.save('scenics', []);
        this._notifyChange();
        return;
      }
      localStorage.removeItem(SCENIC_STORE_KEY);
      this._notifyChange();
    },

    replaceAll(list) {
      const arr = (Array.isArray(list) ? list : []).map(r => this._normalize(r));
      this._save(arr);
      this._notifyChange();
      return arr.length;
    },

    // ==========================================================
    // 旧风景 / 文化数据后台迁移（P2-03-02）
    // ==========================================================

    /**
     * 把普通日戳记录里的旧风景 / 文化数据（hasScenicPostmark / scenicNames）
     * 后台迁移到本表，并按网点建立关联。参考 MeterStore.seedFromRecords 的
     * 字段映射与去重思路：
     *   · 名称取 scenicNames，盖销日期取源记录 cancelDate（同为 YYYYMMDDHH）；
     *   · 类别统一 scenic（风景），由用户后续手动改；
     *   · 网点按源记录 institutionCode 在 OfficeLinks 解析，省 / 市 / 县 / 名称
     *     优先取网点快照，取不到回退源记录；机构号解析不到网点时列入待确认；
     *   · 只有标记没有名称的记录不生成日戳，列入待确认（保留在源记录）；
     *   · 去重：同网点 + 同名称视为同一枚，已存在则跳过并计入冲突；
     *   · 幂等：落 SCENIC_MIGRATE_KEY 标记，重启不重复执行；标记即使丢失，
     *     网点 + 名称去重也保证不重复插入。
     * 不修改源记录，不编造取值。返回 { auto, migrated, skipped, pending, conflicts }。
     */
    migrateFromRecords() {
      if (this._migrated()) {
        return { auto: false, migrated: 0, skipped: 0, pending: [], conflicts: [] };
      }
      if (typeof RecordStore === 'undefined' || typeof RecordStore.getAll !== 'function') {
        return { auto: false, migrated: 0, skipped: 0, pending: [], conflicts: [], error: 'RecordStore 不可用' };
      }

      const records = RecordStore.getAll();
      const existing = this._load();
      const usedIds = new Set(existing.map(r => r.id));
      // 去重键：网点机构号 + 戳名（同一枚日戳的可确认标识）
      const seenKeys = new Set();
      existing.forEach(r => {
        const code = String(r.officeCode || '').trim();
        const name = String(r.name || '').trim();
        if (code && name) seenKeys.add(code + '\u0001' + name);
      });

      const added = [];
      const pending = [];    // 只有标记没名称 / 解析不到网点 / 缺省市 / 编号段用尽 / 校验未过
      const conflicts = [];  // 同网点同名称日戳已存在（去重跳过）

      records.forEach(rec => {
        if (!rec || !rec.hasScenicPostmark) return;
        const rid = String(rec.id || '');
        const names = (Array.isArray(rec.scenicNames) ? rec.scenicNames : [])
          .map(n => String(n == null ? '' : n).trim())
          .filter(Boolean);

        // 网点解析：机构号 → OfficeLinks；省 / 市 / 县 / 名称优先网点快照，回退源记录
        const rawCode = String(rec.institutionCode || '').replace(/\s+/g, '');
        const office = (typeof OfficeLinks !== 'undefined' && typeof OfficeLinks.getByCode === 'function'
          && /^\d{8}$/.test(rawCode)) ? OfficeLinks.getByCode(rawCode) : null;
        const officeCode = office ? String(office.code || '').trim() : (/^\d{8}$/.test(rawCode) ? rawCode : '');
        const province = (office && String(office.province || '').trim()) || String(rec.province || '').trim();
        const city = (office && String(office.city || '').trim()) || String(rec.city || '').trim();
        const district = (office && String(office.district || '').trim()) || String(rec.district || '').trim();
        const officeName = (office && String(office.name || '').trim()) || String(rec.postOffice || '').trim();

        if (names.length === 0) {
          pending.push({ recordId: rid, reason: '只有标记没有名称' });
          return;
        }
        if (!officeCode || !province || !city) {
          pending.push({
            recordId: rid,
            names: names,
            reason: !officeCode ? '机构号无法解析到网点' : '缺少省 / 市',
          });
          return;
        }

        names.forEach(name => {
          const key = officeCode + '\u0001' + name;
          if (seenKeys.has(key)) {
            if (!conflicts.some(c => c.recordId === rid && c.name === name)) {
              conflicts.push({ recordId: rid, name: name, reason: '同网点同名称日戳已存在' });
            }
            return;
          }
          const id = this._pickAutoIdForMigration('scenic', officeCode, usedIds);
          if (!id) {
            pending.push({ recordId: rid, name: name, reason: '网点编号段已用尽' });
            return;
          }
          const built = this._normalize({
            id: id,
            kind: 'scenic',
            name: name,
            province: province,
            city: city,
            district: district,
            officeId: office ? String(office.id || '') : '',
            officeCode: officeCode,
            officeName: officeName,
            cancelDate: String(rec.cancelDate || '').trim(),
            notes: '',
            sourceRecordId: rid,
          });
          const err = this.validate(built, '');
          if (err) {
            pending.push({ recordId: rid, name: name, reason: '校验未通过：' + err });
            return;
          }
          usedIds.add(id);
          seenKeys.add(key);
          added.push(built);
        });
      });

      if (added.length > 0) {
        existing.push(...added);
        this._save(existing);
        this._notifyChange();
      }

      // 标记值为 JSON 摘要：pending / conflicts 供之后核对（P2-03-06 核对或用户验收）
      this._markMigrated({
        v: 1,
        at: new Date().toISOString(),
        migrated: added.length,
        skippedDuplicate: conflicts.length,
        pendingCount: pending.length,
        pending: pending,
        conflicts: conflicts,
      });
      return {
        auto: true,
        migrated: added.length,
        skipped: conflicts.length,
        pending: pending,
        conflicts: conflicts,
      };
    },

    /** 迁移是否已执行过（标记存在即视为已迁移） */
    _migrated() {
      try {
        if (this._dbMode()) {
          return !!window.PostmarkDB.getSetting(SCENIC_MIGRATE_KEY);
        }
        return !!localStorage.getItem(SCENIC_MIGRATE_KEY);
      } catch (e) {
        return true; // 读取失败按已迁移处理，避免重复迁移
      }
    },

    /** 落迁移标记（值为 JSON 摘要，供之后核对 pending / conflicts） */
    _markMigrated(summary) {
      try {
        const val = JSON.stringify(summary || { at: new Date().toISOString() });
        if (this._dbMode()) {
          window.PostmarkDB.setSetting(SCENIC_MIGRATE_KEY, val);
        } else {
          localStorage.setItem(SCENIC_MIGRATE_KEY, val);
        }
      } catch (e) { /* 落标记失败不阻断迁移结果 */ }
    },

    /**
     * 迁移批量取号：在风景段（01–40）取最小未被占用的编号。
     * usedIds 由调用方维护——迁移整批最后才落库，不能依赖 _load 的实时占用，
     * 否则同批多条会取到同一编号。段内用尽返回 ''（与 nextAutoId 口径一致）。
     */
    _pickAutoIdForMigration(kind, officeCode, usedIds) {
      const range = AUTO_RANGES[kind];
      const code = String(officeCode || '').replace(/\s+/g, '');
      if (!range || !/^\d{8}$/.test(code)) return '';
      for (let n = range.min; n <= range.max; n++) {
        const id = code + pad2(n);
        if (!usedIds.has(id)) return id;
      }
      return '';
    },

    _changeListeners: [],
    onChange(cb) {
      if (typeof cb === 'function') this._changeListeners.push(cb);
    },
    _notifyChange() {
      this._changeListeners.forEach(cb => {
        try { cb(); } catch (e) { console.error('[ScenicStore] 变更回调出错:', e); }
      });
    },
  };

  window.ScenicStore = ScenicStore;

  // 回收站：getTrash / trashCount / restore / purgeTrash / emptyTrash / replaceTrash
  if (typeof attachTrash === 'function') {
    attachTrash(ScenicStore, { key: SCENIC_TRASH_KEY, name: 'ScenicStore' });
  }

  /**
   * 恢复时编号必须保持原样：若原编号已被当前记录占用，不静默换号，
   * 记录留在回收站并返回 { conflict: true }（与 maintenance.js 的提示对应）。
   */
  if (typeof createTrashBin === 'function') {
    ScenicStore.restore = function (id) {
      const bin = this._trashBin;
      if (!bin) return false;
      const raw = bin.take(id);
      if (!raw) return false;
      const rec = this._normalize(raw);
      delete rec.deletedAt;
      const list = this._load();
      if (list.some(r => r.id === rec.id)) {
        // 放回回收站，保留原 deletedAt 让顺序不乱
        try { bin.add(raw); } catch (e) { console.warn('[ScenicStore] 冲突记录未能放回回收站:', e); }
        return { conflict: true };
      }
      rec.updatedAt = new Date().toISOString();
      list.push(rec);
      this._save(list);
      this._notifyChange();
      return true;
    };
  }
})();
