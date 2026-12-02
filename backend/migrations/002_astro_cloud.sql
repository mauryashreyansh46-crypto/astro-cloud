-- Astro Cloud Extensions: User Approval, Themes, Sound Effects, Multi-Node & Minekube

ALTER TABLE `users`
  ADD COLUMN `account_status` VARCHAR(32) NOT NULL DEFAULT 'approved',
  ADD COLUMN `approved_at` DATETIME NULL,
  ADD COLUMN `approved_by` INT UNSIGNED NULL,
  ADD COLUMN `theme_preference` VARCHAR(64) NOT NULL DEFAULT 'cosmic-nebula',
  ADD COLUMN `sfx_enabled` TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN `sfx_volume` DOUBLE NOT NULL DEFAULT 0.65,
  ADD INDEX `idx_users_account_status` (`account_status`);

ALTER TABLE `nodes`
  ADD COLUMN `node_type` VARCHAR(16) NOT NULL DEFAULT 'local',
  ADD COLUMN `last_heartbeat_at` DATETIME NULL,
  ADD COLUMN `agent_version` VARCHAR(64) NULL,
  ADD COLUMN `system_info` LONGTEXT NULL;

ALTER TABLE `servers`
  ADD COLUMN `minekub_enabled` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `minekub_endpoint` VARCHAR(255) NULL;
