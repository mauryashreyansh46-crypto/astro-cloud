-- Astro Cloud v4.0: Full White-Label Branding for Discord Bots
ALTER TABLE `discord_bots`
  ADD COLUMN `brand_name` VARCHAR(100) NULL,
  ADD COLUMN `panel_url` VARCHAR(255) NULL,
  ADD COLUMN `embed_color` VARCHAR(16) NULL,
  ADD COLUMN `embed_footer` VARCHAR(160) NULL;
