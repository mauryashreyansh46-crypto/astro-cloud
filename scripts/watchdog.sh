#!/usr/bin/env bash
# Astro Cloud v4.3.8 — Ultra-Low-RAM Self-Healing 24/7 Watchdog (Panel + Cloudflare Tunnel + Remote Node)
# Detects & auto-fixes:
#   1) Empty PM2 daemon after VPS reboot / OOM crash (pm2 resurrect + direct fallback start)
#   2) Stopped / errored / frozen `ptero-js` (probes http://127.0.0.1:$PORT/healthz; patient on `waiting restart`)
#   3) Dead OR ZOMBIE `ptero-js-cloudflared` (probes /ready readyConnections AND public /healthz for HTTP 530 / Error 1033;
#      NEVER kills/rotates healthy cloudflared on HTTP 502/504 when readyConnections >= 1!)
#   4) Auto-failover Cloudflare transport protocol (http2 <-> quic) after 3 failed restarts
#   5) Auto-repairs stale Cloudflare DNS CNAME (tunnel route dns -f) if readyConnections>=1 yet 530
#   6) Dead / missing `astro-node` on Remote Game Node VPS (loads persistent .env.node)
#   7) Low-RAM container safe: skips redundant --cron runs when astro-watchdog is fresh (< 75s),
#      uses ONE single tiny `node --max-old-space-size=24` parse per tick (no 8x Node spawn spikes!).
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
MODE="auto"
FROM_CRON="false"

for arg in "$@"; do
    case "${arg}" in
        panel|node|both|auto) MODE="${arg}" ;;
        --cron) FROM_CRON="true" ;;
    esac
done

STORAGE_DIR="${APP_DIR}/storage"
LOCK_FILE="${STORAGE_DIR}/.watchdog.lock"
STATE_DIR="${STORAGE_DIR}/.watchdog-state"
LOG_FILE="${STORAGE_DIR}/watchdog.log"
STATUS_FILE="${STORAGE_DIR}/watchdog-status.json"

mkdir -p "${STORAGE_DIR}" "${STATE_DIR}" 2>/dev/null || true

# If triggered by every-1-minute backup cron AND the PM2 `astro-watchdog` daemon already updated
# watchdog-status.json within the last 75 seconds, exit immediately with ZERO RAM overhead!
# (If PM2 daemon or astro-watchdog crashed/stopped, cron immediately takes over and resurrects everything.)
if [[ "${FROM_CRON}" == "true" && -f "${STATUS_FILE}" ]]; then
    _now_epoch="$(date +%s 2>/dev/null || echo 0)"
    _st_mtime="$(stat -c %Y "${STATUS_FILE}" 2>/dev/null || stat -f %m "${STATUS_FILE}" 2>/dev/null || echo 0)"
    if [[ "${_now_epoch}" =~ ^[0-9]+$ && "${_st_mtime}" =~ ^[0-9]+$ ]] && [[ $((_now_epoch - _st_mtime)) -lt 75 ]]; then
        exit 0
    fi
fi

METRICS_ADDR="${CF_METRICS_ADDR:-}"
if [[ -z "${METRICS_ADDR}" && -s "${STORAGE_DIR}/.cf-metrics-addr" ]]; then
    METRICS_ADDR="$(tr -d '\r\n[:space:]' < "${STORAGE_DIR}/.cf-metrics-addr")"
fi
METRICS_ADDR="${METRICS_ADDR:-127.0.0.1:20241}"

# Ensure Node/NVM/PM2/cloudflared binaries are always on PATH (even inside minimal cron / rc.local!)
export HOME="${HOME:-/root}"
export PM2_HOME="${PM2_HOME:-${HOME}/.pm2}"
EXTRA_PATHS="${APP_DIR}/runtime/node/bin:${APP_DIR}/runtime/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${HOME}/.npm-global/bin:${HOME}/.local/bin:/opt/ptero-js/runtime/node/bin:/opt/node/bin"
if [[ -d "${HOME}/.nvm/versions/node" ]]; then
    LATEST_NVM="$(ls -1d "${HOME}/.nvm/versions/node/"v* 2>/dev/null | sort -V | tail -n 1 || true)"
    [[ -n "${LATEST_NVM}" ]] && EXTRA_PATHS="${LATEST_NVM}/bin:${EXTRA_PATHS}"
fi
export PATH="${EXTRA_PATHS}:${PATH:-}"

log_msg() {
    local ts
    ts="$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date)"
    echo "[${ts}] [watchdog:${MODE}] $*" >> "${LOG_FILE}" 2>/dev/null || true
}

# Rotate watchdog.log cleanly (< 512 KB)
if [[ -f "${LOG_FILE}" ]] && [[ "$(wc -c < "${LOG_FILE}" 2>/dev/null || echo 0)" -gt 524288 ]]; then
    tail -n 250 "${LOG_FILE}" > "${LOG_FILE}.tmp" && mv -f "${LOG_FILE}.tmp" "${LOG_FILE}"
fi

# Prevent overlapping runs across cron + daemon (scoped to APP_DIR/storage so shared /tmp never collides)
exec 9>"${LOCK_FILE}" 2>/dev/null || exit 0
if command -v flock >/dev/null 2>&1; then
    flock -n 9 || exit 0
