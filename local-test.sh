#!/usr/bin/env bash
set -euo pipefail

# Unified Local Test Runner for `server/` (cdms_devcontrol)
# Lets you run:
#   - Custom DCMS DevControl (:3002) + App (:8080)       -> `./local-test.sh stack-up`
#   - Previous Grafana/Prometheus/Loki/Tempo (:3001/9090) -> `./local-test.sh grafana-up`
#   - BOTH Custom DevControl AND Grafana at the same time -> `./local-test.sh both-up`
#   - Native Python Custom UI alongside `dotnet run`       -> `./local-test.sh ui`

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

prep_local_dirs() {
  mkdir -p .local-data/caddy-data .local-data/caddy-config .local-data/devcontrol \
           .local-data/prometheus .local-data/loki .local-data/tempo .local-data/grafana
  chmod 777 .local-data/caddy-data .local-data/caddy-config .local-data/devcontrol \
            .local-data/prometheus .local-data/loki .local-data/tempo .local-data/grafana 2>/dev/null || true
}

pull_grafana_images() {
  for img in \
    "prom/prometheus:v2.55.1" \
    "grafana/loki:3.3.0" \
    "grafana/tempo:2.6.1" \
    "otel/opentelemetry-collector-contrib:0.114.0" \
    "grafana/grafana:11.3.1"; do
    pull_image_retry "${img}" || return 1
  done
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
    prep_local_dirs
    pull_image_retry "caddy:2.8-alpine" || true
    pull_image_retry "python:3.12-alpine" || true
    docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
    echo ""
    echo "Unified App + API:       http://localhost:8080"
    echo "DCMS DevControl Center:  http://localhost:3002"
    ;;

  stack-down|app-down)
    docker compose -f docker-compose.yml -f docker-compose.local.yml down
    ;;

  grafana-up)
    echo "[LOCAL] Starting Previous Grafana (:3001) + Prometheus (:9090) + Loki + Tempo..."
    prep_local_dirs
    pull_grafana_images
    docker compose -f backup-grafana-stack/docker-compose.observability.yml -f backup-grafana-stack/docker-compose.observability.local.yml up -d
    echo ""
    echo "Grafana Dashboard:  http://localhost:3001"
    echo "Prometheus UI:      http://localhost:9090"
    ;;

  grafana-down)
    docker compose -f backup-grafana-stack/docker-compose.observability.yml -f backup-grafana-stack/docker-compose.observability.local.yml down
    ;;

  both-up)
    echo "[LOCAL] Starting BOTH App (:8080) + Custom DevControl (:3002) + Grafana (:3001) + Prometheus (:9090)..."
    prep_local_dirs
    pull_image_retry "caddy:2.8-alpine" || true
    pull_image_retry "python:3.12-alpine" || true
    pull_grafana_images
    docker compose \
      -f docker-compose.yml \
      -f docker-compose.local.yml \
      -f backup-grafana-stack/docker-compose.observability.yml \
      -f backup-grafana-stack/docker-compose.observability.local.yml \
      up -d --build
    echo ""
    echo "Unified App + API:       http://localhost:8080"
    echo "DCMS DevControl Center:  http://localhost:3002"
    echo "Grafana (Backup Stack):  http://localhost:3001"
    echo "Prometheus UI:           http://localhost:9090"
    ;;

  both-down)
    docker compose \
      -f docker-compose.yml \
      -f docker-compose.local.yml \
      -f backup-grafana-stack/docker-compose.observability.yml \
      -f backup-grafana-stack/docker-compose.observability.local.yml \
      down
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
      echo "8) DevControl API console-logs & metrics:"
      curl -fsS -H "X-DevControl-Key: ${DEVCONTROL_ADMIN_KEY}" "${TARGET_URL}/api/devcontrol/console-logs?limit=3" | head -c 260 && echo ""
    fi
    echo "[SMOKE DONE]"
    ;;

  *)
    cat <<'USAGE'
Usage: ./local-test.sh <command> [url]

Commands:
  ui             Run Custom DevControl Web UI locally on :3002 (no Docker needed)
  stack-up       Start App (:8080) + Custom DevControl Web UI (:3002)
  stack-down     Stop stack-up containers
  grafana-up     Start Previous Grafana (:3001) + Prometheus (:9090) + Loki + Tempo
  grafana-down   Stop Grafana stack containers
  both-up        Run BOTH Custom DevControl (:3002) AND Grafana (:3001) at the same time
  both-down      Stop all containers from both stacks
  logs           Tail container logs
  smoke [url]    Verify API health, CAPTCHA, feature flags, Web Vitals & DevControl UI (:3002)
USAGE
    ;;
esac
