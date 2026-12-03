-- Astro Cloud v3: Bot Admins, Custom Commands, & Server Expiration

ALTER TABLE `discord_bots`
  ADD COLUMN `primary_admin_id` VARCHAR(64) NULL,
  ADD COLUMN `admin_ids` LONGTEXT NOT NULL,
  ADD COLUMN `custom_commands` LONGTEXT NOT NULL;

ALTER TABLE `servers`
  ADD COLUMN `expires_at` DATETIME NULL,
  ADD COLUMN `owner_discord_id` VARCHAR(64) NULL,
  ADD COLUMN `expiry_warned_at` DATETIME NULL;