fi

# Keep cron daemon alive in non-systemd container VPSes if installed
if [[ ! -d /run/systemd/system ]] && command -v cron >/dev/null 2>&1; then
    pgrep -x cron >/dev/null 2>&1 || cron >/dev/null 2>&1 || true
fi

PM2_BIN="$(command -v pm2 2>/dev/null || true)"
if [[ -z "${PM2_BIN}" ]]; then
    log_msg "ERROR: pm2 binary not found in PATH=${PATH}"
    exit 1
fi

cd "${APP_DIR}" || exit 1

read_num() {
    local f="$1"
    local v
    v="$(cat "$f" 2>/dev/null || echo 0)"
    [[ "$v" =~ ^[0-9]+$ ]] && echo "$v" || echo 0
}

inc_total_restarts() {
    local f="${STATE_DIR}/restarts_total"
    local n
    n="$(read_num "$f")"
    n=$((n + 1))
    echo "$n" > "$f"
}

LAST_ACTION="$(cat "${STATE_DIR}/last_action" 2>/dev/null || echo 'healthy')"
set_last_action() {
    LAST_ACTION="$1"
    printf '%s' "$1" > "${STATE_DIR}/last_action" 2>/dev/null || true
}

# Parse PM2 jlist ONCE per refresh using a single tiny capped Node process (replaces 8+ Node spawns per tick!)
_PM2_COUNT=0
_ST_PANEL="missing";     _UP_PANEL=0
_ST_CF="missing";        _UP_CF=0
_ST_CF_LEGACY="missing"; _UP_CF_LEGACY=0
_ST_NODE="missing";      _UP_NODE=0

refresh_jlist() {
    _PM2_COUNT=0
    _ST_PANEL="missing";     _UP_PANEL=0
    _ST_CF="missing";        _UP_CF=0
    _ST_CF_LEGACY="missing"; _UP_CF_LEGACY=0
    _ST_NODE="missing";      _UP_NODE=0

    local raw parsed
    raw="$(NODE_OPTIONS='--max-old-space-size=64' "${PM2_BIN}" jlist 2>/dev/null || echo '[]')"
    [[ -z "${raw}" ]] && raw="[]"

    parsed="$(printf '%s' "${raw}" | node --max-old-space-size=24 --no-warnings -e '
try {
  const r = require("fs").readFileSync(0, "utf8") || "";
  const i = r.indexOf("[");
  const a = i >= 0 ? JSON.parse(r.slice(i)) : [];
  if (!Array.isArray(a)) { console.log("0|missing|0|missing|0|missing|0|missing|0"); process.exit(0); }
  const info = (name) => {
    const p = a.find((x) => x && x.name === name);
    if (!p) return ["missing", 0];
    const st = String((p.pm2_env && p.pm2_env.status) || "unknown").replace(/[|\r\n]/g, " ");
    const u = p.pm2_env && p.pm2_env.pm_uptime;
    const sec = u ? Math.max(0, Math.floor((Date.now() - u) / 1000)) : 0;
    return [st, sec];
  };
  const [sp, up] = info("ptero-js");
  const [sc, uc] = info("ptero-js-cloudflared");
  const [sl, ul] = info("ptero-js-cloudflare");
  const [sn, un] = info("astro-node");
  console.log([a.length, sp, up, sc, uc, sl, ul, sn, un].join("|"));
} catch {
  console.log("0|missing|0|missing|0|missing|0|missing|0");
}
' 2>/dev/null || echo "0|missing|0|missing|0|missing|0|missing|0")"

    IFS='|' read -r _PM2_COUNT _ST_PANEL _UP_PANEL _ST_CF _UP_CF _ST_CF_LEGACY _UP_CF_LEGACY _ST_NODE _UP_NODE <<< "${parsed}"
    [[ "${_PM2_COUNT}" =~ ^[0-9]+$ ]] || _PM2_COUNT=0
    [[ "${_UP_PANEL}" =~ ^[0-9]+$ ]] || _UP_PANEL=0
    [[ "${_UP_CF}" =~ ^[0-9]+$ ]] || _UP_CF=0
    [[ "${_UP_CF_LEGACY}" =~ ^[0-9]+$ ]] || _UP_CF_LEGACY=0
    [[ "${_UP_NODE}" =~ ^[0-9]+$ ]] || _UP_NODE=0
}

pm2_count() { echo "${_PM2_COUNT}"; }

pm2_status_of() {
    case "$1" in
        ptero-js)             echo "${_ST_PANEL}" ;;
        ptero-js-cloudflared) echo "${_ST_CF}" ;;
        ptero-js-cloudflare)  echo "${_ST_CF_LEGACY}" ;;
        astro-node)           echo "${_ST_NODE}" ;;
        *)                    echo "missing" ;;
    esac
}

pm2_uptime_sec() {
    case "$1" in
        ptero-js)             echo "${_UP_PANEL}" ;;
        ptero-js-cloudflared) echo "${_UP_CF}" ;;
        ptero-js-cloudflare)  echo "${_UP_CF_LEGACY}" ;;
        astro-node)           echo "${_UP_NODE}" ;;
        *)                    echo 0 ;;
    esac
}

