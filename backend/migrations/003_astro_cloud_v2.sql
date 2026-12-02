-- Astro Cloud v2.1: Custom Domain, Cloudflare ZeroTrust Tunnel, & Discord Bot Hosting

ALTER TABLE `servers`
  ADD COLUMN `custom_domain` VARCHAR(255) NULL,
  ADD COLUMN `cf_tunnel_token` TEXT NULL,
  ADD COLUMN `cf_tunnel_hostname` VARCHAR(255) NULL;

CREATE TABLE IF NOT EXISTS `discord_bots` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(100) NOT NULL,
  `token` TEXT NOT NULL,
  `guild_id` VARCHAR(64) NULL,
  `prefix` VARCHAR(16) NOT NULL DEFAULT '!',
  `permissions` LONGTEXT NOT NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'offline',
  `created_by` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
