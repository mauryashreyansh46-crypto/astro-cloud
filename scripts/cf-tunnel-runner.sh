#!/usr/bin/env bash
# Astro Cloud v4.3.3 — Bulletproof 24/7 Self-Healing Cloudflare Tunnel Runner
# Supports ALL 3 Cloudflare Tunnel modes with ZERO silent zombie hangs:
#   1) quick  — Free TryCloudflare (*.trycloudflare.com, storage/.cf-tunnel-target)
#   2) token  — Cloudflare Zero Trust Named Tunnel (storage/.cf-tunnel-token, --token-file or env)
#   3) config — Browser-Authorized Named Tunnel (storage/.cf-tunnel-config -> ~/.cloudflared/astro-panel-*.yml)
#
# Built-in 24/7 protections (works EVEN WITHOUT systemd, cron, or external watchdog!):
#   • Low-RAM Go GC limits (GOGC=50, GOMEMLIMIT=96MiB) + best-effort OOM shield (no OOM kills on small VPS)
#   • Auto-picks free local metrics port (20241..20250) and publishes to storage/.cf-metrics-addr
#   • Explicit IPv4 (--edge-ip-version 4), --no-autoupdate, --retries 5, --protocol http2|quic
#   • Built-in 20s health supervisor sidecar checking:
#       (a) cloudflared PID liveness
#       (b) http://<metrics>/ready readyConnections >= 1 (kills & respawns silent 503 zombie tunnels!)
#       (c) periodic HTTPS keep-alive ping to https://<domain>/healthz (or *.trycloudflare.com/healthz)
#           to prevent NAT/container idle TCP drops AND auto-heal HTTP 530 (Error 1033) / 502!
#   • Automatic http2 <-> quic protocol failover after 3 consecutive unrecovered restarts
#   • Automatic DNS CNAME self-repair (tunnel route dns -f) when local readyConnections>=1 yet HTTP 530
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
STORAGE_DIR="${APP_DIR}/storage"
mkdir -p "${STORAGE_DIR}" 2>/dev/null || true

export HOME="${HOME:-/root}"
export PATH="${APP_DIR}/runtime/node/bin:${APP_DIR}/runtime/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${HOME}/.local/bin:${PATH:-}"

# Keep Go runtime memory compact on container VPSes to avoid kernel/host OOM-kills (SIGKILL 137)
# Auto-tightens to 48MiB on <=1.5GB container cgroups (LXC/Docker/Railway/Alooz)
_cf_default_gogc=50
_cf_default_mem="96MiB"
_cf_cg_max=""
if [[ -r /sys/fs/cgroup/memory.max ]]; then
    _cf_cg_max="$(tr -d '\r\n[:space:]' < /sys/fs/cgroup/memory.max 2>/dev/null || true)"
elif [[ -r /sys/fs/cgroup/memory/memory.limit_in_bytes ]]; then
    _cf_cg_max="$(tr -d '\r\n[:space:]' < /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null || true)"
fi
if [[ "${_cf_cg_max}" =~ ^[0-9]+$ ]] && [[ "${_cf_cg_max}" -gt 67108864 ]] && [[ "${_cf_cg_max}" -le 1610612736 ]]; then
    _cf_default_gogc=40
    _cf_default_mem="64MiB"
fi
export GOGC="${GOGC:-${_cf_default_gogc}}"
export GOMEMLIMIT="${GOMEMLIMIT:-${_cf_default_mem}}"

# Best-effort OOM shield (silently ignored in unprivileged containers)
if [[ -w /proc/$$/oom_score_adj ]]; then
    echo -200 > /proc/$$/oom_score_adj 2>/dev/null || true
fi

log() {
    printf '[%s] [cf-tunnel-runner] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date)" "$*"
}

CF_BIN="$(command -v cloudflared 2>/dev/null || true)"
if [[ -z "${CF_BIN}" ]]; then
    for cand in /usr/local/bin/cloudflared /usr/bin/cloudflared /opt/ptero-js/bin/cloudflared "${APP_DIR}/runtime/bin/cloudflared"; do
        [[ -x "${cand}" ]] && CF_BIN="${cand}" && break
    done
fi
if [[ -z "${CF_BIN}" ]]; then
    log "ERROR: cloudflared binary not found!" >&2
    exit 1
fi