is_transient_pm2_status() {
    case "$1" in
        "waiting restart"|"launching"|"stopping"|"one-launch-status") return 0 ;;
        *) return 1 ;;
    esac
}

refresh_jlist

# Step 1: If PM2 has zero processes (fresh VPS reboot / container restart / OOM), resurrect saved dump!
if [[ "$(pm2_count)" == "0" ]] && [[ -f "${PM2_HOME}/dump.pm2" ]]; then
    log_msg "PM2 empty after reboot/crash — resurrecting ${PM2_HOME}/dump.pm2"
    set_last_action "resurrected PM2 dump"
    "${PM2_BIN}" resurrect >> "${LOG_FILE}" 2>&1 || true
    sleep 3
    refresh_jlist
fi

# Auto-detect role if not passed explicitly (supports both .env.node and legacy .astro-node.env)
HAS_NODE_ENV="false"
[[ -f "${APP_DIR}/.env.node" || -f "${APP_DIR}/.astro-node.env" ]] && HAS_NODE_ENV="true"
if [[ "${MODE}" == "auto" ]]; then
    if [[ "${HAS_NODE_ENV}" == "true" ]] && [[ ! -f "${STORAGE_DIR}/database.sqlite" ]] && [[ "$(pm2_status_of ptero-js)" == "missing" ]]; then
        MODE="node"
    elif [[ "${HAS_NODE_ENV}" == "true" ]] && [[ "$(pm2_status_of ptero-js)" != "missing" ]]; then
        MODE="both"
    else
        MODE="panel"
    fi
fi

# Telemetry variables written to storage/watchdog-status.json
PANEL_OK="null"
PANEL_PORT="3000"
TUNNEL_APP=""
TUNNEL_MODE=""
TUNNEL_OK="null"
TUNNEL_READY_CONNS="-1"
TUNNEL_PROTO="http2"
PUBLIC_DOMAIN=""
QUICK_URL=""
PUBLIC_HTTP_CODE="0"
NODE_OK="null"

has_tunnel_config() {
    # Respect intentional manual stop (`install.sh cloudflare stop` / menu 5 -> [4])
    [[ -f "${STORAGE_DIR}/.cf-tunnel-disabled" ]] && return 1
    [[ -s "${STORAGE_DIR}/.cf-tunnel-token" ]] && return 0
    [[ -s "${STORAGE_DIR}/.cf-tunnel-config" ]] && return 0
    [[ -s "${STORAGE_DIR}/.cf-tunnel-target" ]] && return 0
    ls -1 "${HOME}/.cloudflared/"astro-panel-*.yml >/dev/null 2>&1 && return 0
    return 1
}

detect_tunnel_mode() {
    if [[ -s "${STORAGE_DIR}/.cf-tunnel-mode" ]]; then
        tr -d '\r\n[:space:]' < "${STORAGE_DIR}/.cf-tunnel-mode"
        return 0
    fi
    if [[ -s "${STORAGE_DIR}/.cf-tunnel-config" ]] || ls -1 "${HOME}/.cloudflared/"astro-panel-*.yml >/dev/null 2>&1; then
        echo "config"
    elif [[ -s "${STORAGE_DIR}/.cf-tunnel-token" ]]; then
        echo "token"
    elif [[ -s "${STORAGE_DIR}/.cf-tunnel-target" ]]; then
        echo "quick"
    else
        echo ""
    fi
}

detect_public_domain() {
    local d=""
    local m
    m="$(detect_tunnel_mode)"
    if [[ "${m}" == "quick" ]]; then
        if [[ -s "${STORAGE_DIR}/.cf-tunnel-quick-url" ]]; then
            local q
            q="$(tr -d '\r\n[:space:]' < "${STORAGE_DIR}/.cf-tunnel-quick-url")"
            q="${q#https://}"
            q="${q#http://}"
            d="${q%%/*}"
        fi
        printf '%s' "${d}"
        return 0
    fi
    if [[ -s "${STORAGE_DIR}/.cf-tunnel-domain" ]]; then
        d="$(tr -d '\r\n[:space:]' < "${STORAGE_DIR}/.cf-tunnel-domain")"
    fi
    if [[ -z "${d}" ]]; then
        local cfg=""
        if [[ -s "${STORAGE_DIR}/.cf-tunnel-config" ]]; then
            cfg="$(tr -d '\r\n' < "${STORAGE_DIR}/.cf-tunnel-config")"
        fi
        [[ -z "${cfg}" || ! -s "${cfg}" ]] && cfg="$(ls -1t "${HOME}/.cloudflared/"astro-panel-*.yml 2>/dev/null | head -n 1 || true)"
        if [[ -n "${cfg}" && -s "${cfg}" ]]; then
            d="$(grep -E '^[[:space:]]*-[[:space:]]*hostname:' "${cfg}" | head -n 1 | sed -E 's/.*hostname:[[:space:]]*//' | tr -d "\"'\r[:space:]" || true)"
        fi
    fi
    printf '%s' "${d}"
}

