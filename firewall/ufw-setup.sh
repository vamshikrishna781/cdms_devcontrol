#!/usr/bin/env bash
set -euo pipefail

# Host Firewall (UFW) baseline for Ubuntu/Debian VPS when merging onto a single server.
# Allows only SSH (22), HTTP (80), and HTTPS (443).
# Grafana (3001), Prometheus (9090), and OTel Collector (4317/4318) stay bound to 127.0.0.1!

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo $0"
  exit 1
fi

ufw --force reset
ufw default deny incoming
ufw default allow outgoing

ufw allow 22/tcp comment "SSH"
ufw allow 80/tcp comment "HTTP (Caddy ACME + redirect)"
ufw allow 443/tcp comment "HTTPS"

# Optional: restrict 80/443 strictly to Cloudflare IP ranges once DNS is proxied:
# curl -s https://www.cloudflare.com/ips-v4 | xargs -I {} ufw allow from {} to any port 80,443 proto tcp

ufw --force enable
ufw status verbose
