# DCMS Dual-Stage Platform Architecture

## Stage 1 — Current Free-Tier Split Deployment

```mermaid
flowchart LR
    User[Cadet / ANO / CO Browser] --> CF[Cloudflare Free CDN + WAF + Rate Limit]
    CF -->|Static SPA + Edge Cache| Vercel[Vercel Free - React SPA + Analytics + Speed Insights]
    CF -->|HTTPS /api/* + Security Headers| Render[Render Free - .NET 8 Docker API + RateLimiter]
    Render -->|Auth / PostgREST / Storage| Supabase[(Supabase Free)]
    Render -->|OTLP Traces / Metrics| GrafanaCloud[Grafana Cloud Free - Logs, Traces, Metrics]
    Vercel -->|Web Vitals Bridge| Render
    GHA[GitHub Actions CI & Uptime Cron] -->|Build + Security Audit + Keep-Alive| Vercel
    GHA -->|Build + /health Probe| Render
```

## Stage 2 — Future Merged Single-Server Deployment

```mermaid
flowchart LR
    User[Users] --> CF[Cloudflare Free CDN + WAF]
    CF -->|HTTPS 443| UFW[Host UFW + Fail2Ban]
    UFW --> Caddy[Caddy Reverse Proxy + Auto TLS + Cache Headers]
    Caddy -->|Static + SPA| Nginx[Frontend Container - Nginx]
    Caddy -->|/api/*| API[Backend Container - .NET 8 API]
    API --> Supabase[(Supabase or Self-Hosted Postgres)]
    API -->|OTLP :4318| OTel[OpenTelemetry Collector]
    OTel --> Tempo[Tempo Traces]
    OTel --> Loki[Loki Logs]
    API -->|/metrics| Prom[Prometheus]
    OTel --> Prom
    Prom --> Grafana[Grafana Dashboard :3001 localhost]
    Loki --> Grafana
    Tempo --> Grafana
```

## Feature Ownership Matrix

| Capability | Stage 1 (Vercel + Render + Supabase Free) | Stage 2 (Merged Single Server) |
|---|---|---|
| **CI/CD** | GitHub Actions (`ci-cd.yml`) + Vercel/Render auto-deploy | GitHub Actions (`ci-cd.yml`) + Docker Compose pull/build |
| **Logs** | Render JSON stdout logs + structured `RequestId`/`TraceId` | Docker stdout -> OTel Collector -> **Loki** |
| **Traces** | `.NET ActivitySource` -> OTLP HTTP JSON -> **Grafana Cloud Free** | `.NET ActivitySource` -> OTel Collector -> **Tempo** |
| **Metrics & Observability** | `/metrics` + `/health/ready` + Uptime cron (`observability-uptime.yml`) | **Prometheus** + **Grafana** (`dcms-overview.json`) |
| **Analytics & Speed Insights** | `@vercel/analytics` + `@vercel/speed-insights` | `telemetry.js` -> `/api/telemetry/vitals` -> Prometheus/Grafana |
| **CDN** | Vercel Edge Network + Cloudflare Free CDN | Cloudflare Free CDN + Caddy/Nginx `immutable` asset caching |
| **Firewall** | Cloudflare WAF + `.NET RateLimiter` (`RATE_LIMIT_AUTH_PER_MIN`) | Cloudflare WAF + **UFW** + **Fail2Ban** + Caddy + `.NET RateLimiter` |
