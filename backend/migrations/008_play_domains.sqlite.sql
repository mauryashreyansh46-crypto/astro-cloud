-- Wave 7 (v4.2): Super-Admin Multi-Domain Manager & Auto-Updating Custom Domain Targets (SQLite)

CREATE TABLE IF NOT EXISTS play_domains (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    domain TEXT NOT NULL UNIQUE,
    label TEXT DEFAULT NULL,
    target_host TEXT NOT NULL DEFAULT '',
    verify_token TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    is_active INTEGER NOT NULL DEFAULT 0,
    txt_verified INTEGER NOT NULL DEFAULT 0,
    wildcard_verified INTEGER NOT NULL DEFAULT 0,
    last_checked_at TEXT DEFAULT NULL,
    last_check_summary TEXT DEFAULT NULL,
    created_by INTEGER DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_play_domains_active ON play_domains (is_active);

ALTER TABLE servers ADD COLUMN custom_domain_target TEXT DEFAULT NULL;
ALTER TABLE servers ADD COLUMN custom_domain_target_updated_at TEXT DEFAULT NULL;
