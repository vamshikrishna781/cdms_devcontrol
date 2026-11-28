#!/usr/bin/env bash
set -euo pipefail

# Local Development & Smoke-Testing Helper for `server/` (cdms_devcontrol)
# Supports:
#   1. `app-up`    -> Frontend + Backend + Caddy on http://localhost:8080 (no heavy Grafana pulls)
#   2. `obs-up`    -> Observability stack (Grafana :3001, Prometheus :9090, Loki, Tempo, OTel)
#   3. `stack-up`  -> Full merged stack (app-up + obs-up) on http://localhost:8080
#   4. `smoke`     -> Live health, feature-flag, headers, Web Vitals, metrics & DevControl checks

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
  echo "[WARN] Could not pull ${img} (Docker Hub network/IPv6 timeout)."
  return 1
}

pull_obs_images() {
  local failed=0
  for img in \
    "prom/prometheus:v2.55.1" \
    "grafana/loki:3.3.0" \
    "grafana/tempo:2.6.1" \
    "otel/opentelemetry-collector-contrib:0.114.0" \
    "grafana/grafana:11.3.1"; do
    pull_image_retry "${img}" || failed=1
  done
  if [[ "${failed}" -eq 1 ]]; then
    echo ""
    echo "[TIP] Docker Hub timed out over IPv6/DNS. Try:"
    echo "      1) Disable IPv6 temporarily if Docker Hub IPv6 stalls: sudo sysctl -w net.ipv6.conf.all.disable_ipv6=1"
    echo "      2) Or test app without Grafana/Tempo pulls using: ./local-test.sh app-up"
    echo "      3) Or run native bare-metal: 'dotnet run' (:5000) + 'npm run dev' (:5173)"
    exit 1
  fi
}

case "${CMD}" in
  app-up)
    echo "[LOCAL] Starting Caddy + Nginx Frontend + .NET 8 Backend on http://localhost:8080..."
    mkdir -p .local-data/{caddy-data,caddy-config}
    pull_image_retry "caddy:2.8-alpine" || true
    docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
    echo "Unified App + API: http://localhost:8080"
    ;;

  app-down)
    docker compose -f docker-compose.yml -f docker-compose.local.yml down
    ;;

  obs-up)
    echo "[LOCAL] Pulling & starting local Observability stack sequentially..."
    mkdir -p .local-data/{prometheus,loki,tempo,grafana}
    chmod -R 777 .local-data
    pull_obs_images
    docker compose -f docker-compose.observability.yml -f docker-compose.observability.local.yml up -d
    echo ""
    echo "Grafana:    http://localhost:3001  (user: ${GRAFANA_ADMIN_USER:-admin})"
    echo "Prometheus: http://localhost:9090"
    echo "OTLP HTTP:  http://localhost:4318"
    ;;

  obs-down)
    docker compose -f docker-compose.observability.yml -f docker-compose.observability.local.yml down
    ;;

  stack-up)
    echo "[LOCAL] Pulling images sequentially & starting full merged stack at http://localhost:8080..."
    mkdir -p .local-data/{prometheus,loki,tempo,grafana,caddy-data,caddy-config}
    chmod -R 777 .local-data
    pull_image_retry "caddy:2.8-alpine" || true
    pull_obs_images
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
    health_body="$(curl -sS "${TARGET_URL}/health" || true)"
    echo "${health_body}"

    ready_code="$(curl -sS -o /tmp/dcms_ready.out -w "%{http_code}" "${TARGET_URL}/health/ready" || echo "000")"
    echo "2) GET /health/ready (HTTP ${ready_code}):"
    cat /tmp/dcms_ready.out || true
    echo ""

    if [[ "${health_body}" == "Awake" && "${ready_code}" == "404" ]]; then
      echo ""
      echo "[ERROR] ${TARGET_URL} is serving an OLD backend process compiled before the observability/DevControl update."
      echo "        Restart 'dotnet run' inside backend-dotnet/CadetManagementSystem.Api/ and run smoke again!"
      exit 1
    fi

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
  app-up       Start ONLY Caddy + Nginx Frontend + .NET 8 Backend at http://localhost:8080
  app-down     Stop app-up containers
  obs-up       Pull sequentially & start local Grafana/Prometheus/Loki/Tempo/OTel for `dotnet run`
  obs-down     Stop local observability containers
  stack-up     Pull sequentially & start full merged app + observability stack at http://localhost:8080
  stack-down   Stop full merged local stack
  logs         Tail logs for full local stack
  smoke [url]  Run live health, feature-flag, security-header, Web Vitals, metrics & DevControl checks
               (defaults to http://localhost:5000; pass http://localhost:8080 for Docker stack)
USAGE
    ;;
esac
