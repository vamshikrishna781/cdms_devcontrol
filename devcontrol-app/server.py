#!/usr/bin/env python3
"""
DCMS DevControl Server (`cdms_devcontrol`) — Self-Hosted Observability, Access,
Database, Events & Hardened 3-Factor Admin Control Plane.

Zero external pip dependencies (Python 3 stdlib + SQLite only).
"""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import secrets
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


APP_DIR = Path(__file__).resolve().parent
SERVER_ROOT = APP_DIR.parent
PUBLIC_DIR = APP_DIR / "public"


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v


load_dotenv(SERVER_ROOT / ".env")

PORT = int(os.getenv("DEVCONTROL_UI_PORT", "3002"))
BACKEND_API_URL = (
    os.getenv("DEVCONTROL_BACKEND_INTERNAL_URL")
    or os.getenv("DEVCONTROL_API_URL")
    or "http://localhost:5000"
).rstrip("/")
PUBLIC_BACKEND_URL = (
    os.getenv("PUBLIC_BACKEND_URL")
    or os.getenv("DEVCONTROL_API_URL")
    or BACKEND_API_URL
).rstrip("/")
PUBLIC_FRONTEND_URL = (
    os.getenv("PUBLIC_FRONTEND_URL")
    or os.getenv("ALLOWED_ORIGINS", "http://localhost:5173").split(",")[0].strip()
    or "http://localhost:8080"
).rstrip("/")

# Backend machine-to-machine key for calling /api/devcontrol/*
BACKEND_ADMIN_KEY = os.getenv("DEVCONTROL_ADMIN_KEY", "admin123").strip() or "admin123"
# Initial 3-factor UI admin defaults (can be rotated/changed inside Control Panel)
INIT_ADMIN_USER = os.getenv("DEVCONTROL_ADMIN_USER", "admin").strip() or "admin"
INIT_ADMIN_PASSWORD = (
    os.getenv("DEVCONTROL_ADMIN_PASSWORD")
    or os.getenv("GRAFANA_ADMIN_PASSWORD")
    or "admin123"
).strip() or "admin123"
INIT_SECRET_KEY = os.getenv("DEVCONTROL_UI_SECRET_KEY") or BACKEND_ADMIN_KEY

DB_PATH = Path(
    os.getenv("DEVCONTROL_DB_PATH") or str(SERVER_ROOT / ".local-data" / "devcontrol.db")
)
SESSION_HMAC_KEY = hashlib.sha256(
    f"dcms-session:{BACKEND_ADMIN_KEY}:{DB_PATH}".encode("utf-8")
).digest()

DB_LOCK = threading.Lock()
AUTH_LOCK = threading.Lock()
FAILED_LOGINS: dict[str, list[float]] = {}
MAX_FAILED_ATTEMPTS = 5
LOCKOUT_SECONDS = 900  # 15 minutes