EDGE_IP_VER="${CF_EDGE_IP_VERSION:-4}"
RETRIES="${CF_RETRIES:-5}"
TOKEN_FILE="${STORAGE_DIR}/.cf-tunnel-token"
CFG_PTR_FILE="${STORAGE_DIR}/.cf-tunnel-config"
MODE_FILE="${STORAGE_DIR}/.cf-tunnel-mode"
PROTO_FILE="${STORAGE_DIR}/.cf-tunnel-protocol"
DOMAIN_FILE="${STORAGE_DIR}/.cf-tunnel-domain"
TARGET_FILE="${STORAGE_DIR}/.cf-tunnel-target"
QUICK_URL_FILE="${STORAGE_DIR}/.cf-tunnel-quick-url"
METRICS_FILE="${STORAGE_DIR}/.cf-metrics-addr"
RUNNER_LOG="${STORAGE_DIR}/.cf-quick-capture.log"

read_trim() {
    [[ -s "$1" ]] && tr -d '\r\n[:space:]' < "$1" || true
}

resolve_panel_port() {
    local p=""
    if [[ -f "${APP_DIR}/.env" ]]; then
        p="$(grep -E '^PORT=' "${APP_DIR}/.env" | head -n 1 | cut -d= -f2 | cut -d'#' -f1 | tr -d "\"'\r[:space:]" || true)"
    fi
    [[ "${p}" =~ ^[0-9]+$ ]] && echo "${p}" || echo "3000"
}

resolve_config_yml() {
    local cfg=""
    if [[ -s "${CFG_PTR_FILE}" ]]; then
        cfg="$(tr -d '\r\n' < "${CFG_PTR_FILE}")"
        [[ -s "${cfg}" ]] && { printf '%s' "${cfg}"; return 0; }
    fi
    cfg="$(ls -1t "${HOME}/.cloudflared/"astro-panel-*.yml 2>/dev/null | head -n 1 || true)"
    [[ -n "${cfg}" && -s "${cfg}" ]] && { printf '%s' "${cfg}"; return 0; }
    return 1
}

resolve_mode() {
    local pref
    pref="$(read_trim "${MODE_FILE}")"
    case "${pref}" in
        quick)
            echo "quick"
            return 0
            ;;
        config)
            if resolve_config_yml >/dev/null 2>&1; then
                echo "config"
                return 0
            fi
            ;;
        token)
            if [[ -s "${TOKEN_FILE}" ]]; then
                echo "token"
                return 0
            fi
            ;;
    esac
    if resolve_config_yml >/dev/null 2>&1; then
        echo "config"
    elif [[ -s "${TOKEN_FILE}" ]]; then
        echo "token"
    elif [[ -s "${TARGET_FILE}" ]]; then
        echo "quick"
    else
        echo "none"
    fi
}

read_protocol() {
    local p="${CF_TUNNEL_PROTOCOL:-}"
    [[ -z "${p}" ]] && p="$(read_trim "${PROTO_FILE}")"
    case "${p}" in
        http2|quic|auto) echo "${p}" ;;
        *) echo "http2" ;;
    esac
}

flip_protocol() {
    local cur next
    cur="$(read_protocol)"
    if [[ "${cur}" == "http2" ]]; then
        next="quic"
    else
        next="http2"
    fi
    printf '%s' "${next}" > "${PROTO_FILE}" 2>/dev/null || true
    log "Protocol auto-failover: ${cur} -> ${next}"
}

pick_metrics_addr() {
    if [[ -n "${CF_METRICS_ADDR:-}" ]]; then
        echo "${CF_METRICS_ADDR}"
        return 0
    fi
    local port
    for port in 20241 20242 20243 20244 20245 20246 20247 20248 20249 20250; do
        # Zero-RAM pure-shell/ss check (never spawns Node.js 42MB processes per port!)
        if command -v ss >/dev/null 2>&1; then
            if ! ss -tln 2>/dev/null | grep -Eq "[:.]${port}[[:space:]]"; then
                echo "127.0.0.1:${port}"
                return 0
            fi
        elif ! (exec 3<>/dev/tcp/127.0.0.1/"${port}") 2>/dev/null; then
            echo "127.0.0.1:${port}"
            return 0
        else
            exec 3>&- 2>/dev/null || true
        fi
    done
    echo "127.0.0.1:20241"
}

supports_token_file() {
    "${CF_BIN}" tunnel run --help 2>&1 | grep -q -- '--token-file'
}

