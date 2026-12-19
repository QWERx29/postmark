/**
 * SQLite 数据层（P0-A）
 * =============================================
 * 业务数据的唯一权威来源：data/postmark.db
 *
 * 约定（P0-D 的 Rust/rusqlite 版必须原样实现同一份文件、同一套表结构与版本号）：
 *   - 版本号写在 PRAGMA user_version，升级脚本只追加、不修改已发布的版本；
 *   - 业务表（records / meters / mails / returns / wishes）每行 = id + data(JSON)，
 *     常用筛选 / 排序字段用 GENERATED 列从 JSON 抽出并建索引；
 *   - 数组顺序 = 插入顺序 = rowid 顺序（前端按 rowid 读取还原数组顺序）；
 *   - 回收站 trash(kind, id, data)，kind 为 records/meters/mails/returns/wishes；
 *   - 编辑历史 record_history(record_id, entries JSON 数组)，每条记录一行；
 *   - 成就 achievements 单行（id = 'state'）；
 *   - 设置 settings(key, value)，value 就是原来 localStorage 里的原始字符串；
 *   - 迁移标记与报告在 meta / migration_reports。
 *
 * 所有写操作都在事务里完成：要么全部生效，要么全部回滚。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let DatabaseSync = null;
try {
  // Node 22 内置（随包的 node.exe 已带）；不需要原生编译，也不引入第三方依赖
  DatabaseSync = require('node:sqlite').DatabaseSync;
} catch (e) {
  DatabaseSync = null;
}

/** 当前 schema 版本（PRAGMA user_version） */
const SCHEMA_VERSION = 1;

/** 五张业务表 */
const DATA_TABLES = ['records', 'meters', 'mails', 'returns', 'wishes'];

/** 设置键：全部是原来的 localStorage key 原样保留 */
const SETTING_KEY_RE = /^postmark_[A-Za-z0-9_]+$/;
/** 这几个 key 永远留在 localStorage（回退开关本身） */
const RESERVED_SETTING_KEYS = new Set(['postmark_db_disabled']);

/** localStorage key → 业务表 */
const BUSINESS_KEYS = {
  postmark_records: 'records',
  postmark_meter_records: 'meters',
  postmark_mail_items: 'mails',
  postmark_return_items: 'returns',
  postmark_wish_items: 'wishes',
};

/** localStorage key → 回收站 kind */
const TRASH_KEYS = {
  postmark_trash_records: 'records',
  postmark_trash_meters: 'meters',
  postmark_trash_mails: 'mails',
  postmark_trash_returns: 'returns',
  postmark_trash_wishes: 'wishes',
};

const HISTORY_KEY = 'postmark_record_history';
const ACHIEVEMENTS_KEY = 'postmark_achievements';
const MIGRATION_MARK_KEY = 'migration_v1_done';

// ============================================================
// Schema 迁移脚本
// ------------------------------------------------------------
// 只追加新版本。已发布的版本不要改 SQL —— 老用户库已经按旧 SQL 建好了。
// ============================================================

