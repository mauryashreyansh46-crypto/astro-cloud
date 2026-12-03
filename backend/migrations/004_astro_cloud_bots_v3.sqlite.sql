-- Astro Cloud v3: Bot Admins, Custom Commands, & Server Expiration

ALTER TABLE discord_bots ADD COLUMN primary_admin_id TEXT;
ALTER TABLE discord_bots ADD COLUMN admin_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE discord_bots ADD COLUMN custom_commands TEXT NOT NULL DEFAULT '{}';

ALTER TABLE servers ADD COLUMN expires_at TEXT;
ALTER TABLE servers ADD COLUMN owner_discord_id TEXT;
ALTER TABLE servers ADD COLUMN expiry_warned_at TEXT;