detect_tunnel_protocol() {
    local p="http2"
    if [[ -s "${STORAGE_DIR}/.cf-tunnel-protocol" ]]; then
        p="$(tr -d '\r\n[:space:]' < "${STORAGE_DIR}/.cf-tunnel-protocol")"
    fi
    case "${p}" in
        http2|quic|auto) printf '%s' "${p}" ;;
        *) printf 'http2' ;;
    esac
}

start_tunnel_managed() {
    chmod +x "${APP_DIR}/scripts/cf-tunnel-runner.sh" 2>/dev/null || true
    "${PM2_BIN}" delete ptero-js-cloudflared >/dev/null 2>&1 || true
    if [[ -f "${APP_DIR}/ecosystem.config.cjs" ]]; then
        "${PM2_BIN}" start "${APP_DIR}/ecosystem.config.cjs" --only ptero-js-cloudflared --update-env >> "${LOG_FILE}" 2>&1 || true
    else
        "${PM2_BIN}" start "${APP_DIR}/scripts/cf-tunnel-runner.sh" \
            --interpreter bash \
            --name ptero-js-cloudflared \
            --exp-backoff-restart-delay 3000 >> "${LOG_FILE}" 2>&1 || true
    fi
    "${PM2_BIN}" save --force >/dev/null 2>&1 || true
    inc_total_restarts
    refresh_jlist
}

maybe_flip_tunnel_protocol() {
    local streak_file="${STATE_DIR}/tunnel_restart_streak"
    local streak
    streak="$(read_num "${streak_file}")"
    streak=$((streak + 1))
    echo "${streak}" > "${streak_file}"

    # After 3 consecutive unrecovered restarts, toggle http2 <-> quic automatically!
    if [[ $((streak % 3)) -eq 0 ]] && [[ -x "${APP_DIR}/scripts/cf-tunnel-runner.sh" ]] && has_tunnel_config; then
        local cur next
        cur="$(detect_tunnel_protocol)"
        if [[ "${cur}" == "http2" ]]; then
            next="quic"
        else
            next="http2"
        fi
        printf '%s' "${next}" > "${STORAGE_DIR}/.cf-tunnel-protocol"
        TUNNEL_PROTO="${next}"
        log_msg "Tunnel failed ${streak}x in a row — auto-failing over protocol ${cur} -> ${next}"
        set_last_action "protocol failover ${cur}->${next}"
    fi
}

maybe_repair_stale_dns() {
    local domain="$1"
    [[ "${CF_AUTO_ROUTE_DNS:-true}" == "false" ]] && return 0
    [[ -z "${domain}" ]] && return 0
    [[ ! -s "${HOME}/.cloudflared/cert.pem" ]] && return 0

    local last_file="${STATE_DIR}/last_dns_repair"
    local now last
    now="$(date +%s)"
    last="$(read_num "${last_file}")"
    # Throttle DNS re-route to max once per 15 minutes (900s)
    if [[ $((now - last)) -lt 900 ]]; then
        return 0
    fi

    local cfg=""
    [[ -s "${STORAGE_DIR}/.cf-tunnel-config" ]] && cfg="$(tr -d '\r\n' < "${STORAGE_DIR}/.cf-tunnel-config")"
    [[ -z "${cfg}" || ! -s "${cfg}" ]] && cfg="$(ls -1t "${HOME}/.cloudflared/"astro-panel-*.yml 2>/dev/null | head -n 1 || true)"
    [[ -z "${cfg}" || ! -s "${cfg}" ]] && return 0

    local tid cf_bin
    tid="$(grep -E '^tunnel:' "${cfg}" | head -n 1 | awk '{print $2}' | tr -d "\"'[:space:]" || true)"
    cf_bin="$(command -v cloudflared 2>/dev/null || echo /usr/local/bin/cloudflared)"
    [[ -z "${tid}" || ! -x "${cf_bin}" ]] && return 0

    echo "${now}" > "${last_file}"
    log_msg "Local tunnel is READY yet https://${domain}/healthz returned HTTP 530 (Error 1033) — re-routing DNS ${domain} -> ${tid}"
    set_last_action "re-routed DNS for ${domain}"
    "${cf_bin}" tunnel route dns -f "${tid}" "${domain}" >> "${LOG_FILE}" 2>&1 || true
}

