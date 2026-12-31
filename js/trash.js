/**
 * 回收站通用实现 — 给「日戳记录」以外的几张表共用
 * ================================================
 * 依赖: 无（只用 localStorage / window）
 *
 * 日戳记录的回收站写在 store.js 里（历史更长，还带编辑历史清理）。
 * 邮资机戳 / 邮件 / 国际退信 / 愿望清单四张表结构相似，这里做一份通用实现：
 *   attachTrash(MailStore, { key: 'postmark_trash_mails', name: 'MailStore' });
 * 挂上之后该 store 会多出：
 *   getTrash() / trashCount() / restore(id) / purgeTrash(id) / emptyTrash()
 *   replaceTrash(list) / mergeTrash(list)
 *
 * 删除动作仍由各 store 自己的 remove() 负责：先把记录从主表摘掉，
 * 再调 this._trashBin.add(record) 写进回收站。回收站读写失败不抛出到界面，
 * 只在控制台留一条警告 —— 删除本身已经生效，不能让用户以为没删掉。
 *
 * 保留期与日戳记录一致：30 天，读取回收站时顺手清理过期的。
 */

(function () {
  /** 回收站保留天数 */
  const RETENTION_DAYS = 30;
  const DAY_MS = 24 * 60 * 60 * 1000;

  /** localStorage 键 → 数据库回收站 kind（P0-A） */
  const TRASH_KINDS = {
    postmark_trash_records: 'records',
    postmark_trash_meters: 'meters',
    postmark_trash_mails: 'mails',
    postmark_trash_returns: 'returns',
    postmark_trash_wishes: 'wishes',
    postmark_trash_scenics: 'scenics',
    postmark_trash_offices: 'offices',
    postmark_trash_images: 'images',
  };

  function dbMode() {
    return typeof window !== 'undefined' && window.PostmarkDB
      && typeof window.PostmarkDB.isDb === 'function' && window.PostmarkDB.isDb();
  }

  /**
   * 建一个回收站实例（一个 localStorage 键一份）。
   * @param {string} key localStorage 键
   * @returns {object} 读写接口
   */
  function createTrashBin(key) {
    if (!key) throw new Error('createTrashBin: 缺少 localStorage 键');
    let cache = null;
    const dbKind = TRASH_KINDS[key] || '';

    // 数据库模式下写失败会回滚缓存：丢掉本地引用，下次从 PostmarkDB 重新取
    if (dbKind && typeof window !== 'undefined' && window.PostmarkDB
        && typeof window.PostmarkDB.on === 'function') {
      window.PostmarkDB.on('trash_' + dbKind, () => { cache = null; });
    }

    function load() {
      if (cache) return cache;
      if (dbKind && dbMode()) {
        cache = window.PostmarkDB.loadTrash(dbKind);
        return cache;
      }
      try {
        const raw = localStorage.getItem(key);
        if (!raw) { cache = []; return cache; }
        const list = JSON.parse(raw);
        cache = Array.isArray(list) ? list.filter(r => r && typeof r === 'object') : [];
      } catch (e) {
        cache = [];
      }
      return cache;
    }

    function save(list) {
      if (dbKind && dbMode()) {
        cache = list;
        window.PostmarkDB.saveTrash(dbKind, list);
        return;
      }
      try {
        localStorage.setItem(key, JSON.stringify(list));
      } catch (e) {
        // 配额满等情况：清掉缓存，让下次读回真实数据
        cache = null;
        throw e;
      }
      cache = list;
    }

    /** 清掉超过保留期的条目；deletedAt 认不出来的宁可保留 */
    function purgeExpired() {
      const list = load();
      if (list.length === 0) return 0;
      const cutoff = Date.now() - RETENTION_DAYS * DAY_MS;
      const kept = list.filter((r) => {
        const t = Date.parse(r.deletedAt || '');
        return !Number.isFinite(t) || t >= cutoff;
      });
      if (kept.length === list.length) return 0;
      save(kept);
      return list.length - kept.length;
    }

    return {
      key,

      /** 把一条记录移进回收站（自动补 deletedAt） */
      add(record) {
        const list = load();
        list.push({ ...record, deletedAt: new Date().toISOString() });
        save(list);
        purgeExpired();
      },

      /** 回收站里的记录（新的在前；顺手清理过期的） */
      list() {
        purgeExpired();
        return load()
          .slice()
          .sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || '')));
      },

      count() {
        purgeExpired();
        return load().length;
      },

      /** 取出并删除一条（恢复用；取不到返回 null） */
      take(id) {
        const list = load();
        const idx = list.findIndex(r => r.id === id);
        if (idx === -1) return null;
        const [rec] = list.splice(idx, 1);
        save(list);
        return rec;
      },

      /** 彻底删除一条（不可恢复） */
      remove(id) {
        const list = load();
        const idx = list.findIndex(r => r.id === id);
        if (idx === -1) return false;
        list.splice(idx, 1);
        save(list);
        return true;
      },

      /** 清空回收站，返回清掉的条数 */
      empty() {
        const n = load().length;
        if (dbKind && dbMode()) {
          cache = [];
          window.PostmarkDB.saveTrash(dbKind, []);
          return n;
        }
        localStorage.removeItem(key);
        cache = [];
        return n;
      },

      /** 整表替换（恢复备份用） */
      replaceAll(list) {
        const arr = (Array.isArray(list) ? list : []).filter(r => r && typeof r === 'object');
        save(arr);
        return arr.length;
      },

      /** 合并（恢复备份用）：按 id 只补缺失的 */
      merge(list) {
        const incoming = (Array.isArray(list) ? list : []).filter(r => r && typeof r === 'object');
        const current = load();
        const ids = new Set(current.map(r => r && r.id));
        const extra = incoming.filter(r => r && r.id && !ids.has(r.id));
        if (extra.length > 0) save(current.concat(extra));
        return { added: extra.length, updated: 0, skipped: incoming.length - extra.length };
      },
    };
  }

  /**
   * 给一个 store 挂上回收站方法。
   * store 需要提供 _load / _save / _normalize / _genId / _notifyChange。
   *
   * @param {object} store
   * @param {{key:string, name?:string}} options
   * @returns {object} 同一个 store
   */
  function attachTrash(store, options) {
    const opts = options || {};
    const label = opts.name || opts.key || 'store';
    if (!store || typeof store !== 'object') throw new Error(`attachTrash: ${label} 不是对象`);
    if (!opts.key) throw new Error(`attachTrash: ${label} 缺少回收站键`);

    const bin = createTrashBin(opts.key);
    store.TRASH_KEY = opts.key;
    store._trashBin = bin;

    store.getTrash = function () { return bin.list(); };
    store.trashCount = function () { return bin.count(); };

    /**
     * 从回收站恢复一条。
     * 原 id 已被新记录占用时换一个新 id，避免恢复后出现两条同 id。
     */
    store.restore = function (id) {
      const raw = bin.take(id);
      if (!raw) return false;

      const rec = this._normalize(raw);
      delete rec.deletedAt;

      const list = this._load();
      if (list.some(r => r.id === rec.id)) rec.id = this._genId();
      rec.updatedAt = new Date().toISOString();
      list.push(rec);
      this._save(list);

      // 愿望清单恢复后可能留下指向已删邮件 / 记录的关联，顺手核对一次
      if (typeof this.reconcile === 'function') {
        try {
          this.reconcile();
        } catch (e) {
          console.warn(`[${label}] 恢复后清理关联失败:`, e);
        }
      }

      this._notifyChange();
      return true;
    };

    store.purgeTrash = function (id) {
      const ok = bin.remove(id);
      if (ok) this._notifyChange();
      return ok;
    };

    store.emptyTrash = function () {
      const n = bin.empty();
      if (n > 0) this._notifyChange();
      return n;
    };

    store.replaceTrash = function (list) {
      const n = bin.replaceAll(list);
      this._notifyChange();
      return n;
    };

    store.mergeTrash = function (list) {
      const r = bin.merge(list);
      if (r.added > 0) this._notifyChange();
      return r;
    };

    return store;
  }

  window.createTrashBin = createTrashBin;
  window.attachTrash = attachTrash;
})();
