/**
 * 邮件收发记录存储 — localStorage 持久化 CRUD
 * ===========================================
 * 依赖: 无 (纯数据管理)
 *
 * 「待发 / 在途 / 妥收」三个模块**共用这一张表**，用 status 字段区分：
 *   pending   = 待发
 *   transit   = 在途
 *   delivered = 妥收
 *
 * 每条记录结构:
 * {
 *   id: string,          // 内部 id
 *   status: string,      // 'pending' | 'transit' | 'delivered'
 *   sendDate: string,    // 发出日期 YYYY-MM-DD（可直接按字符串排序）
 *   mailType: string,    // 邮件种类
 *   mailNo: string,      // 邮件号码
 *   fromPlace: string,   // 寄出地
 *   toPlace: string,     // 寄达地
 *   content: string,     // 内容
 *   wishId: string,      // 关联的愿望清单 id（求戳信，可空）
 *   createdAt: string,   // ISO 时间戳
 *   updatedAt: string    // ISO 时间戳
 * }
 */

const MAIL_STORE_KEY = 'postmark_mail_items';
/** 回收站：软删除的邮件（保留 30 天，可恢复） */
const MAIL_TRASH_KEY = 'postmark_trash_mails';
/** 自动清理计数：已妥收且寄出超过保留期的邮件被删除后，只留下累计条数 */
const MAIL_ARCHIVE_KEY = 'postmark_mail_archive';
/** 妥收邮件的保留天数：寄出日期超过这么多天即自动删除（只保留计数） */
const MAIL_DELIVERED_KEEP_DAYS = 60;

