/**
 * 愿望清单存储 — localStorage 持久化 CRUD
 * =========================================
 * 依赖: 无（纯数据管理）
 *
 * 「愿望清单」是一张独立的数据表：记录打算去信求戳的邮局，
 * 以及寄出 / 收到回件的进度。与日戳记录、邮件记录都不互相写入。
 *
 * 每条记录结构:
 * {
 *   id: string,          // 内部 id
 *   province: string,    // 省 / 自治区 / 直辖市（用于匹配筛选）
 *   city: string,        // 市
 *   district: string,    // 县 / 区
 *   name: string,        // 邮局名称
 *   address: string,     // 邮局地址（含省 / 市 / 区 / 街道门牌）
 *   postalCode: string,  // 邮政编码
 *   content: string,     // 求戳内容（想求的戳种 / 数量 / 回邮方式等）
 *   status: string,      // 'todo' | 'sent' | 'replied' | 'abandoned'
 *   sendDate: string,    // 寄出日期 YYYY-MM-DD
 *   replyDate: string,   // 收到回件日期 YYYY-MM-DD
 *   notes: string,       // 备注（支持 Markdown）
 *   createdAt: string,   // ISO 时间戳
 *   updatedAt: string    // ISO 时间戳
 * }
 */

const WISH_STORE_KEY = 'postmark_wish_items';

const WishStore = {

  /** 状态取值与中文名（顺序即界面下拉框顺序） */
  STATUSES: ['todo', 'sent', 'replied', 'abandoned'],
  STATUS_LABEL: {
    todo: '待寄',
    sent: '已寄',
    replied: '已回',
    abandoned: '放弃',
  },
  DEFAULT_STATUS: 'todo',

  /** 表单里的业务字段（缺省补齐与脏数据纠正都以它为准） */
  FIELDS: [
    'province', 'city', 'district',
    'name', 'address', 'postalCode', 'content', 'status',
    'sendDate', 'replyDate', 'notes',
  ],

  /** 可排序要素（选项顺序即界面下拉框的顺序） */
  SORT_OPTIONS: [
    { key: 'createdAt', label: '录入时间' },
    { key: 'name', label: '邮局名称' },
    { key: 'status', label: '状态' },
    { key: 'sendDate', label: '寄出日期' },
    { key: 'replyDate', label: '收到日期' },
  ],

  // ==========================================================
  // 内部方法
  // ==========================================================
  _load() {
    try {
      const raw = localStorage.getItem(WISH_STORE_KEY);
      if (!raw) return [];
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return [];
      return list.map(r => this._normalize(r));
    } catch (e) {
      return [];
    }
  },

  _save(list) {
    localStorage.setItem(WISH_STORE_KEY, JSON.stringify(list));
  },

  _genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  },

  /** 补齐缺省字段、纠正非法取值（兼容手工改过的 localStorage） */
  _normalize(rec) {
    const r = { ...rec };
    // id 会被拼进列表的 data-id 属性：只接受字母数字，防止注入
    if (!r.id || !/^[A-Za-z0-9_-]+$/.test(String(r.id))) r.id = this._genId();
    this.FIELDS.forEach(f => {
      r[f] = r[f] == null ? '' : String(r[f]);
    });
    r.province = r.province.trim();
    r.city = r.city.trim();
    r.district = r.district.trim();
    r.name = r.name.trim();
    r.address = r.address.trim();
    r.postalCode = r.postalCode.trim();
    r.content = r.content.trim();
    r.notes = r.notes.trim();
    if (!this.STATUSES.includes(r.status)) r.status = this.DEFAULT_STATUS;
    r.sendDate = r.sendDate.trim();
    r.replyDate = r.replyDate.trim();
    r.createdAt = r.createdAt || new Date().toISOString();
    r.updatedAt = r.updatedAt || r.createdAt;
    return r;
  },

  // ==========================================================
  // 排序
  // ==========================================================
  _sortValue(rec, key) {
    // 状态按业务顺序排（待寄 → 已寄 → 已回 → 放弃），不按中文字典序
    if (key === 'status') return String(this.STATUSES.indexOf(rec.status));
    return String(rec[key] == null ? '' : rec[key]);
  },

  /**
   * 按指定要素排序（返回副本，不改动存储）。
   * 空值一律排在最后 —— 不管升序还是降序，否则「还没填日期的」会占满第一屏。
   * 同值时按录入时间新→旧回落，保证顺序稳定可预期。
   */
  _sortList(list, key, dir) {
    const k = this.SORT_OPTIONS.some(o => o.key === key) ? key : 'createdAt';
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
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
  },

  /** 按要素排序后的全部记录（界面排序用） */
  getSorted(key, dir) {
    return this._sortList(this._load(), key, dir);
  },

  // ==========================================================
  // CRUD
  // ==========================================================
  /** 全部记录（默认：录入时间新的在前） */
  getAll() {
    return this._sortList(this._load(), 'createdAt', 'desc');
  },

  getById(id) {
    return this._load().find(r => r.id === id) || null;
  },

  count() {
    return this._load().length;
  },

  /** 各状态的条数（工具栏摘要用） */
  countByStatus() {
    const out = {};
    this.STATUSES.forEach(s => { out[s] = 0; });
    this._load().forEach(r => {
      if (out[r.status] == null) out[r.status] = 0;
      out[r.status] += 1;
    });
    return out;
  },

  add(record) {
    const list = this._load();
    const rec = this._normalize({
      ...record,
      id: record.id || this._genId(),
      createdAt: record.createdAt || new Date().toISOString(),
    });
    rec.updatedAt = new Date().toISOString();
    list.push(rec);
    this._save(list);
    this._notifyChange();
    return rec;
  },

  /** 更新记录（不允许借 update 改 id / createdAt） */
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

  /** 状态流转（待寄 → 已寄 → 已回；也支持退回或标记放弃） */
  setStatus(id, status) {
    if (!this.STATUSES.includes(status)) return null;
    return this.update(id, { status });
  },

  remove(id) {
    const list = this._load();
    const idx = list.findIndex(r => r.id === id);
    if (idx === -1) return false;
    list.splice(idx, 1);
    this._save(list);
    this._notifyChange();
    return true;
  },

  // ==========================================================
  // 变更通知
  // ==========================================================
  _changeListeners: [],

  onChange(cb) {
    this._changeListeners.push(cb);
  },

  _notifyChange() {
    this._changeListeners.forEach(cb => {
      try { cb(); } catch (e) { console.error('[WishStore] 变更回调出错:', e); }
    });
  },
};
