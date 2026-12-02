# Astro Cloud v2.1 — Complete Setup & Feature Guide

## 1. VPS Installation (Free or Paid VPS)
```bash
git clone https://github.com/mauryashreyansh46-crypto/astro-cloud.git
cd astro-cloud
bash install.sh
```
In the **Astro Cloud Control Menu**:
- **`[1] Panel Install`**: Auto-installs Node.js 22, Java 21/25, PM2, SQLite, builds dependencies, and creates your Admin account. (Use port `6767` or any 4-digit port on CodeSandbox/free VPS.)
- **`[5] Cloudflare PM2`**: Start a Quick Tunnel (`*.trycloudflare.com`), ZeroTrust Token Tunnel, or Named Domain Tunnel.
- **`[6] Node Connect`**: Run on any extra VPS to start `astro-node` and get IP/Port/Token ID/Token Secret for **Admin → Nodes & Allocations**.

---

## 2. Registration & Login
- Anyone can register at `/auth/register` and get **instant user access** (no approval wait).
- Admins can promote/demote any user to Root Admin in **Admin → Users**.

---

## 3. Minekube Connect (Auto-Installed) & Custom IP
- **Automatic Setup:** On first server start (Paper, Purpur, Folia, Spigot, Velocity, BungeeCord), Astro Cloud automatically installs `minekube-connect.jar`, disables `enforce-secure-profile` for compatibility, and prints your `*.play.minekube.net` IP in the Console + Server Header (with 1-click Copy).
- **Subdomain Changer:** Go to **Server → Minekube IP**, enter a custom name (e.g. `my-smp`), click **Update Minekube**, and restart.
- **Custom Domain (No ZeroTrust):** In **Server → Minekube IP → Section 1**, enter `play.yourdomain.com` and add a **CNAME** record in Cloudflare DNS pointing to your `*.play.minekube.net` address (DNS Only / Grey Cloud).
- **Cloudflare ZeroTrust Tunnel (With Token):** In **Server → Minekube IP → Section 2**, paste your Hostname + Cloudflare Tunnel Token and click **Start ZeroTrust Tunnel**.

---

## 4. Bot Connect (Host up to 10 Discord Bots)
1. Go to [Discord Developer Portal](https://discord.com/developers/applications) → **New Application** → **Bot** → Enable **MESSAGE CONTENT INTENT** → Copy Token.
2. Open **Admin → Bot Connect** in Astro Cloud, paste the Token, choose permissions (`list_servers`, `server_info`, `power_control`, `create_server`, `delete_server`), and click **Create & Host Bot**.
3. Use commands in Discord: `!help`, `!servers`, `!info <name>`, `!power <name> <start|stop|restart>`, `!create-server <name> <owner> [paper|purpur|vanilla]`, `!delete-server <name>`.
