-- Wave 9 (v4.3): Automatic VPS Reboot / Crash Recovery for Minecraft Servers (SQLite)
ALTER TABLE servers ADD COLUMN auto_start INTEGER NOT NULL DEFAULT 1;
ALTER TABLE servers ADD COLUMN was_running INTEGER NOT NULL DEFAULT 0;
