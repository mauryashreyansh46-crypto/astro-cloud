#!/usr/bin/env bash
# Astro Cloud v4.3.8 — Continuous 24/7 Watchdog Daemon (managed by PM2 as `astro-watchdog`)
# Runs scripts/watchdog.sh continuously so self-healing works 24/7 EVEN on container VPSes
# without systemd OR without a running cron daemon!
# Automatically relaxes polling interval (25s -> 45s) on <=1.5GB container cgroups to avoid RAM spikes.
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="${1:-${ASTRO_WATCHDOG_MODE:-auto}}"

detect_default_interval() {
    local limit_bytes=""
    if [[ -r /sys/fs/cgroup/memory.max ]]; then
        limit_bytes="$(tr -d '\r\n[:space:]' < /sys/fs/cgroup/memory.max 2>/dev/null || true)"
    elif [[ -r /sys/fs/cgroup/memory/memory.limit_in_bytes ]]; then
        limit_bytes="$(tr -d '\r\n[:space:]' < /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null || true)"
    fi
    if [[ "${limit_bytes}" =~ ^[0-9]+$ ]] && [[ "${limit_bytes}" -gt 67108864 ]] && [[ "${limit_bytes}" -le 1610612736 ]]; then
        echo 45
        return 0
    fi
    echo 25
}

DEFAULT_INTERVAL="$(detect_default_interval)"
INTERVAL="${ASTRO_WATCHDOG_INTERVAL_SEC:-${DEFAULT_INTERVAL}}"
[[ "${INTERVAL}" =~ ^[0-9]+$ ]] && [[ "${INTERVAL}" -ge 15 ]] || INTERVAL="${DEFAULT_INTERVAL}"

echo "[astro-watchdog] 24/7 self-healing supervisor started (mode=${MODE}, interval=${INTERVAL}s)"

CHILD_SLEEP=""
cleanup() {
    echo "[astro-watchdog] Stopping cleanly..."
    [[ -n "${CHILD_SLEEP}" ]] && kill "${CHILD_SLEEP}" 2>/dev/null || true
    exit 0
}
trap cleanup SIGTERM SIGINT SIGHUP

while true; do
    /usr/bin/env bash "${SCRIPT_DIR}/watchdog.sh" "${MODE}" || true
    sleep "${INTERVAL}" &
    CHILD_SLEEP=$!
    wait "${CHILD_SLEEP}" 2>/dev/null || true
    CHILD_SLEEP=""
done
