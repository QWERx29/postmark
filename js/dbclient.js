/**
 * 前端数据库客户端（P0-A）
 * =============================================
 * 启动时同步拉取 /api/db/bootstrap，把数据库里的全部业务数据放进内存缓存；
 * 各 Store 的公开方法名、返回值保持不变，内部读写改走这里。
 *
 * - mode === 'db'      : 读写 SQLite（写操作排队 POST /api/db/tx，失败回滚内存并提示）
 * - mode === 'legacy'  : 服务端不支持数据库、或用户用 postmark_db_disabled=1 回退时，
 *                        各 Store 继续走原来的 localStorage 路径（回退开关）
 * - 首次启动且数据库未迁移时，把现有 localStorage 一次性搬进数据库（迁移在服务端事务里做，
 *   逐表条数 + 校验和核对，不一致整批回滚），完成后打标记，之后不再重复导入。
 * - localStorage 原数据不删除，保留作回退。
 */
(function () {
  'use strict';

  var DISABLED_KEY = 'postmark_db_disabled';
  var DATA_TABLES = ['records', 'meters', 'mails', 'returns', 'wishes', 'scenics', 'offices', 'images'];

  var S = {
    mode: 'legacy',
    error: null,
    migrationError: null,
    userVersion: 0,
    tables: { records: [], meters: [], mails: [], returns: [], wishes: [], scenics: [], offices: [], images: [] },
    trash: { records: [], meters: [], mails: [], returns: [], wishes: [], scenics: [], offices: [], images: [] },
    history: { v: 1, entries: {} },
    achievements: null,
    settings: {},
    migration: { done: false, report: null },
    // 已确认写入服务端的状态（JSON 字符串），用于失败回滚
    acked: {},
    // 各数组表已排队（乐观）的状态：{ids:[], map:{id: json}}
    sent: {},
    // 非数组键已排队（乐观）的状态（JSON 字符串）
    sentJson: {},
    queue: [],
    scheduled: false,
    chain: Promise.resolve(),
    listeners: {},
  };

  var hasOwn = Object.prototype.hasOwnProperty;

  function cloneJson(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }

  function logWarn() {
    try { console.warn.apply(console, arguments); } catch (e) { /* ignore */ }
  }

  function toast(message) {
    try {
      if (typeof window.showToast === 'function') window.showToast(message, 'error');
    } catch (e) { /* ignore */ }
  }

  function notify(key, error) {
    var list = S.listeners[key];
    if (!list) return;
    list.slice().forEach(function (fn) {
      try { fn(error || null); } catch (e) { logWarn('[PostmarkDB] listener failed:', e); }
    });
  }

  function on(key, fn) {
    if (typeof fn !== 'function') return function () {};
    (S.listeners[key] = S.listeners[key] || []).push(fn);
    return function () {
      var list = S.listeners[key];
      if (!list) return;
      var i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    };
  }

  // ============================================================
  // 同步 HTTP（启动 bootstrap 与首次迁移必须同步完成，后面的脚本才能直接读数据）
  // ============================================================
  function syncRequest(method, url, body) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, url, false);
    if (body !== undefined) xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.send(body === undefined ? null : JSON.stringify(body));
    if (xhr.status < 200 || xhr.status >= 300) {
      var msg = 'HTTP ' + xhr.status;
      try {
        var parsed = JSON.parse(xhr.responseText);
        if (parsed && (parsed.error || parsed.message)) msg = parsed.error || parsed.message;
      } catch (e) { /* ignore */ }
      var err = new Error(msg);
      err.status = xhr.status;
      throw err;
    }
    var text = xhr.responseText;
    if (!text) return null;
    return JSON.parse(text);
  }

  function asyncPost(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      credentials: 'same-origin',
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { /* ignore */ }
        if (!res.ok) {
          throw new Error((data && (data.error || data.message)) || ('HTTP ' + res.status));
        }
        return data;
      });
    });
  }

  // ============================================================
  // 内存状态读写
  // ============================================================
  function getKeyValue(key) {
    if (key === 'history') return S.history;
    if (key === 'achievements') return S.achievements;
    if (key === 'settings') return S.settings;
    if (key.indexOf('trash_') === 0) return S.trash[key.slice(6)];
    return S.tables[key];
  }

  function setKeyValue(key, value) {
    if (key === 'history') { S.history = value || { v: 1, entries: {} }; return; }
    if (key === 'achievements') { S.achievements = value == null ? null : value; return; }
    if (key === 'settings') { S.settings = value || {}; return; }
    if (key.indexOf('trash_') === 0) { S.trash[key.slice(6)] = Array.isArray(value) ? value : []; return; }
    if (DATA_TABLES.indexOf(key) >= 0) { S.tables[key] = Array.isArray(value) ? value : []; }
  }

  function snapshotArraySent(rows) {
    var map = Object.create(null);
    var ids = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (!row || typeof row !== 'object') continue;
      var id = String(row.id);
      if (!hasOwn.call(map, id)) ids.push(id);
      map[id] = JSON.stringify(row);
    }
    return { ids: ids, map: map };
  }

  function recordAcked(key) {
    var value = getKeyValue(key);
    S.acked[key] = JSON.stringify(value === undefined ? null : value);
  }

  function rebuildSent(key) {
    var value = getKeyValue(key);
    if (key === 'history' || key === 'achievements' || key === 'settings') {
      S.sentJson[key] = JSON.stringify(value === undefined ? null : value);
    } else {
      S.sent[key] = snapshotArraySent(Array.isArray(value) ? value : []);
    }
  }

  // ============================================================
  // 启动：bootstrap + 首次迁移
  // ============================================================
  function loadFromBootstrap(data) {
    S.userVersion = data.userVersion || 0;
    var tables = data.tables || {};
    DATA_TABLES.forEach(function (name) {
      S.tables[name] = Array.isArray(tables[name]) ? tables[name] : [];
    });
    var trash = data.trash || {};
    DATA_TABLES.forEach(function (kind) {
      S.trash[kind] = Array.isArray(trash[kind]) ? trash[kind] : [];
    });
    S.history = (data.history && typeof data.history === 'object' && data.history.entries)
      ? { v: 1, entries: data.history.entries }
      : { v: 1, entries: {} };
    S.achievements = data.achievements == null ? null : data.achievements;
    S.settings = (data.settings && typeof data.settings === 'object') ? data.settings : {};
    S.migration = data.migration || { done: false, report: null };
    // 所有键都视为已确认状态
    S.acked = {};
    S.sent = {};
    S.sentJson = {};
    DATA_TABLES.forEach(function (name) {
      recordAcked(name);
      rebuildSent(name);
      recordAcked('trash_' + name);
      rebuildSent('trash_' + name);
    });
    recordAcked('history'); rebuildSent('history');
    recordAcked('achievements'); rebuildSent('achievements');
    recordAcked('settings'); rebuildSent('settings');
  }

  /** 收集要迁移的 localStorage 原始字符串（只取 postmark_ 前缀） */
  function collectLocalStorageKeys() {
    var keys = {};
    var storage = window.localStorage;
    for (var i = 0; i < storage.length; i++) {
      var key = storage.key(i);
      if (!key || key.indexOf('postmark_') !== 0) continue;
      if (key === DISABLED_KEY) continue;
      var raw;
      try { raw = storage.getItem(key); } catch (e) { continue; }
      if (raw == null || raw === '') continue;
      keys[key] = raw;
    }
    return keys;
  }

  function syncBootstrap() {
    var data = syncRequest('GET', '/api/db/bootstrap');
    if (!data || !data.ok) throw new Error('数据库启动数据无效');
    loadFromBootstrap(data);

    if (!S.migration || !S.migration.done) {
      var keys = collectLocalStorageKeys();
      var result = syncRequest('POST', '/api/db/migrate', { keys: keys, source: 'localStorage' });
      if (!result || !result.ok) throw new Error('数据迁移失败');
      // 迁移完成后重新拉一遍，确保内存与库完全一致
      var fresh = syncRequest('GET', '/api/db/bootstrap');
      if (!fresh || !fresh.ok) throw new Error('数据库启动数据无效');
      loadFromBootstrap(fresh);
    }
  }

  function init() {
    // 服务端在 index.html 里同步注入的设置（首屏主题用，不依赖 bootstrap）
    try {
      if (window.__POSTMARK_SETTINGS__ && typeof window.__POSTMARK_SETTINGS__ === 'object') {
        S.settings = Object.assign({}, window.__POSTMARK_SETTINGS__);
      }
    } catch (e) { /* ignore */ }

    var disabled = false;
    try { disabled = window.localStorage.getItem(DISABLED_KEY) === '1'; } catch (e) { /* ignore */ }
    if (disabled) {
      S.mode = 'legacy';
      return;
    }
    try {
      syncBootstrap();
      S.mode = 'db';
    } catch (e) {
      S.mode = 'legacy';
      S.error = e && e.message ? e.message : String(e);
      logWarn('[PostmarkDB] 无法启用数据库，回退 localStorage：', S.error);
    }
  }

  // ============================================================
  // 数组表保存（diff → upsert / delete / replace）
  // ============================================================
  function buildArrayOps(table, rows) {
    var sent = S.sent[table] || { ids: [], map: Object.create(null) };
    var upserts = [];
    var seen = Object.create(null);
    var order = [];
    var jsonById = Object.create(null);
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error(table + ' 的数据行不是对象');
      }
      if (typeof row.id !== 'string' || !row.id) {
        throw new Error(table + ' 的数据行缺少 id');
      }
      if (seen[row.id]) throw new Error(table + ' 出现重复 id: ' + row.id);
      seen[row.id] = true;
      order.push(row.id);
      var json = JSON.stringify(row);
      jsonById[row.id] = json;
      if (sent.map[row.id] !== json) upserts.push(row);
    }
    // 顺序变化（或大量删除）时整表 replace，保证读取顺序与内存一致
    var surviving = sent.ids.filter(function (id) { return hasOwn.call(seen, id); });
    var orderSame = surviving.length === order.length;
    if (orderSame) {
      for (var j = 0; j < order.length; j++) {
        if (surviving[j] !== order[j]) { orderSame = false; break; }
      }
    }
    var deletes = sent.ids.filter(function (id) { return !hasOwn.call(seen, id); });
    if (!orderSame || (deletes.length > 64 && deletes.length > order.length)) {
      return [{ table: table, op: 'replace', rows: rows }];
    }
    var ops = [];
    if (upserts.length) ops.push({ table: table, op: 'upsert', rows: upserts });
    if (deletes.length) ops.push({ table: table, op: 'delete', ids: deletes });
    return ops;
  }

  function saveTable(table, rows, opts) {
    if (S.mode !== 'db') throw new Error('PostmarkDB.saveTable 只能在数据库模式下调用');
    if (!Array.isArray(rows)) throw new Error('保存的数据必须是数组');
    var ops;
    if (opts && opts.replace) {
      ops = [{ table: table, op: 'replace', rows: rows }];
    } else {
      ops = buildArrayOps(table, rows);
    }
    if (table.indexOf('trash_') === 0) {
      setKeyValue(table, rows);
      S.sent[table] = snapshotArraySent(rows);
    } else {
      S.tables[table] = rows;
      S.sent[table] = snapshotArraySent(rows);
    }
    if (ops.length) enqueue(table, ops);
    return true;
  }

  // ============================================================
  // 队列与提交
  // ============================================================
  function enqueue(key, ops) {
    S.queue.push({ key: key, ops: ops });
    if (S.scheduled) return;
    S.scheduled = true;
    setTimeout(function () {
      S.scheduled = false;
      S.chain = S.chain.then(doFlush).catch(function (e) {
        logWarn('[PostmarkDB] flush failed:', e);
      });
    }, 0);
  }

  function doFlush(reportError) {
    if (S.mode !== 'db' || !S.queue.length) return Promise.resolve();
    var batch = S.queue;
    S.queue = [];
    var ops = [];
    var keys = Object.create(null);
    var keyList = [];
    batch.forEach(function (item) {
      if (!keys[item.key]) { keys[item.key] = true; keyList.push(item.key); }
      item.ops.forEach(function (op) { ops.push(op); });
    });
    if (!ops.length) return Promise.resolve();
    // 请求在途时可能又有编辑排队，回滚基线只能取这次真正发出的版本。
    var sent = keyList.map(function (key) { return JSON.stringify(getKeyValue(key)); });
    return asyncPost('/api/db/tx', { ops: ops }).then(function (res) {
      if (!res || !res.ok) throw new Error((res && (res.error || res.message)) || '数据库写入失败');
      keyList.forEach(function (key, i) { S.acked[key] = sent[i]; });
    }).catch(function (err) {
      // 回滚到上一次服务端确认的状态，并丢弃受影响表还在排队的乐观写入
      var affected = Object.create(null);
      keyList.forEach(function (key) {
        if (hasOwn.call(S.acked, key)) {
          try { setKeyValue(key, JSON.parse(S.acked[key])); } catch (e) { /* ignore */ }
          rebuildSent(key);
          affected[key] = true;
        }
      });
      if (Object.keys(affected).length) {
        S.queue = S.queue.filter(function (item) { return !affected[item.key]; });
      }
      keyList.forEach(function (key) { notify(key, err); });
      toast('数据保存失败，已恢复上次保存的状态：' + (err && err.message ? err.message : err));
      logWarn('[PostmarkDB] 写入失败已回滚：', err);
      if (reportError === true) throw err;
    });
  }

  // 待前序写入完成再做最后核对。prepare 只构造副本，记录和历史同批提交，
  // 调用方可以等待这批的实际回执，失败仍走统一的缓存回滚和失效通知。
  function commitRecordChanges(prepare) {
    if (S.mode !== 'db') throw new Error('请在 SQLite 模式下保存记录');
    var task = S.chain.then(function () { return doFlush(true); }).then(function () {
      if (S.queue.length) throw new Error('有新的数据正在保存，请稍后重新确认');
      var next = prepare();
      // 仅更新确认过的行。导入新增用 insert，同一事务内遇到新 ID 冲突直接回滚。
      var inserts = next.inserts || [];
      var byId = new Map(next.updates.map(function (row) { return [row.id, row]; }));
      if ((!byId.size && !inserts.length) || byId.size !== next.updates.length || next.updates.some(function (row) {
        return !hasOwn.call(S.sent.records.map, row.id);
      }) || inserts.some(function (row) {
        return !row.id || hasOwn.call(S.sent.records.map, row.id);
      })) throw new Error('记录已变化，请重新打开预览');
      var expected = next.updates.map(function (row) { return JSON.parse(S.sent.records.map[row.id]); });
      var ops = [];
      if (byId.size) ops.push({ table: 'records', op: 'update-if-unchanged', rows: next.updates, expected: expected });
      if (inserts.length) ops.push({ table: 'records', op: 'insert', rows: inserts });
      S.tables.records = S.tables.records.map(function (row) { return byId.get(row.id) || row; }).concat(inserts);
      next.updates.forEach(function (row) { S.sent.records.map[row.id] = JSON.stringify(row); });
      inserts.forEach(function (row) {
        S.sent.records.ids.push(row.id);
        S.sent.records.map[row.id] = JSON.stringify(row);
      });
      enqueue('records', ops);
      if (next.history) PostmarkDB.saveHistory(next.history);
      notify('records');
      return doFlush(true);
    });
    S.chain = task.catch(function () {});
    return task;
  }

  // 等待前序写入，让各 Store 同步入队，同批提交，并将结果或错误传回调用方。
  function commitBatch(apply) {
    var task = S.chain.then(function () { return doFlush(true); }).then(function () {
      if (S.queue.length) throw new Error('有新的数据正在保存，请稍后重新确认');
      if (!apply) return;
      var report;
      try {
        report = apply();
      } catch (err) {
        var keys = new Set(S.queue.map(function (item) { return item.key; }));
        S.queue = [];
        keys.forEach(function (key) {
          if (hasOwn.call(S.acked, key)) {
            setKeyValue(key, JSON.parse(S.acked[key]));
            rebuildSent(key);
          }
          notify(key, err);
        });
        throw err;
      }
      return doFlush(true).then(function () { return report; });
    });
    S.chain = task.catch(function () {});
    return task;
  }

  /** 等待当前所有排队的写操作完成（恢复备份后 reload 前调用） */
  function flush() {
    // 让同一 tick 里刚入队的操作先调度出去
    return new Promise(function (resolve) {
      setTimeout(function () {
        var run = function () {
          if (!S.queue.length && !S.scheduled) return Promise.resolve();
          return S.chain.then(run);
        };
        S.chain = S.chain.then(function () { return run(); }).catch(function () {});
        S.chain.then(resolve);
      }, 0);
    });
  }

  // ============================================================
  // 公开 API（Store 用）
  // ============================================================
  var PostmarkDB = {
    get mode() { return S.mode; },
    get error() { return S.error; },
    get migrationError() { return S.migrationError; },
    get userVersion() { return S.userVersion; },
    isDb: function () { return S.mode === 'db'; },
    ready: function () { return Promise.resolve(S.mode); },
    flush: flush,
    commitRestore: commitBatch,
    commitBatch: commitBatch,
    commitRecordChanges: commitRecordChanges,

    /** 读取某张业务表的当前数组（内存缓存，所有 Store 共用同一份） */
    load: function (name) {
      if (DATA_TABLES.indexOf(name) < 0) throw new Error('未知的数据表: ' + name);
      return S.tables[name];
    },

    /** 保存某张业务表（乐观更新缓存 + 排队写库） */
    save: function (name, rows, opts) {
      return saveTable(name, rows, opts);
    },

    loadTrash: function (kind) {
      if (DATA_TABLES.indexOf(kind) < 0) throw new Error('未知的回收站类型: ' + kind);
      return S.trash[kind];
    },

    saveTrash: function (kind, rows) {
      return saveTable('trash_' + kind, rows, null);
    },

    loadHistory: function () {
      return S.history;
    },

    saveHistory: function (history) {
      var next = (history && history.entries && typeof history.entries === 'object')
        ? { v: 1, entries: history.entries }
        : { v: 1, entries: {} };
      var json = JSON.stringify(next);
      S.history = next;
      if (S.sentJson.history === json) return true;
      S.sentJson.history = json;
      enqueue('history', [{ table: 'history', op: 'replace', entries: next.entries }]);
      return true;
    },

    loadAchievements: function () {
      return S.achievements;
    },

    saveAchievements: function (state) {
      var value = state == null ? null : cloneJson(state);
      var json = JSON.stringify(value);
      S.achievements = value;
      if (S.sentJson.achievements === json) return true;
      S.sentJson.achievements = json;
      enqueue('achievements', [{ table: 'achievements', op: 'set', value: value }]);
      return true;
    },

    /** 设置值就是原来 localStorage 里的原始字符串；不存在返回 null */
    getSetting: function (key) {
      if (!key) return null;
      if (hasOwn.call(S.settings, key)) return S.settings[key];
      return null;
    },

    setSetting: function (key, value) {
      if (typeof key !== 'string' || !/^postmark_[A-Za-z0-9_]+$/.test(key) || key === DISABLED_KEY) {
        throw new Error('非法的设置键: ' + key);
      }
      var next = value == null ? null : String(value);
      if (next === null) {
        if (!hasOwn.call(S.settings, key)) return true;
        delete S.settings[key];
      } else {
        if (S.settings[key] === next) return true;
        S.settings[key] = next;
      }
      enqueue('settings', [{ table: 'settings', op: 'set', values: (function () {
        var v = {}; v[key] = next; return v;
      })() }]);
      S.sentJson.settings = JSON.stringify(S.settings);
      return true;
    },

    removeSetting: function (key) {
      return this.setSetting(key, null);
    },

    /**
     * 设置 / 偏好统一读写：数据库模式走 settings 表，回退模式走 localStorage。
     * 返回值与 localStorage.getItem 一致（字符串或 null）。
     */
    getPref: function (key) {
      if (S.mode === 'db') return this.getSetting(key);
      try { return window.localStorage.getItem(key); } catch (e) { return null; }
    },

    setPref: function (key, value) {
      if (S.mode === 'db') return this.setSetting(key, value);
      try {
        if (value == null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, String(value));
      } catch (e) { /* 隐私模式忽略 */ }
      return true;
    },

    getMigration: function () { return S.migration; },
    getSettingsSnapshot: function () { return Object.assign({}, S.settings); },

    /** 迁移失败等需要让用户知道的问题 */
    reportMigrationError: function () {
      if (!S.migrationError) return;
      if (typeof window.Dialog !== 'undefined' && window.Dialog && typeof window.Dialog.alert === 'function') {
        try { window.Dialog.alert(S.migrationError); return; } catch (e) { /* ignore */ }
      }
      toast(S.migrationError);
    },

    on: on,
    onChange: on,
  };

  init();

  window.PostmarkDB = PostmarkDB;

  // 迁移失败时，等 UI 就绪后用项目自己的提示告知用户；原 localStorage 数据保持不动
  if (S.mode !== 'db' && S.error && !window.localStorage.getItem(DISABLED_KEY)) {
    S.migrationError = '数据迁移未完成，已继续使用浏览器本地数据（原数据未改动）。原因：' + S.error;
    if (typeof document !== 'undefined') {
      var tries = 0;
      var timer = setInterval(function () {
        tries++;
        if (typeof window.showToast === 'function' || tries > 20) {
          clearInterval(timer);
          if (typeof window.showToast === 'function') toast(S.migrationError);
          logWarn('[PostmarkDB] ' + S.migrationError);
        }
      }, 250);
    }
  }
})();
