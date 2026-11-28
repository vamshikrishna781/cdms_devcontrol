# Backup: Grafana + Prometheus + Loki + Tempo + OpenTelemetry Collector Stack

This folder preserves the original Grafana / Prometheus / Loki / Tempo observability stack so you can run it alone, switch back to it, or run it **side-by-side** with our custom **DCMS DevControl Web UI** (`:3002`).

## How to Run (from `server/`)

### Run Previous Grafana Stack Only (`:3001` Grafana + `:9090` Prometheus)
```bash
cd server
./local-test.sh grafana-up
# Stop:
./local-test.sh grafana-down
```

### Run BOTH Custom DevControl (`:3002`) AND Grafana (`:3001`) at the Same Time
```bash
cd server
./local-test.sh both-up
# Stop all:
./local-test.sh both-down
```

Or run Docker Compose directly from `server/`:
```bash
cd server
docker compose \
  -f backup-grafana-stack/docker-compose.observability.yml \
  -f backup-grafana-stack/docker-compose.observability.local.yml \
  up -d
```