ensure_panel() {
    if [[ -f "${APP_DIR}/.env" ]]; then
        local env_port
        env_port="$(grep -E '^PORT=' "${APP_DIR}/.env" | head -n 1 | cut -d= -f2 | cut -d'#' -f1 | tr -d "\"'\r[:space:]" || true)"
        [[ "${env_port}" =~ ^[0-9]+$ ]] && PANEL_PORT="${env_port}"
    fi

    local pstatus
    pstatus="$(pm2_status_of ptero-js)"
    if [[ "${pstatus}" == "missing" ]]; then
        PANEL_OK="false"
        rm -f "${STATE_DIR}/panel_wait_streak"
        log_msg "ptero-js missing from PM2 — starting via ecosystem.config.cjs"
        set_last_action "started missing ptero-js"
        "${PM2_BIN}" start "${APP_DIR}/ecosystem.config.cjs" --only ptero-js --update-env >> "${LOG_FILE}" 2>&1 || true
        "${PM2_BIN}" save --force >/dev/null 2>&1 || true
        inc_total_restarts
        refresh_jlist
    elif is_transient_pm2_status "${pstatus}"; then
        # PM2 is already restarting / in exponential backoff (`waiting restart` / `launching`).
        # Do NOT race PM2 immediately (avoids "[PM2][ERROR] Process with pid X already exists"!).
        PANEL_OK="false"
        local ws
        ws="$(read_num "${STATE_DIR}/panel_wait_streak")"
        ws=$((ws + 1))
        echo "${ws}" > "${STATE_DIR}/panel_wait_streak"
        if [[ "${ws}" -ge 3 ]]; then
            rm -f "${STATE_DIR}/panel_wait_streak"
            log_msg "ptero-js stuck in '${pstatus}' for ${ws} consecutive checks — forcing clean restart"
            set_last_action "force-restarted ptero-js (${pstatus})"
            "${PM2_BIN}" delete ptero-js >/dev/null 2>&1 || true
            "${PM2_BIN}" start "${APP_DIR}/ecosystem.config.cjs" --only ptero-js --update-env >> "${LOG_FILE}" 2>&1 || true
            inc_total_restarts
            refresh_jlist
        else
            log_msg "INFO: ptero-js is '${pstatus}' (letting PM2 backoff handle restart; tick ${ws}/3)"
        fi
    elif [[ "${pstatus}" != "online" ]]; then
        PANEL_OK="false"
        rm -f "${STATE_DIR}/panel_wait_streak"
        log_msg "ptero-js status=${pstatus} — restarting"
        set_last_action "restarted ptero-js (${pstatus})"
        "${PM2_BIN}" restart ptero-js --update-env >> "${LOG_FILE}" 2>&1 || true
        inc_total_restarts
        refresh_jlist
    else
        rm -f "${STATE_DIR}/panel_wait_streak"
        # Freeze / hang check via /healthz (45s startup grace + 10s timeout + 3 strikes so slow/busy container CPUs never false-restart!)
        local up
        up="$(pm2_uptime_sec ptero-js)"
        if command -v curl >/dev/null 2>&1 && [[ "${up}" -ge 45 ]]; then
            if curl -fsS --max-time 10 "http://127.0.0.1:${PANEL_PORT}/healthz" >/dev/null 2>&1; then
                rm -f "${STATE_DIR}/panel_fails"
                PANEL_OK="true"
            else
                local fails
                fails="$(read_num "${STATE_DIR}/panel_fails")"
                fails=$((fails + 1))
                echo "${fails}" > "${STATE_DIR}/panel_fails"
                PANEL_OK="false"
                log_msg "WARN: ptero-js /healthz check failed on port ${PANEL_PORT} (strike ${fails}/3, uptime=${up}s)"
                if [[ "${fails}" -ge 3 ]]; then
                    log_msg "ptero-js /healthz failed ${fails}x consecutively on port ${PANEL_PORT} — restarting"
                    set_last_action "restarted frozen ptero-js"
                    rm -f "${STATE_DIR}/panel_fails"
                    "${PM2_BIN}" restart ptero-js --update-env >> "${LOG_FILE}" 2>&1 || true
                    inc_total_restarts
                    refresh_jlist
                fi
            fi
        else
            PANEL_OK="true"
        fi
    fi

    # ---- Cloudflare Tunnel 24/7 Self-Healing ----
    TUNNEL_MODE="$(detect_tunnel_mode)"
    TUNNEL_PROTO="$(detect_tunnel_protocol)"
    PUBLIC_DOMAIN="$(detect_public_domain)"
    if [[ "${TUNNEL_MODE}" == "quick" && -s "${STORAGE_DIR}/.cf-tunnel-quick-url" ]]; then
        QUICK_URL="$(tr -d '\r\n[:space:]' < "${STORAGE_DIR}/.cf-tunnel-quick-url")"
    fi

    local cf_status
    if [[ "$(pm2_status_of ptero-js-cloudflared)" != "missing" ]]; then
        TUNNEL_APP="ptero-js-cloudflared"
    elif [[ "$(pm2_status_of ptero-js-cloudflare)" != "missing" ]]; then
        TUNNEL_APP="ptero-js-cloudflare"
    fi

    if [[ -z "${TUNNEL_APP}" ]]; then
        if has_tunnel_config && [[ -f "${APP_DIR}/scripts/cf-tunnel-runner.sh" ]]; then
            TUNNEL_APP="ptero-js-cloudflared"
            TUNNEL_OK="false"
            log_msg "ptero-js-cloudflared missing from PM2 — starting via scripts/cf-tunnel-runner.sh"
            set_last_action "started missing cloudflared"
            start_tunnel_managed
        fi
        return
    fi

    cf_status="$(pm2_status_of "${TUNNEL_APP}")"
    if is_transient_pm2_status "${cf_status}"; then
        TUNNEL_OK="false"
        local cws
        cws="$(read_num "${STATE_DIR}/tunnel_wait_streak")"
        cws=$((cws + 1))
        echo "${cws}" > "${STATE_DIR}/tunnel_wait_streak"
        if [[ "${cws}" -ge 3 ]]; then
            rm -f "${STATE_DIR}/tunnel_wait_streak"
            log_msg "${TUNNEL_APP} stuck in '${cf_status}' for ${cws} checks — reviving!"
            set_last_action "revived ${TUNNEL_APP} (${cf_status})"
            maybe_flip_tunnel_protocol
            if has_tunnel_config && [[ -f "${APP_DIR}/scripts/cf-tunnel-runner.sh" ]]; then
                start_tunnel_managed
            else
                "${PM2_BIN}" restart "${TUNNEL_APP}" >> "${LOG_FILE}" 2>&1 || true
                inc_total_restarts
            fi
        fi
        return
    elif [[ "${cf_status}" != "online" ]]; then
        rm -f "${STATE_DIR}/tunnel_wait_streak"
        TUNNEL_OK="false"
        log_msg "${TUNNEL_APP} status=${cf_status} — reviving!"
        set_last_action "revived ${TUNNEL_APP} (${cf_status})"
        maybe_flip_tunnel_protocol
        if has_tunnel_config && [[ -f "${APP_DIR}/scripts/cf-tunnel-runner.sh" ]]; then
            start_tunnel_managed
        else
            "${PM2_BIN}" restart "${TUNNEL_APP}" >> "${LOG_FILE}" 2>&1 || true
            inc_total_restarts
        fi
        return
    fi
    rm -f "${STATE_DIR}/tunnel_wait_streak"

    # Allow 30s warmup right after cloudflared restart so precheck + edge connections establish
    local cf_up
    cf_up="$(pm2_uptime_sec "${TUNNEL_APP}")"
    if [[ "${cf_up}" -lt 30 ]]; then
        TUNNEL_OK="true"
        return
    fi

    if ! command -v curl >/dev/null 2>&1; then
        TUNNEL_OK="true"
        return
    fi

    # Probe 1: Local cloudflared /ready metrics endpoint (pure shell parse — zero Node spawn!)
    local ready_body ready_code parsed_conns
    ready_body="$(curl -sS --max-time 4 -w $'\n%{http_code}' "http://${METRICS_ADDR}/ready" 2>/dev/null || echo $'\n000')"
    ready_code="$(printf '%s' "${ready_body}" | tail -n 1)"
    if [[ "${ready_code}" == "200" || "${ready_code}" == "503" ]]; then
        parsed_conns="$(printf '%s' "${ready_body}" | head -n 1 | grep -Eo '"readyConnections"[[:space:]]*:[[:space:]]*[0-9]+' | grep -Eo '[0-9]+' | head -n 1 || true)"
        [[ "${parsed_conns}" =~ ^[0-9]+$ ]] && TUNNEL_READY_CONNS="${parsed_conns}" || TUNNEL_READY_CONNS="-1"
        if [[ "${ready_code}" == "503" || "${TUNNEL_READY_CONNS}" == "0" ]]; then
            local zf
            zf="$(read_num "${STATE_DIR}/tunnel_ready_fails")"
            zf=$((zf + 1))
            echo "${zf}" > "${STATE_DIR}/tunnel_ready_fails"
            TUNNEL_OK="false"
            log_msg "WARN: ${TUNNEL_APP} /ready returned HTTP ${ready_code} (readyConnections=${TUNNEL_READY_CONNS}, strike=${zf}/3)"
            if [[ "${zf}" -ge 3 ]]; then
                rm -f "${STATE_DIR}/tunnel_ready_fails"
                maybe_flip_tunnel_protocol
                log_msg "ZOMBIE TUNNEL DETECTED (0 ready connections) — restarting ${TUNNEL_APP}!"
                set_last_action "restarted zombie tunnel (0 ready conns)"
                if has_tunnel_config && [[ -f "${APP_DIR}/scripts/cf-tunnel-runner.sh" ]]; then
                    start_tunnel_managed
                else
                    "${PM2_BIN}" restart "${TUNNEL_APP}" >> "${LOG_FILE}" 2>&1 || true
                    inc_total_restarts
                fi
                return
            fi
        else
            rm -f "${STATE_DIR}/tunnel_ready_fails"
            TUNNEL_OK="true"
        fi
    fi

    # Probe 2: External public URL check (catches Error 1033 = HTTP 530 directly!)
    # Quick Tunnels get 120s warmup + 6 strikes so transient TryCloudflare edge blips NEVER rotate the user's open URL mid-login!
    local pub_warmup=35 pub_strikes_max=3
    if [[ "${TUNNEL_MODE}" == "quick" ]]; then
        pub_warmup=120
        pub_strikes_max=6
    fi
    if [[ -n "${PUBLIC_DOMAIN}" && "${cf_up}" -ge "${pub_warmup}" ]]; then
        PUBLIC_HTTP_CODE="$(curl -sS --max-time 8 -o /dev/null -w '%{http_code}' "https://${PUBLIC_DOMAIN}/healthz" 2>/dev/null || echo 000)"
        if [[ "${PUBLIC_HTTP_CODE}" == "200" ]]; then
            rm -f "${STATE_DIR}/tunnel_pub_fails" "${STATE_DIR}/tunnel_restart_streak"
            TUNNEL_OK="true"
        elif [[ "${PUBLIC_HTTP_CODE}" == "502" || "${PUBLIC_HTTP_CODE}" == "504" ]]; then
            # 502/504 with readyConns>=1 means tunnel IS healthy — local panel (ptero-js) is restarting.
            # NEVER restart cloudflared on 502 (especially in Quick mode, where restart rotates the random URL!).
            if [[ "${TUNNEL_READY_CONNS}" -ge 1 || "${ready_code}" == "200" ]]; then
                rm -f "${STATE_DIR}/tunnel_pub_fails"
                TUNNEL_OK="true"
                log_msg "INFO: Public https://${PUBLIC_DOMAIN}/healthz returned HTTP ${PUBLIC_HTTP_CODE} (tunnel OK, readyConns=${TUNNEL_READY_CONNS}) — waiting on ptero-js origin"
            else
                local pf
                pf="$(read_num "${STATE_DIR}/tunnel_pub_fails")"
                pf=$((pf + 1))
                echo "${pf}" > "${STATE_DIR}/tunnel_pub_fails"
                TUNNEL_OK="false"
                if [[ "${pf}" -ge "${pub_strikes_max}" ]]; then
                    rm -f "${STATE_DIR}/tunnel_pub_fails"
                    maybe_flip_tunnel_protocol
                    log_msg "Restarting ${TUNNEL_APP} due to HTTP ${PUBLIC_HTTP_CODE} with readyConns=${TUNNEL_READY_CONNS}"
                    set_last_action "restarted tunnel (HTTP ${PUBLIC_HTTP_CODE})"
                    if has_tunnel_config && [[ -f "${APP_DIR}/scripts/cf-tunnel-runner.sh" ]]; then
                        start_tunnel_managed
                    else
                        "${PM2_BIN}" restart "${TUNNEL_APP}" >> "${LOG_FILE}" 2>&1 || true
                        inc_total_restarts
                    fi
                fi
            fi
        elif [[ "${PUBLIC_HTTP_CODE}" == "530" ]]; then
            local pf
            pf="$(read_num "${STATE_DIR}/tunnel_pub_fails")"
            pf=$((pf + 1))
            echo "${pf}" > "${STATE_DIR}/tunnel_pub_fails"
            TUNNEL_OK="false"
            log_msg "WARN: Public https://${PUBLIC_DOMAIN}/healthz returned HTTP 530 / Error 1033 (strike=${pf}/${pub_strikes_max}, readyConns=${TUNNEL_READY_CONNS})"
            if [[ "${pf}" -ge "${pub_strikes_max}" ]]; then
                rm -f "${STATE_DIR}/tunnel_pub_fails"
                if [[ "${TUNNEL_READY_CONNS}" -ge 1 ]]; then
                    maybe_repair_stale_dns "${PUBLIC_DOMAIN}"
                fi
                maybe_flip_tunnel_protocol
                log_msg "Restarting ${TUNNEL_APP} due to persistent public HTTP 530 (Error 1033)"
                set_last_action "restarted tunnel (HTTP 530)"
                if has_tunnel_config && [[ -f "${APP_DIR}/scripts/cf-tunnel-runner.sh" ]]; then
                    start_tunnel_managed
                else
                    "${PM2_BIN}" restart "${TUNNEL_APP}" >> "${LOG_FILE}" 2>&1 || true
                    inc_total_restarts
                fi
            fi
        else
            [[ "${TUNNEL_OK}" == "null" ]] && TUNNEL_OK="true"
        fi
    else
        if [[ "${TUNNEL_OK}" == "true" ]]; then
            rm -f "${STATE_DIR}/tunnel_restart_streak"
        elif [[ "${TUNNEL_OK}" == "null" ]]; then
            TUNNEL_OK="true"
        fi
    fi
}

