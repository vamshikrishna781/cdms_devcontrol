# Runbook: Splitting `server/` Now & Merging onto One Server Later

## A. Keep `server/` in a Separate Repo Right Now

If you want `server/` in its own GitHub repository (e.g. `dcms-infra`):
1. Keep app changes (`backend-dotnet/`, `frontend/`) in your application repo (`cadet-management-system`).
2. Push `server/` contents to your `dcms-infra` repo (moving `.github/workflows/*.yml` to the root `.github/workflows/` of `dcms-infra` or your app repo so GitHub Actions executes them).
3. In Render, point the Web Service to your app repo using `backend-dotnet` + `docker/backend.Dockerfile` (or copy `backend.Dockerfile` into root `Dockerfile`).
4. In Vercel, set Root Directory to `frontend` — Vercel automatically picks up `vercel.json` headers and `@vercel/analytics` + `@vercel/speed-insights`.

## B. Merging Frontend, Backend & Observability onto Your Own Server

When your dedicated VPS/server is ready:

1. **Merge directories into one repository** (or clone both onto the server so `frontend/`, `backend-dotnet/`, and `server/` sit side-by-side as they do here).
2. **Switch Frontend API URL to same-origin**:
   - Set `VITE_API_BASE_URL=` (empty string) in `server/.env`.
   - `frontend.conf` & `Caddyfile` automatically route `/api/*` to `backend:5000` over the internal Docker bridge — eliminating cross-origin preflight requests and CORS headaches!
3. **Provision host firewall**:
   ```bash
   sudo ./server/firewall/ufw-setup.sh
   ```
4. **Boot the merged stack + full observability**:
   ```bash
   cd server
   cp .env.example .env
   # Edit .env with Supabase creds, DOMAIN_NAME, and strong passwords
   docker compose -f docker-compose.yml -f docker-compose.observability.yml up -d --build
   ```
5. **Point DNS**:
   - Update your Cloudflare DNS `A` record for `app.yourdomain.com` to your new server IP (`Proxied`).
   - Retire Render Web Service once `/health/ready` on `https://app.yourdomain.com/health/ready` returns `healthy`.