def pbkdf2_hash(secret_value: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", secret_value.encode("utf-8"), salt, 260_000)
    return f"{salt.hex()}:{dk.hex()}"


def pbkdf2_verify(secret_value: str, stored_hash: str) -> bool:
    if not stored_hash or ":" not in stored_hash:
        return False
    salt_hex, dk_hex = stored_hash.split(":", 1)
    try:
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
    except ValueError:
        return False
    actual = hashlib.pbkdf2_hmac("sha256", secret_value.encode("utf-8"), salt, 260_000)
    return hmac.compare_digest(actual, expected)


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with DB_LOCK, sqlite3.connect(DB_PATH) as conn:
        conn.executescript(
            """
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS traces (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                trace_id TEXT NOT NULL,
                span_id TEXT NOT NULL,
                parent_span_id TEXT,
                name TEXT,
                http_method TEXT,
                http_route TEXT,
                http_status INTEGER,
                client_ip TEXT,
                duration_ms REAL,
                is_error INTEGER DEFAULT 0,
                attributes_json TEXT,
                start_time_utc TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_traces_start ON traces(start_time_utc DESC);
            CREATE INDEX IF NOT EXISTS idx_traces_tid ON traces(trace_id);

            CREATE TABLE IF NOT EXISTS metrics_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts_utc TEXT NOT NULL,
                total_requests INTEGER,
                error_4xx INTEGER,
                error_5xx INTEGER,
                avg_latency_ms REAL,
                rate_limited_total INTEGER,
                working_set_mb REAL,
                active_requests INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_metrics_ts ON metrics_history(ts_utc DESC);

            CREATE TABLE IF NOT EXISTS uptime_checks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts_utc TEXT NOT NULL,
                target TEXT NOT NULL,
                status_code INTEGER,
                latency_ms REAL,
                ok INTEGER NOT NULL,
                detail TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_uptime_ts ON uptime_checks(ts_utc DESC);

            CREATE TABLE IF NOT EXISTS system_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts_utc TEXT NOT NULL,
                category TEXT NOT NULL,
                severity TEXT NOT NULL,
                title TEXT NOT NULL,
                detail TEXT,
                actor TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_events_ts ON system_events(ts_utc DESC);

            CREATE TABLE IF NOT EXISTS visitor_devices (
                device_key TEXT PRIMARY KEY,
                ip TEXT NOT NULL,
                device_info TEXT NOT NULL,
                device_type TEXT NOT NULL,
                user_agent TEXT NOT NULL,
                first_seen_utc TEXT NOT NULL,
                last_seen_utc TEXT NOT NULL,
                total_requests INTEGER NOT NULL DEFAULT 0,
                error_4xx INTEGER NOT NULL DEFAULT 0,
                error_5xx INTEGER NOT NULL DEFAULT 0,
                failed_auth_count INTEGER NOT NULL DEFAULT 0,
                rate_limited_count INTEGER NOT NULL DEFAULT 0,
                blocked_count INTEGER NOT NULL DEFAULT 0,
                not_found_count INTEGER NOT NULL DEFAULT 0,
                suspicious_probe_hits INTEGER NOT NULL DEFAULT 0,
                recent_rpm INTEGER NOT NULL DEFAULT 0,
                is_suspicious INTEGER NOT NULL DEFAULT 0,
                risk_score INTEGER NOT NULL DEFAULT 0,
                risk_level TEXT NOT NULL DEFAULT 'NONE',
                reasons_json TEXT NOT NULL DEFAULT '[]',
                recent_paths_json TEXT NOT NULL DEFAULT '[]',
                last_user_id TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_visitors_last_seen ON visitor_devices(last_seen_utc DESC);

            CREATE TABLE IF NOT EXISTS admin_auth (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                username TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                secret_key_hash TEXT NOT NULL,
                secret_key_prefix TEXT NOT NULL,
                recovery_code_hash TEXT,
                recovery_code_prefix TEXT,
                key_version INTEGER NOT NULL DEFAULT 1,
                updated_at_utc TEXT NOT NULL
            );
            """
        )

        cols = {r[1] for r in conn.execute("PRAGMA table_info(admin_auth)").fetchall()}
        if "recovery_code_hash" not in cols:
            conn.execute("ALTER TABLE admin_auth ADD COLUMN recovery_code_hash TEXT")
        if "recovery_code_prefix" not in cols:
            conn.execute("ALTER TABLE admin_auth ADD COLUMN recovery_code_prefix TEXT")

        existing = conn.execute("SELECT id FROM admin_auth WHERE id = 1").fetchone()
        if existing is None:
            now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
            prefix = INIT_SECRET_KEY[:6] + "***" if len(INIT_SECRET_KEY) >= 6 else "***"
            conn.execute(
                """
                INSERT INTO admin_auth (id, username, password_hash, secret_key_hash, secret_key_prefix, key_version, updated_at_utc)
                VALUES (1, ?, ?, ?, ?, 1, ?)
                """,
                (
                    INIT_ADMIN_USER,
                    pbkdf2_hash(INIT_ADMIN_PASSWORD),
                    pbkdf2_hash(INIT_SECRET_KEY),
                    prefix,
                    now_iso,
                ),
            )
            conn.execute(
                "INSERT INTO system_events (ts_utc, category, severity, title, detail, actor) VALUES (?, ?, ?, ?, ?, ?)",
                (
                    now_iso,
                    "SYSTEM",
                    "INFO",
                    "DCMS DevControl initialized",
                    f"3-factor admin authentication armed for user '{INIT_ADMIN_USER}'",
                    "system",
                ),
            )
            conn.commit()


def db_query(sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    with DB_LOCK, sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(sql, params).fetchall()
        return [dict(r) for r in rows]


def db_execute(sql: str, params: tuple[Any, ...] = ()) -> None:
    with DB_LOCK, sqlite3.connect(DB_PATH) as conn:
        conn.execute(sql, params)
        conn.commit()


def record_event(category: str, severity: str, title: str, detail: str = "", actor: str = "system") -> None:
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    db_execute(
        "INSERT INTO system_events (ts_utc, category, severity, title, detail, actor) VALUES (?, ?, ?, ?, ?, ?)",
        (now_iso, category.upper(), severity.upper(), title, detail, actor),
    )
    db_execute(
        "DELETE FROM system_events WHERE id NOT IN (SELECT id FROM system_events ORDER BY id DESC LIMIT 1000)"
    )


def get_admin_record() -> dict[str, Any]:
    rows = db_query("SELECT * FROM admin_auth WHERE id = 1")
    if not rows:
        raise RuntimeError("admin_auth missing")
    return rows[0]


def sign_token(username: str, key_version: int) -> str:
    ts = int(time.time())
    payload = f"{ts}:{key_version}:{username}"
    sig = hmac.new(SESSION_HMAC_KEY, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def verify_token(token: str | None) -> tuple[bool, str | None]:
    if not token or token.count(":") != 3:
        return False, None
    ts_str, ver_str, username, sig = token.split(":", 3)
    if not (ts_str.isdigit() and ver_str.isdigit()):
        return False, None
    payload = f"{ts_str}:{ver_str}:{username}"
    expected = hmac.new(SESSION_HMAC_KEY, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return False, None
    age = int(time.time()) - int(ts_str)
    if not (0 <= age <= 86400 * 7):
        return False, None
    admin = get_admin_record()
    if int(ver_str) != int(admin["key_version"]) or not hmac.compare_digest(username, admin["username"]):
        return False, None
    return True, username


def check_login_lockout(client_ip: str) -> tuple[bool, int]:
    now = time.time()
    with AUTH_LOCK:
        attempts = [t for t in FAILED_LOGINS.get(client_ip, []) if now - t < LOCKOUT_SECONDS]
        FAILED_LOGINS[client_ip] = attempts
        if len(attempts) >= MAX_FAILED_ATTEMPTS:
            remaining = int(LOCKOUT_SECONDS - (now - attempts[0]))
            return True, max(1, remaining)
        return False, 0


def register_failed_login(client_ip: str) -> int:
    now = time.time()
    with AUTH_LOCK:
        attempts = [t for t in FAILED_LOGINS.get(client_ip, []) if now - t < LOCKOUT_SECONDS]
        attempts.append(now)
        FAILED_LOGINS[client_ip] = attempts
        return len(attempts)


def clear_failed_logins(client_ip: str) -> None:
    with AUTH_LOCK:
        FAILED_LOGINS.pop(client_ip, None)


def backend_call(method: str, path: str, payload: Any = None, timeout: int = 12) -> tuple[int, Any]:
    url = f"{BACKEND_API_URL}{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "X-DevControl-Key": BACKEND_ADMIN_KEY,
        "Accept": "application/json",
        "User-Agent": "dcms-devcontrol-ui/1.0",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw else {"error": f"HTTP {exc.code}"}
        except Exception:
            parsed = {"error": raw or f"HTTP {exc.code}"}
        return exc.code, parsed
    except Exception as exc:
        return 502, {"error": f"Backend unreachable at {BACKEND_API_URL}: {exc}"}


def probe_http(url: str, timeout: int = 8) -> dict[str, Any]:
    started = time.perf_counter()
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": "dcms-probe/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            latency = round((time.perf_counter() - started) * 1000.0, 2)
            hdrs = {k.lower(): v for k, v in resp.headers.items()}
            body = resp.read(2048).decode("utf-8", errors="replace")
            return {
                "url": url,
                "ok": resp.status < 400,
                "status_code": resp.status,
                "latency_ms": latency,
                "headers": hdrs,
                "preview": body,
            }
    except urllib.error.HTTPError as exc:
        latency = round((time.perf_counter() - started) * 1000.0, 2)
        return {
            "url": url,
            "ok": False,
            "status_code": exc.code,
            "latency_ms": latency,
            "headers": {k.lower(): v for k, v in exc.headers.items()},
            "preview": exc.read(512).decode("utf-8", errors="replace"),
        }
    except Exception as exc:
        latency = round((time.perf_counter() - started) * 1000.0, 2)
        return {
            "url": url,
            "ok": False,
            "status_code": 0,
            "latency_ms": latency,
            "headers": {},
            "preview": str(exc),
        }


def ingest_otlp_traces(payload: dict[str, Any]) -> int:
    rows: list[tuple[Any, ...]] = []
    for res_span in payload.get("resourceSpans") or []:
        for scope_span in res_span.get("scopeSpans") or []:
            for sp in scope_span.get("spans") or []:
                attrs: dict[str, str] = {}
                for item in sp.get("attributes") or []:
                    key = item.get("key")
                    val_obj = item.get("value") or {}
                    val = (
                        val_obj.get("stringValue")
                        or val_obj.get("intValue")
                        or val_obj.get("boolValue")
                        or ""
                    )
                    if key:
                        attrs[str(key)] = str(val)

                try:
                    start_ns = int(sp.get("startTimeUnixNano") or 0)
                    end_ns = int(sp.get("endTimeUnixNano") or start_ns)
                except ValueError:
                    start_ns = 0
                    end_ns = 0

                dur_ms = round(max(0, end_ns - start_ns) / 1_000_000.0, 2)
                start_iso = (
                    dt.datetime.fromtimestamp(start_ns / 1e9, tz=dt.timezone.utc).isoformat()
                    if start_ns
                    else dt.datetime.now(dt.timezone.utc).isoformat()
                )
                status_int = 0
                try:
                    status_int = int(attrs.get("http.status_code", 0))
                except ValueError:
                    status_int = 0
                is_err = 1 if (status_int >= 500 or (sp.get("status") or {}).get("code") == 2) else 0

                rows.append(
                    (
                        sp.get("traceId", ""),
                        sp.get("spanId", ""),
                        sp.get("parentSpanId", ""),
                        sp.get("name", ""),
                        attrs.get("http.method", ""),
                        attrs.get("http.route", ""),
                        status_int,
                        attrs.get("client.address", ""),
                        dur_ms,
                        is_err,
                        json.dumps(attrs),
                        start_iso,
                    )
                )

    if not rows:
        return 0

    with DB_LOCK, sqlite3.connect(DB_PATH) as conn:
        conn.executemany(
            """
            INSERT INTO traces (
                trace_id, span_id, parent_span_id, name, http_method, http_route,
                http_status, client_ip, duration_ms, is_error, attributes_json, start_time_utc
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            rows,
        )
        conn.execute(
            "DELETE FROM traces WHERE id NOT IN (SELECT id FROM traces ORDER BY id DESC LIMIT 5000)"
        )
        conn.commit()
    return len(rows)


def sync_visitor_devices(visitors: list[dict[str, Any]]) -> None:
    if not visitors:
        return
    alerted: list[tuple[str, str, str]] = []
    with DB_LOCK, sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        for v in visitors:
            key = str(v.get("DeviceKey") or v.get("device_key") or "").strip()
            ip = str(v.get("Ip") or v.get("ip") or "unknown").strip()
            if not key:
                continue
            existing = conn.execute(
                "SELECT is_suspicious, risk_score FROM visitor_devices WHERE device_key = ?",
                (key,),
            ).fetchone()
            device_info = str(v.get("DeviceInfo") or v.get("device_info") or "Unknown")
            device_type = str(v.get("DeviceType") or v.get("device_type") or "Unknown")
            user_agent = str(v.get("UserAgent") or v.get("user_agent") or "Unknown")
            first_seen = str(v.get("FirstSeenUtc") or v.get("first_seen_utc") or "")
            last_seen = str(v.get("LastSeenUtc") or v.get("last_seen_utc") or "")
            total_req = int(v.get("TotalRequests") or v.get("total_requests") or 0)
            e4 = int(v.get("Error4xx") or v.get("error_4xx") or 0)
            e5 = int(v.get("Error5xx") or v.get("error_5xx") or 0)
            f_auth = int(v.get("FailedAuthCount") or v.get("failed_auth_count") or 0)
            rl = int(v.get("RateLimitedCount") or v.get("rate_limited_count") or 0)
            blk = int(v.get("BlockedCount") or v.get("blocked_count") or 0)
            nf = int(v.get("NotFoundCount") or v.get("not_found_count") or 0)
            probes = int(v.get("SuspiciousProbeHits") or v.get("suspicious_probe_hits") or 0)
            rpm = int(v.get("RecentRpm") or v.get("recent_rpm") or 0)
            is_susp = 1 if (v.get("IsSuspicious") or v.get("is_suspicious")) else 0
            risk_score = int(v.get("RiskScore") or v.get("risk_score") or 0)
            risk_level = str(v.get("RiskLevel") or v.get("risk_level") or "NONE")
            reasons = v.get("SuspiciousReasons") or v.get("suspicious_reasons") or []
            recent_paths = v.get("RecentPaths") or v.get("recent_paths") or []
            last_uid = v.get("LastUserId") or v.get("last_user_id")

            was_susp = int(existing["is_suspicious"]) if existing else 0
            if is_susp and (not was_susp):
                alerted.append((ip, f"{device_info} ({risk_level})", "; ".join(str(r) for r in reasons)))

            conn.execute(
                """
                INSERT INTO visitor_devices (
                    device_key, ip, device_info, device_type, user_agent,
                    first_seen_utc, last_seen_utc, total_requests, error_4xx, error_5xx,
                    failed_auth_count, rate_limited_count, blocked_count, not_found_count,
                    suspicious_probe_hits, recent_rpm, is_suspicious, risk_score, risk_level,
                    reasons_json, recent_paths_json, last_user_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(device_key) DO UPDATE SET
                    device_info = excluded.device_info,
                    device_type = excluded.device_type,
                    first_seen_utc = CASE
                        WHEN excluded.first_seen_utc < visitor_devices.first_seen_utc THEN excluded.first_seen_utc
                        ELSE visitor_devices.first_seen_utc
                    END,
                    last_seen_utc = excluded.last_seen_utc,
                    total_requests = excluded.total_requests,
                    error_4xx = excluded.error_4xx,
                    error_5xx = excluded.error_5xx,
                    failed_auth_count = excluded.failed_auth_count,
                    rate_limited_count = excluded.rate_limited_count,
                    blocked_count = excluded.blocked_count,
                    not_found_count = excluded.not_found_count,
                    suspicious_probe_hits = excluded.suspicious_probe_hits,
                    recent_rpm = excluded.recent_rpm,
                    is_suspicious = excluded.is_suspicious,
                    risk_score = excluded.risk_score,
                    risk_level = excluded.risk_level,
                    reasons_json = excluded.reasons_json,
                    recent_paths_json = excluded.recent_paths_json,
                    last_user_id = COALESCE(excluded.last_user_id, visitor_devices.last_user_id)
                """,
                (
                    key, ip, device_info, device_type, user_agent,
                    first_seen, last_seen, total_req, e4, e5,
                    f_auth, rl, blk, nf, probes, rpm,
                    is_susp, risk_score, risk_level,
                    json.dumps(reasons), json.dumps(recent_paths), last_uid,
                ),
            )
        conn.execute(
            "DELETE FROM visitor_devices WHERE device_key NOT IN "
            "(SELECT device_key FROM visitor_devices ORDER BY last_seen_utc DESC LIMIT 500)"
        )
        conn.commit()
    for ip, title_suffix, detail in alerted:
        record_event("SECURITY", "WARN", f"Suspicious device activity: {ip} — {title_suffix}", detail, actor="ids-monitor")


def background_collector_loop(stop_event: threading.Event) -> None:
    tick = 0
    last_backend_ok: bool | None = None
    while not stop_event.is_set():
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
        try:
            code, summary = backend_call("GET", "/api/devcontrol/metrics-summary", timeout=6)
            if code == 200 and isinstance(summary, dict):
                db_execute(
                    """
                    INSERT INTO metrics_history (
                        ts_utc, total_requests, error_4xx, error_5xx, avg_latency_ms,
                        rate_limited_total, working_set_mb, active_requests
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        now_iso,
                        int(summary.get("total_requests", 0)),
                        int(summary.get("error_4xx", 0)),
                        int(summary.get("error_5xx", 0)),
                        float(summary.get("avg_latency_ms", 0.0)),
                        int(summary.get("rate_limited_total", 0)),
                        float(summary.get("working_set_mb", 0.0)),
                        int(summary.get("active_requests", 0)),
                    ),
                )
                db_execute(
                    "DELETE FROM metrics_history WHERE id NOT IN (SELECT id FROM metrics_history ORDER BY id DESC LIMIT 1440)"
                )
            v_code, v_resp = backend_call("GET", "/api/devcontrol/visitors", timeout=6)
            if v_code == 200 and isinstance(v_resp, dict):
                sync_visitor_devices(v_resp.get("visitors") or [])
        except Exception:
            pass

        if tick % 2 == 0:
            probe_be = probe_http(f"{BACKEND_API_URL}/health/ready", timeout=6)
            detail = "ok" if probe_be["ok"] else (probe_be.get("preview") or f"HTTP {probe_be['status_code']}")[:180]
            db_execute(
                "INSERT INTO uptime_checks (ts_utc, target, status_code, latency_ms, ok, detail) VALUES (?, ?, ?, ?, ?, ?)",
                (now_iso, "backend", probe_be["status_code"], probe_be["latency_ms"], 1 if probe_be["ok"] else 0, detail),
            )
            db_execute(
                "DELETE FROM uptime_checks WHERE id NOT IN (SELECT id FROM uptime_checks ORDER BY id DESC LIMIT 500)"
            )
            if last_backend_ok is not None and probe_be["ok"] != last_backend_ok:
                if probe_be["ok"]:
                    record_event("UPTIME", "INFO", "Backend recovered healthy", f"HTTP {probe_be['status_code']} ({probe_be['latency_ms']}ms)")
                else:
                    record_event("UPTIME", "ERROR", "Backend health degraded", detail)
            elif last_backend_ok is None:
                record_event("SYSTEM", "INFO", "DevControl monitoring active", f"Connected to {BACKEND_API_URL} (ok={probe_be['ok']})")
            last_backend_ok = probe_be["ok"]

        tick += 1
        stop_event.wait(15)


class DevControlHandler(BaseHTTPRequestHandler):
    server_version = "DCMS-DevControl/2.0"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _client_ip(self) -> str:
        fwd = self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
        return fwd or (self.client_address[0] if self.client_address else "unknown")

    def _send_json(self, status: int, data: Any, extra_headers: dict[str, str] | None = None) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> Any:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _current_user(self) -> str | None:
        raw_cookie = self.headers.get("Cookie", "")
        jar = cookies.SimpleCookie()
        try:
            jar.load(raw_cookie)
        except Exception:
            return None
        morsel = jar.get("dcms_devcontrol_session")
        ok, username = verify_token(morsel.value if morsel else None)
        return username if ok else None

    def _require_auth(self) -> str | None:
        user = self._current_user()
        if user:
            return user
        self._send_json(401, {"error": "Authentication required"})
        return None

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path == "/health":
            self._send_json(200, {"status": "ok", "service": "dcms-devcontrol"})
            return

        if path == "/api/ui/session":
            user = self._current_user()
            self._send_json(200, {"authenticated": user is not None, "username": user})
            return

        if path.startswith("/api/ui/"):
            user = self._require_auth()
            if not user:
                return
            self._handle_ui_get(path, qs, user)
            return

        rel = path.lstrip("/") or "index.html"
        file_path = (PUBLIC_DIR / rel).resolve()
        if not str(file_path).startswith(str(PUBLIC_DIR.resolve())) or not file_path.is_file():
            file_path = PUBLIC_DIR / "index.html"
        content = file_path.read_bytes()
        ctype = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header(
            "Content-Type",
            f"{ctype}; charset=utf-8" if ctype.startswith("text/") or ctype.endswith("javascript") else ctype,
        )
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/v1/traces":
            try:
                body = self._read_json_body()
                count = ingest_otlp_traces(body if isinstance(body, dict) else {})
                self._send_json(200, {"accepted_spans": count})
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if path == "/api/ui/login":
            client_ip = self._client_ip()
            locked, remaining = check_login_lockout(client_ip)
            if locked:
                self._send_json(
                    429,
                    {"error": f"Too many failed attempts. Locked for {remaining}s."},
                )
                return
            try:
                body = self._read_json_body()
                username = str(body.get("username") or "").strip()
                password = str(body.get("password") or "")
                secret_key = str(body.get("secret_key") or "").strip()

                admin = get_admin_record()
                u_ok = hmac.compare_digest(username, admin["username"])
                p_ok = pbkdf2_verify(password, admin["password_hash"])
                k_ok = pbkdf2_verify(secret_key, admin["secret_key_hash"])

                if not (u_ok and p_ok and k_ok):
                    fails = register_failed_login(client_ip)
                    if fails >= MAX_FAILED_ATTEMPTS:
                        record_event(
                            "SECURITY",
                            "WARN",
                            "Admin login brute-force lockout triggered",
                            f"IP {client_ip} locked for 15 minutes after {fails} failed 3-factor attempts",
                            actor=client_ip,
                        )
                    else:
                        record_event(
                            "SECURITY",
                            "WARN",
                            "Failed admin login attempt",
                            f"Attempt {fails}/{MAX_FAILED_ATTEMPTS} from {client_ip}",
                            actor=username or "unknown",
                        )
                    self._send_json(
                        401,
                        {"error": f"Invalid username, password, or secret key ({fails}/{MAX_FAILED_ATTEMPTS} attempts)"},
                    )
                    return

                clear_failed_logins(client_ip)
                token = sign_token(admin["username"], int(admin["key_version"]))
                cookie_val = f"dcms_devcontrol_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800"
                record_event("SECURITY", "INFO", "Admin logged into DevControl", f"IP {client_ip}", actor=admin["username"])
                self._send_json(200, {"authenticated": True, "username": admin["username"]}, {"Set-Cookie": cookie_val})
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        if path == "/api/ui/logout":
            self._send_json(
                200,
                {"authenticated": False},
                {"Set-Cookie": "dcms_devcontrol_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"},
            )
            return

        if path == "/api/ui/recover":
            client_ip = self._client_ip()
            locked, remaining = check_login_lockout(client_ip)
            if locked:
                self._send_json(429, {"error": f"Too many failed recovery attempts. Locked for {remaining}s."})
                return
            try:
                body = self._read_json_body()
                rec_key = str(body.get("recovery_key") or "").strip()
                new_user = str(body.get("new_username") or "").strip()
                new_pw = str(body.get("new_password") or "")
                admin = get_admin_record()

                master_ok = bool(BACKEND_ADMIN_KEY) and hmac.compare_digest(rec_key, BACKEND_ADMIN_KEY)
                code_ok = bool(admin.get("recovery_code_hash")) and pbkdf2_verify(rec_key, admin["recovery_code_hash"])

                if not (master_ok or code_ok):
                    fails = register_failed_login(client_ip)
                    record_event("SECURITY", "WARN", "Failed admin account recovery attempt", f"Attempt {fails}/{MAX_FAILED_ATTEMPTS} from {client_ip}", actor=client_ip)
                    self._send_json(403, {"error": f"Invalid Recovery Code or Master DEVCONTROL_ADMIN_KEY ({fails}/{MAX_FAILED_ATTEMPTS})"})
                    return

                if not new_user or len(new_pw) < 8:
                    self._send_json(400, {"error": "Provide a username and new password (min 8 characters)."})
                    return

                new_secret = f"dcms_sec_{secrets.token_urlsafe(32)}"
                prefix = new_secret[:12] + "***"
                new_ver = int(admin["key_version"]) + 1
                now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
                db_execute(
                    "UPDATE admin_auth SET username = ?, password_hash = ?, secret_key_hash = ?, secret_key_prefix = ?, "
                    "recovery_code_hash = CASE WHEN ? THEN NULL ELSE recovery_code_hash END, "
                    "recovery_code_prefix = CASE WHEN ? THEN NULL ELSE recovery_code_prefix END, "
                    "key_version = ?, updated_at_utc = ? WHERE id = 1",
                    (new_user, pbkdf2_hash(new_pw), pbkdf2_hash(new_secret), prefix, 1 if code_ok else 0, 1 if code_ok else 0, new_ver, now_iso),
                )
                clear_failed_logins(client_ip)
                method_used = "one-time recovery code" if code_ok else "master DEVCONTROL_ADMIN_KEY"
                record_event("SECURITY", "WARN", "Admin credentials recovered & rotated", f"Recovered via {method_used} from {client_ip}; new user='{new_user}' (v{new_ver})", actor=new_user)
                self._send_json(200, {"recovered": True, "username": new_user, "new_secret_key": new_secret, "key_version": new_ver})
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
            return

        actor = self._require_auth()
        if not actor:
            return

        if path == "/api/ui/security/rotate-key":
            new_secret = f"dcms_sec_{secrets.token_urlsafe(32)}"
            prefix = new_secret[:12] + "***"
            now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
            admin = get_admin_record()
            new_ver = int(admin["key_version"]) + 1
            db_execute(
                "UPDATE admin_auth SET secret_key_hash = ?, secret_key_prefix = ?, key_version = ?, updated_at_utc = ? WHERE id = 1",
                (pbkdf2_hash(new_secret), prefix, new_ver, now_iso),
            )
            token = sign_token(admin["username"], new_ver)
            cookie_val = f"dcms_devcontrol_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800"
            record_event("SECURITY", "INFO", "Admin Secret Key rotated", f"New key prefix {prefix} (v{new_ver}); prior sessions revoked", actor=actor)
            self._send_json(
                200,
                {"new_secret_key": new_secret, "key_version": new_ver, "secret_key_prefix": prefix},
                {"Set-Cookie": cookie_val},
            )
            return

        if path == "/api/ui/security/update-credentials":
            body = self._read_json_body()
            curr_pw = str(body.get("current_password") or "")
            curr_key = str(body.get("current_secret_key") or "").strip()
            new_user = str(body.get("new_username") or "").strip()
            new_pw = str(body.get("new_password") or "")
            admin = get_admin_record()
            if not (pbkdf2_verify(curr_pw, admin["password_hash"]) and pbkdf2_verify(curr_key, admin["secret_key_hash"])):
                self._send_json(403, {"error": "Current password or secret key is incorrect"})
                return
            if not new_user or len(new_pw) < 8:
                self._send_json(400, {"error": "Username required and new password must be at least 8 characters"})
                return
            new_ver = int(admin["key_version"]) + 1
            now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
            db_execute(
                "UPDATE admin_auth SET username = ?, password_hash = ?, key_version = ?, updated_at_utc = ? WHERE id = 1",
                (new_user, pbkdf2_hash(new_pw), new_ver, now_iso),
            )
            token = sign_token(new_user, new_ver)
            cookie_val = f"dcms_devcontrol_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800"
            record_event("SECURITY", "INFO", "Admin username/password updated", f"Updated to '{new_user}' (v{new_ver})", actor=actor)
            self._send_json(200, {"updated": True, "username": new_user, "key_version": new_ver}, {"Set-Cookie": cookie_val})
            return

        if path == "/api/ui/security/generate-recovery-code":
            rec_code = f"dcms_rec_{secrets.token_urlsafe(24)}"
            rec_prefix = rec_code[:12] + "***"
            now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
            db_execute(
                "UPDATE admin_auth SET recovery_code_hash = ?, recovery_code_prefix = ?, updated_at_utc = ? WHERE id = 1",
                (pbkdf2_hash(rec_code), rec_prefix, now_iso),
            )
            record_event("SECURITY", "INFO", "One-time recovery code generated", f"Prefix {rec_prefix}", actor=actor)
            self._send_json(200, {"recovery_code": rec_code, "recovery_code_prefix": rec_prefix})
            return

        if path == "/api/ui/users":
            body = self._read_json_body()
            code, resp = backend_call("POST", "/api/devcontrol/users", body)
            if code in (200, 201):
                record_event("SECURITY", "INFO", f"CDMS user created: {body.get('LoginId') or body.get('Email')}", f"Role={body.get('Role')}", actor=actor)
            self._send_json(code, resp)
            return

        if path.startswith("/api/ui/users/") and path.endswith("/block"):
            uid = urllib.parse.quote(path[len("/api/ui/users/") : -len("/block")])
            body = self._read_json_body()
            code, resp = backend_call("POST", f"/api/devcontrol/users/{uid}/block", body)
            if code == 200:
                record_event("SECURITY", "WARN", f"CDMS user suspended: {uid}", str(body.get("Reason") or ""), actor=actor)
            self._send_json(code, resp)
            return

        if path.startswith("/api/ui/users/") and path.endswith("/unblock"):
            uid = urllib.parse.quote(path[len("/api/ui/users/") : -len("/unblock")])
            code, resp = backend_call("POST", f"/api/devcontrol/users/{uid}/unblock", {})
            if code == 200:
                record_event("SECURITY", "INFO", f"CDMS user unblocked: {uid}", "", actor=actor)
            self._send_json(code, resp)
            return

        if path.startswith("/api/ui/flags/"):
            flag_key = urllib.parse.unquote(path[len("/api/ui/flags/") :])
            body = self._read_json_body()
            enabled = bool(body.get("enabled", True))
            code, resp = backend_call(
                "PUT",
                f"/api/devcontrol/feature-flags/{urllib.parse.quote(flag_key)}",
                {
                    "Enabled": enabled,
                    "Description": body.get("description"),
                    "UpdatedBy": actor,
                },
            )
            if code == 200:
                record_event("FLAG", "INFO", f"Feature flag '{flag_key}' -> {enabled}", "", actor=actor)
            self._send_json(code, resp)
            return

        if path == "/api/ui/access":
            body = self._read_json_body()
            code, resp = backend_call(
                "POST",
                "/api/devcontrol/access-rules",
                {
                    "RuleType": body.get("rule_type"),
                    "TargetValue": body.get("target_value"),
                    "Reason": body.get("reason") or "Blocked from DevControl UI",
                    "CreatedBy": actor,
                },
            )
            if code in (200, 201):
                record_event("SECURITY", "WARN", f"Access rule added: {body.get('rule_type')}", f"Target={body.get('target_value')}", actor=actor)
            self._send_json(code, resp)
            return

        if path == "/api/ui/devices/clear-history":
            db_execute("DELETE FROM visitor_devices")
            record_event("SYSTEM", "INFO", "Cleared persisted visitor device history", "", actor=actor)
            self._send_json(200, {"cleared": True})
            return

        if path == "/api/ui/cache-refresh":
            code, resp = backend_call("POST", "/api/devcontrol/cache/refresh")
            record_event("SYSTEM", "INFO", "Backend policy cache flushed", "", actor=actor)
            self._send_json(code, resp)
            return

        if path.startswith("/api/ui/deploy/"):
            target = path[len("/api/ui/deploy/") :]
            hook_env = "RENDER_DEPLOY_HOOK_URL" if target == "render" else "VERCEL_DEPLOY_HOOK_URL"
            hook_url = os.getenv(hook_env, "").strip()
            if not hook_url:
                self._send_json(400, {"error": f"{hook_env} is not set in server/.env"})
                return
            try:
                req = urllib.request.Request(hook_url, method="POST")
                with urllib.request.urlopen(req, timeout=15) as resp:
                    record_event("DEPLOY", "INFO", f"Triggered {target} deploy hook", f"HTTP {resp.status}", actor=actor)
                    self._send_json(200, {"triggered": target, "status": resp.status})
            except Exception as exc:
                record_event("DEPLOY", "ERROR", f"Deploy hook failed for {target}", str(exc), actor=actor)
                self._send_json(502, {"error": str(exc)})
            return

        self._send_json(404, {"error": "Unknown route"})

    def do_PUT(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        actor = self._require_auth()
        if not actor:
            return
        if path.startswith("/api/ui/users/"):
            uid = urllib.parse.quote(path[len("/api/ui/users/") :])
            body = self._read_json_body()
            code, resp = backend_call("PUT", f"/api/devcontrol/users/{uid}", body)
            if code == 200:
                record_event("SYSTEM", "INFO", f"CDMS user updated: {uid}", "", actor=actor)
            self._send_json(code, resp)
            return
        self._send_json(404, {"error": "Unknown route"})

    def do_DELETE(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        actor = self._require_auth()
        if not actor:
            return
        if path.startswith("/api/ui/users/"):
            uid = urllib.parse.quote(path[len("/api/ui/users/") :])
            code, resp = backend_call("DELETE", f"/api/devcontrol/users/{uid}")
            if code == 200:
                record_event("SECURITY", "WARN", f"CDMS user deleted: {uid}", "", actor=actor)
            self._send_json(code, resp)
            return
        if path.startswith("/api/ui/access/"):
            rule_id = urllib.parse.quote(path[len("/api/ui/access/") :])
            code, resp = backend_call("DELETE", f"/api/devcontrol/access-rules/{rule_id}")
            if code == 200:
                record_event("SECURITY", "INFO", "Access rule removed", f"Rule ID={rule_id}", actor=actor)
            self._send_json(code, resp)
            return
        self._send_json(404, {"error": "Unknown route"})

    def _handle_ui_get(self, path: str, qs: dict[str, list[str]], actor: str) -> None:
        if path == "/api/ui/overview":
            m_code, metrics = backend_call("GET", "/api/devcontrol/metrics-summary")
            s_code, status = backend_call("GET", "/api/devcontrol/status")
            r_code, ready = backend_call("GET", "/health/ready")
            history = db_query(
                "SELECT ts_utc, total_requests, error_4xx, error_5xx, avg_latency_ms, rate_limited_total, working_set_mb, active_requests "
                "FROM metrics_history ORDER BY id DESC LIMIT 40"
            )
            history.reverse()
            uptimes = db_query(
                "SELECT ts_utc, target, status_code, latency_ms, ok, detail FROM uptime_checks ORDER BY id DESC LIMIT 30"
            )
            ok_count = sum(1 for u in uptimes if u["ok"])
            uptime_pct = round((ok_count / len(uptimes)) * 100.0, 2) if uptimes else 100.0
            trace_count_rows = db_query("SELECT COUNT(*) AS cnt FROM traces")
            self._send_json(
                200,
                {
                    "backend_connected": m_code == 200,
                    "backend_error": None if m_code == 200 else metrics.get("error"),
                    "metrics": metrics if m_code == 200 else {},
                    "status": status if s_code == 200 else {},
                    "ready": ready if r_code in (200, 503) else {},
                    "history": history,
                    "uptime_pct": uptime_pct,
                    "uptime_checks": uptimes[:12],
                    "stored_traces_count": trace_count_rows[0]["cnt"] if trace_count_rows else 0,
                    "config": {
                        "backend_api": PUBLIC_BACKEND_URL,
                        "frontend_url": PUBLIC_FRONTEND_URL,
                        "has_render_hook": bool(os.getenv("RENDER_DEPLOY_HOOK_URL", "").strip()),
                        "has_vercel_hook": bool(os.getenv("VERCEL_DEPLOY_HOOK_URL", "").strip()),
                    },
                },
            )
            return

        if path == "/api/ui/logs":
            limit = qs.get("limit", ["150"])[0]
            status = qs.get("status", [""])[0]
            search = qs.get("search", [""])[0]
            query = urllib.parse.urlencode({"limit": limit, "status": status, "search": search})
            code, resp = backend_call("GET", f"/api/devcontrol/logs?{query}")
            self._send_json(code, resp)
            return

        if path == "/api/ui/console-logs":
            limit = qs.get("limit", ["200"])[0]
            level = qs.get("level", [""])[0]
            search = qs.get("search", [""])[0]
            query = urllib.parse.urlencode({"limit": limit, "level": level, "search": search})
            c_code, console_resp = backend_call("GET", f"/api/devcontrol/console-logs?{query}")
            r_code, req_resp = backend_call(
                "GET",
                f"/api/devcontrol/logs?{urllib.parse.urlencode({'limit': limit, 'status': '4xx+' if level == 'ERROR' else '', 'search': search})}",
            )
            self._send_json(
                c_code if c_code == 200 else r_code,
                {
                    "console_logs": console_resp.get("logs", []) if c_code == 200 else [],
                    "http_logs": req_resp.get("logs", []) if r_code == 200 else [],
                },
            )
            return

        if path == "/api/ui/events":
            cat = qs.get("category", [""])[0].strip().upper()
            if cat:
                events = db_query(
                    "SELECT * FROM system_events WHERE category = ? ORDER BY id DESC LIMIT 150", (cat,)
                )
            else:
                events = db_query("SELECT * FROM system_events ORDER BY id DESC LIMIT 150")
            self._send_json(200, {"events": events})
            return

        if path == "/api/ui/security/info":
            admin = get_admin_record()
            self._send_json(
                200,
                {
                    "username": admin["username"],
                    "secret_key_prefix": admin["secret_key_prefix"],
                    "recovery_code_prefix": admin.get("recovery_code_prefix") or "Not generated yet",
                    "key_version": admin["key_version"],
                    "updated_at_utc": admin["updated_at_utc"],
                    "lockout_policy": f"{MAX_FAILED_ATTEMPTS} failed attempts -> {LOCKOUT_SECONDS // 60} min IP lockout",
                    "auth_factors": ["Username", "PBKDF2 Password", "Rotatable Secret Key"],
                },
            )
            return

        if path == "/api/ui/users/meta":
            code, resp = backend_call("GET", "/api/devcontrol/users/meta")
            self._send_json(code, resp)
            return

        if path == "/api/ui/devices":
            v_code, v_resp = backend_call("GET", "/api/devcontrol/visitors")
            if v_code == 200 and isinstance(v_resp, dict):
                sync_visitor_devices(v_resp.get("visitors") or [])

            a_code, a_resp = backend_call("GET", "/api/devcontrol/access-rules")
            rules = a_resp.get("rules", []) if (a_code == 200 and isinstance(a_resp, dict)) else []
            ip_block_map: dict[str, dict[str, Any]] = {}
            ip_allow_map: dict[str, dict[str, Any]] = {}
            for r in rules:
                if not isinstance(r, dict):
                    continue
                if r.get("is_active") is False:
                    continue
                rt = str(r.get("rule_type") or "").lower()
                tv = str(r.get("target_value") or "").strip().lower()
                if not tv:
                    continue
                if rt == "ip_block" and tv not in ip_block_map:
                    ip_block_map[tv] = r
                elif rt == "ip_allow" and tv not in ip_allow_map:
                    ip_allow_map[tv] = r

            rows = db_query(
                "SELECT * FROM visitor_devices ORDER BY is_suspicious DESC, risk_score DESC, last_seen_utc DESC LIMIT 300"
            )
            now_dt = dt.datetime.now(dt.timezone.utc)
            search_term = qs.get("search", [""])[0].strip().lower()
            filter_mode = qs.get("filter", ["all"])[0].strip().lower()

            enriched: list[dict[str, Any]] = []
            active_15m = 0
            suspicious_total = 0

            for row in rows:
                ip = str(row.get("ip") or "").strip()
                ip_lower = ip.lower()
                last_iso = str(row.get("last_seen_utc") or "")
                is_active_15m = False
                try:
                    last_dt = dt.datetime.fromisoformat(last_iso.replace("Z", "+00:00"))
                    is_active_15m = (now_dt - last_dt).total_seconds() <= 900
                except Exception:
                    pass
                if is_active_15m:
                    active_15m += 1

                blk_rule = ip_block_map.get(ip_lower)
                allow_rule = ip_allow_map.get(ip_lower)
                access_status = "BLOCKED" if blk_rule else ("ALLOWED" if allow_rule else "NORMAL")
                active_rule = blk_rule or allow_rule

                is_susp = bool(row.get("is_suspicious"))
                if is_susp:
                    suspicious_total += 1

                reasons = []
                recent_paths = []
                try:
                    reasons = json.loads(row.get("reasons_json") or "[]")
                except Exception:
                    pass
                try:
                    recent_paths = json.loads(row.get("recent_paths_json") or "[]")
                except Exception:
                    pass

                item = {
                    "device_key": row["device_key"],
                    "ip": ip,
                    "is_local_ip": ip_lower.startswith(("127.", "192.168.", "10.", "172.16.", "172.17.", "172.18.", "172.19.", "172.2", "172.3", "::1")),
                    "device_info": row["device_info"],
                    "device_type": row["device_type"],
                    "user_agent": row["user_agent"],
                    "first_seen_utc": row["first_seen_utc"],
                    "last_seen_utc": row["last_seen_utc"],
                    "is_active_15m": is_active_15m,
                    "total_requests": row["total_requests"],
                    "error_4xx": row["error_4xx"],
                    "error_5xx": row["error_5xx"],
                    "failed_auth_count": row["failed_auth_count"],
                    "rate_limited_count": row["rate_limited_count"],
                    "blocked_count": row["blocked_count"],
                    "not_found_count": row["not_found_count"],
                    "suspicious_probe_hits": row["suspicious_probe_hits"],
                    "recent_rpm": row["recent_rpm"],
                    "is_suspicious": is_susp,
                    "risk_score": row["risk_score"],
                    "risk_level": row["risk_level"],
                    "reasons": reasons,
                    "recent_paths": recent_paths,
                    "last_user_id": row.get("last_user_id"),
                    "access_status": access_status,
                    "access_rule_id": active_rule.get("id") if active_rule else None,
                    "access_reason": active_rule.get("reason") if active_rule else None,
                }

                if search_term:
                    hay = f"{ip} {item['device_info']} {item['device_type']} {item['user_agent']} {' '.join(str(x) for x in reasons)} {item['last_user_id'] or ''}".lower()
                    if search_term not in hay:
                        continue
                if filter_mode == "active" and not is_active_15m:
                    continue
                if filter_mode == "mobile" and item["device_type"] not in ("Mobile", "Tablet"):
                    continue
                if filter_mode == "suspicious" and not is_susp:
                    continue
                if filter_mode == "blocked" and access_status != "BLOCKED":
                    continue

                enriched.append(item)

            self._send_json(
                200,
                {
                    "backend_connected": v_code == 200,
                    "total_devices": len(rows),
                    "active_15m": active_15m,
                    "suspicious_count": suspicious_total,
                    "has_suspicious_activity": suspicious_total > 0,
                    "blocked_ip_count": len(ip_block_map),
                    "devices": enriched,
                    "checked_at_utc": now_dt.isoformat(),
                },
            )
            return

        if path == "/api/ui/users":
            q = urllib.parse.urlencode({
                "role": qs.get("role", [""])[0],
                "search": qs.get("search", [""])[0],
                "limit": qs.get("limit", ["200"])[0],
            })
            code, resp = backend_call("GET", f"/api/devcontrol/users?{q}")
            self._send_json(code, resp)
            return

        if path.startswith("/api/ui/users/"):
            uid = urllib.parse.quote(path[len("/api/ui/users/") :])
            code, resp = backend_call("GET", f"/api/devcontrol/users/{uid}")
            self._send_json(code, resp)
            return

        if path == "/api/ui/grafana-status":
            gf_candidates = []
            env_gf = os.getenv("GRAFANA_INTERNAL_URL", "").strip().rstrip("/")
            if env_gf:
                gf_candidates.append(env_gf if env_gf.endswith("/api/health") else f"{env_gf}/api/health")
            gf_candidates.extend([
                "http://grafana:3000/api/health",
                "http://host.docker.internal:3001/api/health",
                "http://localhost:3001/api/health",
            ])
            prom_candidates = []
            env_prom = os.getenv("PROMETHEUS_INTERNAL_URL", "").strip().rstrip("/")
            if env_prom:
                prom_candidates.append(env_prom if env_prom.endswith("/-/ready") else f"{env_prom}/-/ready")
            prom_candidates.extend([
                "http://prometheus:9090/-/ready",
                "http://host.docker.internal:9090/-/ready",
                "http://localhost:9090/-/ready",
            ])

            gf_probe = {"ok": False, "latency_ms": 0, "url": gf_candidates[-1]}
            for url in gf_candidates:
                res = probe_http(url, timeout=1.5)
                if res["ok"]:
                    gf_probe = res
                    break

            prom_probe = {"ok": False, "latency_ms": 0, "url": prom_candidates[-1]}
            for url in prom_candidates:
                res = probe_http(url, timeout=1.5)
                if res["ok"]:
                    prom_probe = res
                    break

            self._send_json(
                200,
                {
                    "grafana_online": gf_probe["ok"],
                    "grafana_latency_ms": gf_probe.get("latency_ms", 0),
                    "grafana_probe_url": gf_probe.get("url", ""),
                    "prometheus_online": prom_probe["ok"],
                    "prometheus_latency_ms": prom_probe.get("latency_ms", 0),
                    "prometheus_probe_url": prom_probe.get("url", ""),
                    "checked_at_utc": dt.datetime.now(dt.timezone.utc).strftime("%H:%M:%S UTC"),
                    "grafana_public_url": "http://localhost:3001",
                    "prometheus_public_url": "http://localhost:9090",
                    "switch_cmd_grafana_only": "cd server && ./local-test.sh grafana-up",
                    "switch_cmd_both": "cd server && ./local-test.sh both-up",
                },
            )
            return

        if path == "/api/ui/traces":
            tid = qs.get("trace_id", [""])[0].strip()
            if tid:
                rows = db_query(
                    "SELECT * FROM traces WHERE trace_id = ? ORDER BY start_time_utc ASC", (tid,)
                )
            else:
                rows = db_query("SELECT * FROM traces ORDER BY id DESC LIMIT 120")
            self._send_json(200, {"traces": rows})
            return

        if path == "/api/ui/flags":
            code, resp = backend_call("GET", "/api/devcontrol/feature-flags")
            flags = resp.get("flags", []) if code == 200 else []
            needs_sql = len(flags) > 0 and all(f.get("UpdatedBy") in ("default", "fallback") for f in flags)
            sql_file = SERVER_ROOT / "sql" / "control_plane.sql"
            self._send_json(
                code,
                {
                    **resp,
                    "needs_sql_setup": needs_sql,
                    "control_plane_sql": sql_file.read_text(encoding="utf-8") if (needs_sql and sql_file.exists()) else None,
                },
            )
            return

        if path == "/api/ui/access":
            code, resp = backend_call("GET", "/api/devcontrol/access-rules")
            err_msg = str(resp.get("error", "")) if isinstance(resp, dict) else ""
            missing_table = "system_access_controls" in err_msg or "schema cache" in err_msg
            sql_file = SERVER_ROOT / "sql" / "control_plane.sql"
            if missing_table:
                self._send_json(
                    200,
                    {
                        "rules": [],
                        "needs_sql_setup": True,
                        "control_plane_sql": sql_file.read_text(encoding="utf-8") if sql_file.exists() else "",
                    },
                )
            else:
                self._send_json(code, {**(resp if isinstance(resp, dict) else {}), "needs_sql_setup": False})
            return

        if path == "/api/ui/database":
            code, resp = backend_call("GET", "/api/devcontrol/database/stats")
            sql_file = SERVER_ROOT / "sql" / "control_plane.sql"
            tables = resp.get("tables", {}) if isinstance(resp, dict) else {}
            missing_cp = tables.get("system_feature_flags") is None or tables.get("system_access_controls") is None
            self._send_json(
                code,
                {
                    **resp,
                    "control_plane_tables_ready": not missing_cp,
                    "control_plane_sql": sql_file.read_text(encoding="utf-8") if sql_file.exists() else "",
                },
            )
            return

        if path == "/api/ui/edge-audit":
            be_probe = probe_http(f"{BACKEND_API_URL}/health/ready")
            fe_target = os.getenv("DEVCONTROL_FRONTEND_INTERNAL_URL") or PUBLIC_FRONTEND_URL
            fe_probe = probe_http(fe_target)
            required_headers = [
                "x-content-type-options",
                "x-frame-options",
                "referrer-policy",
                "permissions-policy",
            ]

            def summarize(p: dict[str, Any]) -> dict[str, Any]:
                hdrs = p.get("headers") or {}
                return {
                    "url": p["url"],
                    "ok": p["ok"],
                    "status_code": p["status_code"],
                    "latency_ms": p["latency_ms"],
                    "security_headers": {h: hdrs.get(h) for h in required_headers},
                    "cache_control": hdrs.get("cache-control"),
                    "cdn_server": hdrs.get("server") or hdrs.get("cf-ray") or hdrs.get("x-vercel-id") or "origin",
                }

            self._send_json(
                200,
                {
                    "backend": summarize(be_probe),
                    "frontend": summarize(fe_probe),
                },
            )
            return

        self._send_json(404, {"error": "Unknown route"})


def main() -> None:
    import sys

    init_db()
    if "--rotate-key" in sys.argv:
        new_secret = f"dcms_sec_{secrets.token_urlsafe(32)}"
        prefix = new_secret[:12] + "***"
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
        admin = get_admin_record()
        new_ver = int(admin["key_version"]) + 1
        db_execute(
            "UPDATE admin_auth SET secret_key_hash = ?, secret_key_prefix = ?, key_version = ?, updated_at_utc = ? WHERE id = 1",
            (pbkdf2_hash(new_secret), prefix, new_ver, now_iso),
        )
        record_event("SECURITY", "INFO", "Secret Key rotated via server CLI", f"Prefix {prefix} (v{new_ver})", actor="cli")
        print(f"New Secret Key (save now, stored only as PBKDF2 hash): {new_secret}")
        return

    if "--reset-from-env" in sys.argv:
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
        prefix = INIT_SECRET_KEY[:6] + "***" if len(INIT_SECRET_KEY) >= 6 else "***"
        admin = get_admin_record()
        new_ver = int(admin["key_version"]) + 1
        db_execute(
            "UPDATE admin_auth SET username = ?, password_hash = ?, secret_key_hash = ?, secret_key_prefix = ?, key_version = ?, updated_at_utc = ? WHERE id = 1",
            (INIT_ADMIN_USER, pbkdf2_hash(INIT_ADMIN_PASSWORD), pbkdf2_hash(INIT_SECRET_KEY), prefix, new_ver, now_iso),
        )
        record_event("SECURITY", "WARN", "Admin credentials reset from .env", f"User={INIT_ADMIN_USER} (v{new_ver})", actor="cli")
        print(f"Admin credentials reset to .env values (user={INIT_ADMIN_USER}, version=v{new_ver}).")
        return

    stop_event = threading.Event()
    worker = threading.Thread(target=background_collector_loop, args=(stop_event,), daemon=True)
    worker.start()

    httpd = ThreadingHTTPServer(("0.0.0.0", PORT), DevControlHandler)
    print(f"[DCMS DevControl] Web UI & OTLP collector listening on http://0.0.0.0:{PORT}")
    print(f"[DCMS DevControl] Backend target: {BACKEND_API_URL} | SQLite DB: {DB_PATH}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_event.set()
        httpd.server_close()


if __name__ == "__main__":
    main()
