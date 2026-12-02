-- Astro Cloud Extensions: User Approval, Themes, Sound Effects, Multi-Node & Minekube

ALTER TABLE users ADD COLUMN account_status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE users ADD COLUMN approved_at TEXT;
ALTER TABLE users ADD COLUMN approved_by INTEGER;
ALTER TABLE users ADD COLUMN theme_preference TEXT NOT NULL DEFAULT 'cosmic-nebula';
ALTER TABLE users ADD COLUMN sfx_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN sfx_volume REAL NOT NULL DEFAULT 0.65;

CREATE INDEX IF NOT EXISTS idx_users_account_status ON users(account_status);

ALTER TABLE nodes ADD COLUMN node_type TEXT NOT NULL DEFAULT 'local';
ALTER TABLE nodes ADD COLUMN last_heartbeat_at TEXT;
ALTER TABLE nodes ADD COLUMN agent_version TEXT;
ALTER TABLE nodes ADD COLUMN system_info TEXT;

ALTER TABLE servers ADD COLUMN minekub_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE servers ADD COLUMN minekub_endpoint TEXT;
