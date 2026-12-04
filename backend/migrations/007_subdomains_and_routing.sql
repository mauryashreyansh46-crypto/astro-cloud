-- Astro Cloud v4.1: Auto Subdomains & Cloudflare DNS SRV Sync (Minekube removed)
ALTER TABLE `servers`
  ADD COLUMN `subdomain` VARCHAR(63) NULL,
  ADD COLUMN `cf_dns_record_id` VARCHAR(64) NULL,
  ADD UNIQUE INDEX `idx_servers_subdomain_unique` (`subdomain`);
