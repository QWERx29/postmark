-- db.js / p0a-sqlite-baseline。已发布的结构不再修改，升级另加脚本。
CREATE TABLE IF NOT EXISTS records (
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
);
CREATE INDEX IF NOT EXISTS idx_records_province ON records(province);
CREATE INDEX IF NOT EXISTS idx_records_city ON records(city);
CREATE INDEX IF NOT EXISTS idx_records_district ON records(district);
CREATE INDEX IF NOT EXISTS idx_records_institution_code ON records(institution_code);
CREATE INDEX IF NOT EXISTS idx_records_status ON records(status);
CREATE INDEX IF NOT EXISTS idx_records_cancel_date ON records(cancel_date);
CREATE INDEX IF NOT EXISTS idx_records_wish_id ON records(wish_id);
CREATE INDEX IF NOT EXISTS idx_records_created_at ON records(created_at);
CREATE INDEX IF NOT EXISTS idx_records_updated_at ON records(updated_at);
CREATE TABLE IF NOT EXISTS meters (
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
);
CREATE INDEX IF NOT EXISTS idx_meters_province ON meters(province);
CREATE INDEX IF NOT EXISTS idx_meters_city ON meters(city);
CREATE INDEX IF NOT EXISTS idx_meters_district ON meters(district);
CREATE INDEX IF NOT EXISTS idx_meters_print_office ON meters(print_office);
CREATE INDEX IF NOT EXISTS idx_meters_print_date ON meters(print_date);
CREATE INDEX IF NOT EXISTS idx_meters_meter_no ON meters(meter_no);
CREATE INDEX IF NOT EXISTS idx_meters_meter_model ON meters(meter_model);
CREATE INDEX IF NOT EXISTS idx_meters_source_record_id ON meters(source_record_id);
CREATE INDEX IF NOT EXISTS idx_meters_created_at ON meters(created_at);
CREATE TABLE IF NOT EXISTS mails (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  status TEXT GENERATED ALWAYS AS (json_extract(data, '$.status')) STORED,
  send_date TEXT GENERATED ALWAYS AS (json_extract(data, '$.sendDate')) STORED,
  mail_no TEXT GENERATED ALWAYS AS (json_extract(data, '$.mailNo')) STORED,
  wish_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.wishId')) STORED,
  created_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.createdAt')) STORED,
  updated_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.updatedAt')) STORED
);
CREATE INDEX IF NOT EXISTS idx_mails_status ON mails(status);
CREATE INDEX IF NOT EXISTS idx_mails_send_date ON mails(send_date);
CREATE INDEX IF NOT EXISTS idx_mails_mail_no ON mails(mail_no);
CREATE INDEX IF NOT EXISTS idx_mails_wish_id ON mails(wish_id);
CREATE INDEX IF NOT EXISTS idx_mails_created_at ON mails(created_at);
CREATE TABLE IF NOT EXISTS returns (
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
);
CREATE INDEX IF NOT EXISTS idx_returns_country_code ON returns(country_code);
CREATE INDEX IF NOT EXISTS idx_returns_send_method ON returns(send_method);
CREATE INDEX IF NOT EXISTS idx_returns_mail_no ON returns(mail_no);
CREATE INDEX IF NOT EXISTS idx_returns_send_date ON returns(send_date);
CREATE INDEX IF NOT EXISTS idx_returns_arrive_date ON returns(arrive_date);
CREATE INDEX IF NOT EXISTS idx_returns_return_date ON returns(return_date);
CREATE INDEX IF NOT EXISTS idx_returns_recover_date ON returns(recover_date);
CREATE INDEX IF NOT EXISTS idx_returns_created_at ON returns(created_at);
CREATE TABLE IF NOT EXISTS wishes (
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
);
CREATE INDEX IF NOT EXISTS idx_wishes_province ON wishes(province);
CREATE INDEX IF NOT EXISTS idx_wishes_city ON wishes(city);
CREATE INDEX IF NOT EXISTS idx_wishes_district ON wishes(district);
CREATE INDEX IF NOT EXISTS idx_wishes_name ON wishes(name);
CREATE INDEX IF NOT EXISTS idx_wishes_status ON wishes(status);
CREATE INDEX IF NOT EXISTS idx_wishes_send_date ON wishes(send_date);
CREATE INDEX IF NOT EXISTS idx_wishes_reply_date ON wishes(reply_date);
CREATE INDEX IF NOT EXISTS idx_wishes_mail_id ON wishes(mail_id);
CREATE INDEX IF NOT EXISTS idx_wishes_record_id ON wishes(record_id);
CREATE INDEX IF NOT EXISTS idx_wishes_created_at ON wishes(created_at);
CREATE TABLE IF NOT EXISTS trash (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  deleted_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.deletedAt')) STORED,
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS idx_trash_kind_deleted ON trash(kind, deleted_at);
CREATE TABLE IF NOT EXISTS record_history (
  record_id TEXT PRIMARY KEY,
  entries TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS achievements (
  id TEXT PRIMARY KEY CHECK (id = 'state'),
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS migration_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  source TEXT NOT NULL,
  report TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
