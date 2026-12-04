-- Astro Cloud v4.0: Full White-Label Branding for Discord Bots
ALTER TABLE discord_bots ADD COLUMN brand_name TEXT NULL;
ALTER TABLE discord_bots ADD COLUMN panel_url TEXT NULL;
ALTER TABLE discord_bots ADD COLUMN embed_color TEXT NULL;
ALTER TABLE discord_bots ADD COLUMN embed_footer TEXT NULL;
