-- 邮资机图片与网点图片关联（P2-03-04）：图片只关联网点（officeId → offices），独立于 records/meters。
-- 字段：relPath（图片文件相对路径）、name（显示名）、officeId/officeCode/officeName（归属网点）、
--       kind（戳种类别：record=日戳 / meter=邮资机）、stopped（标记停用）、sortOrder（排序序号）、
--       createdAt/updatedAt。
-- 一张图片关联一个网点，一个网点可挂多张图片；旧记录 photos 字段不迁移，画廊同时展示旧引用与新关联。
-- 编号（id）由前端生成（img_ 前缀），与网点/日戳编号互不冲突。
CREATE TABLE IF NOT EXISTS images (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  rel_path TEXT GENERATED ALWAYS AS (json_extract(data, '$.relPath')) STORED,
  name TEXT GENERATED ALWAYS AS (json_extract(data, '$.name')) STORED,
  office_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.officeId')) STORED,
  office_code TEXT GENERATED ALWAYS AS (json_extract(data, '$.officeCode')) STORED,
  office_name TEXT GENERATED ALWAYS AS (json_extract(data, '$.officeName')) STORED,
  kind TEXT GENERATED ALWAYS AS (json_extract(data, '$.kind')) STORED,
  created_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.createdAt')) STORED,
  updated_at TEXT GENERATED ALWAYS AS (json_extract(data, '$.updatedAt')) STORED
);
CREATE INDEX IF NOT EXISTS idx_images_rel_path ON images(rel_path);
CREATE INDEX IF NOT EXISTS idx_images_name ON images(name);
CREATE INDEX IF NOT EXISTS idx_images_office_id ON images(office_id);
CREATE INDEX IF NOT EXISTS idx_images_office_code ON images(office_code);
CREATE INDEX IF NOT EXISTS idx_images_kind ON images(kind);
CREATE INDEX IF NOT EXISTS idx_images_created_at ON images(created_at);
CREATE INDEX IF NOT EXISTS idx_images_updated_at ON images(updated_at);