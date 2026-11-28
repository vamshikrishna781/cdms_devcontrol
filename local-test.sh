#!/usr/bin/env bash
set -euo pipefail

# Local Development & Smoke-Testing Helper for `server/` (cdms_devcontrol)
# Supports:
#   1. Hybrid local dev (`dotnet run` + `npm run dev` + Docker Grafana/Prometheus/Loki/Tempo/OTel)
#   2. Full merged Docker stack (`http://localhost:8080`)
#   3. Live endpoint, security header, Web Vitals & DevControl smoke verification

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"

if [[ ! -f .env ]]; then
  echo "[INFO] .env not found in server/ — creating from .env.example for local testing..."
  cp .env.example .env
fi

set -a
# shellcheck disable=SC1091
source .env
set +a

CMD="${1:-help}"
TARGET_URL="${2:-http://localhost:5000}"

case "${CMD}" in
  obs-up)
    echo "[LOCAL] Starting local Observability stack (Grafana :3001, Prometheus :9090, OTel :4317/:4318, Loki, Tempo)..."
    docker compose -f docker-compose.observability.yml -f docker-compose.observability.local.yml up -d
    echo ""
    echo "Grafana:    http://localhost:3001  (user: ${GRAFANA_ADMIN_USER:-admin})"
    echo "Prometheus: http://localhost:9090"
    echo "OTLP HTTP:  http://localhost:4318  (set OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 in backend .env)"
    ;;

  obs-down)
    docker compose -f docker-compose.observability.yml -f docker-compose.observability.local.yml down
    ;;

  stack-up)
    echo "[LOCAL] Building & starting full merged stack at http://localhost:8080 (+ Observability)..."
    docker compose -f docker-compose.yml -f docker-compose.observability.yml -f docker-compose.local.yml up -d --build
    echo ""
    echo "Unified App + API: http://localhost:8080"
    echo "Grafana Dashboard: http://localhost:3001"
    echo "Prometheus UI:     http://localhost:9090"
    ;;

  stack-down)
    docker compose -f docker-compose.yml -f docker-compose.observability.yml -f docker-compose.local.yml down
    ;;

  logs)
    docker compose -f docker-compose.yml -f docker-compose.observability.yml -f docker-compose.local.yml logs -f --tail=100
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
    echo "7) GET /metrics (first 20 lines):"
    if [[ -n "${METRICS_TOKEN:-}" ]]; then
      curl -fsS -H "X-Metrics-Token: ${METRICS_TOKEN}" "${TARGET_URL}/metrics" | head -n 20 || true
    else
      curl -fsS "${TARGET_URL}/metrics" | head -n 20 || true
    fi
    if [[ -n "${DEVCONTROL_ADMIN_KEY:-}" ]]; then
      echo "8) DevControl CLI status:"
      DEVCONTROL_API_URL="${TARGET_URL}" python3 control-plane/devcontrol.py status | head -n 25
    else
      echo "8) Skipped DevControl CLI check (set DEVCONTROL_ADMIN_KEY in server/.env)"
    fi
    echo "[SMOKE DONE]"
    ;;

  *)
    cat <<'USAGE'
Usage: ./local-test.sh <command> [url]

Commands:
  obs-up       Start local Grafana/Prometheus/Loki/Tempo/OTel for bare-metal `dotnet run` + `npm run dev`
  obs-down     Stop local observability containers
  stack-up     Build & start full merged Frontend+Backend+Caddy+Observability at http://localhost:8080
  stack-down   Stop full merged local stack
  logs         Tail logs for full local stack
  smoke [url]  Run live health, feature-flag, security-header, Web Vitals, metrics & DevControl checks
               (defaults to http://localhost:5000; pass http://localhost:8080 for merged stack)
USAGE
    ;;
esac