const MIGRATIONS = [
  {
    version: 1,
    name: 'p0a-sqlite-baseline',
    statements: [
      `CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        province TEXT GENERATED ALWAYS AS (json_extract(data, '$.province')) STORED,
        city TEXT GENERATED ALWAYS AS (json_extract(data, '$.city')) STORED,
        district TEXT GENERATED ALWAYS AS (json_extract(data, '$.district')) STORED,
        institution_code TEXT GENERATED ALWAYS AS (json_extract(data, '$.institutionCode')) STORED,
        status TEXT GENERATED ALWAYS AS (json_extract(data, '$.status')) STORED,
        cancel_date TEXT GENERATED ALWAYS AS (json_extract(data, '$.cancelDate')) STORED,
        wish_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.wishId')) STORED,
        created_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.createdAt')) STORED,
        updated_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.updatedAt')) STORED
      )`,
      'CREATE INDEX IF NOT EXISTS idx_records_province ON records(province)',
      'CREATE INDEX IF NOT EXISTS idx_records_city ON records(city)',
      'CREATE INDEX IF NOT EXISTS idx_records_district ON records(district)',
      'CREATE INDEX IF NOT EXISTS idx_records_institution_code ON records(institution_code)',
      'CREATE INDEX IF NOT EXISTS idx_records_status ON records(status)',
      'CREATE INDEX IF NOT EXISTS idx_records_cancel_date ON records(cancel_date)',
      'CREATE INDEX IF NOT EXISTS idx_records_wish_id ON records(wish_id)',
      'CREATE INDEX IF NOT EXISTS idx_records_created_at ON records(created_at)',
      'CREATE INDEX IF NOT EXISTS idx_records_updated_at ON records(updated_at)',

      `CREATE TABLE IF NOT EXISTS meters (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        province TEXT GENERATED ALWAYS AS (json_extract(data, '$.province')) STORED,
        city TEXT GENERATED ALWAYS AS (json_extract(data, '$.city')) STORED,
        district TEXT GENERATED ALWAYS AS (json_extract(data, '$.district')) STORED,
        print_office TEXT GENERATED ALWAYS AS (json_extract(data, '$.printOffice')) STORED,
        print_date TEXT GENERATED ALWAYS AS (json_extract(data, '$.printDate')) STORED,
        meter_no TEXT GENERATED ALWAYS AS (json_extract(data, '$.meterNo')) STORED,
        meter_model TEXT GENERATED ALWAYS AS (json_extract(data, '$.meterModel')) STORED,
        source_record_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.sourceRecordId')) STORED,
        created_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.createdAt')) STORED,
        updated_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.updatedAt')) STORED
      )`,
      'CREATE INDEX IF NOT EXISTS idx_meters_province ON meters(province)',
      'CREATE INDEX IF NOT EXISTS idx_meters_city ON meters(city)',
      'CREATE INDEX IF NOT EXISTS idx_meters_district ON meters(district)',
      'CREATE INDEX IF NOT EXISTS idx_meters_print_office ON meters(print_office)',
      'CREATE INDEX IF NOT EXISTS idx_meters_print_date ON meters(print_date)',
      'CREATE INDEX IF NOT EXISTS idx_meters_meter_no ON meters(meter_no)',
      'CREATE INDEX IF NOT EXISTS idx_meters_meter_model ON meters(meter_model)',
      'CREATE INDEX IF NOT EXISTS idx_meters_source_record_id ON meters(source_record_id)',
      'CREATE INDEX IF NOT EXISTS idx_meters_created_at ON meters(created_at)',

      `CREATE TABLE IF NOT EXISTS mails (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        status TEXT GENERATED ALWAYS AS (json_extract(data, '$.status')) STORED,
        send_date TEXT GENERATED ALWAYS AS (json_extract(data, '$.sendDate')) STORED,
        mail_no TEXT GENERATED ALWAYS AS (json_extract(data, '$.mailNo')) STORED,
        wish_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.wishId')) STORED,
        created_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.createdAt')) STORED,
        updated_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.updatedAt')) STORED
      )`,
      'CREATE INDEX IF NOT EXISTS idx_mails_status ON mails(status)',
      'CREATE INDEX IF NOT EXISTS idx_mails_send_date ON mails(send_date)',
      'CREATE INDEX IF NOT EXISTS idx_mails_mail_no ON mails(mail_no)',
      'CREATE INDEX IF NOT EXISTS idx_mails_wish_id ON mails(wish_id)',
      'CREATE INDEX IF NOT EXISTS idx_mails_created_at ON mails(created_at)',

      `CREATE TABLE IF NOT EXISTS returns (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        country_code TEXT GENERATED ALWAYS AS (json_extract(data, '$.countryCode')) STORED,
        send_method TEXT GENERATED ALWAYS AS (json_extract(data, '$.sendMethod')) STORED,
        mail_no TEXT GENERATED ALWAYS AS (json_extract(data, '$.mailNo')) STORED,
        send_date TEXT GENERATED ALWAYS AS (json_extract(data, '$.sendDate')) STORED,
        arrive_date TEXT GENERATED ALWAYS AS (json_extract(data, '$.arriveDate')) STORED,
        return_date TEXT GENERATED ALWAYS AS (json_extract(data, '$.returnDate')) STORED,
        recover_date TEXT GENERATED ALWAYS AS (json_extract(data, '$.recoverDate')) STORED,
        created_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.createdAt')) STORED,
        updated_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.updatedAt')) STORED
      )`,
      'CREATE INDEX IF NOT EXISTS idx_returns_country_code ON returns(country_code)',
      'CREATE INDEX IF NOT EXISTS idx_returns_send_method ON returns(send_method)',
      'CREATE INDEX IF NOT EXISTS idx_returns_mail_no ON returns(mail_no)',
      'CREATE INDEX IF NOT EXISTS idx_returns_send_date ON returns(send_date)',
      'CREATE INDEX IF NOT EXISTS idx_returns_arrive_date ON returns(arrive_date)',
      'CREATE INDEX IF NOT EXISTS idx_returns_return_date ON returns(return_date)',
      'CREATE INDEX IF NOT EXISTS idx_returns_recover_date ON returns(recover_date)',
      'CREATE INDEX IF NOT EXISTS idx_returns_created_at ON returns(created_at)',

      `CREATE TABLE IF NOT EXISTS wishes (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        province TEXT GENERATED ALWAYS AS (json_extract(data, '$.province')) STORED,
        city TEXT GENERATED ALWAYS AS (json_extract(data, '$.city')) STORED,
        district TEXT GENERATED ALWAYS AS (json_extract(data, '$.district')) STORED,
        name TEXT GENERATED ALWAYS AS (json_extract(data, '$.name')) STORED,
        status TEXT GENERATED ALWAYS AS (json_extract(data, '$.status')) STORED,
        send_date TEXT GENERATED ALWAYS AS (json_extract(data, '$.sendDate')) STORED,
        reply_date TEXT GENERATED ALWAYS AS (json_extract(data, '$.replyDate')) STORED,
        mail_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.mailId')) STORED,
        record_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.recordId')) STORED,
        created_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.createdAt')) STORED,
        updated_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.updatedAt')) STORED
      )`,
      'CREATE INDEX IF NOT EXISTS idx_wishes_province ON wishes(province)',
      'CREATE INDEX IF NOT EXISTS idx_wishes_city ON wishes(city)',
      'CREATE INDEX IF NOT EXISTS idx_wishes_district ON wishes(district)',
      'CREATE INDEX IF NOT EXISTS idx_wishes_name ON wishes(name)',
      'CREATE INDEX IF NOT EXISTS idx_wishes_status ON wishes(status)',
      'CREATE INDEX IF NOT EXISTS idx_wishes_send_date ON wishes(send_date)',
      'CREATE INDEX IF NOT EXISTS idx_wishes_reply_date ON wishes(reply_date)',
      'CREATE INDEX IF NOT EXISTS idx_wishes_mail_id ON wishes(mail_id)',
      'CREATE INDEX IF NOT EXISTS idx_wishes_record_id ON wishes(record_id)',
      'CREATE INDEX IF NOT EXISTS idx_wishes_created_at ON wishes(created_at)',

      `CREATE TABLE IF NOT EXISTS trash (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT NOT NULL,
        deleted_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.deletedAt')) STORED,
        PRIMARY KEY (kind, id)
      )`,
      'CREATE INDEX IF NOT EXISTS idx_trash_kind_deleted ON trash(kind, deleted_at)',

      `CREATE TABLE IF NOT EXISTS record_history (
        record_id TEXT PRIMARY KEY,
        entries TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,

      `CREATE TABLE IF NOT EXISTS achievements (
        id TEXT PRIMARY KEY CHECK (id = 'state'),
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,

      `CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,

      `CREATE TABLE IF NOT EXISTS migration_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        source TEXT NOT NULL,
        report TEXT NOT NULL
      )`,

      `CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
    ],
  },
];

