#!/usr/bin/env python3
"""
CDMS DevControl CLI (`cdms_devcontrol`) — Control Access, Database & Feature Flags.

Zero external pip dependencies (Python 3 stdlib only).
Works against the live Backend DevControl API (`DEVCONTROL_API_URL` + `DEVCONTROL_ADMIN_KEY`)
and/or directly against Supabase (`SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`).
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


SCRIPT_DIR = Path(__file__).resolve().parent
SERVER_ROOT = SCRIPT_DIR.parent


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


def api_request(method: str, path: str, payload: Any = None) -> Any:
    base = os.getenv("DEVCONTROL_API_URL", "").strip().rstrip("/")
    admin_key = os.getenv("DEVCONTROL_ADMIN_KEY", "").strip()
    if not base or not admin_key:
        raise SystemExit(
            "[ERROR] Set DEVCONTROL_API_URL and DEVCONTROL_ADMIN_KEY in server/.env"
        )
    url = f"{base}{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "X-DevControl-Key": admin_key,
        "Accept": "application/json",
        "User-Agent": "cdms-devcontrol/1.0",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise SystemExit(f"[HTTP {exc.code}] {url}: {body}") from exc


def main() -> int:
    parser = argparse.ArgumentParser(
        description="CDMS DevControl CLI: manage feature flags, access control, and database status"
    )
    parser.add_argument("--env-file", default=str(SERVER_ROOT / ".env"))
    sub = parser.add_subparsers(dest="domain", required=True)

    # status
    sub.add_parser("status", help="Show DevControl status, active flags, and access rules")

    # flags
    p_flags = sub.add_parser("flags", help="Manage runtime feature flags")
    f_sub = p_flags.add_subparsers(dest="action", required=True)
    f_sub.add_parser("list", help="List all feature flags")
    p_fset = f_sub.add_parser("set", help="Enable or disable a feature flag")
    p_fset.add_argument("key")
    p_fset.add_argument("state", choices=["on", "off", "true", "false"])
    p_fset.add_argument("--description", default=None)

    # access
    p_acc = sub.add_parser("access", help="Manage IP / user / role access rules")
    a_sub = p_acc.add_subparsers(dest="action", required=True)
    a_sub.add_parser("list", help="List access rules")
    p_ablock = a_sub.add_parser("add", help="Add access rule")
    p_ablock.add_argument(
        "rule_type", choices=["ip_block", "ip_allow", "user_block", "role_block"]
    )
    p_ablock.add_argument("target_value")
    p_ablock.add_argument("--reason", default="Blocked via cdms_devcontrol")
    p_adel = a_sub.add_parser("remove", help="Delete access rule by UUID")
    p_adel.add_argument("rule_id")

    # db
    p_db = sub.add_parser("db", help="Database status, counts, and safety toggles")
    d_sub = p_db.add_subparsers(dest="action", required=True)
    d_sub.add_parser("stats", help="Show row counts across all core Supabase tables")
    p_dro = d_sub.add_parser("read-only", help="Toggle database read_only_mode flag")
    p_dro.add_argument("state", choices=["on", "off"])
    p_dmaint = d_sub.add_parser("maintenance", help="Toggle maintenance_mode flag")
    p_dmaint.add_argument("state", choices=["on", "off"])

    args = parser.parse_args()
    load_dotenv(Path(args.env_file))

    if args.domain == "status":
        print(json.dumps(api_request("GET", "/api/devcontrol/status"), indent=2))
    elif args.domain == "flags":
        if args.action == "list":
            print(json.dumps(api_request("GET", "/api/devcontrol/feature-flags"), indent=2))
        elif args.action == "set":
            enabled = args.state in ("on", "true")
            res = api_request(
                "PUT",
                f"/api/devcontrol/feature-flags/{urllib.parse.quote(args.key)}",
                {"Enabled": enabled, "Description": args.description, "UpdatedBy": "devcontrol-cli"},
            )
            print(json.dumps(res, indent=2))
    elif args.domain == "access":
        if args.action == "list":
            print(json.dumps(api_request("GET", "/api/devcontrol/access-rules"), indent=2))
        elif args.action == "add":
            res = api_request(
                "POST",
                "/api/devcontrol/access-rules",
                {
                    "RuleType": args.rule_type,
                    "TargetValue": args.target_value,
                    "Reason": args.reason,
                    "CreatedBy": "devcontrol-cli",
                },
            )
            print(json.dumps(res, indent=2))
        elif args.action == "remove":
            print(
                json.dumps(
                    api_request("DELETE", f"/api/devcontrol/access-rules/{urllib.parse.quote(args.rule_id)}"),
                    indent=2,
                )
            )
    elif args.domain == "db":
        if args.action == "stats":
            print(json.dumps(api_request("GET", "/api/devcontrol/database/stats"), indent=2))
        elif args.action == "read-only":
            res = api_request(
                "PUT",
                "/api/devcontrol/feature-flags/read_only_mode",
                {"Enabled": args.state == "on", "UpdatedBy": "devcontrol-cli"},
            )
            print(json.dumps(res, indent=2))
        elif args.action == "maintenance":
            res = api_request(
                "PUT",
                "/api/devcontrol/feature-flags/maintenance_mode",
                {"Enabled": args.state == "on", "UpdatedBy": "devcontrol-cli"},
            )
            print(json.dumps(res, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
