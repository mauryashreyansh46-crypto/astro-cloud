-- Astro Cloud v2.1: Custom Domain, Cloudflare ZeroTrust Tunnel, & Discord Bot Hosting

ALTER TABLE servers ADD COLUMN custom_domain TEXT;
ALTER TABLE servers ADD COLUMN cf_tunnel_token TEXT;
ALTER TABLE servers ADD COLUMN cf_tunnel_hostname TEXT;

CREATE TABLE IF NOT EXISTS discord_bots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  token TEXT NOT NULL,
  guild_id TEXT,
  prefix TEXT NOT NULL DEFAULT '!',
  permissions TEXT NOT NULL DEFAULT '["server_info","list_servers"]',
  status TEXT NOT NULL DEFAULT 'offline',
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