const MailStore = {

  /** 状态取值与中文名（顺序即流转顺序） */
  STATUSES: ['pending', 'transit', 'delivered'],
  STATUS_LABEL: { pending: '待发', transit: '在途', delivered: '妥收' },

  /**
   * 邮件种类限定为这两种。
   * 平信没有条码，因此**不强制**填邮件号码；挂号信必须填。
   * 只有挂号信能按号码查询，平信号码仅用于统计。
   */
  MAIL_TYPES: ['平信', '挂号信'],
  NO_BARCODE_TYPE: '平信',
  DEFAULT_MAIL_TYPE: '平信',

  /** 该种类是否必须填写邮件号码 */
  requiresMailNo(type) {
    return type !== this.NO_BARCODE_TYPE;
  },

  /** 该种类是否支持按邮件号码查询（平信无法查询，号码只做统计） */
  canQuery(type) {
    return this.requiresMailNo(type);
  },

  // ==========================================================
  // 内部方法
  // ==========================================================
  /** P0-A：数据库可用时读写 SQLite（PostmarkDB），否则继续走 localStorage */
  _dbMode() {
    return typeof window !== 'undefined' && window.PostmarkDB
      && typeof window.PostmarkDB.isDb === 'function' && window.PostmarkDB.isDb();
  },

  _load() {
    if (this._dbMode()) {
      try {
        return window.PostmarkDB.load('mails').map(r => this._normalize(r));
      } catch (e) {
        return [];
      }
    }
    try {
      const raw = localStorage.getItem(MAIL_STORE_KEY);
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
      window.PostmarkDB.save('mails', list);
      return;
    }
    localStorage.setItem(MAIL_STORE_KEY, JSON.stringify(list));
  },

  _genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  },

  /** 补齐缺省字段、纠正非法状态（兼容手工改过的 localStorage） */
  _normalize(rec) {
    const r = { ...rec };
    r.id = r.id || this._genId();
    if (!this.STATUSES.includes(r.status)) r.status = 'pending';
    r.sendDate = r.sendDate || '';
    r.mailType = r.mailType || '';
    r.mailNo = r.mailNo || '';
    r.fromPlace = r.fromPlace || '';
    r.toPlace = r.toPlace || '';
    r.content = r.content || '';
    // wishId 会被拼进 data-* 属性：只接受字母数字与 _-，其余一律当作没有关联
    const wishId = String(r.wishId == null ? '' : r.wishId).trim();
    r.wishId = /^[A-Za-z0-9_-]+$/.test(wishId) ? wishId : '';
    r.createdAt = r.createdAt || new Date().toISOString();
    r.updatedAt = r.updatedAt || r.createdAt;
    return r;
  },

  /** 列表排序：待发按「最早要发的在前」，在途 / 妥收按最新在前 */
  _sort(list, status) {
    const dir = status === 'pending' ? 1 : -1;
    return list.slice().sort((a, b) => {
      const d = String(a.sendDate).localeCompare(String(b.sendDate));
      if (d !== 0) return d * dir;
      return String(a.createdAt).localeCompare(String(b.createdAt)) * dir;
    });
  },

  // ==========================================================
  // CRUD
  // ==========================================================

  /** 全部记录（按时间倒序，不区分状态） */
  getAll() {
    return this._load();
  },

  /** 按状态取列表（已排好序） */
  getByStatus(status) {
    return this._sort(this._load().filter(r => r.status === status), status);
  },

  getById(id) {
    return this._load().find(r => r.id === id) || null;
  },

  /** 某条愿望关联的邮件（按发出日期取最新一封；没有关联返回 null） */
  findByWishId(wishId) {
    const id = String(wishId == null ? '' : wishId).trim();
    if (!id) return null;
    const list = this._load().filter(r => r.wishId === id);
    if (list.length === 0) return null;
    return list.sort((a, b) => String(b.sendDate || '').localeCompare(String(a.sendDate || '')))[0];
  },

  /** 某状态下的条数（侧边栏角标等可用） */
  count(status) {
    const list = this._load();
    return status ? list.filter(r => r.status === status).length : list.length;
  },

  /**
   * 新增记录。
   * 业务上只有「待发」模块会调用它，因此缺省状态为 pending；
   * 其它状态由 setStatus() 流转而来，不要在别处直接传入别的 status。
   */
  add(record) {
    const list = this._load();
    const rec = this._normalize({
      ...record,
      status: this.STATUSES.includes(record.status) ? record.status : 'pending',
      id: record.id || this._genId(),
      createdAt: record.createdAt || new Date().toISOString(),
    });
    rec.updatedAt = new Date().toISOString();
    list.push(rec);
    this._save(list);
    this._notifyChange();
    return rec;
  },

  /** 更新记录（不允许借 update 改 id / createdAt；status 请走 setStatus） */
  update(id, updates) {
    const list = this._load();
    const idx = list.findIndex(r => r.id === id);
    if (idx === -1) return null;
    const patch = { ...updates };
    delete patch.id;
    delete patch.createdAt;
    if (patch.status && !this.STATUSES.includes(patch.status)) delete patch.status;
    list[idx] = this._normalize({ ...list[idx], ...patch, id });
    list[idx].updatedAt = new Date().toISOString();
    this._save(list);
    this._notifyChange();
    return list[idx];
  },

  /** 状态流转（待发 → 在途 → 妥收，也支持退回） */
  setStatus(id, status) {
    if (!this.STATUSES.includes(status)) return null;
    return this.update(id, { status });
  },

  /** 删除记录（先移入回收站，30 天内可在「数据安全 → 回收站」恢复） */
  remove(id) {
    const list = this._load();
    const idx = list.findIndex(r => r.id === id);
    if (idx === -1) return false;
    const rec = list[idx];
    // 先移入回收站：删错了 30 天内还能从「数据安全 → 回收站」恢复
    if (this._trashBin) {
      try {
        this._trashBin.add(rec);
      } catch (e) {
        console.warn('[MailStore] 记录未能写入回收站:', e);
      }
    }
    list.splice(idx, 1);
    this._save(list);
    this._notifyChange();
    return true;
  },

  /** 清空（全部状态） */
  clear() {
    if (this._dbMode()) {
      window.PostmarkDB.save('mails', []);
      this._notifyChange();
      return;
    }
    localStorage.removeItem(MAIL_STORE_KEY);
    this._notifyChange();
  },

  // ==========================================================
  // 妥收邮件自动清理（只保留计数）
  // ==========================================================
  /** 保留天数（寄出日期超过该天数即清理） */
  DELIVERED_KEEP_DAYS: MAIL_DELIVERED_KEEP_DAYS,

  /** 已自动清理的妥收邮件累计条数（旧数据 / 损坏时按 0 处理） */
  archivedCount() {
    if (this._dbMode()) {
      try {
        const n = Number(window.PostmarkDB.getSetting(MAIL_ARCHIVE_KEY));
        return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
      } catch (e) {
        return 0;
      }
    }
    try {
      const n = Number(localStorage.getItem(MAIL_ARCHIVE_KEY));
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    } catch (e) {
      return 0;
    }
  },

  /** 本地日期距今天数（忽略时分秒）；日期无效返回 null */
  _daysSince(dateStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
    if (!m) return null;
    const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number.isNaN(start.getTime())) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.floor((today - start) / 86400000);
  },

  /**
   * 清理已妥收且寄出超过 60 天的邮件：直接从主表删除（不进回收站），
   * 累计清理条数写入 MAIL_ARCHIVE_KEY。只处理 status=delivered 且
   * sendDate 可解析为 YYYY-MM-DD 的记录；待发 / 在途 / 日期无效的一律保留。
   * @returns {number} 本次清理条数（0 表示没有变化，不触发通知）
   */
  purgeExpiredDelivered() {
    const list = this._load();
    const kept = [];
    const removedIds = [];
    list.forEach((r) => {
      if (r.status === 'delivered') {
        const days = this._daysSince(r.sendDate);
        if (days != null && days > MAIL_DELIVERED_KEEP_DAYS) { removedIds.push(r.id); return; }
      }
      kept.push(r);
    });
    if (removedIds.length === 0) return 0;
    this._save(kept);
    try {
      if (this._dbMode()) {
        window.PostmarkDB.setSetting(MAIL_ARCHIVE_KEY, String(this.archivedCount() + removedIds.length));
      } else {
        localStorage.setItem(MAIL_ARCHIVE_KEY, String(this.archivedCount() + removedIds.length));
      }
    } catch (e) {
      console.warn('[MailStore] 清理计数写入失败:', e);
    }
    // 清掉愿望上指向被清理邮件的 mailId，避免留下悬空关联
    if (typeof WishStore !== 'undefined' && typeof WishStore.unlinkMail === 'function') {
      removedIds.forEach((id) => {
        try { WishStore.unlinkMail(id); } catch (e) { /* 愿望侧清理失败不影响清理本身 */ }
      });
    }
    this._notifyChange();
    return removedIds.length;
  },

  /**
   * 整表替换（恢复备份用）。
   * @param {Array} list
   * @returns {number} 写入条数
   */
  replaceAll(list) {
    const arr = (Array.isArray(list) ? list : []).map(r => this._normalize(r));
    this._save(arr);
    this._notifyChange();
    return arr.length;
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
      try { cb(); } catch (e) { console.error('[MailStore] 变更回调出错:', e); }
    });
  },
};

// 回收站：getTrash / trashCount / restore / purgeTrash / emptyTrash / replaceTrash
if (typeof attachTrash === 'function') {
  attachTrash(MailStore, { key: MAIL_TRASH_KEY, name: 'MailStore' });
}
