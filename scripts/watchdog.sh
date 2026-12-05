#!/usr/bin/env bash
# Astro Cloud v4.3 — Lightweight Boot & Crash Watchdog
# Called automatically by cron (@reboot and every 2 minutes) so even if a VPS
# crashes, reboots, loses systemd, or suffers an OOM kill, PM2 + Panel +
# Cloudflare Tunnel + Remote `astro-node` self-heal automatically!
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
MODE="${1:-auto}" # panel | node | auto
LOCK_FILE="/tmp/astro-cloud-watchdog.lock"
LOG_FILE="${APP_DIR}/storage/watchdog.log"
FAIL_COUNT_FILE="/tmp/astro-cloud-health-fails"

# Ensure common Node/NVM/PM2 locations are on PATH (cron starts with minimal PATH!)
export HOME="${HOME:-/root}"
export PM2_HOME="${PM2_HOME:-${HOME}/.pm2}"
EXTRA_PATHS="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${HOME}/.npm-global/bin:${HOME}/.local/bin"
if [[ -d "${HOME}/.nvm/versions/node" ]]; then
    LATEST_NVM="$(ls -1d "${HOME}/.nvm/versions/node/"v* 2>/dev/null | sort -V | tail -n 1 || true)"
    [[ -n "${LATEST_NVM}" ]] && EXTRA_PATHS="${LATEST_NVM}/bin:${EXTRA_PATHS}"
fi
[[ -d "/opt/node/bin" ]] && EXTRA_PATHS="/opt/node/bin:${EXTRA_PATHS}"
export PATH="${EXTRA_PATHS}:${PATH:-}"

mkdir -p "${APP_DIR}/storage" 2>/dev/null || true

log_msg() {
    local ts
    ts="$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date)"
    echo "[${ts}] [watchdog:${MODE}] $*" >> "${LOG_FILE}" 2>/dev/null || true
}

# Keep watchdog.log compact (< 512 KB)
if [[ -f "${LOG_FILE}" ]] && [[ "$(wc -c < "${LOG_FILE}" 2>/dev/null || echo 0)" -gt 524288 ]]; then
    tail -n 200 "${LOG_FILE}" > "${LOG_FILE}.tmp" && mv -f "${LOG_FILE}.tmp" "${LOG_FILE}"
fi

# Prevent overlapping runs
exec 9>"${LOCK_FILE}" 2>/dev/null || exit 0
if command -v flock >/dev/null 2>&1; then
    flock -n 9 || exit 0
fi

PM2_BIN="$(command -v pm2 2>/dev/null || true)"
if [[ -z "${PM2_BIN}" ]]; then
    log_msg "ERROR: pm2 binary not found in PATH=${PATH}"
    exit 1
fi

cd "${APP_DIR}" || exit 1

pm2_has_app() {
    local name="$1"
    "${PM2_BIN}" describe "${name}" >/dev/null 2>&1
}

pm2_is_online() {
    local name="$1"
    "${PM2_BIN}" jlist 2>/dev/null | node -e "
      const data = JSON.parse(require('fs').readFileSync(0,'utf8') || '[]');
      const app = data.find(a => a.name === process.argv[1]);
      process.exit(app && app.pm2_env && app.pm2_env.status === 'online' ? 0 : 1);
    " "${name}" 2>/dev/null
}

# Step 1: If PM2 has zero processes (fresh VPS reboot / OOM-killed PM2 daemon), resurrect saved dump!
PROC_COUNT="$("${PM2_BIN}" jlist 2>/dev/null | node -e "try{console.log(JSON.parse(require('fs').readFileSync(0,'utf8')||'[]').length)}catch{console.log(0)}" 2>/dev/null || echo 0)"
if [[ "${PROC_COUNT}" == "0" ]] && [[ -f "${PM2_HOME}/dump.pm2" ]]; then
    log_msg "PM2 empty after reboot/crash — resurrecting ${PM2_HOME}/dump.pm2"
    "${PM2_BIN}" resurrect >> "${LOG_FILE}" 2>&1 || true
    sleep 3
fi

# Auto-detect role if not passed explicitly
if [[ "${MODE}" == "auto" ]]; then
    if [[ -f "${APP_DIR}/.env.node" ]] && ! [[ -f "${APP_DIR}/storage/database.sqlite" ]] && ! pm2_has_app "ptero-js"; then
        MODE="node"
    elif [[ -f "${APP_DIR}/.env.node" ]] && pm2_has_app "ptero-js"; then
        MODE="both"
    else
        MODE="panel"
    fi
fi

