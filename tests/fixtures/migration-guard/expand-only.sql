-- Positive control: an expand-only migration. The guard must exit 0.
CREATE TABLE IF NOT EXISTS widgets (id TEXT PRIMARY KEY, store_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '');
ALTER TABLE products ADD COLUMN widget_id TEXT;
CREATE INDEX IF NOT EXISTS idx_widgets_store ON widgets (store_id);