// ============================================================
// 连接管理
// ============================================================

let _db = null;
let _dbPath = '';
let _lastError = '';

function isAvailable() {
  return Boolean(DatabaseSync);
}

function isOpen() {
  return Boolean(_db);
}

function getDbPath() {
  return _dbPath;
}

function getLastError() {
  return _lastError;
}

function badRequest(message) {
  const e = new Error(message);
  e.statusCode = 400;
  return e;
}

function ensureDb() {
  if (!_db) {
    const e = new Error('数据库尚未初始化');
    e.statusCode = 503;
    throw e;
  }
  return _db;
}

function close() {
  if (_db) {
    try { _db.close(); } catch (e) { /* ignore */ }
    _db = null;
  }
  _dbPath = '';
}

/** 打开（或复用）数据库连接，并执行 schema 迁移 */
function configure(opts) {
  const dbPath = path.resolve(String((opts && opts.dbPath) || ''));
  if (!opts || !opts.dbPath) throw new Error('数据库路径未配置');
  if (_db && _dbPath === dbPath) return _db;
  close();
  if (!DatabaseSync) {
    _lastError = '当前 Node 运行时没有内置 node:sqlite';
    throw new Error(_lastError);
  }
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  let db;
  try {
    db = new DatabaseSync(dbPath);
  } catch (e) {
    _lastError = e.message || String(e);
    throw e;
  }
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA foreign_keys = ON');
    migrateSchema(db);
  } catch (e) {
    try { db.close(); } catch (e2) { /* ignore */ }
    _lastError = e.message || String(e);
    throw e;
  }
  _db = db;
  _dbPath = dbPath;
  _lastError = '';
  return _db;
}

function getUserVersion(db) {
  const row = db.prepare('PRAGMA user_version').get();
  return Number(row && row.user_version) || 0;
}

