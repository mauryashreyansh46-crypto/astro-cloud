-- Wave 7 (v4.2): Super-Admin Multi-Domain Manager & Auto-Updating Custom Domain Targets (MySQL)

CREATE TABLE IF NOT EXISTS `play_domains` (
    `id` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    `domain` VARCHAR(190) NOT NULL,
    `label` VARCHAR(100) NULL DEFAULT NULL,
    `target_host` VARCHAR(190) NOT NULL DEFAULT '',
    `verify_token` VARCHAR(80) NOT NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'pending',
    `is_active` TINYINT(1) NOT NULL DEFAULT 0,
    `txt_verified` TINYINT(1) NOT NULL DEFAULT 0,
    `wildcard_verified` TINYINT(1) NOT NULL DEFAULT 0,
    `last_checked_at` DATETIME NULL DEFAULT NULL,
    `last_check_summary` TEXT NULL,
    `created_by` INT UNSIGNED NULL DEFAULT NULL,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY `uniq_play_domains_domain` (`domain`),
    KEY `idx_play_domains_active` (`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `servers`
    ADD COLUMN IF NOT EXISTS `custom_domain_target` VARCHAR(255) NULL DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS `custom_domain_target_updated_at` DATETIME NULL DEFAULT NULL;
