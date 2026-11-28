# DCMS Platform & Observability (`server/`)

This directory acts as your standalone **Developer / Platform & DevControl Hub** (`cdms_devcontrol`) covering **both** the Frontend and Backend across:
- **Access Control**: IP allow/block rules, user/role access locks, rate limiting, Cloudflare WAF, and UFW/Fail2Ban ([`control-plane/devcontrol.py`](control-plane/devcontrol.py), [`sql/control_plane.sql`](sql/control_plane.sql)).
- **Database Control**: Live table row counts, schema audit cron ([`db-backup-and-drift.yml`](.github/workflows/db-backup-and-drift.yml)), and `read_only_mode` / `maintenance_mode` switches.
- **Feature Flags**: Runtime module switches (`registration_enabled`, `lms_enabled`, `camps_enabled`, `fallin_enabled`, `events_enabled`, `profile_edit_enabled`, `maintenance_mode`, `read_only_mode`) without redeploying.
- **CI/CD**: [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml), [`observability-uptime.yml`](.github/workflows/observability-uptime.yml)
- **Logs, Traces & Observability**: OpenTelemetry OTLP -> Grafana Cloud Free now, or local Grafana + Loki + Tempo + Prometheus later.
- **Analytics & Speed Insights**: `@vercel/analytics` + `@vercel/speed-insights` on Vercel now + Core Web Vitals bridge `/api/telemetry/vitals` -> Prometheus/Grafana later.
- **Firewall & CDN**: Cloudflare Free WAF/Rate Limiting/CDN rules + ASP.NET Core `RateLimiter`/Security Headers + UFW/Fail2Ban/Caddy for single-server merge.

### DevControl Quick Commands (`control-plane/devcontrol.py`)

```bash
cd server
cp .env.example .env  # Set DEVCONTROL_API_URL + DEVCONTROL_ADMIN_KEY

python3 control-plane/devcontrol.py status
python3 control-plane/devcontrol.py flags list
python3 control-plane/devcontrol.py flags set camps_enabled off
python3 control-plane/devcontrol.py db stats
python3 control-plane/devcontrol.py db read-only on
python3 control-plane/devcontrol.py db maintenance off
python3 control-plane/devcontrol.py access add ip_block 203.0.113.5 --reason "Abuse"
```

---

## Local Testing Setup (Before Deploying Online)

Make the helper executable (`chmod +x local-test.sh`) and pick either mode:

### Mode A — Hybrid Local Dev (`dotnet run` + `npm run dev` + Local Grafana/OTel)
Great when actively coding the frontend or C# API and testing live logs, traces, metrics, and Web Vitals locally:

```bash
cd server
cp .env.example .env   # Optional: set DEVCONTROL_ADMIN_KEY matching backend .env
./local-test.sh obs-up
```

Then ensure `backend-dotnet/CadetManagementSystem.Api/.env` has:
```env
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
DEVCONTROL_ADMIN_KEY=change-me-strong-devcontrol-key
```
Run `dotnet run` (`http://localhost:5000`) and `npm run dev` (`http://localhost:5173`), then verify everything works:
```bash
./local-test.sh smoke http://localhost:5000
```
Open Grafana at `http://localhost:3001` (`admin` / `change-me-grafana-password`) -> **DCMS — Full Stack Observability & Web Vitals**, or Prometheus at `http://localhost:9090`. Stop anytime with `./local-test.sh obs-down`.

### Mode B — App-Only or Full Merged Stack Local Test (`http://localhost:8080`)
Tests the exact production reverse proxy, SPA routing, asset caching headers, rate limits, and (optionally) full observability on `http://localhost:8080` (non-root port, no TLS certs needed):

```bash
cd server
# App + Caddy only (fastest, avoids pulling Grafana/Tempo/Loki):
./local-test.sh app-up
./local-test.sh smoke http://localhost:8080

# Or full App + Observability (pulls images sequentially to avoid Docker Hub timeouts):
./local-test.sh stack-up
./local-test.sh smoke http://localhost:8080
```

---

## Using `server/` as a Separate Repo Right Now (Free Tier)

Right now you are running:
- **Frontend (`frontend/`)** on **Vercel Free**
- **Backend (`backend-dotnet/`)** on **Render Free** (`render.yaml` + `docker/backend.Dockerfile`)
- **Database/Auth/Storage** on **Supabase Free**

You can copy `server/` into its own Git repository (e.g. `dcms-infra`) without breaking either deploy:
1. Copy `server/.github/workflows/` to `.github/workflows/` of your separate repo (or app repo).
2. Configure GitHub Repository Secrets/Variables:
   - Secrets: `RENDER_DEPLOY_HOOK_URL`, `VERCEL_DEPLOY_HOOK_URL`
   - Variables: `PUBLIC_FRONTEND_URL`, `PUBLIC_BACKEND_URL`
3. Connect **Grafana Cloud Free** (10k metrics, 50GB logs, 50GB traces/month free):
   - In Render environment variables, set:
     - `OTEL_EXPORTER_OTLP_ENDPOINT` = Grafana Cloud OTLP URL (`https://otlp-gateway-...grafana.net/otlp`)
     - `OTEL_EXPORTER_OTLP_HEADERS` = `Authorization=Basic <base64(instanceId:token)>`
     - `ALLOWED_ORIGINS` = `https://your-app.vercel.app`
4. Configure **Cloudflare Free** CDN & WAF using [`cdn-firewall/cloudflare-setup.md`](cdn-firewall/cloudflare-setup.md).

---

## Merging Everything onto Your Own Server Later

Once you get a Linux VPS/dedicated server, merge Frontend + Backend + Observability into one machine with zero code rewrites:

```bash
cd server
cp .env.example .env
# Fill SUPABASE_URL, keys, DOMAIN_NAME, and GRAFANA_ADMIN_PASSWORD

# Optional: configure host firewall
sudo ./firewall/ufw-setup.sh

# Launch Frontend (Nginx) + Backend (.NET 8) + Caddy HTTPS + Grafana/Loki/Tempo/Prometheus/OTel
docker compose -f docker-compose.yml -f docker-compose.observability.yml up -d --build
```

Access Grafana privately via SSH tunnel (`ssh -L 3001:127.0.0.1:3001 user@your-server`) -> `http://localhost:3001` (pre-loaded **DCMS — Full Stack Observability & Web Vitals** dashboard).

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/MERGE_RUNBOOK.md`](docs/MERGE_RUNBOOK.md) for diagrams and checklists.