ensure_node() {
    local node_env=""
    if [[ -f "${APP_DIR}/.env.node" ]]; then
        node_env="${APP_DIR}/.env.node"
    elif [[ -f "${APP_DIR}/.astro-node.env" ]]; then
        node_env="${APP_DIR}/.astro-node.env"
    fi
    local nstatus
    nstatus="$(pm2_status_of astro-node)"
    if [[ "${nstatus}" == "missing" ]]; then
        NODE_OK="false"
        rm -f "${STATE_DIR}/node_wait_streak"
        if [[ -n "${node_env}" ]]; then
            log_msg "astro-node missing from PM2 — starting from $(basename "${node_env}")"
            set_last_action "started missing astro-node"
            "${PM2_BIN}" start "${APP_DIR}/ecosystem.config.cjs" --only astro-node --update-env >> "${LOG_FILE}" 2>&1 || true
            "${PM2_BIN}" save --force >/dev/null 2>&1 || true
            inc_total_restarts
        else
            log_msg "WARN: astro-node missing and .env.node not found — run Connect command from Admin -> Nodes"
        fi
        return
    fi
    if is_transient_pm2_status "${nstatus}"; then
        NODE_OK="false"
        local nws
        nws="$(read_num "${STATE_DIR}/node_wait_streak")"
        nws=$((nws + 1))
        echo "${nws}" > "${STATE_DIR}/node_wait_streak"
        if [[ "${nws}" -ge 3 ]]; then
            rm -f "${STATE_DIR}/node_wait_streak"
            log_msg "astro-node stuck in '${nstatus}' for ${nws} checks — forcing clean restart"
            set_last_action "force-restarted astro-node (${nstatus})"
            "${PM2_BIN}" delete astro-node >/dev/null 2>&1 || true
            "${PM2_BIN}" start "${APP_DIR}/ecosystem.config.cjs" --only astro-node --update-env >> "${LOG_FILE}" 2>&1 || true
            inc_total_restarts
        fi
        return
    fi
    if [[ "${nstatus}" != "online" ]]; then
        rm -f "${STATE_DIR}/node_wait_streak"
        NODE_OK="false"
        log_msg "astro-node status=${nstatus} — restarting"
        set_last_action "restarted astro-node (${nstatus})"
        "${PM2_BIN}" restart astro-node --update-env >> "${LOG_FILE}" 2>&1 || true
        inc_total_restarts
        return
    fi
    rm -f "${STATE_DIR}/node_wait_streak"

    local nport="8080"
    if [[ -n "${node_env}" ]]; then
        local np
        np="$(grep -E '^NODE_PORT=' "${node_env}" | head -n 1 | cut -d= -f2 | cut -d'#' -f1 | tr -d "\"'\r[:space:]" || true)"
        [[ "${np}" =~ ^[0-9]+$ ]] && nport="${np}"
    fi
    local nup
    nup="$(pm2_uptime_sec astro-node)"
    if command -v curl >/dev/null 2>&1 && [[ "${nup}" -ge 40 ]]; then
        if curl -fsS --max-time 8 "http://127.0.0.1:${nport}/health" >/dev/null 2>&1; then
            rm -f "${STATE_DIR}/node_fails"
            NODE_OK="true"
        else
            local nf
            nf="$(read_num "${STATE_DIR}/node_fails")"
            nf=$((nf + 1))
            echo "${nf}" > "${STATE_DIR}/node_fails"
            NODE_OK="false"
            if [[ "${nf}" -ge 3 ]]; then
                rm -f "${STATE_DIR}/node_fails"
                log_msg "astro-node /health failed ${nf}x on port ${nport} — restarting"
                set_last_action "restarted frozen astro-node"
                "${PM2_BIN}" restart astro-node --update-env >> "${LOG_FILE}" 2>&1 || true
                inc_total_restarts
            fi
        fi
    else
        NODE_OK="true"
    fi
}

