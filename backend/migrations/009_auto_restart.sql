-- Wave 9 (v4.3): Automatic VPS Reboot / Crash Recovery for Minecraft Servers (MySQL)
ALTER TABLE `servers`
    ADD COLUMN `auto_start` TINYINT(1) NOT NULL DEFAULT 1,
    ADD COLUMN `was_running` TINYINT(1) NOT NULL DEFAULT 0;
