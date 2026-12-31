/**
 * 愿望清单存储 — localStorage 持久化 CRUD
 * =========================================
 * 依赖: 无（纯数据管理；检查关联对象是否存在时才按需读 MailStore / RecordStore）
 *
 * 「愿望清单」是一张独立的数据表：记录打算去信求戳的邮局，
 * 以及寄出 / 收到回件的进度。与日戳记录、邮件记录各存各的数据，
 * 只通过下面三个关联字段互相引用（不复制业务内容）：
 *
 *   mailId    关联的「待发 / 在途 / 妥收」邮件 id（寄出的求戳信）
 *   recordId  关联的日戳记录 id（收到回件后录入的记录）
 *
 * 邮件 / 记录删除时由各自界面调用 unlinkMail / unlinkRecord 清掉引用；
 * 恢复备份等场景可以调用 reconcile() 一次性清理悬空引用。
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
 *   targetKinds: string[], // 具体所求戳种，空或缺省表示未指定
 *   status: string,      // 'todo' | 'sent' | 'replied' | 'abandoned'
 *   sendDate: string,    // 寄出日期 YYYY-MM-DD
 *   replyDate: string,   // 收到回件日期 YYYY-MM-DD
 *   notes: string,       // 备注（支持 Markdown）
 *   mailId: string,      // 关联邮件 id（可空）
 *   recordId: string,    // 关联日戳记录 id（可空）
 *   createdAt: string,   // ISO 时间戳
 *   updatedAt: string    // ISO 时间戳
 * }
 */

const WISH_STORE_KEY = 'postmark_wish_items';
/** 回收站：软删除的愿望（保留 30 天，可恢复） */
const WISH_TRASH_KEY = 'postmark_trash_wishes';

/** 关联字段的合法 id（会被拼进 data-id 属性，只接受字母数字与 _-） */
const WISH_LINK_ID_RE = /^[A-Za-z0-9_-]+$/;

/** 超期阈值（天）：待寄迟迟没寄出 / 已寄迟迟没回件 */
const WISH_OVERDUE_DAYS = { todo: 30, sent: 60 };

function wishClean(value) {
  return String(value == null ? '' : value).trim();
}

/**
 * 邮局名称归一化：去首尾空白、压缩连续空白、去掉末尾状态括注。
 * 与 Profile.normName 同口径，但这里不依赖 Profile（加载顺序更自由）。
 */
function wishNormName(value) {
  let s = wishClean(value).replace(/\s+/g, ' ');
  let prev;
  do {
    prev = s;
    s = s.replace(/\s*[（(][^（()）]*[）)]\s*$/, '').trim();
  } while (s !== prev);
  return s;
}

/** 本地日期 YYYY-MM-DD */
function wishToday() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** YYYY-MM-DD（或 ISO 时间戳）→ 当天 0 点的毫秒数；解析失败返回 NaN */
function wishDayNumber(value) {
  const s = wishClean(value);
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return NaN;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? Math.floor(t / 86400000) : NaN;
}