case "${MODE}" in
    panel) ensure_panel ;;
    node)  ensure_node ;;
    both)  ensure_panel; ensure_node ;;
    *)     ensure_panel ;;
esac

# Atomic pure-shell JSON snapshot (ZERO extra Node process spawn!)
json_str_or_null() {
    local v="$1"
    if [[ -z "${v}" ]]; then
        printf 'null'
        return
    fi
    v="${v//\\/\\\\}"
    v="${v//\"/\\\"}"
    v="${v//$'\n'/ }"
    v="${v//$'\r'/}"
    printf '"%s"' "${v}"
}
json_bool_or_null() {
    case "$1" in
        true|false) printf '%s' "$1" ;;
        *) printf 'null' ;;
    esac
}

TOTAL_RESTARTS="$(read_num "${STATE_DIR}/restarts_total")"
NOW_ISO="$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo '')"
[[ "${PANEL_PORT}" =~ ^[0-9]+$ ]] || PANEL_PORT=3000
[[ "${TUNNEL_READY_CONNS}" =~ ^-?[0-9]+$ ]] || TUNNEL_READY_CONNS=-1
[[ "${PUBLIC_HTTP_CODE}" =~ ^[0-9]+$ ]] || PUBLIC_HTTP_CODE=0
[[ "${TOTAL_RESTARTS}" =~ ^[0-9]+$ ]] || TOTAL_RESTARTS=0

