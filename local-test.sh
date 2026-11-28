#!/usr/bin/env bash
set -euo pipefail

# Local Runner & Smoke-Testing Helper for `server/` (cdms_devcontrol)
# Modes:
#   ./local-test.sh ui         -> Run our custom DevControl Web UI locally on :3002 (no Docker needed)
#   ./local-test.sh stack-up   -> Run Frontend + Backend + Caddy (:8080) + DevControl UI (:3002)
#   ./local-test.sh stack-down -> Stop Docker stack
#   ./local-test.sh smoke      -> Test live API, security headers, Web Vitals, DevControl API & UI

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"

if [[ ! -f .env ]]; then
  echo "[INFO] .env not found in server/ — creating from .env.example..."
  cp .env.example .env
fi

set -a
# shellcheck disable=SC1091
source .env
set +a

CMD="${1:-help}"
TARGET_URL="${2:-http://localhost:8080}"

pull_image_retry() {
  local img="$1"
  if docker image inspect "${img}" >/dev/null 2>&1; then
    echo "[PULL] Cached: ${img}"
    return 0
  fi
  for attempt in 1 2 3; do
    echo "[PULL] (${attempt}/3) ${img}..."
    if docker pull "${img}"; then
      return 0
    fi
    sleep 2
  done
  return 1
}

case "${CMD}" in
  ui)
    echo "[LOCAL] Launching DCMS DevControl Web UI at http://localhost:3002 (Ctrl+C to stop)..."
    echo "        Target Backend: ${DEVCONTROL_API_URL:-http://localhost:5000}"
    mkdir -p .local-data
    exec python3 devcontrol-app/server.py
    ;;

  stack-up|app-up)
    echo "[LOCAL] Starting App (:8080) + Custom DCMS DevControl Center (:3002)..."
    mkdir -p .local-data/caddy-data .local-data/caddy-config .local-data/devcontrol
    chmod 777 .local-data/caddy-data .local-data/caddy-config .local-data/devcontrol 2>/dev/null || true
    pull_image_retry "caddy:2.8-alpine" || true
    pull_image_retry "python:3.12-alpine" || true
    docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
    echo ""
    echo "Unified App + API:       http://localhost:8080"
    echo "DCMS DevControl Center:  http://localhost:3002  (Unlock with DEVCONTROL_ADMIN_KEY from server/.env)"
    ;;

  stack-down|app-down)
    docker compose -f docker-compose.yml -f docker-compose.local.yml down
    ;;

  logs)
    docker compose -f docker-compose.yml -f docker-compose.local.yml logs -f --tail=100
    ;;

  smoke)
    echo "[SMOKE] Testing ${TARGET_URL}..."
    echo "1) GET /health:"
    curl -fsS "${TARGET_URL}/health" && echo ""
    echo "2) GET /health/ready:"
    curl -sS "${TARGET_URL}/health/ready" && echo ""
    echo "3) GET /api/feature-flags:"
    curl -fsS "${TARGET_URL}/api/feature-flags" && echo ""
    echo "4) GET /api/captcha:"
    curl -fsS -o /dev/null -w "status=%{http_code}\n" "${TARGET_URL}/api/captcha"
    echo "5) Security & Trace headers:"
    curl -sSI "${TARGET_URL}/health/ready" | grep -iE "x-request-id|x-trace-id|x-content-type-options|x-frame-options|referrer-policy" || true
    echo "6) POST /api/telemetry/vitals:"
    curl -fsS -X POST "${TARGET_URL}/api/telemetry/vitals" \
      -H "Content-Type: application/json" \
      -d '{"name":"LCP","value":1234,"rating":"good","path":"/login"}' && echo ""
    echo "7) DevControl UI health (http://localhost:3002/health):"
    curl -fsS http://localhost:3002/health && echo ""
    if [[ -n "${DEVCONTROL_ADMIN_KEY:-}" ]]; then
      echo "8) DevControl API metrics-summary:"
      curl -fsS -H "X-DevControl-Key: ${DEVCONTROL_ADMIN_KEY}" "${TARGET_URL}/api/devcontrol/metrics-summary" | head -c 300 && echo ""
    fi
    echo "[SMOKE DONE]"
    ;;

  *)
    cat <<'USAGE'
Usage: ./local-test.sh <command> [url]

Commands:
  ui           Run our custom DevControl Web Center on http://localhost:3002 (no Docker needed)
  stack-up     Start Frontend + Backend + Caddy (:8080) + Custom DevControl Web Center (:3002)
  stack-down   Stop Docker containers
  logs         Tail container logs
  smoke [url]  Verify API health, CAPTCHA, feature flags, Web Vitals & DevControl UI (:3002)
               (defaults to http://localhost:8080; pass http://localhost:5000 for bare-metal backend)
USAGE
    ;;
esac
