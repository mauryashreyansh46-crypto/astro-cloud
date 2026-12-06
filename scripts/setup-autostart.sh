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

chmod +x \
    "${SCRIPT_DIR}/watchdog.sh" \
    "${SCRIPT_DIR}/watchdog-daemon.sh" \
    "${SCRIPT_DIR}/setup-autostart.sh" \
    "${SCRIPT_DIR}/start-all.sh" \
    "${SCRIPT_DIR}/cf-tunnel-runner.sh" 2>/dev/null || true

export PATH="${APP_DIR}/runtime/node/bin:${APP_DIR}/runtime/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${HOME:-/root}/.npm-global/bin:${HOME:-/root}/.local/bin:${PATH:-}"

PM2_BIN="$(command -v pm2 || true)"
if [[ -z "${PM2_BIN}" ]]; then
    echo "[setup-autostart] ERROR: pm2 is not installed. Run: npm install -g pm2"
    exit 1
fi

RUN_USER="$(id -un)"
RUN_HOME="${HOME:-/root}"

# 0. Start/update continuous 24/7 PM2 `astro-watchdog` daemon (probes every 25s even WITHOUT cron or systemd!)
echo "[setup-autostart] Starting 24/7 self-healing PM2 supervisor (astro-watchdog, mode=${MODE})..."
"${PM2_BIN}" delete astro-watchdog >/dev/null 2>&1 || true
WATCHDOG_STARTED="false"
if [[ -f "${APP_DIR}/ecosystem.config.cjs" ]]; then
    if ASTRO_WATCHDOG_MODE="${MODE}" "${PM2_BIN}" start "${APP_DIR}/ecosystem.config.cjs" --only astro-watchdog --update-env >/tmp/astro-wd-start.log 2>&1; then
        WATCHDOG_STARTED="true"
    fi
else
    if ASTRO_WATCHDOG_MODE="${MODE}" "${PM2_BIN}" start "${SCRIPT_DIR}/watchdog-daemon.sh" \
        --interpreter bash \
        --name astro-watchdog \
        --exp-backoff-restart-delay 2000 \
        -- "${MODE}" >/tmp/astro-wd-start.log 2>&1; then
        WATCHDOG_STARTED="true"
    fi
fi
if [[ "${WATCHDOG_STARTED}" == "true" ]]; then
    echo "[setup-autostart] ✓ astro-watchdog PM2 daemon is online (checks every 25s)"
else
    echo "[setup-autostart] ! astro-watchdog start warning:"
    tail -n 5 /tmp/astro-wd-start.log 2>/dev/null || true
fi
rm -f /tmp/astro-wd-start.log

# Run one immediate check so storage/watchdog-status.json is populated right away
/usr/bin/env bash "${SCRIPT_DIR}/watchdog.sh" "${MODE}" >/dev/null 2>&1 || true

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