/** 距今多少天（按本地日期，忽略时分秒）；日期无效返回 null */
function wishDaysSince(value) {
  const n = wishDayNumber(value);
  if (!Number.isFinite(n)) return null;
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000;
  return Math.floor(today) - n;
}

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
  TARGET_LABEL: {
    ordinary: '普通日戳', delivery: '投递日戳', meter: '邮资机戳', scenic: '风景日戳', culture: '文化日戳',
  },

  /** 超期阈值（天），界面与统计共用 */
  OVERDUE_DAYS: WISH_OVERDUE_DAYS,

  /** 表单里的业务字段（缺省补齐与脏数据纠正都以它为准） */
  FIELDS: [
    'province', 'city', 'district',
    'name', 'address', 'postalCode', 'content', 'status',
    'sendDate', 'replyDate', 'notes',
    'mailId', 'recordId',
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
  /** P0-A：数据库可用时读写 SQLite（PostmarkDB），否则继续走 localStorage */
  _dbMode() {
    return typeof window !== 'undefined' && window.PostmarkDB
      && typeof window.PostmarkDB.isDb === 'function' && window.PostmarkDB.isDb();
  },

  _load() {
    if (this._dbMode()) {
      try {
        return window.PostmarkDB.load('wishes').map(r => this._normalize(r));
      } catch (e) {
        return [];
      }
    }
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
    if (this._dbMode()) {
      window.PostmarkDB.save('wishes', list);
      return;
    }
    localStorage.setItem(WISH_STORE_KEY, JSON.stringify(list));
  },

  _genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  },

  /** 关联 id：合法才保留，空串表示没有关联 */
  _normalizeLink(value) {
    const s = wishClean(value);
    return WISH_LINK_ID_RE.test(s) ? s : '';
  },

  /** 补齐缺省字段、纠正非法取值（兼容手工改过的 localStorage） */
  _normalize(rec) {
    const r = { ...rec };
    // id 会被拼进列表的 data-id 属性：只接受字母数字，防止注入
    if (!r.id || !WISH_LINK_ID_RE.test(String(r.id))) r.id = this._genId();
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
    if (r.targetKinds != null) r.targetKinds = this.cleanTargets(r.targetKinds);
    r.notes = r.notes.trim();
    if (!this.STATUSES.includes(r.status)) r.status = this.DEFAULT_STATUS;
    r.sendDate = r.sendDate.trim();
    r.replyDate = r.replyDate.trim();
    r.mailId = this._normalizeLink(r.mailId);
    r.recordId = this._normalizeLink(r.recordId);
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

  /**
   * 批量更新（批量标记状态用）：一次读写、一次通知，避免逐条 update 反复渲染。
   * @param {string[]} ids
   * @param {object|function(object):object} updates 固定补丁，或按记录生成补丁
   * @returns {number} 实际更新的条数
   */
  updateMany(ids, updates) {
    const wanted = new Set(Array.isArray(ids) ? ids : []);
    if (wanted.size === 0) return 0;
    const list = this._load();
    const now = new Date().toISOString();
    let n = 0;
    list.forEach((r, i) => {
      if (!wanted.has(r.id)) return;
      const patch = typeof updates === 'function' ? (updates(r) || {}) : (updates || {});
      const next = this._normalize({ ...r, ...patch, id: r.id });
      next.updatedAt = now;
      list[i] = next;
      n++;
    });
    if (n > 0) {
      this._save(list);
      this._notifyChange();
    }
    return n;
  },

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
        console.warn('[WishStore] 记录未能写入回收站:', e);
      }
    }
    list.splice(idx, 1);
    this._save(list);
    // 顺手清掉邮件 / 记录上的反向引用，避免留下指向已删愿望的悬空 id
    try {
      if (typeof MailStore !== 'undefined' && MailStore.getAll) {
        MailStore.getAll()
          .filter(m => m && m.wishId === id)
          .forEach(m => MailStore.update(m.id, { wishId: '' }));
      }
    } catch (e) { console.warn('[WishStore] 清理邮件关联失败:', e); }
    try {
      if (typeof RecordStore !== 'undefined' && RecordStore.getAll) {
        RecordStore.getAll()
          .filter(r => r && r.wishId === id)
          .forEach(r => RecordStore.update(r.id, { wishId: '' }));
      }
    } catch (e) { console.warn('[WishStore] 清理记录关联失败:', e); }
    this._notifyChange();
    return true;
  },

  /** 整表替换（恢复备份用） */
  replaceAll(list) {
    const arr = (Array.isArray(list) ? list : []).map(r => this._normalize(r));
    this._save(arr);
    this._notifyChange();
    return arr.length;
  },

  // ==========================================================
  // 关联与匹配
  // ==========================================================

  /**
   * 网点匹配键：省 | 有效市 | 县 | 归一化名称。
   * 直辖市的「有效市」取区县，与 Profile / 参考库口径一致。
   */
  officeKey(office) {
    const o = office || {};
    const province = wishClean(o.province);
    const city = wishClean(o.city);
    const district = wishClean(o.district);
    const isMunicipality = ['北京市', '天津市', '上海市', '重庆市'].includes(province);
    const effCity = isMunicipality ? (district || city) : city;
    return [province, effCity, district, wishNormName(o.name || o.postOffice)].join('|');
  },

  cleanTargets(kinds) {
    return Object.keys(this.TARGET_LABEL).filter(k => Array.isArray(kinds) && kinds.includes(k));
  },

  // 旧愿望只识别完整的戳种枚举，避免把「不需要风景日戳」当作求戳目标。
  targets(wish) {
    if (wish.targetKinds?.length) return this.cleanTargets(wish.targetKinds);
    const names = wishClean(wish.content).split(/[、，,\s]+/);
    const kinds = names.map(name => Object.keys(this.TARGET_LABEL).find(k => this.TARGET_LABEL[k] === name));
    return kinds.every(Boolean) ? this.cleanTargets(kinds) : [];
  },

  requestText(wish) {
    const kinds = this.cleanTargets(wish.targetKinds).map(k => this.TARGET_LABEL[k]).join('、');
    const content = wishClean(wish.content);
    return kinds === content ? content : [kinds, content].filter(Boolean).join(' · ');
  },

  // 批量判重必须能确定网点。沿用归一化名称及区划规则，不用同邮编代替同网点。
  officeIndex(list = this._load()) {
    const byName = new Map();
    const city = o => ['北京市', '天津市', '上海市', '重庆市'].includes(o.province) ? o.province : o.city;
    const add = w => {
      const key = wishNormName(w.name);
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(w);
    };
    list.forEach(add);
    const find = po => (byName.get(wishNormName(po.name || po.postOffice)) || []).filter(w => {
      if (w.province && po.province && w.province !== po.province) return false;
      // 旧表单可以不选省。仅凭局名会把全国同名局都标成已有愿望。
      if (!w.province || !po.province) {
        return Boolean((w.postalCode && w.postalCode === po.postalCode) || (w.address && w.address === po.address));
      }
      if (po.regionOffice || this.officeKey(w) === this.officeKey(po)) return true;
      if (w.district && po.district && w.district !== po.district) return false;
      if (city(w) && city(po) && city(w) !== city(po)) return false;
      // 区划不全时，已有的不同邮编可排除同名误匹配。
      return !w.postalCode || !po.postalCode || w.postalCode === po.postalCode;
    });
    return { find, add };
  },

  /** 网点级目标只建一次。按戳种补求时，仅跳过同局已有的具体目标。 */
  remainingTargets(wishes, kinds) {
    const requested = new Set(wishes.flatMap(w => this.targets(w)));
    return this.cleanTargets(kinds).filter(k => !requested.has(k));
  },

  /** 从参考库、地图或比对报告加入愿望。prepare 在实际提交前按最新收藏复核。 */
  async addOfficeTargets(prepare) {
    const apply = () => {
      const list = this._load();
      const index = this.officeIndex(list);
      const added = [];
      const now = new Date().toISOString();
      for (const { po, address, kinds } of prepare()) {
        const existing = index.find(po);
        const targetKinds = this.remainingTargets(existing, kinds);
        if (kinds.length ? !targetKinds.length : existing.length) continue;
        const name = PODatabase.cleanOfficeName(po.name);
        if (!name || !wishClean(address)) throw new Error('请补齐网点名称和详细地址');
        const record = this._normalize({
          name, province: po.province, city: PostmarkData.normalizeMunicipalityCity(po.province, po.city),
          district: po.district, postalCode: po.postalCode, address, targetKinds,
          createdAt: now, updatedAt: now,
        });
        added.push(record);
        index.add(record);
      }
      if (added.length) this._save(list.concat(added));
      return added;
    };
    const added = this._dbMode() ? await window.PostmarkDB.commitBatch(apply) : apply();
    if (added.length) this._notifyChange();
    return added;
  },

  /** 这条愿望关联的邮件记录（不存在 / 未关联时返回 null） */
  getLinkedMail(wish) {
    const id = wish && wish.mailId;
    if (!id || typeof MailStore === 'undefined' || !MailStore.getById) return null;
    try { return MailStore.getById(id); } catch (e) { return null; }
  },

  /** 这条愿望关联的日戳记录（不存在 / 未关联时返回 null） */
  getLinkedRecord(wish) {
    const id = wish && wish.recordId;
    if (!id || typeof RecordStore === 'undefined' || !RecordStore.getById) return null;
    try { return RecordStore.getById(id); } catch (e) { return null; }
  },

  findByMailId(mailId) {
    const id = this._normalizeLink(mailId);
    if (!id) return null;
    return this._load().find(r => r.mailId === id) || null;
  },

  findByRecordId(recordId) {
    const id = this._normalizeLink(recordId);
    if (!id) return null;
    return this._load().find(r => r.recordId === id) || null;
  },

  /**
   * 按网点找愿望（录入日戳 / 生成邮件时用）。
   * 先按「省 + 归一化名称」匹配（县区两边都有值时要求一致），
   * 名称对不上再退回 6 位邮编；同名多条时优先未关联记录、状态更靠后的。
   *
   * @param {{province?:string, city?:string, district?:string, name?:string,
   *          postOffice?:string, postalCode?:string}} office
   * @returns {object|null}
   */
  findMatch(office) {
    const o = office || {};
    const province = wishClean(o.province);
    const district = wishClean(o.district);
    const name = wishNormName(o.name || o.postOffice);
    const postal = wishClean(o.postalCode);
    const list = this._load();

    const score = (w) => {
      let s = 0;
      if (!w.recordId) s += 8;                       // 还没建记录的优先
      if (w.status === 'sent') s += 4;
      else if (w.status === 'todo') s += 3;
      else if (w.status === 'replied') s += 2;
      else s += 1;                                   // abandoned
      return s;
    };
    const pick = (arr) => arr.slice().sort((a, b) => {
      const d = score(b) - score(a);
      if (d !== 0) return d;
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    })[0] || null;

    if (name) {
      const byName = list.filter((w) => {
        if (province && w.province && w.province !== province) return false;
        if (wishNormName(w.name) !== name) return false;
        if (district && w.district && w.district !== district) return false;
        return true;
      });
      if (byName.length) return pick(byName);
    }

    if (/^\d{6}$/.test(postal)) {
      const byPostal = list.filter((w) => w.postalCode === postal
        && (!province || !w.province || w.province === province));
      if (byPostal.length) return pick(byPostal);
    }

    return null;
  },

  /** 关联一封邮件（mailId 传空串即解除关联） */
  linkMail(wishId, mailId) {
    return this.update(wishId, { mailId: this._normalizeLink(mailId) });
  },

  /**
   * 关联一条日戳记录，并默认把愿望推进到「已回」。
   * @param {string} wishId
   * @param {string} recordId
   * @param {{markReplied?:boolean, replyDate?:string}} [opts]
   */
  linkRecord(wishId, recordId, opts) {
    const o = opts || {};
    const patch = { recordId: this._normalizeLink(recordId) };
    if (o.markReplied !== false) {
      const wish = this.getById(wishId);
      patch.status = 'replied';
      patch.replyDate = (wish && wish.replyDate) || wishClean(o.replyDate) || wishToday();
    }
    return this.update(wishId, patch);
  },

  /**
   * 邮件状态变化时推进愿望：邮件进入在途 / 妥收后，待寄的愿望自动变「已寄」。
   * 不会把「已寄」回退成「待寄」（求戳信也可能走了别的渠道）。
   * @param {object} mail MailStore 记录
   * @returns {object|null} 更新后的愿望（没有关联时返回 null）
   */
  applyMailStatus(mail) {
    if (!mail || !mail.id) return null;
    let wish = mail.wishId ? this.getById(mail.wishId) : null;
    if (!wish) wish = this.findByMailId(mail.id);
    if (!wish) return null;

    const patch = {};
    if (wish.mailId !== mail.id) patch.mailId = mail.id;
    if ((mail.status === 'transit' || mail.status === 'delivered') && wish.status === 'todo') {
      patch.status = 'sent';
      if (!wish.sendDate) patch.sendDate = wishClean(mail.sendDate) || wishToday();
    }
    if (Object.keys(patch).length === 0) return wish;
    return this.update(wish.id, patch);
  },

  /** 邮件被删除：清掉愿望上的 mailId */
  unlinkMail(mailId) {
    const id = this._normalizeLink(mailId);
    if (!id) return 0;
    const list = this._load();
    let n = 0;
    list.forEach((w) => {
      if (w.mailId !== id) return;
      w.mailId = '';
      w.updatedAt = new Date().toISOString();
      n++;
    });
    if (n > 0) {
      this._save(list);
      this._notifyChange();
    }
    return n;
  },

  /** 日戳记录被删除：清掉愿望上的 recordId（状态不回退，用户可手动改） */
  unlinkRecord(recordId) {
    const id = this._normalizeLink(recordId);
    if (!id) return 0;
    const list = this._load();
    let n = 0;
    list.forEach((w) => {
      if (w.recordId !== id) return;
      w.recordId = '';
      w.updatedAt = new Date().toISOString();
      n++;
    });
    if (n > 0) {
      this._save(list);
      this._notifyChange();
    }
    return n;
  },

  /**
   * 清理指向已删除邮件 / 记录的悬空关联。
   * 邮件与记录表都不可用时（例如离线脚本）直接跳过，不动数据。
   * @returns {{mail:number, record:number}}
   */
  reconcile() {
    const mailIds = new Set();
    const recordIds = new Set();
    let canCheckMail = false;
    let canCheckRecord = false;
    try {
      if (typeof MailStore !== 'undefined' && MailStore.getAll) {
        MailStore.getAll().forEach(m => { if (m && m.id) mailIds.add(m.id); });
        canCheckMail = true;
      }
    } catch (e) { canCheckMail = false; }
    try {
      if (typeof RecordStore !== 'undefined' && RecordStore.getAll) {
        RecordStore.getAll().forEach(r => { if (r && r.id) recordIds.add(r.id); });
        canCheckRecord = true;
      }
    } catch (e) { canCheckRecord = false; }

    const list = this._load();
    let mail = 0;
    let record = 0;
    list.forEach((w) => {
      if (canCheckMail && w.mailId && !mailIds.has(w.mailId)) {
        w.mailId = '';
        mail++;
      }
      if (canCheckRecord && w.recordId && !recordIds.has(w.recordId)) {
        w.recordId = '';
        record++;
      }
    });
    if (mail + record > 0) {
      this._save(list);
      this._notifyChange();
    }
    return { mail, record };
  },

  // ==========================================================
  // 求戳统计（Profile / 统计页 / 徽章共用）
  // ==========================================================

  /** 回件天数：寄出日期到收到日期的天数；缺日期或为负返回 null */
  replyDays(rec) {
    if (!rec) return null;
    const send = wishDayNumber(rec.sendDate);
    const reply = wishDayNumber(rec.replyDate);
    if (!Number.isFinite(send) || !Number.isFinite(reply)) return null;
    const days = reply - send;
    return days >= 0 ? days : null;
  },

  /**
   * 超期信息：待寄超过 30 天 / 已寄超过 60 天没回件。
   * @returns {null|{kind:'todo'|'sent', days:number, limit:number, over:number}}
   */
  overdueInfo(rec) {
    if (!rec) return null;
    const limit = WISH_OVERDUE_DAYS[rec.status];
    if (!limit) return null;
    const since = rec.status === 'todo' ? rec.createdAt : rec.sendDate;
    const days = wishDaysSince(since);
    if (days == null || days <= limit) return null;
    return { kind: rec.status, days, limit, over: days - limit };
  },

  /**
   * 汇总一次（统计页、成就、首页提醒用）。
   * @returns {{total:number, byStatus:object, todo:number, sent:number,
   *            replied:number, abandoned:number, avgReplyDays:number|null,
   *            replyDaysCount:number, overdueTodo:number, overdueSent:number,
   *            overdueTotal:number, byProvince:Map<string,number>,
   *            replies:Array<object>}}
   */
  stats() {
    return this.statsOf(this._load());
  },

  /**
   * 对给定列表做同一套汇总（Profile 已经取到列表时避免重复读 localStorage）。
   * @param {Array} list
   * @returns {object} 结构同 stats()
   */
  statsOf(list) {
    const arr = Array.isArray(list) ? list : [];
    const byStatus = { todo: 0, sent: 0, replied: 0, abandoned: 0 };
    const byProvince = new Map();
    const replies = [];
    let daysSum = 0;
    let daysCount = 0;
    let overdueTodo = 0;
    let overdueSent = 0;

    arr.forEach((r) => {
      if (!r) return;
      if (byStatus[r.status] == null) byStatus[r.status] = 0;
      byStatus[r.status]++;
      if (r.province) byProvince.set(r.province, (byProvince.get(r.province) || 0) + 1);

      const info = this.overdueInfo(r);
      if (info) {
        if (info.kind === 'todo') overdueTodo++;
        else overdueSent++;
      }

      if (r.status === 'replied') {
        const days = this.replyDays(r);
        if (days != null) {
          daysSum += days;
          daysCount++;
        }
        replies.push({
          id: r.id,
          name: r.name,
          province: r.province,
          city: r.city,
          district: r.district,
          sendDate: r.sendDate,
          replyDate: r.replyDate,
          days,
          mailId: r.mailId,
          recordId: r.recordId,
        });
      }
    });

    return {
      total: arr.length,
      byStatus,
      todo: byStatus.todo || 0,
      sent: byStatus.sent || 0,
      replied: byStatus.replied || 0,
      abandoned: byStatus.abandoned || 0,
      avgReplyDays: daysCount > 0 ? Math.round((daysSum / daysCount) * 10) / 10 : null,
      replyDaysCount: daysCount,
      overdueTodo,
      overdueSent,
      overdueTotal: overdueTodo + overdueSent,
      byProvince,
      replies,
    };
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

// 回收站：getTrash / trashCount / restore / purgeTrash / emptyTrash / replaceTrash
if (typeof attachTrash === 'function') {
  attachTrash(WishStore, { key: WISH_TRASH_KEY, name: 'WishStore' });
}
