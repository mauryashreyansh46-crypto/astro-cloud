#!/usr/bin/env bash
# Astro Cloud v4.3 — Bulletproof OS Boot Auto-Restart Installer
# Works on BOTH systemd VPSes (Ubuntu/Debian/CentOS) AND zero-systemd containers (LXC/Docker/OpenVZ)!
#
# Usage:
#   bash scripts/setup-autostart.sh --panel   # On main Panel VPS (ptero-js + cloudflare tunnel)
#   bash scripts/setup-autostart.sh --node    # On remote Game Node VPS (astro-node)
#   bash scripts/setup-autostart.sh --both    # If both run on one machine
#   bash scripts/setup-autostart.sh           # Auto-detect role
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
MODE="auto"

for arg in "$@"; do
    case "${arg}" in
        --panel) MODE="panel" ;;
        --node)  MODE="node" ;;
        --both)  MODE="both" ;;
        --auto)  MODE="auto" ;;
        -h|--help)
            echo "Usage: bash scripts/setup-autostart.sh [--panel|--node|--both|--auto]"
            exit 0
            ;;
    esac
done

chmod +x "${SCRIPT_DIR}/watchdog.sh" "${SCRIPT_DIR}/setup-autostart.sh"

PM2_BIN="$(command -v pm2 || true)"
if [[ -z "${PM2_BIN}" ]]; then
    echo "[setup-autostart] ERROR: pm2 is not installed. Run: npm install -g pm2"
    exit 1
fi

RUN_USER="$(id -un)"
RUN_HOME="${HOME:-/root}"

echo "[setup-autostart] Saving current PM2 process list..."
"${PM2_BIN}" save --force

# 1. Configure systemd startup hook if systemd is active (PID 1)
SYSTEMD_OK="false"
if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
    echo "[setup-autostart] Configuring PM2 systemd boot service..."
    if "${PM2_BIN}" startup systemd -u "${RUN_USER}" --hp "${RUN_HOME}" >/tmp/astro-pm2-startup.log 2>&1; then
        SYSTEMD_OK="true"
    else
        # PM2 sometimes prints the exact `sudo env PATH=...` command to execute
        CMD_LINE="$(grep -E 'pm2 startup|env PATH=' /tmp/astro-pm2-startup.log | tail -n 1 || true)"
        if [[ -n "${CMD_LINE}" ]] && [[ "${CMD_LINE}" == *"pm2"* ]]; then
            eval "${CMD_LINE}" >/dev/null 2>&1 && SYSTEMD_OK="true" || true
        fi
    fi
    rm -f /tmp/astro-pm2-startup.log
    "${PM2_BIN}" save --force >/dev/null 2>&1 || true
    if [[ "${SYSTEMD_OK}" == "true" ]]; then
        echo "[setup-autostart] ✓ systemd PM2 boot service enabled (pm2-${RUN_USER}.service)"
    else
        echo "[setup-autostart] ! systemd hook skipped — falling back to cron @reboot + watchdog"
    fi
else
    echo "[setup-autostart] ! No systemd detected (container/LXC/OpenVZ) — using cron @reboot + watchdog"
fi

# 2. ALWAYS install duplicate-free @reboot + every-2-minute crash watchdog crontab
CRON_OK="false"
if command -v crontab >/dev/null 2>&1; then
    TAG="# astro-cloud-autostart"
    REBOOT_LINE="@reboot sleep 10 && /usr/bin/env bash \"${APP_DIR}/scripts/watchdog.sh\" ${MODE} ${TAG}"
    WATCH_LINE="*/2 * * * * /usr/bin/env bash \"${APP_DIR}/scripts/watchdog.sh\" ${MODE} ${TAG}"
    EXISTING="$(crontab -l 2>/dev/null | grep -v "${TAG}" || true)"
    {
        [[ -n "${EXISTING}" ]] && printf '%s\n' "${EXISTING}"
        printf '%s\n' "${REBOOT_LINE}"
        printf '%s\n' "${WATCH_LINE}"
    } | crontab -
    CRON_OK="true"
    # Ensure cron daemon itself is enabled & running
    if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
        systemctl enable --now cron >/dev/null 2>&1 || systemctl enable --now crond >/dev/null 2>&1 || true
    elif command -v service >/dev/null 2>&1; then
        service cron start >/dev/null 2>&1 || service crond start >/dev/null 2>&1 || true
    fi
    echo "[setup-autostart] ✓ Cron @reboot + 2-min self-healing watchdog installed (mode=${MODE})"
else
    echo "[setup-autostart] ! crontab not installed (install with: apt-get install -y cron)"
fi

# 3. Also add a safe fallback hook in /etc/rc.local if present/executable on OpenVZ/LXC
if [[ "${SYSTEMD_OK}" == "false" ]] && [[ "${CRON_OK}" == "false" ]]; then
    echo "[setup-autostart] WARN: Neither systemd nor cron was available. Install cron (apt-get install -y cron) and re-run."
fi

echo ""
echo "================================================================"
echo "  Astro Cloud Auto-Restart Ready (mode=${MODE})"
echo "  • PM2 dump saved : ${RUN_HOME}/.pm2/dump.pm2"
echo "  • systemd boot   : ${SYSTEMD_OK}"
echo "  • cron @reboot   : ${CRON_OK} (plus every-2-min watchdog)"
echo "  • Watchdog log   : ${APP_DIR}/storage/watchdog.log"
echo "================================================================"