_tmp_status="${STATUS_FILE}.tmp.$$"
cat > "${_tmp_status}" <<EOF
{
  "version": 2,
  "updatedAt": $(json_str_or_null "${NOW_ISO}"),
  "mode": $(json_str_or_null "${MODE}"),
  "panelOk": $(json_bool_or_null "${PANEL_OK}"),
  "panelPort": ${PANEL_PORT},
  "tunnelApp": $(json_str_or_null "${TUNNEL_APP}"),
  "tunnelMode": $(json_str_or_null "${TUNNEL_MODE}"),
  "tunnelOk": $(json_bool_or_null "${TUNNEL_OK}"),
  "tunnelReadyConnections": ${TUNNEL_READY_CONNS},
  "tunnelProtocol": $(json_str_or_null "${TUNNEL_PROTO:-http2}"),
  "publicDomain": $(json_str_or_null "${PUBLIC_DOMAIN}"),
  "quickUrl": $(json_str_or_null "${QUICK_URL}"),
  "publicHttpCode": ${PUBLIC_HTTP_CODE},
  "nodeOk": $(json_bool_or_null "${NODE_OK}"),
  "restartsTotal": ${TOTAL_RESTARTS},
  "lastAction": $(json_str_or_null "${LAST_ACTION:-healthy}")
}
EOF
mv -f "${_tmp_status}" "${STATUS_FILE}" 2>/dev/null || rm -f "${_tmp_status}" 2>/dev/null || true
