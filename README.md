# Astro Cloud v4.0 — White-Label Multi-Node Minecraft Hosting Panel

> **Zero Docker • Zero systemd required • Pterodactyl API-Compatible • Full White-Label Multi-Hosting Ready**

Astro Cloud v4.0 is a fast, lightweight, security-hardened Minecraft control panel written in TypeScript, Node.js, and React 19 (*Obsidian Craft* UI). Run it on any free or paid Linux VPS (Ubuntu, Debian, CentOS, Alpine, NAT containers, Pterodactyl-in-VPS, etc.) with **SQLite WAL** (zero external DB setup) or **MySQL / MariaDB**.

---

## Table of Contents
1. [Complete Feature Matrix (A–Z)](#1-complete-feature-matrix-az)
2. [Quick Start — Fresh VPS Install](#2-quick-start--fresh-vps-install)
3. [Zero-Data-Loss Upgrade (Old Panel → v4.0)](#3-zero-data-loss-upgrade-old-panel--v40)
4. [Uploading This Repository to GitHub](#4-uploading-this-repository-to-github)
5. [White-Label Multi-Hosting & Discord Branding](#5-white-label-multi-hosting--discord-branding)
6. [All Domain & Tunnel Methods (Minekube, Cloudflare, Bore)](#6-all-domain--tunnel-methods-minekube-cloudflare-bore)
7. [Cracked (Offline-Mode) + Premium Server Setup](#7-cracked-offline-mode--premium-server-setup)
8. [Multi-Node Setup (`astro-node` v4.0 Reverse-WS Agent)](#8-multi-node-setup-astro-node-v40-reverse-ws-agent)
9. [Discord Hosting Bots (Up to 10 Independent Bots)](#9-discord-hosting-bots-up-to-10-independent-bots)
10. [Biome Themes, Performance Mode & Audio](#10-biome-themes-performance-mode--audio)
11. [Installer Menu (`install.sh`) & CLI Reference](#11-installer-menu-installsh--cli-reference)
12. [Security Hardening & Token Safety](#12-security-hardening--token-safety)
13. [Environment Variables (`.env`)](#13-environment-variables-env)
14. [Troubleshooting](#14-troubleshooting)

---

## 1. Complete Feature Matrix (A–Z)

| Area | Features Included |
|---|---|
| **Accounts & Security** | Login, Registration, Optional Admin Approval Queue, TOTP 2FA + Recovery Codes, Email/Password change, Client API Keys (`ptlc_`), **SSH Public Keys**, `bcryptjs` hashing, CSRF protection |
| **Admin Control Plane** | Live Overview, **Nodes** (masked tokens, reveal/rotate token, PM2 join command, inline FQDN edit, Port Allocations), **Locations**, **Servers** (create/suspend/delete local + remote), **Users** (approve/reject/toggle admin/reset password/delete), **Discord Bots** (full white-label config + permissions + custom command aliases), **Branding & Settings Studio**, Application API Keys (`ptla_`) |
| **Backups** | Create compressed `.tar.gz` backups, download, one-click restore, delete (works on both local and remote `astro-node` VPSs) |
| **Console & Power** | Real-time xterm-style ANSI console over WebSocket, Start / Restart / Stop / Kill, live CPU / RAM / Disk / Uptime sparklines, command history, auto-detach running servers during panel restarts |
| **Command Palette** | Instant `Ctrl+K` / `Cmd+K` jump to any server, admin tab, account page, or biome theme |
| **Databases** | Create per-server databases, view/copy credentials, rotate passwords, delete |
| **Discord Bots (Multi-Brand)** | Up to 10 simultaneous bots, AES-256-GCM encrypted tokens, **independent per-bot Brand Name, Panel URL, Embed Color & Footer**, live `!panel` preview, slash & prefix commands, interactive `!mc-create` wizard, `!editbrand`, `!editpanellink`, auto-expiry warnings & remote suspensions |
| **File Manager** | Browse directories, breadcrumb nav, inline code/config editor, create folder/file, drag-and-drop upload, rename, compress (`.tar.gz`), extract archives, download, delete (symlink/traversal hardened, works on local & remote nodes!) |
| **Minecraft Software** | One-click installer & switcher for **Paper**, **Purpur**, **Spigot**, **Vanilla**, **Fabric**, **Forge**, **Velocity**, **Waterfall**, **BungeeCord**, **Folia** + automatic Java 8/17/21/25 runtime management |
| **MOTD & Server Icon** | Live visual Minecraft color-code editor (`§0`–`§f`, bold/italic/underline/strike), 2-line preview, upload or import `64×64` `server-icon.png` from URL (SSRF-safe) |
| **Network & Tunnels** | **Minekube Connect** (free `*.play.minekube.net` + cracked sync + 1-click repair), **Cloudflare Zero Trust Tunnel** (auto-parses full `cloudflared service install` paste), **Cloudflare Quick Tunnel** (`*.trycloudflare.com` via `install.sh [5]`), **Bore.pub TCP Tunnel + Cloudflare DNS SRV copy helper**, Custom Domains, Port Allocations |
| **Player Manager** | Online player list, OP / De-OP, Kick, Ban / Pardon, Whitelist toggle & player management, Gamemode switcher, Cracked (`online-mode=false`) toggle synced with Minekube |
| **Plugins & Mods** | Built-in **Modrinth** browser with one-click install **and Multi-Version Picker** (`Versions` selector for specific Minecraft versions/loaders) |
| **Schedules** | Automated cron tasks (commands, backups, power actions) + manual Run Now — executes on both local and remote nodes |
| **Subusers** | Invite team members with granular per-server permissions |
| **Themes & Audio** | **6 Biome Themes** (Aurora Borealis, Obsidian Craft, Nether Ember, End Void, Cherry Blossom, Deep Ocean), Low-GPU Performance Mode toggle, synthesized UI sound effects with **0–100% Volume Slider** |
| **White-Label Engine** | Rename Panel Name, Tagline, Logo URL, Console Prefix, Support URL, Default Theme, global & per-bot Discord branding — zero hardcoded names exposed to players |

---

## 2. Quick Start — Fresh VPS Install

Run as `root` (or with `sudo`) on Ubuntu/Debian/CentOS:

```bash
curl -fsSL https://raw.githubusercontent.com/<YOUR-USERNAME>/<YOUR-REPO>/main/install.sh -o install.sh
sudo bash install.sh
```

Select **`[1] Panel Install`** in the interactive menu. The installer automatically checks/installs:
- **Node.js v22 LTS** & **npm**
- **Java 21** (and auto-provisions Java 8/17/21/25 per Minecraft version as needed)
- **PM2** process manager (with auto-restart on reboot when systemd is available)
- **`cloudflared`** (ready for Option `[5]` domain tunneling)
- Fresh AES-256 secrets (`storage/.panel-secrets.json`, `chmod 600`), SQLite WAL database, migrations `001`–`006`, and your first **Admin / Super Admin** account.

Or run non-interactively / locally for development:

```bash
git clone https://github.com/<YOUR-USERNAME>/<YOUR-REPO>.git astro-cloud
cd astro-cloud
npm install
npm run build
npx tsx scripts/cli.ts migrate
npx tsx scripts/cli.ts seed
npx tsx scripts/cli.ts create-admin admin admin@yourdomain.com 'StrongPassword#2026'
npx tsx scripts/cli.ts create-superadmin admin
HOST=0.0.0.0 PORT=3000 npm start
```

---

## 3. Zero-Data-Loss Upgrade (Old Panel → v4.0)

Upgrading from an older panel version (`v1` / `v2` / `v3` / `ptero-js` / `astro-cloud`) **replaces all old panel code and removes legacy bloat** while **preserving 100% of your existing data**:

| Preserved Automatically | Upgraded / Replaced Cleanly |
|---|---|
| All user accounts, emails, roles & bcrypt passwords | Legacy backend code → hardened v4.0 TypeScript engine |
| All Minecraft servers, worlds, plugins, mods, configs (`storage/servers/`, `volumes/`) | Legacy Pterodactyl UI & `.map` files → React 19 *Obsidian Craft* UI |
| All server ports, IPs, allocations, nodes & custom domains | Database schema → non-destructive migrations `001`–`006` |
| Existing `.env`, `.astro-node.env`, `.gh-backup.conf` | Legacy `allowOfflineModePlayers` → `allow-offline-mode-players` (`repair-minekube`) |
| `storage/.panel-secrets.json` (restored automatically with `chmod 600`!) | All running Cloudflare tunnels (`ptero-js-cloudflared`) kept alive! |
| Server backups (`storage/backups/`) & Discord bots | `astro-node` PM2 agent restarted seamlessly if installed |

### Method A — Existing Panel Is in the Same Folder (e.g. `/opt/ptero-js`) — **Recommended**

```bash
cd /opt/ptero-js
sudo bash install.sh update
# Or launch the menu: sudo bash install.sh  →  select [2] Update Panel
```

> **Safety net:** Even if you accidentally pick `[1] Panel Install` on a VPS that already has a database or servers, v4.0 automatically detects your existing panel and asks to run a safe in-place upgrade instead!

What `install.sh update` does step by step:
1. Saves a timestamped full backup (`database.sqlite*`, `.env`, `.panel-secrets.json`, `.astro-node.env`) in `/opt/ptero-js-backups/backup-YYYYMMDD-HHMMSS` (`chmod 700`).
2. Stops only `ptero-js` (your `ptero-js-cloudflared` tunnel stays online).
3. Pulls v4.0 code from GitHub and removes legacy assets.
4. **Restores `storage/.panel-secrets.json` (`0600`)** if Git removed the previously tracked file — ensuring existing sessions, `APP_KEY`, and encrypted tokens continue working!
5. Verifies Node.js ≥ 22, Java 21, PM2, runs `npm install` & `npm run build:ui`.
6. Runs `scripts/cli.ts migrate` (safe idempotent migrations `001`–`006`) and `scripts/cli.ts repair-minekube`.
7. Restarts `ptero-js` (and `astro-node` if present) and verifies `/healthz` returns HTTP `200`.

### Method B — Existing Panel Is in a *Different* Folder (e.g. `/root/old-panel`)

If you cloned v4.0 to `/opt/ptero-js` while your old panel lives in another folder:

```bash
sudo bash install.sh migrate /path/to/old-panel
# Or launch the menu: sudo bash install.sh  →  select [9] Migrate Old Panel -> v4.0
```

It backs up the old panel, copies all `storage/`, `volumes/`, `.env`, and secrets into v4.0, migrates the database, repairs Minekube configs, switches PM2 to v4.0 on the exact same port (so your existing Cloudflare domain routes directly to v4.0!), verifies `/healthz`, and optionally deletes the old panel folder once confirmed.

### Updating Remote Worker VPSs (`astro-node`)

On each extra worker VPS, stop the old node script and pull v4.0:
```bash
cd /opt/astro-cloud   # or your node folder
git pull
npm install
pm2 restart astro-node --update-env
```
Or run `sudo bash install.sh` → **`[6] Node Connect`** to re-bind using a fresh token from **Admin → Nodes → Rotate / Join**.

---

## 4. Uploading This Repository to GitHub

1. **Extract the clean source archive** (`astro-cloud-v4.0-source.tar.gz`) on your computer or VPS:
   ```bash
   mkdir astro-cloud-v4 && tar -xzf astro-cloud-v4.0-source.tar.gz -C astro-cloud-v4
   cd astro-cloud-v4
   ```
   *(The archive already excludes `node_modules/`, `storage/database.sqlite`, `.env`, and `storage/.panel-secrets.json` so zero private secrets are ever uploaded!)*

2. **Point `install.sh` to your GitHub repo** (if using a different username/repo name):
   Open `install.sh` and update `GITHUB_REPO_URL` / `GITHUB_GIT_URL` at the top if needed.

3. **Push to your GitHub repository:**

   - **Updating an existing repo (recommended):**
     ```bash
     git init
     git branch -M main
     git remote add origin https://github.com/<YOUR-USERNAME>/<YOUR-REPO>.git
     git add -A
     git status   # double-check .env and storage/.panel-secrets.json are NOT listed!
     git commit -m "Release Astro Cloud v4.0: security hardening, white-label branding, Obsidian Craft UI, Minekube cracked fix"
     git push -u origin main
     ```
     *(If pushing into an existing repo with unrelated history, clone your repo first, replace all files except `.git`, then `git add -A && git commit && git push`.)*

   - **Authentication tip:** Use a GitHub Personal Access Token (PAT) as password when prompted over HTTPS, or authenticate via SSH key / `gh auth login`.

4. **Important secret cleanup (if an old commit leaked `storage/.panel-secrets.json`):**
   - Run `scripts/cli.ts` or let the panel rotate secrets on fresh installs.
   - Rotate any previously exposed **Node tokens** (`Admin → Nodes → Rotate`), **Discord bot tokens** (Discord Developer Portal → Reset Token → update inside `Admin → Discord Bots → Configure / Brand`), and `APP_KEY` / SMTP passwords.

---

## 5. White-Label Multi-Hosting & Discord Branding

You can run **one or multiple completely separate hosting brands** (e.g. *TradeHost MC*, *PineHut Cloud*, etc.) from the same panel with **zero hardcoded `"Astro Cloud"` text** shown to users:

### A. Global Panel Branding (Web UI + Default Bot Brand)
Open **Admin → Branding & Settings**:
- **Hosting / Panel Name** — updates browser `<title>`, navbar logo label, login/register pages, console messages, server expiry `say` warnings, and default Discord bot embed titles/footers.
- **Console Prompt Prefix** — auto-generated slug from your brand name (e.g. `tradehost-mc`), or set your own.
- **Tagline / Subtitle** — displayed across authentication and shell metadata.
- **Custom Logo URL** — replaces the default emblem across sidebar & login screen.
- **Default Biome Theme** — initial theme assigned to brand-new users.
- **Public Panel URL & Default `!panel` Message** — URL & custom text returned by Discord `!panel` and `/panel`.
- **Live Discord `!panel` Preview** — see the exact embed before clicking Save!

### B. Per-Bot Independent Branding (Multi-Hosting on 1 VPS!)
Open **Admin → Discord Bots → `Configure / Brand`** on any bot (up to 10 bots):
- **Hosting Brand Name** — overrides the panel name for that specific bot (e.g. Bot #1 says **TradeHost MC Panel**, Bot #2 says **PineHut Panel**!).
- **Per-Bot Panel URL** — custom link for that bot's `!panel` / `/panel` reply.
- **Embed Accent Color** — color picker for all embeds of that bot.
- **Custom Embed Footer** — e.g. `TradeHost MC • 24/7 Minecraft Hosting`.
- **Command Prefix**, **Guild ID**, **Primary Admin Discord ID**, **Token Rotation**, **Granular Permissions**, and **Custom Command Aliases**.

### C. Instant Discord Command Rebranding
Bot admins can also rename a bot straight from Discord without opening the panel:
```text
!editbrand TradeHost MC
!editpanellink https://panel.tradehost.example/
```
*(Run `!editbrand reset` to fall back to the global Panel Name.)*

---

## 6. All Domain & Tunnel Methods (Minekube, Cloudflare, Bore)

Astro Cloud v4.0 supports **every** way to expose both your **Web Panel** and your **Minecraft Servers** — even on NAT / home / free VPSs with no open firewall ports:

### Method 1 — Minekube Connect (Minecraft Servers — Free `*.play.minekube.net`)
Best for instant free Minecraft domains with **no port forwarding**.
1. Open your server → **Network & Minekube** tab.
2. Enter your desired endpoint name (e.g. `my-cool-smp` → `my-cool-smp.play.minekube.net`).
3. *(Optional)* Paste your token from `app.minekube.com` (stored safely in `plugins/connect/token.json`).
4. Click **Install Minekube Connect** (or **One-Click Repair** on existing servers) and restart the server.

### Method 2 — Cloudflare Quick Tunnel (Web Panel — Free `*.trycloudflare.com`, No Account)
Best for instant HTTPS panel URL in 5 seconds:
```bash
sudo bash install.sh
# Choose [5] Cloudflare PM2  →  [1] Free Quick Tunnel (*.trycloudflare.com)
```
Runs persistently under PM2 as `ptero-js-cloudflared`.

### Method 3 — Cloudflare Zero Trust Named Tunnel (Custom Domain — Web Panel & Servers)
Best for permanent custom domains like `https://panel.yourdomain.com`:
- **For the Web Panel:**
  1. In [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) → **Networks → Tunnels → Create a tunnel → Cloudflared**.
  2. Add a **Public Hostname** (e.g. `panel.yourdomain.com`) pointing to `HTTP://127.0.0.1:<PANEL_PORT>` (default `80` or `3000`).
  3. Run `sudo bash install.sh` → **`[5] Cloudflare PM2`** → **`[2] Zero Trust Token Tunnel`** and paste your token (or the full `cloudflared service install eyJ...` command!).
  4. The token is passed securely via the `TUNNEL_TOKEN` environment variable (hidden from `ps aux`).
- **For an Individual Minecraft Server:**
  1. Open the server → **Network & Minekube** tab → **Cloudflare Zero-Trust Tunnel**.
  2. Enter your hostname (e.g. `mc.yourdomain.com`) and paste the token (or full `cloudflared service install <token>` command — auto-extracted!).
  3. In Cloudflare Zero Trust, point a `TCP` Public Hostname to `127.0.0.1:<SERVER_PORT>`.
  4. Click **Start CF Tunnel** — saved tunnels also auto-restart whenever the server boots!

### Method 4 — Bore.pub Instant TCP Tunnel + Cloudflare DNS SRV Record (Custom MC Domain Without Port)
Best for raw direct TCP behind NAT (supports both Cracked + Premium Java players, auto-starts when `online-mode=false`):
1. Open **Network & Minekube** → **Bore.pub Instant TCP Tunnel** → click **Start Bore Tunnel**.
2. Copy the returned address (e.g. `bore.pub:41234`).
3. *(Optional: hide the port using your own domain!)* Click **Copy** on the built-in **Cloudflare DNS SRV Record** helper and add in Cloudflare DNS:
   - **Type:** `SRV`
   - **Name:** `_minecraft._tcp.play` (gives players `play.yourdomain.com`!)
   - **Priority:** `0` | **Weight:** `5` | **Port:** `<BORE_PORT>` | **Target:** `bore.pub`
4. Save `play.yourdomain.com` under **Display Custom Domain** so it shows on server cards & Discord embeds.

---

## 7. Cracked (Offline-Mode) + Premium Server Setup

Astro Cloud v4.0 completely eliminates the `Failed to verify username! / Invalid session` Minekube error:
- Toggle **Cracked / Offline Mode** inside your server's **Players** or **Network & Minekube** tab (or set `online-mode=false` in `server.properties`).
- v4.0 automatically writes all 4 required settings across local **and** remote `astro-node` servers:
  1. `server.properties` → `online-mode=false`
  2. `server.properties` → `enforce-secure-profile=false`
  3. `bukkit.yml` → `connection-throttle: -1`
  4. `plugins/connect/config.yml` → `allow-offline-mode-players: true` *(automatically migrates the legacy broken `allowOfflineModePlayers` camelCase key!)*
- **Cracked fallback edge:** If an offline client gets rejected by a direct `.play.minekube.net` edge proxy, players can connect to **`cracked.minekube.net`** and run `/browser join <endpoint-name>`, **or** join directly via the built-in **`bore.pub:<port>`** TCP address!
- **Batch repair all existing servers via CLI:**
  ```bash
  npx tsx scripts/cli.ts repair-minekube
  ```

---

## 8. Multi-Node Setup (`astro-node` v4.0 Reverse-WS Agent)

Connect unlimited extra worker VPSs — **even behind CGNAT / firewalls with no public HTTP port**:
1. On the main panel: **Admin → Nodes → Add Node** (enter label, IP/FQDN, RAM/Disk capacity, and port range like `25565-25575`).
2. Copy the **One-Line PM2 Join Command** from the popup (or click **Join / Token** later).
3. On the worker VPS: run `sudo bash install.sh` → **`[6] Node Connect`**, or clone the repo and run the PM2 join command using `.astro-node.env` (`chmod 600`):
   ```bash
   PANEL_URL=https://panel.yourdomain.com \
   NODE_TOKEN_ID=<id> \
   NODE_TOKEN=<secret> \
   NODE_PORT=8080 \
   pm2 start "npx tsx astro-node.ts" --name astro-node --update-env
   pm2 save
   ```
4. The agent opens an authenticated outbound **reverse WebSocket tunnel** to `/ws/node-agent`. The node immediately shows **`WS Tunnel`** online — enabling live `/proc` CPU/RAM/disk stats, full File Manager, Backups, Schedules, Players, MOTD/Icon, and Minekube sync over the tunnel!

---

## 9. Discord Hosting Bots (Up to 10 Independent Bots)

1. Go to [Discord Developer Portal](https://discord.com/developers/applications) → Create App → **Bot** tab.
2. Enable **MESSAGE CONTENT INTENT** and **SERVER MEMBERS INTENT**.
3. Copy your Bot Token and invite the bot with `bot` + `applications.commands` scopes.
4. In the panel (logged in as **Super Admin**): **Admin → Discord Bots → Add Bot**.
5. Paste the token (stored encrypted with **AES-256-GCM**), set your **Primary Owner Discord User ID** (numeric snowflake — required before `!admin-add` can be used), and set the bot's **White-Label Brand Name**, **Panel URL**, **Embed Color**, and **Footer**.

### Built-in Discord Commands (Prefix & Slash)
| Command | Access | Description |
|---|---|---|
| `!panel` / `/panel` | Everyone | Shows branded panel link embed |
| `!help` / `/help` | Everyone | Shows branded help menu |
| `!servers` / `/servers` | User / Admin | Lists user's own servers (or all servers for admins) |
| `!info <name>` | User / Admin | Displays server IP, status, RAM/Disk & expiry |
| `!manage <name>` / `/manage` | User / Admin | Interactive embed with Start / Restart / Stop / Kill buttons |
| `!mc-create [@user]` / `/mc-create` | Bot Admin | Interactive server creation wizard + DM delivery |
| `!suspend <name>` / `!unsuspend <name> [days]` | Bot Admin | Suspends or renews a server (local & remote) |
| `!admin-add @user` | Primary Admin | Grants bot-admin role to another Discord user |
| `!announce <msg>` / `!dm-everyone <msg>` | Bot Admin | Broadcasts announcements |
| `!editpanellink <url or text>` | Bot Admin | Updates `!panel` link live |
| `!editbrand <name \| reset>` | Bot Admin | Changes the bot's white-label hosting brand live! |

---

## 10. Biome Themes, Performance Mode & Audio

Click the theme button in the top bar (or press `Ctrl+K`) to switch between **6 Minecraft-inspired biomes** (synced to your user profile via `/api/client/preferences`):
- **Aurora Borealis** • **Obsidian Craft** • **Nether Ember** • **End Void** • **Cherry Blossom** • **Deep Ocean**

Inside the same dropdown:
- **UI Sound Volume Slider (0–100%)** — live WebAudio feedback volume + mute button.
- **Low-GPU Performance Mode** — disables ambient canvas particles & heavy backdrop blur for instant smoothness on older laptops/phones.

---

## 11. Installer Menu (`install.sh`) & CLI Reference

### Interactive Menu (`sudo bash install.sh`)
| Key | Action | CLI Shortcut |
|---|---|---|
| `[1]` | Panel Install (auto-detects existing panel to prevent data loss!) | `bash install.sh install` |
| `[2]` | Safe In-Place Update (zero data loss, backups + migrations + Minekube repair) | `bash install.sh update` |
| `[3]` | Create / Reset Admin User | `bash install.sh admin` |
| `[4]` | Uninstall Panel | `bash install.sh uninstall` |
| `[5]` | Cloudflare PM2 (Quick Tunnel / Zero Trust Token / Custom Domain) | `bash install.sh cloudflare` |
| `[6]` | Node Connect (Extra VPS `astro-node` Agent) | `bash install.sh node` |
| `[7]` | Make / Remove Super Admin | — |
| `[8]` | Encrypted GitHub Release Backup & Restore | — |
| `[9]` | Migrate Old Panel from Another Folder → v4.0 (Zero Data Loss) | `bash install.sh migrate /old/dir` |

### Panel CLI (`npx tsx scripts/cli.ts <command>`)
```bash
npx tsx scripts/cli.ts migrate                                  # Run pending DB migrations (001..006)
npx tsx scripts/cli.ts seed                                     # Seed default location, node, nests & eggs
npx tsx scripts/cli.ts repair-minekube                          # Sync all existing servers' Minekube offline configs
npx tsx scripts/cli.ts db-backup /path/to/backup-dir            # Safe SQLite/MySQL backup
npx tsx scripts/cli.ts db-restore /path/to/backup-file          # Restore database backup
npx tsx scripts/cli.ts java-check                               # List installed Java runtimes
npx tsx scripts/cli.ts java-install 21                          # Install Adoptium/Temurin Java (8/17/21/25)
npx tsx scripts/cli.ts create-admin <user> <email> <password>   # Create administrator user
npx tsx scripts/cli.ts create-superadmin <user_or_email>        # Grant Super Admin role
npx tsx scripts/cli.ts remove-superadmin <user_or_email>        # Revoke Super Admin role
```

---

## 12. Security Hardening & Token Safety

- **Secrets at rest:** Discord bot tokens and Cloudflare tunnel tokens are encrypted with **AES-256-GCM** (`enc:v1:`) using a CSPRNG master key in `storage/.panel-secrets.json` (`chmod 0600`, strictly gitignored).
- **Masked node tokens:** `GET /api/admin/nodes` masks `daemon_token`; reveal & instant **Rotate Token** actions require authenticated admin/super-admin authorization.
- **No leaked tokens in `ps aux`:** `cloudflared` receives `TUNNEL_TOKEN` via environment variable instead of CLI flags.
- **Zero-trust HTTP protections:** Helmet CSP & security headers, CSRF cookie tokens (`SameSite=Lax`), constant-time token comparison (`crypto.timingSafeEqual`), rate limiting on auth & upload endpoints, pre-multer authentication on daemon uploads, source map (`.map`) 404 blocking.
- **Filesystem & network guards:** `realpath`-verified path traversal/symlink jail across local & remote File Manager and Backup archives, sanitized JAR filenames (`SERVER_JARFILE`), SSRF validation blocking loopback/RFC1918/metadata IPs on remote icon/plugin fetches.
- **Parameterized SQL:** `multipleStatements: false` on MySQL; WAL + foreign keys on SQLite.

---

## 13. Environment Variables (`.env`)

Copy `.env.example` to `.env` to customize:

```env
APP_NAME="Astro Cloud"
APP_URL="http://localhost:3000"
HOST="0.0.0.0"
PORT=3000
NODE_ENV="production"

# Database: sqlite (default, zero setup) or mysql
DB_DRIVER="sqlite"
# DB_HOST="127.0.0.1"
# DB_PORT=3306
# DB_DATABASE="astro_cloud"
# DB_USERNAME="astro"
# DB_PASSWORD=""

# Keep running Minecraft servers alive when restarting the panel
DETACH_SERVERS_ON_SHUTDOWN=true

# Optional: allow embedding panel inside an iframe
ALLOW_IFRAME_EMBED=false

# Optional SMTP for password reset emails
# MAIL_HOST=""
# MAIL_PORT=587
# MAIL_USERNAME=""
# MAIL_PASSWORD=""
# MAIL_FROM="noreply@yourdomain.com"
```

---

## 14. Troubleshooting

- **Discord `!panel` still shows the old name?**
  - Set your name in **Admin → Branding & Settings** (global) or **Admin → Discord Bots → Configure / Brand** (per-bot), or type `!editbrand Your Host Name` directly in Discord.
- **Cracked players get `Invalid session` / `Failed to verify username` on Minekube?**
  - Open **Network & Minekube → One-Click Repair** (or run `npx tsx scripts/cli.ts repair-minekube`) and restart the server. Also try the fallback address `cracked.minekube.net` → `/browser join <name>` or `bore.pub:<port>`.
- **Remote node shows `Offline`?**
  - Check `pm2 logs astro-node` on the worker VPS. Verify `PANEL_URL` uses the exact reachable URL (`https://panel.yourdomain.com`) and that the token matches **Admin → Nodes → Join / Token**.
- **Check panel health & logs:**
  ```bash
  curl -i http://127.0.0.1:3000/healthz
  pm2 status
  pm2 logs ptero-js --lines 50
  ```

---

## License

MIT License — customize and white-label freely for your own hosting network.
