# DCMS DevControl Platform (`cdms_devcontrol`)

Custom all-in-one **Observability, Speed Insights, Logs, Traces, Feature Flags, Access/Firewall Control, Database Control & CDN/CI Hub** built specifically for the Cadet Management System.

> The previous Grafana + Prometheus + Loki + Tempo stack is preserved untouched as a backup inside [`backup-grafana-stack/`](backup-grafana-stack/).

---

## Quick Start (Custom DevControl Web Center — Easy Browser UI!)

No Grafana queries or complex dashboards needed — manage everything from **our own custom web interface** at **`http://localhost:3002`**:

### Option A — Custom DCMS DevControl + Unified App (`:8080` + `:3002`)
```bash
cd server
./local-test.sh stack-up
./local-test.sh smoke http://localhost:8080
```
- **Web App + API**: `http://localhost:8080`
- **DCMS DevControl Web UI**: `http://localhost:3002` (3-factor login: **Username + Password + Secret Key**)

### Option B — Instant Python UI alongside `dotnet run` (`:5000`) & `npm run dev` (`:5173`)
```bash
cd server
# Ensure DEVCONTROL_API_URL=http://localhost:5000 in server/.env
./local-test.sh ui
```

### Option C — Run the Previous Grafana Stack OR Run BOTH at the Same Time
You can run **ONLY** Custom DevControl (`:3002`), **ONLY** the previous Grafana/Prometheus/Loki/Tempo stack (`:3001` / `:9090`), or **BOTH simultaneously** and switch freely:

```bash
cd server

# Switch to previous Grafana + Prometheus + Loki + Tempo only:
./local-test.sh grafana-up     # Grafana :3001 | Prometheus :9090
./local-test.sh grafana-down

# Run BOTH Custom DevControl (:3002) AND Grafana (:3001) + Prometheus (:9090) together:
./local-test.sh both-up
./local-test.sh both-down
```

*(Full previous observability configs remain preserved inside [`backup-grafana-stack/`](backup-grafana-stack/).)*

---

## What You Can Control Inside the Web UI (`http://localhost:3002`)

1. **Overview & Health**: Live total requests, average latency chart, 4xx/5xx error counts, Supabase reachability, memory usage, and automatic 30s uptime checks.
2. **CDMS Users & Access Control**: List, search, inspect full details, **Add** (Cadet/ANO/Unit Staff/Officer/Group Staff), **Modify** (including password reset & approval), **Suspend/Unblock** (immediately blocks login & active sessions), and **Delete** CDMS users.
3. **Speed Insights & Analytics**: Real browser Core Web Vitals (`LCP`, `FCP`, `CLS`, `INP`, `TTFB`) + per-endpoint traffic & latency breakdown.
4. **Logs Explorer (Console Logs View + HTTP Table View)**: Live terminal stream showing real-time application console logs, runtime errors/stacktraces, HTTP status codes, and client **Device / Browser / OS** (`User-Agent`) info, plus clickable `Trace ID` links.
5. **Events**: Chronological operational timeline tracking deploys, uptime state changes, feature flag toggles, firewall/user rule changes, and admin security/lockout events.
6. **Distributed Traces**: Built-in OTLP/HTTP trace receiver (`POST /v1/traces`) storing request spans into SQLite (`devcontrol.db`).
7. **Feature Flags**: One-click switches for `maintenance_mode`, `read_only_mode`, `registration_enabled`, `lms_enabled`, `camps_enabled`, `fallin_enabled`, `events_enabled`, `profile_edit_enabled`, plus custom flags.
8. **Firewall & IP Rules**: Block/allow IPs, users, or roles, flush backend policy cache, and track rate-limited requests.
9. **Database Control**: Live row counts across all core Supabase tables, safe `read_only_mode` freeze button, and one-click SQL copy if `sql/control_plane.sql` hasn't been executed in Supabase yet.
10. **Grafana Stack (Backup View Switcher)**: One-click topbar switch checking live Grafana (`:3001`) / Prometheus (`:9090`) status and embedding Grafana inside the UI when running `./local-test.sh both-up` or `./local-test.sh grafana-up`.
11. **Admin Security, Recovery & Keys (3-Factor Protection)**: Requires **Username + Password + Secret Key** (PBKDF2-SHA256 hashed, 5-attempt / 15-min IP lockout). Includes **Forgot Credentials** browser recovery using a saved One-Time Recovery Code (`dcms_rec_...`) or server `DEVCONTROL_ADMIN_KEY`, plus `--reset-from-env` / `--rotate-key` CLI recovery.
12. **CDN, Edge Audit & CI/CD**: Live security header & CDN cache audit against both Frontend & Backend URLs, plus Render/Vercel deploy hook triggers.

---

## CLI Option (`control-plane/devcontrol.py`)

Prefer terminal automation? All Feature Flag, Access, and DB controls also work via CLI:
```bash
python3 control-plane/devcontrol.py status
python3 control-plane/devcontrol.py flags set camps_enabled off
python3 control-plane/devcontrol.py db stats
python3 control-plane/devcontrol.py access add ip_block 203.0.113.5 --reason "Abuse"
```

---

## Free Tier & Single-Server Merge Docs

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- [`docs/MERGE_RUNBOOK.md`](docs/MERGE_RUNBOOK.md)
- [`cdn-firewall/cloudflare-setup.md`](cdn-firewall/cloudflare-setup.md)