resolve_public_domain() {
    local mode="$1"
    if [[ "${mode}" == "quick" ]]; then
        local q
        q="$(read_trim "${QUICK_URL_FILE}")"
        q="${q#https://}"
        q="${q#http://}"
        q="${q%%/*}"
        printf '%s' "${q}"
        return 0
    fi
    local d
    d="$(read_trim "${DOMAIN_FILE}")"
    if [[ -z "${d}" && "${mode}" == "config" ]]; then
        local cfg
        cfg="$(resolve_config_yml 2>/dev/null || true)"
        if [[ -n "${cfg}" && -s "${cfg}" ]]; then
            d="$(grep -E '^[[:space:]]*-[[:space:]]*hostname:' "${cfg}" | head -n 1 | sed -E 's/.*hostname:[[:space:]]*//' | tr -d "\"'\r[:space:]" || true)"
        fi
    fi
    printf '%s' "${d}"
}

LAST_DNS_REPAIR=0
maybe_repair_dns() {
    local cfg="$1"
    local domain="$2"
    [[ "${CF_AUTO_ROUTE_DNS:-true}" == "false" ]] && return 0
    [[ -z "${domain}" || -z "${cfg}" || ! -s "${cfg}" ]] && return 0
    [[ ! -s "${HOME}/.cloudflared/cert.pem" ]] && return 0
    local now
    now="$(date +%s)"
    [[ $((now - LAST_DNS_REPAIR)) -lt 900 ]] && return 0
    local tid
    tid="$(grep -E '^tunnel:' "${cfg}" | head -n 1 | awk '{print $2}' | tr -d "\"'[:space:]" || true)"
    [[ -z "${tid}" ]] && return 0
    LAST_DNS_REPAIR="${now}"
    log "Local tunnel READY yet https://${domain}/healthz gave HTTP 530 (Error 1033) — re-routing DNS ${domain} -> ${tid}"
    "${CF_BIN}" tunnel route dns -f "${tid}" "${domain}" 2>&1 || true
}

STOP_REQUESTED="false"
CHILD_PID=""

cleanup_child() {
    STOP_REQUESTED="true"
    trap - SIGTERM SIGINT SIGHUP
    log "Shutdown signal received — stopping cloudflared cleanly..."
    if [[ -n "${CHILD_PID}" ]] && kill -0 "${CHILD_PID}" 2>/dev/null; then
        kill -TERM "${CHILD_PID}" 2>/dev/null || true
        for _ in $(seq 1 4); do
            kill -0 "${CHILD_PID}" 2>/dev/null || break
            sleep 0.25
        done
        kill -KILL "${CHILD_PID}" 2>/dev/null || true
        wait "${CHILD_PID}" 2>/dev/null || true
    fi
    # Clean up ONLY direct helper children of this runner PID (e.g., sleep / tee) — safe in shared PID namespaces!
    if command -v pgrep >/dev/null 2>&1; then
        local _kids
        _kids="$(pgrep -P $$ 2>/dev/null || true)"
        if [[ -n "${_kids}" ]]; then
            # shellcheck disable=SC2086
            kill -TERM ${_kids} 2>/dev/null || true
            sleep 0.2
            # shellcheck disable=SC2086
            kill -KILL ${_kids} 2>/dev/null || true
        fi
    fi
    exit 0
}
trap cleanup_child SIGTERM SIGINT SIGHUP

FAIL_STREAK=0
BACKOFF_SEC=2
USE_TOKEN_FILE="false"
if supports_token_file; then
    USE_TOKEN_FILE="true"
fi

