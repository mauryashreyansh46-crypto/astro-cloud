#!/usr/bin/env bash
# Astro Cloud v4.3.2 — Universal Container / VPS Boot Entrypoint
# If your hosting provider supports a Startup Command (Docker/Railway/Pterodactyl/LXC), set:
#   bash /root/astro-cloud/scripts/start-all.sh --panel --foreground
# Or for a one-shot boot call:
#   bash /root/astro-cloud/scripts/start-all.sh --panel
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
MODE="auto"
FOREGROUND="false"

for arg in "$@"; do
    case "${arg}" in
        --panel) MODE="panel" ;;
        --node)  MODE="node" ;;
        --both)  MODE="both" ;;
        --auto)  MODE="auto" ;;
        --foreground|-f) FOREGROUND="true" ;;
    esac
done

export HOME="${HOME:-/root}"
export PM2_HOME="${PM2_HOME:-${HOME}/.pm2}"
export PATH="${APP_DIR}/runtime/node/bin:${APP_DIR}/runtime/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${HOME}/.npm-global/bin:${HOME}/.local/bin:/opt/ptero-js/runtime/node/bin:${PATH:-}"

cd "${APP_DIR}" || exit 1

# Start cron daemon if available on non-systemd containers
if [[ ! -d /run/systemd/system ]]; then
    if command -v service >/dev/null 2>&1; then
        service cron start >/dev/null 2>&1 || service crond start >/dev/null 2>&1 || true
    elif command -v cron >/dev/null 2>&1; then
        pgrep -x cron >/dev/null 2>&1 || cron >/dev/null 2>&1 || true
    fi
fi

# Bring up all services via watchdog immediately
/usr/bin/env bash "${SCRIPT_DIR}/watchdog.sh" "${MODE}" || true

# Ensure continuous 24/7 astro-watchdog PM2 daemon is running (via ecosystem.config.cjs for PM2 v4-v7+ compat)
PM2_BIN="$(command -v pm2 2>/dev/null || true)"
if [[ -n "${PM2_BIN}" ]]; then
    if ! "${PM2_BIN}" describe astro-watchdog >/dev/null 2>&1; then
        if [[ -f "${APP_DIR}/ecosystem.config.cjs" ]]; then
            ASTRO_WATCHDOG_MODE="${MODE}" "${PM2_BIN}" start "${APP_DIR}/ecosystem.config.cjs" --only astro-watchdog --update-env >/dev/null 2>&1 || true
        else
            ASTRO_WATCHDOG_MODE="${MODE}" "${PM2_BIN}" start "${SCRIPT_DIR}/watchdog-daemon.sh" \
                --interpreter bash \
                --name astro-watchdog \
                --exp-backoff-restart-delay 2000 \
                -- "${MODE}" >/dev/null 2>&1 || true
        fi
        "${PM2_BIN}" save --force >/dev/null 2>&1 || true
    fi
fi

if [[ "${FOREGROUND}" == "true" ]]; then
    echo "[start-all] Staying in foreground supervision loop (mode=${MODE})..."
    exec /usr/bin/env bash "${SCRIPT_DIR}/watchdog-daemon.sh" "${MODE}"
fi