function migrateSchema(db) {
  let version = getUserVersion(db);
  if (version > SCHEMA_VERSION) {
    throw new Error(`数据库版本 ${version} 高于当前程序支持的 ${SCHEMA_VERSION}，请升级程序`);
  }
  for (const migration of MIGRATIONS) {
    if (migration.version <= version) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const statement of migration.statements) db.exec(statement);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (e2) { /* ignore */ }
      throw e;
    }
    version = migration.version;
  }
}

function schemaVersion() {
  if (!_db) return 0;
  return getUserVersion(_db);
}

// ============================================================
// 读
// ============================================================

function parseRowData(raw, table, id) {
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`数据库 ${table} 表 ${id} 行数据不是合法 JSON: ${e.message}`);
  }
}

function listRows(table) {
  if (!DATA_TABLES.includes(table)) throw badRequest('未知的数据表: ' + table);
  const rows = ensureDb().prepare(`SELECT data FROM ${table} ORDER BY rowid`).all();
  return rows.map(r => JSON.parse(r.data));
}

function listTrash(kind) {
  if (!DATA_TABLES.includes(kind)) throw badRequest('未知的回收站类型: ' + kind);
  const rows = ensureDb().prepare('SELECT data FROM trash WHERE kind = ? ORDER BY rowid').all(kind);
  return rows.map(r => JSON.parse(r.data));
}

function readHistory() {
  const rows = ensureDb().prepare('SELECT record_id, entries FROM record_history').all();
  const entries = {};
  for (const row of rows) {
    try {
      const list = JSON.parse(row.entries);
      if (Array.isArray(list) && list.length) entries[row.record_id] = list;
    } catch (e) { /* 损坏的行跳过，不让整份历史不可读 */ }
  }
  return { v: 1, entries };
}

function readAchievements() {
  const row = ensureDb().prepare("SELECT data FROM achievements WHERE id = 'state'").get();
  if (!row) return null;
  try {
    return JSON.parse(row.data);
  } catch (e) {
    return null;
  }
}

function readSettings() {
  const rows = ensureDb().prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const row of rows) out[row.key] = row.value;
  return out;
}

function getMigration() {
  if (!_db) return { done: false, report: null };
  const mark = _db.prepare('SELECT value FROM meta WHERE key = ?').get(MIGRATION_MARK_KEY);
  if (!mark) return { done: false, report: null };
  const row = _db.prepare('SELECT at, source, report FROM migration_reports ORDER BY id DESC LIMIT 1').get();
  let report = null;
  if (row) {
    try { report = JSON.parse(row.report); } catch (e) { report = null; }
  }
  return { done: true, at: mark.value, report };
}

/** 一次启动需要的全部数据（前端启动时同步拉这一份） */
function bootstrap() {
  const tables = {};
  for (const name of DATA_TABLES) tables[name] = listRows(name);
  const trash = {};
  for (const kind of DATA_TABLES) trash[kind] = listTrash(kind);
  return {
    ok: true,
    userVersion: schemaVersion(),
    tables,
    trash,
    history: readHistory(),
    achievements: readAchievements(),
    settings: readSettings(),
    migration: getMigration(),
  };
}

/** 备份 / 快照用：与 backup.js normalizeTables 相同的字段形状 */
function exportBackupTables() {
  return {
    records: listRows('records'),
    meters: listRows('meters'),
    mails: listRows('mails'),
    returns: listRows('returns'),
    wishes: listRows('wishes'),
    achievements: readAchievements(),
    trash: listTrash('records'),
    trashMeters: listTrash('meters'),
    trashMails: listTrash('mails'),
    trashReturns: listTrash('returns'),
    trashWishes: listTrash('wishes'),
    history: readHistory(),
  };
}

// ============================================================
// 写（事务）
// ============================================================

function assertRow(row, label) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    throw badRequest(`${label} 的数据行不是对象`);
  }
  if (typeof row.id !== 'string' || !row.id) {
    throw badRequest(`${label} 的数据行缺少 id`);
  }
  return row.id;
}