while [[ "${STOP_REQUESTED}" == "false" ]]; do
    MODE="$(resolve_mode)"
    if [[ "${MODE}" == "none" ]]; then
        log "ERROR: No Cloudflare tunnel configured (quick/token/config). Run: bash ${APP_DIR}/install.sh cloudflare" >&2
        sleep 15
        continue
    fi

    PROTOCOL="$(read_protocol)"
    METRICS_ADDR="$(pick_metrics_addr)"
    printf '%s' "${METRICS_ADDR}" > "${METRICS_FILE}" 2>/dev/null || true

    ACTIVE_CFG=""
    CHILD_PID=""

    if [[ "${MODE}" == "config" ]]; then
        ACTIVE_CFG="$(resolve_config_yml || true)"
        if [[ -z "${ACTIVE_CFG}" || ! -s "${ACTIVE_CFG}" ]]; then
            log "ERROR: Browser-Authorized config YAML missing. Run: bash ${APP_DIR}/install.sh cloudflare -> [5]" >&2
            sleep 10
            continue
        fi
        TID="$(grep -E '^tunnel:' "${ACTIVE_CFG}" | head -n 1 | awk '{print $2}' | tr -d "\"'[:space:]" || true)"
        CRED="$(grep -E '^credentials-file:' "${ACTIVE_CFG}" | head -n 1 | sed -E 's/^credentials-file:[[:space:]]*//' | tr -d "\"'\r" || true)"
        if [[ -z "${TID}" || ( -n "${CRED}" && ! -s "${CRED}" ) ]]; then
            log "ERROR: Missing tunnel ID or credentials JSON (${CRED:-unknown}) in ${ACTIVE_CFG}" >&2
            sleep 15
            continue
        fi
        log "Launching Browser-Authorized tunnel ${TID} (protocol=${PROTOCOL}, ip=v${EDGE_IP_VER}, metrics=${METRICS_ADDR})"
        "${CF_BIN}" tunnel \
            --no-autoupdate \
            --config "${ACTIVE_CFG}" \
            --metrics "${METRICS_ADDR}" \
            --edge-ip-version "${EDGE_IP_VER}" \
            --protocol "${PROTOCOL}" \
            --retries "${RETRIES}" \
            run "${TID}" &
        CHILD_PID=$!

    elif [[ "${MODE}" == "token" ]]; then
        if [[ ! -s "${TOKEN_FILE}" ]]; then
            log "ERROR: Missing token file ${TOKEN_FILE}. Run: bash ${APP_DIR}/install.sh cloudflare -> [2]" >&2
            sleep 15
            continue
        fi
        chmod 600 "${TOKEN_FILE}" 2>/dev/null || true
        if [[ "${USE_TOKEN_FILE}" == "true" ]]; then
            log "Launching Zero Trust Token tunnel via --token-file (protocol=${PROTOCOL}, ip=v${EDGE_IP_VER}, metrics=${METRICS_ADDR})"
            "${CF_BIN}" tunnel \
                --no-autoupdate \
                --metrics "${METRICS_ADDR}" \
                --edge-ip-version "${EDGE_IP_VER}" \
                --protocol "${PROTOCOL}" \
                --retries "${RETRIES}" \
                run --token-file "${TOKEN_FILE}" &
            CHILD_PID=$!
        else
            log "Launching Zero Trust Token tunnel via TUNNEL_TOKEN env (protocol=${PROTOCOL}, ip=v${EDGE_IP_VER}, metrics=${METRICS_ADDR})"
            TUNNEL_TOKEN="$(read_trim "${TOKEN_FILE}")" "${CF_BIN}" tunnel \
                --no-autoupdate \
                --metrics "${METRICS_ADDR}" \
                --edge-ip-version "${EDGE_IP_VER}" \
                --protocol "${PROTOCOL}" \
                --retries "${RETRIES}" \
                run &
            CHILD_PID=$!
        fi

    elif [[ "${MODE}" == "quick" ]]; then
        TARGET_URL="$(read_trim "${TARGET_FILE}")"
        [[ -z "${TARGET_URL}" ]] && TARGET_URL="http://127.0.0.1:$(resolve_panel_port)"
        rm -f "${QUICK_URL_FILE}" "${RUNNER_LOG}" 2>/dev/null || true
        log "Launching TryCloudflare Quick Tunnel -> ${TARGET_URL} (protocol=${PROTOCOL}, ip=v${EDGE_IP_VER}, metrics=${METRICS_ADDR})"
        # Tee output to both stdout (for PM2 logs) AND capture file (for live URL detection & keep-alive)
        "${CF_BIN}" tunnel \
            --no-autoupdate \
            --metrics "${METRICS_ADDR}" \
            --edge-ip-version "${EDGE_IP_VER}" \
            --protocol "${PROTOCOL}" \
            --retries "${RETRIES}" \
            --url "${TARGET_URL}" > >(tee -a "${RUNNER_LOG}") 2>&1 &
        CHILD_PID=$!
    fi

    STARTED_AT="$(date +%s)"
    READY_STRIKES=0
    PUB_STRIKES=0
    WAS_EVER_HEALTHY="false"
    TICK=0

    # Built-in self-healing supervision loop while cloudflared child is alive
    while [[ "${STOP_REQUESTED}" == "false" ]] && kill -0 "${CHILD_PID}" 2>/dev/null; do
        # Poll fast (1s) right after startup in quick mode until *.trycloudflare.com URL appears
        if [[ "${MODE}" == "quick" && ! -s "${QUICK_URL_FILE}" && $(( $(date +%s) - STARTED_AT )) -lt 15 ]]; then
            sleep 1 &
            wait $! 2>/dev/null || true
        else
            sleep 10 &
            wait $! 2>/dev/null || true
            TICK=$((TICK + 1))
        fi
        [[ "${STOP_REQUESTED}" == "true" ]] && break
        kill -0 "${CHILD_PID}" 2>/dev/null || break

        # Capture latest TryCloudflare URL automatically
        if [[ "${MODE}" == "quick" && -s "${RUNNER_LOG}" ]]; then
            FOUND_URL="$(grep -Eo 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' "${RUNNER_LOG}" 2>/dev/null | tail -n 1 || true)"
            if [[ -n "${FOUND_URL}" ]]; then
                PREV_URL="$(read_trim "${QUICK_URL_FILE}")"
                if [[ "${FOUND_URL}" != "${PREV_URL}" ]]; then
                    printf '%s' "${FOUND_URL}" > "${QUICK_URL_FILE}" 2>/dev/null || true
                    log "Active Quick Tunnel URL saved: ${FOUND_URL}"
                fi
            fi
            # Keep capture file tiny (< 128 KB)
            if [[ "$(wc -c < "${RUNNER_LOG}" 2>/dev/null || echo 0)" -gt 131072 ]]; then
                tail -n 100 "${RUNNER_LOG}" > "${RUNNER_LOG}.tmp" && mv -f "${RUNNER_LOG}.tmp" "${RUNNER_LOG}" 2>/dev/null || true
            fi
        fi

        # Run readiness & keep-alive checks every 20 seconds (after 35s startup grace window)
        NOW="$(date +%s)"
        UP=$((NOW - STARTED_AT))
        [[ "${UP}" -lt 35 ]] && continue
        [[ $((TICK % 2)) -ne 0 ]] && continue
        command -v curl >/dev/null 2>&1 || continue

        # 1) Local cloudflared /ready probe (detects silent zombie tunnels immediately!)
        READY_RAW="$(curl -sS --max-time 4 -w $'\n%{http_code}' "http://${METRICS_ADDR}/ready" 2>/dev/null || echo $'\n000')"
        READY_CODE="$(printf '%s' "${READY_RAW}" | tail -n 1)"
        READY_CONNS="-1"
        if [[ "${READY_CODE}" == "200" || "${READY_CODE}" == "503" ]]; then
            READY_CONNS="$(printf '%s' "${READY_RAW}" | head -n 1 | grep -Eo '"readyConnections"[[:space:]]*:[[:space:]]*[0-9]+' | grep -Eo '[0-9]+' || echo -1)"
        fi

        if [[ "${READY_CODE}" == "503" || "${READY_CONNS}" == "0" ]]; then
            READY_STRIKES=$((READY_STRIKES + 1))
            log "WARN: Zombie check failed — /ready HTTP=${READY_CODE} readyConnections=${READY_CONNS} (strike ${READY_STRIKES}/3)"
            # Give cloudflared's built-in --retries 5 a full 60s (3 strikes) to reconnect the SAME URL before killing!
            if [[ "${READY_STRIKES}" -ge 3 ]]; then
                log "Killing zombie cloudflared (PID ${CHILD_PID}) for immediate reconnect..."
                kill -TERM "${CHILD_PID}" 2>/dev/null || true
                sleep 2
                kill -KILL "${CHILD_PID}" 2>/dev/null || true
                break
            fi
            continue
        elif [[ "${READY_CODE}" == "200" ]]; then
            READY_STRIKES=0
            WAS_EVER_HEALTHY="true"
            FAIL_STREAK=0
            BACKOFF_SEC=2
        fi

        # 2) Public HTTPS keep-alive probe every 40 seconds (keeps NAT/edge TCP warm + detects Error 1033 = HTTP 530!)
        #    Give Quick Tunnels 120s warmup & 6 strikes (4 min) so transient TryCloudflare edge blips NEVER rotate the user's open URL mid-login!
        PUB_WARMUP=35
        PUB_LIMIT=3
        if [[ "${MODE}" == "quick" ]]; then
            PUB_WARMUP=120
            PUB_LIMIT=6
        fi
        if [[ "${UP}" -ge "${PUB_WARMUP}" && $((TICK % 4)) -eq 0 ]]; then
            PUB_DOM="$(resolve_public_domain "${MODE}")"
            if [[ -n "${PUB_DOM}" ]]; then
                PUB_CODE="$(curl -sS --max-time 8 -o /dev/null -w '%{http_code}' "https://${PUB_DOM}/healthz" 2>/dev/null || echo 000)"
                if [[ "${PUB_CODE}" == "200" ]]; then
                    PUB_STRIKES=0
                    WAS_EVER_HEALTHY="true"
                    FAIL_STREAK=0
                    BACKOFF_SEC=2
                elif [[ "${PUB_CODE}" == "502" || "${PUB_CODE}" == "504" ]]; then
                    # HTTP 502/504 with readyConns>=1 means the TUNNEL IS HEALTHY and local panel (ptero-js)
                    # is restarting or temporarily unreachable — NEVER kill cloudflared (especially in Quick mode,
                    # where restarting would destroy the user's working *.trycloudflare.com URL!).
                    if [[ "${READY_CONNS}" -ge 1 || "${READY_CODE}" == "200" ]]; then
                        PUB_STRIKES=0
                        WAS_EVER_HEALTHY="true"
                        log "INFO: Public https://${PUB_DOM}/healthz -> HTTP ${PUB_CODE}, but tunnel is connected (readyConns=${READY_CONNS}) — waiting for local panel origin (NOT restarting cloudflared)."
                    else
                        PUB_STRIKES=$((PUB_STRIKES + 1))
                        log "WARN: Public keep-alive https://${PUB_DOM}/healthz -> HTTP ${PUB_CODE} & readyConns=${READY_CONNS} (strike ${PUB_STRIKES}/${PUB_LIMIT})"
                        if [[ "${PUB_STRIKES}" -ge "${PUB_LIMIT}" ]]; then
                            log "Restarting cloudflared (PID ${CHILD_PID}) due to disconnected tunnel + HTTP ${PUB_CODE}..."
                            kill -TERM "${CHILD_PID}" 2>/dev/null || true
                            sleep 2
                            kill -KILL "${CHILD_PID}" 2>/dev/null || true
                            break
                        fi
                    fi
                elif [[ "${PUB_CODE}" == "530" ]]; then
                    PUB_STRIKES=$((PUB_STRIKES + 1))
                    log "WARN: Public keep-alive https://${PUB_DOM}/healthz -> HTTP 530 / Error 1033 (strike ${PUB_STRIKES}/${PUB_LIMIT}, readyConns=${READY_CONNS})"
                    if [[ "${PUB_STRIKES}" -ge "${PUB_LIMIT}" ]]; then
                        if [[ "${MODE}" == "config" && "${READY_CONNS}" -ge 1 ]]; then
                            maybe_repair_dns "${ACTIVE_CFG}" "${PUB_DOM}"
                        fi
                        log "Restarting cloudflared (PID ${CHILD_PID}) to recover from HTTP 530 (Error 1033)..."
                        kill -TERM "${CHILD_PID}" 2>/dev/null || true
                        sleep 2
                        kill -KILL "${CHILD_PID}" 2>/dev/null || true
                        break
                    fi
                fi
            fi
        fi
    done

    [[ "${STOP_REQUESTED}" == "true" ]] && break
    wait "${CHILD_PID}" 2>/dev/null || true
    EXIT_CODE=$?

    if [[ "${WAS_EVER_HEALTHY}" == "false" ]]; then
        FAIL_STREAK=$((FAIL_STREAK + 1))
        if [[ $((FAIL_STREAK % 3)) -eq 0 ]]; then
            flip_protocol
        fi
        # Capped exponential backoff (2 -> 4 -> 8 -> 15s max — never sleeps for hours!)
        BACKOFF_SEC=$((BACKOFF_SEC * 2))
        [[ "${BACKOFF_SEC}" -gt 15 ]] && BACKOFF_SEC=15
    else
        FAIL_STREAK=1
        BACKOFF_SEC=3
    fi

    log "cloudflared exited (code=${EXIT_CODE}, streak=${FAIL_STREAK}). Respawning in ${BACKOFF_SEC}s..."
    sleep "${BACKOFF_SEC}" &
    wait $! 2>/dev/null || true
done
