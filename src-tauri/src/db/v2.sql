-- 风景/文化日戳（P2-03-01）：独立于普通日戳（records）与邮资机戳（meters）。
-- 字段：kind（风景/文化）、province/city/district（随归属网点带入，可改）、
--       name（戳名）、officeId（归属网点）、officeCode（网点机构号）、
--       cancelDate（盖销日期 YYYYMMDDHH，选填，存于 data JSON）、remark（备注）。
-- 无图片。编号（id）即 10 位日戳编号：前 8 位为网点机构号，
-- 风景自动 01–40、文化自动 41–80，81–99 为备用段可手填；可修改、可复用，只需当前不重复。
CREATE TABLE IF NOT EXISTS scenics (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  kind TEXT GENERATED ALWAYS AS (json_extract(data, '$.kind')) STORED,
  province TEXT GENERATED ALWAYS AS (json_extract(data, '$.province')) STORED,
  city TEXT GENERATED ALWAYS AS (json_extract(data, '$.city')) STORED,
  district TEXT GENERATED ALWAYS AS (json_extract(data, '$.district')) STORED,
  name TEXT GENERATED ALWAYS AS (json_extract(data, '$.name')) STORED,
  office_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.officeId')) STORED,
  office_code TEXT GENERATED ALWAYS AS (json_extract(data, '$.officeCode')) STORED,
  created_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.createdAt')) STORED,
  updated_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.updatedAt')) STORED
);
CREATE INDEX IF NOT EXISTS idx_scenics_kind ON scenics(kind);
CREATE INDEX IF NOT EXISTS idx_scenics_province ON scenics(province);
CREATE INDEX IF NOT EXISTS idx_scenics_city ON scenics(city);
CREATE INDEX IF NOT EXISTS idx_scenics_district ON scenics(district);
CREATE INDEX IF NOT EXISTS idx_scenics_name ON scenics(name);
CREATE INDEX IF NOT EXISTS idx_scenics_office_id ON scenics(office_id);
CREATE INDEX IF NOT EXISTS idx_scenics_office_code ON scenics(office_code);
CREATE INDEX IF NOT EXISTS idx_scenics_created_at ON scenics(created_at);
CREATE INDEX IF NOT EXISTS idx_scenics_updated_at ON scenics(updated_at);

-- 归属网点（风景/文化日戳专用，独立于普通日戳的机构号/邮局名候选）。
-- 机构号即网点编号（8 位），与场景日戳编号前 8 位一致；一个网点可挂多条日戳。
CREATE TABLE IF NOT EXISTS offices (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  code TEXT GENERATED ALWAYS AS (json_extract(data, '$.code')) STORED,
  name TEXT GENERATED ALWAYS AS (json_extract(data, '$.name')) STORED,
  province TEXT GENERATED ALWAYS AS (json_extract(data, '$.province')) STORED,
  city TEXT GENERATED ALWAYS AS (json_extract(data, '$.city')) STORED,
  district TEXT GENERATED ALWAYS AS (json_extract(data, '$.district')) STORED,
  created_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.createdAt')) STORED,
  updated_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.updatedAt')) STORED
);
CREATE INDEX IF NOT EXISTS idx_offices_code ON offices(code);
CREATE INDEX IF NOT EXISTS idx_offices_name ON offices(name);
CREATE INDEX IF NOT EXISTS idx_offices_province ON offices(province);
CREATE INDEX IF NOT EXISTS idx_offices_city ON offices(city);
CREATE INDEX IF NOT EXISTS idx_offices_district ON offices(district);
CREATE INDEX IF NOT EXISTS idx_offices_created_at ON offices(created_at);