function applyDataOp(table, op) {
  const db = ensureDb();
  const action = op.op;
  const now = new Date().toISOString();

  if (action === 'replace') {
    const rows = Array.isArray(op.rows) ? op.rows : [];
    db.exec(`DELETE FROM ${table}`);
    const stmt = db.prepare(`INSERT INTO ${table} (id, data) VALUES (?, ?)`);
    const seen = new Set();
    for (const row of rows) {
      const id = assertRow(row, table);
      if (seen.has(id)) throw badRequest(`${table} 表出现重复 id: ${id}`);
      seen.add(id);
      stmt.run(id, JSON.stringify(row));
    }
    return { table, op: action, count: rows.length };
  }

  if (action === 'upsert') {
    const rows = Array.isArray(op.rows) ? op.rows : [];
    const stmt = db.prepare(
      `INSERT INTO ${table} (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`
    );
    for (const row of rows) {
      const id = assertRow(row, table);
      stmt.run(id, JSON.stringify(row));
    }
    return { table, op: action, count: rows.length };
  }

  if (action === 'delete') {
    const ids = Array.isArray(op.ids) ? op.ids : [];
    const stmt = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
    for (const id of ids) stmt.run(String(id));
    return { table, op: action, count: ids.length };
  }

  if (action === 'insert') {
    const rows = Array.isArray(op.rows) ? op.rows : [];
    const stmt = db.prepare(`INSERT INTO ${table} (id, data) VALUES (?, ?)`);
    for (const row of rows) {
      const id = assertRow(row, table);
      stmt.run(id, JSON.stringify(row));
    }
    return { table, op: action, count: rows.length };
  }

  throw badRequest(`不支持的写操作: ${action}`);
}

function applyTrashOp(kind, op) {
  const db = ensureDb();
  const action = op.op;

  if (action === 'replace') {
    const rows = Array.isArray(op.rows) ? op.rows : [];
    db.prepare('DELETE FROM trash WHERE kind = ?').run(kind);
    const stmt = db.prepare('INSERT INTO trash (kind, id, data) VALUES (?, ?, ?)');
    const seen = new Set();
    for (const row of rows) {
      const id = assertRow(row, 'trash_' + kind);
      if (seen.has(id)) throw badRequest(`trash_${kind} 出现重复 id: ${id}`);
      seen.add(id);
      stmt.run(kind, id, JSON.stringify(row));
    }
    return { table: 'trash_' + kind, op: action, count: rows.length };
  }

  if (action === 'upsert') {
    const rows = Array.isArray(op.rows) ? op.rows : [];
    const stmt = db.prepare(
      'INSERT INTO trash (kind, id, data) VALUES (?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data'
    );
    for (const row of rows) {
      const id = assertRow(row, 'trash_' + kind);
      stmt.run(kind, id, JSON.stringify(row));
    }
    return { table: 'trash_' + kind, op: action, count: rows.length };
  }

  if (action === 'delete') {
    const ids = Array.isArray(op.ids) ? op.ids : [];
    const stmt = db.prepare('DELETE FROM trash WHERE kind = ? AND id = ?');
    for (const id of ids) stmt.run(kind, String(id));
    return { table: 'trash_' + kind, op: action, count: ids.length };
  }

  throw badRequest(`不支持的回收站写操作: ${action}`);
}

function applyHistoryOp(op) {
  const db = ensureDb();
  if (op.op !== 'replace' && op.op !== 'set') throw badRequest('history 只支持 replace');
  const entries = (op.entries && typeof op.entries === 'object' && !Array.isArray(op.entries)) ? op.entries : {};
  db.exec('DELETE FROM record_history');
  const stmt = db.prepare('INSERT INTO record_history (record_id, entries, updated_at) VALUES (?, ?, ?)');
  const now = new Date().toISOString();
  for (const id of Object.keys(entries)) {
    const list = entries[id];
    if (!Array.isArray(list) || list.length === 0) continue;
    stmt.run(String(id), JSON.stringify(list), now);
  }
  return { table: 'history', op: 'replace' };
}

function applyAchievementsOp(op) {
  const db = ensureDb();
  if (op.op !== 'set') throw badRequest('achievements 只支持 set');
  if (op.value == null) {
    db.exec('DELETE FROM achievements');
    return { table: 'achievements', op: 'set', count: 0 };
  }
  if (typeof op.value !== 'object' || Array.isArray(op.value)) {
    throw badRequest('achievements 的状态必须是对象');
  }
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO achievements (id, data, updated_at) VALUES ('state', ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"
  ).run(JSON.stringify(op.value), now);
  return { table: 'achievements', op: 'set', count: 1 };
}

function applySettingsOp(op) {
  const db = ensureDb();
  if (op.op !== 'set') throw badRequest('settings 只支持 set');
  const values = op.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw badRequest('settings.values 必须是对象');
  }
  const now = new Date().toISOString();
  const del = db.prepare('DELETE FROM settings WHERE key = ?');
  const put = db.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  );
  let count = 0;
  for (const key of Object.keys(values)) {
    if (!SETTING_KEY_RE.test(key) || RESERVED_SETTING_KEYS.has(key)) {
      throw badRequest('非法的设置键: ' + key);
    }
    const value = values[key];
    if (value == null) {
      del.run(key);
    } else {
      put.run(key, String(value), now);
    }
    count++;
  }
  return { table: 'settings', op: 'set', count };
}