ensure_panel() {
    if ! pm2_has_app "ptero-js"; then
        log_msg "ptero-js missing from PM2 — starting via ecosystem.config.cjs"
        "${PM2_BIN}" start "${APP_DIR}/ecosystem.config.cjs" --only ptero-js >> "${LOG_FILE}" 2>&1 || true
        "${PM2_BIN}" save --force >/dev/null 2>&1 || true
        return
    fi
    if ! pm2_is_online "ptero-js"; then
        log_msg "ptero-js not online — restarting"
        "${PM2_BIN}" restart ptero-js --update-env >> "${LOG_FILE}" 2>&1 || true
        return
    fi

    # Optional freeze check against /healthz (restart only after 2 consecutive failures)
    local port="3000"
    if [[ -f "${APP_DIR}/.env" ]]; then
        local env_port
        env_port="$(grep -E '^PORT=' "${APP_DIR}/.env" | tail -n 1 | cut -d= -f2 | tr -d "\"'[:space:]" || true)"
        [[ -n "${env_port}" ]] && port="${env_port}"
    fi
    if command -v curl >/dev/null 2>&1; then
        if curl -fsS --max-time 6 "http://127.0.0.1:${port}/healthz" >/dev/null 2>&1; then
            rm -f "${FAIL_COUNT_FILE}"
        else
            local fails
            fails="$(cat "${FAIL_COUNT_FILE}" 2>/dev/null || echo 0)"
            fails=$((fails + 1))
            echo "${fails}" > "${FAIL_COUNT_FILE}"
            if [[ "${fails}" -ge 2 ]]; then
                log_msg "ptero-js /healthz failed ${fails}x on port ${port} — restarting"
                rm -f "${FAIL_COUNT_FILE}"
                "${PM2_BIN}" restart ptero-js --update-env >> "${LOG_FILE}" 2>&1 || true
            fi
        fi
    fi

    # Also ensure Cloudflare tunnel PM2 process stays online (revive from persistent runner if missing)
    local cf_app=""
    if pm2_has_app "ptero-js-cloudflared"; then
        cf_app="ptero-js-cloudflared"
    elif pm2_has_app "ptero-js-cloudflare"; then
        cf_app="ptero-js-cloudflare"
    elif [[ -x "${APP_DIR}/storage/.cf-tunnel-run.sh" ]] && [[ -s "${APP_DIR}/storage/.cf-tunnel-token" ]]; then
        log_msg "ptero-js-cloudflared missing from PM2 — starting from storage/.cf-tunnel-run.sh"
        "${PM2_BIN}" start "${APP_DIR}/storage/.cf-tunnel-run.sh" --interpreter bash --name ptero-js-cloudflared >> "${LOG_FILE}" 2>&1 || true
        "${PM2_BIN}" save --force >/dev/null 2>&1 || true
        return
    else
        # Fallback for Browser-Authorized named tunnels saved in ~/.cloudflared/astro-panel-*.yml
        local latest_yml
        latest_yml="$(ls -1t "${HOME}/.cloudflared/"astro-panel-*.yml 2>/dev/null | head -n 1 || true)"
        local cf_bin
        cf_bin="$(command -v cloudflared 2>/dev/null || echo /usr/local/bin/cloudflared)"
        if [[ -n "${latest_yml}" && -x "${cf_bin}" ]]; then
            local tid
            tid="$(grep -E '^tunnel:' "${latest_yml}" | head -n 1 | awk '{print $2}' | tr -d "\"'[:space:]" || true)"
            if [[ -n "${tid}" ]]; then
                log_msg "ptero-js-cloudflared missing from PM2 — reviving from ${latest_yml}"
                "${PM2_BIN}" start "${cf_bin}" --interpreter none --name ptero-js-cloudflared -- tunnel --no-autoupdate --config "${latest_yml}" --protocol http2 run "${tid}" >> "${LOG_FILE}" 2>&1 || true
                "${PM2_BIN}" save --force >/dev/null 2>&1 || true
                return
            fi
        fi
    fi
    if [[ -n "${cf_app}" ]] && ! pm2_is_online "${cf_app}"; then
        log_msg "${cf_app} not online — restarting"
        "${PM2_BIN}" restart "${cf_app}" >> "${LOG_FILE}" 2>&1 || true
    fi
}

ensure_node() {
    if ! pm2_has_app "astro-node"; then
        if [[ -f "${APP_DIR}/.env.node" ]]; then
            log_msg "astro-node missing from PM2 — starting from .env.node"
            "${PM2_BIN}" start "${APP_DIR}/ecosystem.config.cjs" --only astro-node >> "${LOG_FILE}" 2>&1 || true
            "${PM2_BIN}" save --force >/dev/null 2>&1 || true
        else
            log_msg "WARN: astro-node not running and .env.node missing — re-run join command from Admin -> Nodes"
        fi
        return
    fi
    if ! pm2_is_online "astro-node"; then
        log_msg "astro-node not online — restarting"
        "${PM2_BIN}" restart astro-node --update-env >> "${LOG_FILE}" 2>&1 || true
    fi
}

case "${MODE}" in
    panel) ensure_panel ;;
    node)  ensure_node ;;
    both)  ensure_panel; ensure_node ;;
    *)     ensure_panel ;;
esac
