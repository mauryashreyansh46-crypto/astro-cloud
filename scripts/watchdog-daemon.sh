#!/usr/bin/env bash
# Astro Cloud v4.3.2 — Continuous 24/7 Watchdog Daemon (managed by PM2 as `astro-watchdog`)
# Runs scripts/watchdog.sh every 25 seconds so self-healing works 24/7 EVEN on container VPSes
# without systemd OR without a running cron daemon!
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="${1:-${ASTRO_WATCHDOG_MODE:-auto}}"
INTERVAL="${ASTRO_WATCHDOG_INTERVAL_SEC:-25}"
[[ "${INTERVAL}" =~ ^[0-9]+$ ]] && [[ "${INTERVAL}" -ge 10 ]] || INTERVAL=25

echo "[astro-watchdog] 24/7 self-healing supervisor started (mode=${MODE}, interval=${INTERVAL}s)"

trap 'echo "[astro-watchdog] Stopping cleanly..."; exit 0' SIGTERM SIGINT

while true; do
    /usr/bin/env bash "${SCRIPT_DIR}/watchdog.sh" "${MODE}" || true
    sleep "${INTERVAL}" &
    wait $! 2>/dev/null || true
done
