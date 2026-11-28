# Backup: Grafana + Prometheus + Loki + Tempo + OpenTelemetry Collector Stack

This folder preserves the original third-party Grafana/Prometheus/Loki/Tempo observability setup as a backup while `server/` (`cdms_devcontrol`) now runs our custom built-in **DCMS DevControl Web System** (`devcontrol-app/`).

To run this backup Grafana stack locally at any time:
```bash
cd server/backup-grafana-stack
docker compose -f docker-compose.observability.yml -f docker-compose.observability.local.yml up -d
```
