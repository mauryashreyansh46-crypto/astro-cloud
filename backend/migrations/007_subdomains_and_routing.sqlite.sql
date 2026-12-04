-- Astro Cloud v4.1: Auto Subdomains & Cloudflare DNS SRV Sync (Minekube removed)
ALTER TABLE servers ADD COLUMN subdomain TEXT NULL;
ALTER TABLE servers ADD COLUMN cf_dns_record_id TEXT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_subdomain_unique ON servers(subdomain);