function applyOp(op) {
  if (!op || typeof op !== 'object') throw badRequest('无效的写操作');
  const table = String(op.table || '');
  if (table === 'settings') return applySettingsOp(op);
  if (table === 'history') return applyHistoryOp(op);
  if (table === 'achievements') return applyAchievementsOp(op);
  if (DATA_TABLES.includes(table)) return applyDataOp(table, op);
  const match = /^trash_(records|meters|mails|returns|wishes)$/.exec(table);
  if (match) return applyTrashOp(match[1], op);
  throw badRequest('未知的数据表: ' + table);
}

// ============================================================
// 写入时的引用校验（A6）
// ------------------------------------------------------------
// 只校验这次事务「新增或改变」的非空引用，不回溯历史悬空数据：
// 旧库里已有的悬空关联仍由数据体检提示，不会被一次无关写入卡住。
// 删除目标表的行本身不报错——各 Store 在同一个事务里会顺手清掉反向引用。
// ============================================================

const REF_FIELDS = {
  records: [{ field: 'wishId', target: 'wishes' }],
  mails: [{ field: 'wishId', target: 'wishes' }],
  wishes: [{ field: 'mailId', target: 'mails' }, { field: 'recordId', target: 'records' }],
};

function readRefState(db) {
  const state = {};
  for (const table of Object.keys(REF_FIELDS)) {
    const cols = REF_FIELDS[table].map((ref) => `json_extract(data, '$.${ref.field}') AS ${ref.field}`).join(', ');
    const map = new Map();
    for (const row of db.prepare(`SELECT id, ${cols} FROM ${table}`).all()) {
      const refs = {};
      for (const ref of REF_FIELDS[table]) refs[ref.field] = row[ref.field] == null ? '' : String(row[ref.field]);
      map.set(row.id, refs);
    }
    state[table] = map;
  }
  return state;
}

function validateChangedRefs(db, before) {
  const after = readRefState(db);
  for (const table of Object.keys(REF_FIELDS)) {
    for (const [id, refs] of after[table]) {
      const prev = before[table].get(id) || {};
      for (const ref of REF_FIELDS[table]) {
        const value = refs[ref.field];
        if (!value || prev[ref.field] === value) continue;
        if (!after[ref.target].has(value)) {
          throw badRequest(`引用校验失败：${table}.${ref.field} 指向不存在的 ${ref.target} 记录（${id} → ${value}）`);
        }
      }
    }
  }
}

/** 执行一批写操作；整批一个事务，任何一步失败全部回滚 */
function applyTx(ops) {
  const db = ensureDb();
  if (!Array.isArray(ops)) throw badRequest('ops 必须是数组');
  db.exec('BEGIN IMMEDIATE');
  try {
    const refBefore = readRefState(db);
    const results = [];
    for (const op of ops) results.push(applyOp(op));
    validateChangedRefs(db, refBefore);
    db.exec('COMMIT');
    return { ok: true, results };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (e2) { /* ignore */ }
    throw e;
  }
}

// ============================================================
// 一次性迁移（localStorage → SQLite）
// ============================================================

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function checksumArray(rows) {
  return sha256(JSON.stringify(rows));
}

function checksumHistory(entries) {
  const ids = Object.keys(entries).filter(id => Array.isArray(entries[id]) && entries[id].length).sort();
  return sha256(JSON.stringify(ids.map(id => [id, entries[id]])));
}

function checksumSettings(map) {
  const keys = Object.keys(map).sort();
  return sha256(JSON.stringify(keys.map(k => [k, map[k]])));
}

function parseJsonKey(key, raw) {
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw badRequest(`迁移中止：${key} 不是合法 JSON（${e.message}）`);
  }
}

function validateRows(key, arr) {
  if (!Array.isArray(arr)) throw badRequest(`迁移中止：${key} 不是数组`);
  // 旧 _load 一直会剔除数组里混进的 null / 字符串 / 数组：迁移按同一口径清理后再校验
  const rows = arr.filter(row => row && typeof row === 'object' && !Array.isArray(row));
  const ids = new Set();
  rows.forEach((row, index) => {
    if (typeof row.id !== 'string' || !row.id) {
      throw badRequest(`迁移中止：${key} 第 ${index + 1} 条缺少 id`);
    }
    if (ids.has(row.id)) {
      throw badRequest(`迁移中止：${key} 出现重复 id（${row.id}）`);
    }
    ids.add(row.id);
  });
  return rows;
}

