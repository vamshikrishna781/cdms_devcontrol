# Cloudflare Free CDN, Firewall (WAF) & DNS Setup

Use Cloudflare Free in front of **both** your Vercel Frontend and Render Backend API (`app.yourdomain.com` + `api.yourdomain.com`) now on the Free Tier — and keep the exact same edge firewall & CDN when you later point DNS to your single dedicated server.

## 1. DNS Records (Cloudflare Proxied — Orange Cloud)

| Type | Name | Target | Proxy Status |
|------|------|--------|--------------|
| `CNAME` | `@` or `app` | `cname.vercel-dns.com` | Proxied (Orange) — *Use DNS-only briefly during initial Vercel SSL verify if prompted, then enable Proxy* |
| `CNAME` | `api` | `dcms-backend-api.onrender.com` | Proxied (Orange) |

- **SSL/TLS Encryption Mode**: `Full (strict)`
- **Always Use HTTPS**: `On`
- **Minimum TLS Version**: `TLS 1.2`

## 2. Free CDN & Speed Optimization

- **Auto Minify / Compression**: Brotli enabled (`Speed -> Optimization`).
- **Cache Rules (Free tier gives 10 rules)**:
  1. `api.yourdomain.com/api/*` and `/health*` -> **Bypass Cache** (never cache authenticated API responses or CAPTCHAs).
  2. `app.yourdomain.com/assets/*` -> **Eligible for Cache**, Edge TTL `1 month`, Browser TTL `Respect Existing Headers` (Vercel sets `immutable`).
- **Cloudflare Web Analytics**: Optional free JS snippet (works even if you move off Vercel later!).

## 3. Free WAF & Rate Limiting Firewall

Configure under **Security -> WAF** (Free tier includes 5 Custom Rules + 1 Rate Limiting Rule):

1. **Block Known Bad Bots / Scanner Probes** (Custom Rule):
   - Expression: `(http.user_agent contains "sqlmap") or (http.user_agent contains "nikto") or (http.request.uri.path contains ".env") or (http.request.uri.path contains "wp-login")`
   - Action: `Block`
2. **Protect Internal Metrics Endpoint** (Custom Rule):
   - Expression: `(http.host eq "api.yourdomain.com" and http.request.uri.path eq "/metrics" and not http.request.headers["x-metrics-token"][0] ne "")`
   - Action: `Managed Challenge` or `Block` (backend also enforces `METRICS_TOKEN`).
3. **Auth Brute-Force Rate Limiting Rule** (1 free rate-limit rule included):
   - Expression: `(http.host eq "api.yourdomain.com" and (starts_with(http.request.uri.path, "/api/login") or starts_with(http.request.uri.path, "/api/forgot-password") or starts_with(http.request.uri.path, "/api/captcha")))`
   - Threshold: `15 requests per 10 seconds` (or `20 per minute`) -> Action: `Block` for `60 seconds`.

> Note: Backend `TelemetryAndSecurityExtensions.cs` reads `CF-Connecting-IP` automatically so ASP.NET Core per-IP rate limiting and audit logs see real visitor IPs behind Cloudflare and Render proxies.