# 2. ALWAYS install duplicate-free @reboot + every-1-minute crash watchdog crontab
#    On minimal container VPSes without cron pre-installed, auto-install cron when running as root.
if ! command -v crontab >/dev/null 2>&1 && [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
    echo "[setup-autostart] Installing cron automatically for @reboot & 1-min watchdog..."
    if command -v apt-get >/dev/null 2>&1; then
        DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1 || true
        DEBIAN_FRONTEND=noninteractive apt-get install -y -qq cron >/dev/null 2>&1 || true
    elif command -v dnf >/dev/null 2>&1; then
        dnf install -y -q cronie >/dev/null 2>&1 || true
    elif command -v yum >/dev/null 2>&1; then
        yum install -y -q cronie >/dev/null 2>&1 || true
    elif command -v apk >/dev/null 2>&1; then
        apk add --no-cache dcron >/dev/null 2>&1 || true
    fi
fi

CRON_OK="false"
if command -v crontab >/dev/null 2>&1; then
    TAG="# astro-cloud-autostart"
    REBOOT_LINE="@reboot sleep 8 && /usr/bin/env bash \"${APP_DIR}/scripts/start-all.sh\" --${MODE} ${TAG}"
    WATCH_LINE="* * * * * /usr/bin/env bash \"${APP_DIR}/scripts/watchdog.sh\" ${MODE} --cron ${TAG}"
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
    elif command -v cron >/dev/null 2>&1; then
        pgrep -x cron >/dev/null 2>&1 || cron >/dev/null 2>&1 || true
    elif command -v crond >/dev/null 2>&1; then
        pgrep -x crond >/dev/null 2>&1 || crond >/dev/null 2>&1 || true
    fi
    echo "[setup-autostart] ✓ Cron @reboot + 1-min self-healing watchdog installed (mode=${MODE})"
else
    echo "[setup-autostart] ! crontab not installed (install manually: apt-get update && apt-get install -y cron)"
fi

# 3. Extra container-safe fallback: /etc/rc.local (if root) & non-blocking background hook
RCLOCAL_OK="false"
if [[ "${SYSTEMD_OK}" == "false" ]] && [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
    if [[ -d /etc ]]; then
        RC_TAG="# astro-cloud-autostart"
        RC_LINE="/usr/bin/env bash \"${APP_DIR}/scripts/start-all.sh\" --${MODE} >/dev/null 2>&1 & ${RC_TAG}"
        if [[ ! -f /etc/rc.local ]]; then
            printf '#!/bin/sh\n%s\nexit 0\n' "${RC_LINE}" > /etc/rc.local
            chmod +x /etc/rc.local
            RCLOCAL_OK="true"
        elif ! grep -q "${RC_TAG}" /etc/rc.local 2>/dev/null; then
            sed -i "/^exit 0/i ${RC_LINE}" /etc/rc.local 2>/dev/null || printf '\n%s\n' "${RC_LINE}" >> /etc/rc.local
            chmod +x /etc/rc.local
            RCLOCAL_OK="true"
        else
            RCLOCAL_OK="true"
        fi
    fi
    # Also ensure container entrypoint / first shell login auto-starts panel/node + watchdog if stopped.
    # Checks local HTTP health / watchdog freshness instead of global `pgrep` so shared PID namespaces & compiled .mjs both work!
    PROFILE_HOOK="/etc/profile.d/astro-cloud-autostart.sh"
    cat > "${PROFILE_HOOK}" <<EOF
# Auto-revive Astro Cloud if container restarted without systemd/cron daemon
if [ -x "${APP_DIR}/scripts/start-all.sh" ]; then
    _astro_st="${APP_DIR}/storage/watchdog-status.json"
    _astro_fresh=0
    if [ -f "\$_astro_st" ]; then
        _astro_now="\$(date +%s 2>/dev/null || echo 0)"
        _astro_mt="\$(stat -c %Y "\$_astro_st" 2>/dev/null || echo 0)"
        if [ "\$((_astro_now - _astro_mt))" -lt 120 ] 2>/dev/null; then
            _astro_fresh=1
        fi
    fi
    if [ "\$_astro_fresh" -eq 0 ]; then
        (nohup /usr/bin/env bash "${APP_DIR}/scripts/start-all.sh" --${MODE} >/dev/null 2>&1 &)
    fi
    unset _astro_st _astro_fresh _astro_now _astro_mt
fi
EOF
    chmod 644 "${PROFILE_HOOK}" 2>/dev/null || true
    # Ensure cron daemon runs on container boot via background loop fallback if neither systemd nor cron is PID 1
    if [[ "${CRON_OK}" == "true" ]]; then
        echo "[setup-autostart] ✓ Added /etc/rc.local + /etc/profile.d safety hooks for container VPS"
    fi
fi

if [[ "${SYSTEMD_OK}" == "false" ]] && [[ "${CRON_OK}" == "false" ]]; then
    echo "[setup-autostart] WARN: Neither systemd nor cron was available. Added /etc/rc.local + /etc/profile.d fallback."
fi

echo ""
echo "================================================================"
echo "  Astro Cloud 24/7 Self-Healing Ready (mode=${MODE})"
echo "  • PM2 dump saved   : ${RUN_HOME}/.pm2/dump.pm2"
echo "  • astro-watchdog   : $( [[ "${WATCHDOG_STARTED}" == "true" ]] && echo "running (checks every 25s, auto-fixes 1033!)" || echo "warning — check pm2 logs astro-watchdog" )"
echo "  • systemd boot     : ${SYSTEMD_OK}"
echo "  • cron @reboot     : ${CRON_OK} (plus every-1-min backup watchdog)"
echo "  • rc.local hook    : ${RCLOCAL_OK}"
echo "  • Container entry  : bash ${APP_DIR}/scripts/start-all.sh --${MODE} --foreground"
echo "  • Watchdog log     : ${APP_DIR}/storage/watchdog.log"
echo "  • Status snapshot  : ${APP_DIR}/storage/watchdog-status.json"
echo "================================================================"