/**
 * 把前端交上来的 localStorage 原始字符串一次性写进数据库。
 *
 * payload = { keys: { 'postmark_records': '<原始 JSON 字符串>', ... }, source?: 'localStorage' }
 * 只有全部表写入后逐表回读、条数与校验和都与来源一致，才写完成标记并提交；
 * 任何一步失败（解析错误、重复 id、校验不一致）都整批回滚，原 localStorage 不动。
 */
function migrate(payload) {
  const db = ensureDb();
  const done = getMigration();
  if (done.done) {
    return { ok: true, alreadyDone: true, migration: done };
  }

  const keys = (payload && payload.keys && typeof payload.keys === 'object' && !Array.isArray(payload.keys))
    ? payload.keys
    : {};
  const source = String((payload && payload.source) || 'localStorage');
  const at = new Date().toISOString();

  const tableRows = {};        // table -> 来源数组
  const trashRows = {};        // kind -> 来源数组
  let historyEntries = null;   // null 表示来源里没有这个 key
  let achievementsState = null;
  let hasAchievements = false;
  const settingsMap = {};

  for (const [key, table] of Object.entries(BUSINESS_KEYS)) {
    if (keys[key] == null) continue;
    const arr = validateRows(key, parseJsonKey(key, String(keys[key])));
    tableRows[table] = arr;
  }
  for (const [key, kind] of Object.entries(TRASH_KEYS)) {
    if (keys[key] == null) continue;
    const arr = validateRows(key, parseJsonKey(key, String(keys[key])));
    trashRows[kind] = arr;
  }
  if (keys[HISTORY_KEY] != null) {
    const raw = String(keys[HISTORY_KEY]);
    const obj = raw ? parseJsonKey(HISTORY_KEY, raw) : null;
    const entries = (obj && typeof obj === 'object' && !Array.isArray(obj)
      && obj.entries && typeof obj.entries === 'object' && !Array.isArray(obj.entries))
      ? obj.entries
      : {};
    for (const id of Object.keys(entries)) {
      if (!Array.isArray(entries[id])) throw badRequest(`迁移中止：${HISTORY_KEY} 的 ${id} 条目不是数组`);
    }
    historyEntries = entries;
  }
  if (keys[ACHIEVEMENTS_KEY] != null) {
    const raw = String(keys[ACHIEVEMENTS_KEY]);
    const obj = raw ? parseJsonKey(ACHIEVEMENTS_KEY, raw) : null;
    if (obj != null && (typeof obj !== 'object' || Array.isArray(obj))) {
      throw badRequest(`迁移中止：${ACHIEVEMENTS_KEY} 不是对象`);
    }
    achievementsState = obj;
    hasAchievements = true;
  }
  for (const key of Object.keys(keys)) {
    if (BUSINESS_KEYS[key] || TRASH_KEYS[key] || key === HISTORY_KEY || key === ACHIEVEMENTS_KEY) continue;
    if (!SETTING_KEY_RE.test(key) || RESERVED_SETTING_KEYS.has(key)) continue;
    if (keys[key] == null) continue;
    settingsMap[key] = String(keys[key]);
  }

  const report = {
    at,
    source,
    schemaVersion: SCHEMA_VERSION,
    tables: {},
    ok: true,
  };
  const markTable = (name, before, after) => {
    const ok = before.count === after.count && before.checksum === after.checksum;
    report.tables[name] = { before, after, ok };
    if (!ok) report.ok = false;
    return ok;
  };

  db.exec('BEGIN IMMEDIATE');
  try {
    // 全新库：清掉可能残留的空表内容，保证迁移结果只来自 localStorage
    for (const table of DATA_TABLES) db.exec(`DELETE FROM ${table}`);
    db.exec('DELETE FROM trash');
    db.exec('DELETE FROM record_history');
    db.exec('DELETE FROM achievements');
    db.exec('DELETE FROM settings');

    for (const [table, rows] of Object.entries(tableRows)) {
      const stmt = db.prepare(`INSERT INTO ${table} (id, data) VALUES (?, ?)`);
      for (const row of rows) stmt.run(row.id, JSON.stringify(row));
    }
    for (const [kind, rows] of Object.entries(trashRows)) {
      const stmt = db.prepare('INSERT INTO trash (kind, id, data) VALUES (?, ?, ?)');
      for (const row of rows) stmt.run(kind, row.id, JSON.stringify(row));
    }
    if (historyEntries) {
      const stmt = db.prepare('INSERT INTO record_history (record_id, entries, updated_at) VALUES (?, ?, ?)');
      for (const id of Object.keys(historyEntries)) {
        const list = historyEntries[id];
        if (!Array.isArray(list) || list.length === 0) continue;
        stmt.run(id, JSON.stringify(list), at);
      }
    }
    if (hasAchievements && achievementsState != null) {
      db.prepare("INSERT INTO achievements (id, data, updated_at) VALUES ('state', ?, ?)")
        .run(JSON.stringify(achievementsState), at);
    }
    if (Object.keys(settingsMap).length) {
      const stmt = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
      for (const key of Object.keys(settingsMap)) stmt.run(key, settingsMap[key], at);
    }

    // 逐表回读校验：条数与校验和都要和来源一致
    for (const table of DATA_TABLES) {
      const beforeRows = tableRows[table] || [];
      const afterRows = listRows(table);
      markTable(table, { count: beforeRows.length, checksum: checksumArray(beforeRows) },
        { count: afterRows.length, checksum: checksumArray(afterRows) });
    }
    for (const kind of DATA_TABLES) {
      const beforeRows = trashRows[kind] || [];
      const afterRows = listTrash(kind);
      markTable('trash_' + kind, { count: beforeRows.length, checksum: checksumArray(beforeRows) },
        { count: afterRows.length, checksum: checksumArray(afterRows) });
    }
    {
      const beforeEntries = historyEntries || {};
      const afterHistory = readHistory();
      const beforeVersions = Object.keys(beforeEntries)
        .reduce((n, id) => n + (Array.isArray(beforeEntries[id]) ? beforeEntries[id].length : 0), 0);
      const afterVersions = Object.keys(afterHistory.entries)
        .reduce((n, id) => n + afterHistory.entries[id].length, 0);
      const ok = checksumHistory(beforeEntries) === checksumHistory(afterHistory.entries)
        && beforeVersions === afterVersions;
      report.tables.record_history = {
        before: { count: beforeVersions, checksum: checksumHistory(beforeEntries) },
        after: { count: afterVersions, checksum: checksumHistory(afterHistory.entries) },
        ok,
      };
      if (!ok) report.ok = false;
    }
    {
      const afterState = readAchievements();
      const beforeCount = hasAchievements && achievementsState != null ? 1 : 0;
      const afterCount = afterState != null ? 1 : 0;
      const beforeCheck = checksumSettings(hasAchievements && achievementsState != null
        ? { state: JSON.stringify(achievementsState) } : {});
      const afterCheck = checksumSettings(afterState != null ? { state: JSON.stringify(afterState) } : {});
      const ok = beforeCount === afterCount && beforeCheck === afterCheck;
      report.tables.achievements = {
        before: { count: beforeCount, checksum: beforeCheck },
        after: { count: afterCount, checksum: afterCheck },
        ok,
      };
      if (!ok) report.ok = false;
    }
    {
      const afterSettings = readSettings();
      const beforeCount = Object.keys(settingsMap).length;
      const afterCount = Object.keys(afterSettings).length;
      const ok = beforeCount === afterCount
        && checksumSettings(settingsMap) === checksumSettings(afterSettings);
      report.tables.settings = {
        before: { count: beforeCount, checksum: checksumSettings(settingsMap) },
        after: { count: afterCount, checksum: checksumSettings(afterSettings) },
        ok,
      };
      if (!ok) report.ok = false;
    }

    if (!report.ok) {
      const bad = Object.keys(report.tables).filter(k => !report.tables[k].ok);
      throw new Error(`迁移校验不一致，已回滚，原数据未改动：${bad.join('、')}`);
    }

    report.id = null;
    const info = db.prepare('INSERT INTO migration_reports (at, source, report) VALUES (?, ?, ?)')
      .run(at, source, JSON.stringify(report));
    report.id = Number(info.lastInsertRowid) || null;
    // 报告里也带上自己的 id
    db.prepare('UPDATE migration_reports SET report = ? WHERE id = ?')
      .run(JSON.stringify(report), report.id || 0);
    db.prepare(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(MIGRATION_MARK_KEY, at);

    db.exec('COMMIT');
    return { ok: true, migration: getMigration() };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (e2) { /* ignore */ }
    throw e;
  }
}

module.exports = {
  SCHEMA_VERSION,
  DATA_TABLES,
  BUSINESS_KEYS,
  TRASH_KEYS,
  HISTORY_KEY,
  ACHIEVEMENTS_KEY,
  isAvailable,
  isOpen,
  getDbPath,
  getLastError,
  configure,
  close,
  schemaVersion,
  listRows,
  listTrash,
  readHistory,
  readAchievements,
  readSettings,
  getMigration,
  bootstrap,
  exportBackupTables,
  applyTx,
  migrate,
};
