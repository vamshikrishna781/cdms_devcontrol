let currentTab = "overview";
let logsViewMode = "console";
let autoRefreshTimer = null;
let cachedMeta = null;

const el = (id) => document.getElementById(id);

function esc(val) {
  return String(val ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function api(path, options = {}) {
  const resp = await fetch(path, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await resp.json().catch(() => ({}));
  if (resp.status === 401 && path !== "/api/ui/login" && path !== "/api/ui/recover") {
    showLogin();
    throw new Error("Unauthorized");
  }
  return { ok: resp.ok, status: resp.status, data };
}

function showLogin() {
  el("login-view").classList.remove("hidden");
  el("app-shell").classList.add("hidden");
}

function showApp(username) {
  if (username) el("logged-user-badge").textContent = `Admin: ${username} (3FA)`;
  el("login-view").classList.add("hidden");
  el("app-shell").classList.remove("hidden");
  loadActiveTab();
}

function showAlert(msg) {
  const bar = el("global-alert");
  if (!msg) {
    bar.classList.add("hidden");
    return;
  }
  bar.textContent = msg;
  bar.classList.remove("hidden");
}

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll(".nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tab);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${tab}`);
  });
  const activeBtn = document.querySelector(`.nav-item[data-tab="${tab}"]`);
  if (activeBtn) el("page-title").textContent = activeBtn.textContent;
  loadActiveTab();
}

async function loadActiveTab() {
  try {
    if (currentTab === "overview") await loadOverview();
    else if (currentTab === "devices") await loadDevices();
    else if (currentTab === "users") await loadUsers();
    else if (currentTab === "analytics") await loadAnalytics();
    else if (currentTab === "logs") await loadLogs();
    else if (currentTab === "events") await loadEvents();
    else if (currentTab === "traces") await loadTraces();
    else if (currentTab === "flags") await loadFlags();
    else if (currentTab === "firewall") await loadFirewall();
    else if (currentTab === "database") await loadDatabase();
    else if (currentTab === "grafana") await loadGrafanaStatus(false);
    else if (currentTab === "security") await loadSecurityInfo();
  } catch (err) {
    if (err.message !== "Unauthorized") {
      showAlert(`Error loading ${currentTab}: ${err.message}`);
    }
  }
}

function renderStatusPills(ov) {
  const pills = [];
  pills.push(ov.backend_connected ? `<span class="pill pill-ok">API Connected</span>` : `<span class="pill pill-danger">API Offline</span>`);
  pills.push(ov.ready?.supabase_reachable ? `<span class="pill pill-ok">Supabase Healthy</span>` : `<span class="pill pill-warn">Supabase Check Pending</span>`);
  const flags = ov.status?.flags || [];
  if (flags.find((f) => f.Key === "maintenance_mode")?.Enabled) pills.push(`<span class="pill pill-danger">MAINTENANCE MODE ON</span>`);
  if (flags.find((f) => f.Key === "read_only_mode")?.Enabled) pills.push(`<span class="pill pill-warn">READ-ONLY MODE ON</span>`);
  el("status-pills").innerHTML = pills.join("");
}

function renderSvgChart(history) {
  const box = el("history-chart");
  if (!history || history.length < 2) {
    box.innerHTML = `<div class="muted small">Collecting telemetry snapshots... chart appears after ~30 seconds.</div>`;
    return;
  }
  const w = 520, h = 150, pad = 16;
  const vals = history.map((pt) => Number(pt.avg_latency_ms || 0));
  const maxVal = Math.max(...vals, 10);
  const stepX = (w - pad * 2) / Math.max(1, vals.length - 1);
  const pts = vals.map((v, i) => `${(pad + i * stepX).toFixed(1)},${(h - pad - (v / maxVal) * (h - pad * 2)).toFixed(1)}`).join(" ");
  const latestReq = history[history.length - 1]?.total_requests ?? 0;
  el("chart-caption").textContent = `Max avg latency: ${maxVal.toFixed(1)} ms | Total requests: ${latestReq}`;
  box.innerHTML = `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img"><polyline fill="none" stroke="#3b82f6" stroke-width="2.5" points="${pts}" /></svg>`;
}

async function loadOverview() {
  const { data } = await api("/api/ui/overview");
  showAlert(data.backend_error || "");
  renderStatusPills(data);
  const m = data.metrics || {};
  const errTotal = (m.error_4xx || 0) + (m.error_5xx || 0);
  const kpis = [
    ["Total Requests", m.total_requests ?? 0, `Active: ${m.active_requests ?? 0}`],
    ["Avg Latency", `${m.avg_latency_ms ?? 0} ms`, `Uptime: ${Math.round(m.uptime_seconds || 0)}s`],
    ["HTTP Errors", errTotal, `5xx: ${m.error_5xx ?? 0} | 4xx: ${m.error_4xx ?? 0}`],
    ["Rate-Limit Blocks", m.rate_limited_total ?? 0, `Rules: ${data.status?.active_access_rules ?? 0}`],
    ["API Memory", `${m.working_set_mb ?? 0} MB`, `Traces stored: ${data.stored_traces_count ?? 0}`],
    ["Uptime Health", `${data.uptime_pct ?? 100}%`, `${(data.uptime_checks || []).length} recent checks`],
  ];
  el("overview-kpis").innerHTML = kpis.map(([l, v, s]) => `<div class="kpi-card"><div class="kpi-label">${esc(l)}</div><div class="kpi-value">${esc(v)}</div><div class="kpi-sub">${esc(s)}</div></div>`).join("");
  renderSvgChart(data.history || []);
  el("uptime-summary").textContent = `${data.uptime_pct ?? 100}% healthy`;
  el("uptime-list").innerHTML = (data.uptime_checks || []).map((u) => `<div class="uptime-row"><span>${esc(u.ts_utc.slice(11, 19))} UTC — ${esc(u.target)}</span><span class="pill ${u.ok ? "pill-ok" : "pill-danger"}">HTTP ${esc(u.status_code)} (${esc(u.latency_ms)}ms)</span></div>`).join("") || `<div class="muted small">Waiting for first heartbeat probe...</div>`;
  el("routes-tbody").innerHTML = (m.routes || []).map((r) => `<tr><td><code>${esc(r.route)}</code></td><td>${esc(r.requests)}</td><td>${r.errors > 0 ? `<span class="pill pill-warn">${esc(r.errors)}</span>` : "0"}</td><td>${esc(r.avg_ms)} ms</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No API requests recorded yet.</td></tr>`;
}

let cachedDevices = [];

function formatTimeAgo(iso) {
  if (!iso) return "-";
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms) || ms < 0) return "just now";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function formatLocalTs(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString();
}

async function loadDevices() {
  const q = new URLSearchParams({
    filter: el("devices-filter").value,
    search: el("devices-search").value.trim(),
  });
  const { ok, data } = await api(`/api/ui/devices?${q.toString()}`);
  if (!ok) {
    showAlert(data.error || "Failed to load website visitor devices");
    return;
  }
  showAlert("");
  cachedDevices = data.devices || [];

  const banner = el("devices-security-banner");
  if (data.has_suspicious_activity) {
    banner.className = "security-banner threat";
    banner.innerHTML = `
      <div>
        <strong>⚠️ Suspicious Activity Detected (${esc(data.suspicious_count)} device${data.suspicious_count === 1 ? "" : "s"} flagged)</strong>
        <div class="small" style="margin-top:3px;">Review flagged IPs below (brute-force login attempts, scanner signatures, rate-limit floods, or exploit path probes) and click <strong>Block IP</strong> if unauthorized.</div>
      </div>
      <button id="show-suspicious-only-btn" class="btn btn-danger btn-xs">View Flagged Only</button>
    `;
    el("show-suspicious-only-btn").addEventListener("click", () => {
      el("devices-filter").value = "suspicious";
      loadDevices();
    });
  } else {
    banner.className = "security-banner safe";
    banner.innerHTML = `
      <div>
        <strong>✅ No Suspicious Activity Detected</strong>
        <div class="small" style="margin-top:3px;">All ${esc(data.total_devices)} tracked visiting device(s) show normal traffic patterns. Last check: <code>${esc(formatLocalTs(data.checked_at_utc))}</code></div>
      </div>
      <span class="pill pill-ok">All Clear</span>
    `;
  }

  el("devices-kpis").innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Active Visitors (15m)</div><div class="kpi-value">${esc(data.active_15m ?? 0)}</div><div class="kpi-sub">Live browsers & phones</div></div>
    <div class="kpi-card"><div class="kpi-label">Total Tracked Devices</div><div class="kpi-value">${esc(data.total_devices ?? 0)}</div><div class="kpi-sub">Persisted in DevControl</div></div>
    <div class="kpi-card"><div class="kpi-label">Suspicious Flagged</div><div class="kpi-value" style="color:${data.has_suspicious_activity ? "var(--danger)" : "var(--ok)"}">${esc(data.suspicious_count ?? 0)}</div><div class="kpi-sub">${data.has_suspicious_activity ? "Action recommended" : "No threats"}</div></div>
    <div class="kpi-card"><div class="kpi-label">Blocked IPs</div><div class="kpi-value">${esc(data.blocked_ip_count ?? 0)}</div><div class="kpi-sub">Active ip_block firewall rules</div></div>
  `;

  el("devices-tbody").innerHTML = cachedDevices.map((d, idx) => {
    const typeIcon = d.device_type === "Mobile" ? "📱" : d.device_type === "Tablet" ? "📲" : d.device_type === "Bot / Scanner" ? "🤖" : "💻";
    const activeBadge = d.is_active_15m ? `<span class="pill pill-ok">Active</span>` : `<span class="pill pill-muted">Idle</span>`;
    const suspBadge = d.is_suspicious
      ? `<span class="pill ${d.risk_level === "CRITICAL" || d.risk_level === "HIGH" ? "pill-danger" : "pill-warn"}">${esc(d.risk_level)} (${esc(d.risk_score)}/100)</span><div class="sub-meta">${esc((d.reasons || []).join(" · "))}</div>`
      : `<span class="pill pill-ok">Normal (Safe)</span>`;
    const accessBadge = d.access_status === "BLOCKED"
      ? `<span class="pill pill-danger">Blocked</span><div class="sub-meta">${esc(d.access_reason || "ip_block active")}</div>`
      : d.access_status === "ALLOWED"
        ? `<span class="pill pill-ok">Trusted / Allowed</span>`
        : `<span class="pill pill-muted">Standard Access</span>`;

    const actionBtn = d.access_status === "BLOCKED"
      ? `<button class="btn btn-xs btn-secondary" data-dev-unblock="${esc(d.access_rule_id)}">Unblock</button>`
      : `<button class="btn btn-xs btn-danger" data-dev-block="${esc(d.ip)}" data-dev-name="${esc(d.device_info)}">Block IP</button>`;
    const secondAccessBtn = d.access_status === "NORMAL"
      ? `<button class="btn btn-xs btn-secondary" data-dev-allow="${esc(d.ip)}">Trust IP</button>`
      : (d.access_status === "ALLOWED" ? `<button class="btn btn-xs btn-ghost" data-dev-unblock="${esc(d.access_rule_id)}">Remove Trust</button>` : "");

    return `
      <tr>
        <td>
          <div>${typeIcon} <strong>${esc(d.device_info)}</strong> ${activeBadge}</div>
          <div class="sub-meta" title="${esc(d.user_agent)}">${esc(d.device_type)} · ${esc(String(d.user_agent).slice(0, 56))}${String(d.user_agent).length > 56 ? "..." : ""}</div>
        </td>
        <td>
          <div><code>${esc(d.ip)}</code> <span class="pill pill-muted">${d.is_local_ip ? "LAN/Local" : "External"}</span></div>
          ${d.last_user_id ? `<div class="sub-meta">User ID: <code>${esc(String(d.last_user_id).slice(0, 14))}...</code></div>` : ""}
        </td>
        <td>
          <div><strong>${esc(formatTimeAgo(d.last_seen_utc))}</strong></div>
          <div class="sub-meta">Last: ${esc(formatLocalTs(d.last_seen_utc))}</div>
          <div class="sub-meta">First: ${esc(formatLocalTs(d.first_seen_utc))}</div>
        </td>
        <td>
          <div><strong>${esc(d.total_requests)} reqs</strong> (${esc(d.recent_rpm)}/min)</div>
          <div class="sub-meta">Auth fails: ${esc(d.failed_auth_count)} · 4xx: ${esc(d.error_4xx)} · 5xx: ${esc(d.error_5xx)} · 429: ${esc(d.rate_limited_count)}</div>
        </td>
        <td>${suspBadge}</td>
        <td>${accessBadge}</td>
        <td>
          <div class="btn-group">
            <button class="btn btn-xs btn-ghost" data-dev-inspect="${idx}">Inspect</button>
            ${actionBtn}
            ${secondAccessBtn}
          </div>
        </td>
      </tr>
    `;
  }).join("") || `<tr><td colspan="7" class="muted">No matching visiting devices recorded yet — open your website URL (e.g. :8080) to capture live visits!</td></tr>`;

  el("devices-tbody").querySelectorAll("[data-dev-inspect]").forEach((b) => {
    b.addEventListener("click", () => {
      const dev = cachedDevices[Number(b.dataset.devInspect)];
      if (!dev) return;
      el("details-modal-title").textContent = `Device Details — ${dev.device_info} (${dev.ip})`;
      el("user-details-json").textContent = JSON.stringify(dev, null, 2);
      el("user-details-modal").classList.remove("hidden");
    });
  });

  el("devices-tbody").querySelectorAll("[data-dev-block]").forEach((b) => {
    b.addEventListener("click", async () => {
      const ip = b.dataset.devBlock;
      const reason = prompt(`Block IP ${ip} (${b.dataset.devName}) from accessing the website? Enter reason:`, "Blocked from Website Devices Monitor");
      if (reason === null) return;
      const { ok: aOk, data: aData } = await api("/api/ui/access", {
        method: "POST",
        body: JSON.stringify({ rule_type: "ip_block", target_value: ip, reason }),
      });
      if (!aOk) showAlert(aData.error || "Failed to block IP");
      else loadDevices();
    });
  });

  el("devices-tbody").querySelectorAll("[data-dev-allow]").forEach((b) => {
    b.addEventListener("click", async () => {
      const ip = b.dataset.devAllow;
      const { ok: aOk, data: aData } = await api("/api/ui/access", {
        method: "POST",
        body: JSON.stringify({ rule_type: "ip_allow", target_value: ip, reason: "Trusted device whitelisted via Website Devices panel" }),
      });
      if (!aOk) showAlert(aData.error || "Failed to whitelist IP");
      else loadDevices();
    });
  });

  el("devices-tbody").querySelectorAll("[data-dev-unblock]").forEach((b) => {
    b.addEventListener("click", async () => {
      await api(`/api/ui/access/${encodeURIComponent(b.dataset.devUnblock)}`, { method: "DELETE" });
      loadDevices();
    });
  });
}

// ==================== CDMS USERS & ACCESS CONTROL ====================

async function ensureUserMeta() {
  if (cachedMeta) return cachedMeta;
  const { ok, data } = await api("/api/ui/users/meta");
  if (ok) {
    cachedMeta = data;
    const unitSel = el("u-unit");
    unitSel.innerHTML = `<option value="">-- No Unit --</option>` + (data.units || []).map((u) => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join("");
  }
  return cachedMeta || { units: [], institutions: [], ranks: [] };
}

async function loadUsers() {
  await ensureUserMeta();
  const q = new URLSearchParams({
    role: el("users-role-filter").value,
    search: el("users-search").value.trim(),
    limit: "200",
  });
  const { ok, data } = await api(`/api/ui/users?${q.toString()}`);
  if (!ok) {
    showAlert(data.error || "Failed to load CDMS users");
    return;
  }
  showAlert("");
  const users = data.users || [];
  el("users-tbody").innerHTML = users.map((u) => {
    const statusPill = u.access_blocked
      ? `<span class="pill pill-danger" title="${esc(u.block_reason)}">Blocked</span>`
      : (u.is_approved === false ? `<span class="pill pill-warn">Pending Approval</span>` : `<span class="pill pill-ok">Active</span>`);
    const toggleBtn = u.access_blocked
      ? `<button class="btn btn-xs btn-secondary" data-u-unblock="${esc(u.id)}">Unblock</button>`
      : `<button class="btn btn-xs btn-danger" data-u-block="${esc(u.id)}">Suspend</button>`;
    return `
    <tr>
      <td><strong>${esc(u.name || "-")}</strong></td>
      <td><span class="pill pill-muted">${esc(u.role_label)}</span></td>
      <td><code>${esc(u.login_id || "-")}</code></td>
      <td><div>${esc(u.email)}</div><div class="muted small">${esc(u.phone_number || "")}</div></td>
      <td>${esc(u.unit_name || "-")}</td>
      <td>${statusPill}</td>
      <td>
        <div class="btn-group">
          <button class="btn btn-xs btn-ghost" data-u-details="${esc(u.id)}">Details</button>
          <button class="btn btn-xs btn-secondary" data-u-edit="${esc(u.id)}">Edit</button>
          ${toggleBtn}
          <button class="btn btn-xs btn-danger" data-u-delete="${esc(u.id)}" data-u-label="${esc(u.login_id || u.email)}">Delete</button>
        </div>
      </td>
    </tr>`;
  }).join("") || `<tr><td colspan="7" class="muted">No matching CDMS users found.</td></tr>`;

  el("users-tbody").querySelectorAll("[data-u-details]").forEach((b) => b.addEventListener("click", () => openUserDetails(b.dataset.uDetails)));
  el("users-tbody").querySelectorAll("[data-u-edit]").forEach((b) => b.addEventListener("click", () => openEditUserModal(b.dataset.uEdit)));
  el("users-tbody").querySelectorAll("[data-u-block]").forEach((b) => b.addEventListener("click", async () => {
    const reason = prompt("Reason for suspending this user's CDMS access:", "Suspended by DevControl admin");
    if (reason === null) return;
    const res = await api(`/api/ui/users/${encodeURIComponent(b.dataset.uBlock)}/block`, { method: "POST", body: JSON.stringify({ Reason: reason }) });
    if (!res.ok) showAlert(res.data.error || "Failed to block user");
    else loadUsers();
  }));
  el("users-tbody").querySelectorAll("[data-u-unblock]").forEach((b) => b.addEventListener("click", async () => {
    const res = await api(`/api/ui/users/${encodeURIComponent(b.dataset.uUnblock)}/unblock`, { method: "POST" });
    if (!res.ok) showAlert(res.data.error || "Failed to unblock user");
    else loadUsers();
  }));
  el("users-tbody").querySelectorAll("[data-u-delete]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`Permanently DELETE user ${b.dataset.uLabel}? This removes their profile and Supabase Auth account.`)) return;
    const res = await api(`/api/ui/users/${encodeURIComponent(b.dataset.uDelete)}`, { method: "DELETE" });
    if (!res.ok) showAlert(res.data.error || "Failed to delete user");
    else loadUsers();
  }));
}

async function openUserDetails(uid) {
  const { ok, data } = await api(`/api/ui/users/${encodeURIComponent(uid)}`);
  if (!ok) {
    showAlert(data.error || "Failed to fetch user details");
    return;
  }
  el("details-modal-title").textContent = `${data.profile?.name || "User"} (${data.role_label})`;
  el("user-details-json").textContent = JSON.stringify(data, null, 2);
  el("user-details-modal").classList.remove("hidden");
}

async function openAddUserModal() {
  await ensureUserMeta();
  el("user-modal-title").textContent = "Add CDMS User";
  el("cdms-user-form").reset();
  el("u-id").value = "";
  el("u-role").disabled = false;
  el("u-pw-label").textContent = "Password (required)";
  el("u-password").required = true;
  el("user-form-error").classList.add("hidden");
  el("user-form-modal").classList.remove("hidden");
}

async function openEditUserModal(uid) {
  await ensureUserMeta();
  const { ok, data } = await api(`/api/ui/users/${encodeURIComponent(uid)}`);
  if (!ok) {
    showAlert(data.error || "Failed to load user for editing");
    return;
  }
  const p = data.profile || {};
  const rd = data.role_details || {};
  const info = data.user_info || {};
  el("user-modal-title").textContent = `Edit User — ${p.name || p.email}`;
  el("u-id").value = uid;
  el("u-role").value = String(p.role ?? 0);
  el("u-role").disabled = true;
  el("u-login-id").value = rd.regimental_no || rd.staff_id || "";
  el("u-name").value = p.name || "";
  el("u-email").value = p.email || "";
  el("u-phone").value = p.phone_number || info.phone || "";
  el("u-password").value = "";
  el("u-password").required = false;
  el("u-pw-label").textContent = "Reset Password (leave blank to keep current)";
  el("u-unit").value = rd.unit_id || "";
  el("u-rank").value = rd.rank ?? "";
  el("u-gender").value = info.gender || "";
  el("u-blood").value = info.blood_group || "";
  el("u-city").value = info.city || "";
  el("u-state").value = info.state || "";
  el("u-approved").checked = rd.is_approved !== false;
  el("u-login-access").checked = rd.login_access !== false;
  el("user-form-error").classList.add("hidden");
  el("user-form-modal").classList.remove("hidden");
}

// ==================== ANALYTICS, LOGS, EVENTS, TRACES ====================

async function loadAnalytics() {
  const { data } = await api("/api/ui/overview");
  const m = data.metrics || {};
  const vitals = m.web_vitals || [];
  el("vitals-grid").innerHTML = vitals.map((v) => `<div class="kpi-card"><div class="kpi-label">${esc(v.metric)}</div><div class="kpi-value">${esc(v.avg)}${v.metric === "CLS" ? "" : " ms"}</div><div class="kpi-sub">Samples: ${esc(v.samples)} | Good: ${esc(v.good)} | Warn: ${esc(v.needs_improvement)} | Poor: ${esc(v.poor)}</div></div>`).join("") || `<div class="muted">No frontend Core Web Vitals recorded yet — visit the app frontend first!</div>`;
  el("analytics-routes-tbody").innerHTML = (m.routes || []).map((r) => `<tr><td><code>${esc(r.route)}</code></td><td>${esc(r.requests)}</td><td>${esc(r.errors)}</td><td>${r.requests > 0 ? ((r.errors / r.requests) * 100).toFixed(1) : "0.0"}%</td><td>${esc(r.avg_ms)} ms</td></tr>`).join("") || `<tr><td colspan="5" class="muted">No route traffic yet.</td></tr>`;
}

function setLogsViewMode(mode) {
  logsViewMode = mode;
  el("mode-console-btn").className = mode === "console" ? "btn btn-primary" : "btn btn-secondary";
  el("mode-table-btn").className = mode === "table" ? "btn btn-primary" : "btn btn-secondary";
  el("logs-console-pane").classList.toggle("hidden", mode !== "console");
  el("logs-table-pane").classList.toggle("hidden", mode !== "table");
  loadLogs();
}

async function loadLogs() {
  const filterVal = el("logs-status-filter").value;
  const searchVal = el("logs-search").value;

  if (logsViewMode === "console") {
    const q = new URLSearchParams({ limit: "200", level: filterVal === "5xx" ? "ERROR" : filterVal, search: searchVal });
    const { ok, data } = await api(`/api/ui/console-logs?${q.toString()}`);
    if (!ok) {
      showAlert(data.error || "Unable to load console logs");
      return;
    }
    const combined = [];
    for (const c of data.console_logs || []) {
      combined.push({ ts: c.TimestampUtc, kind: "APP", level: c.Level, text: `[${c.Category}] ${c.Message}`, device: "", exception: c.Exception || "", traceId: c.TraceId || "" });
    }
    for (const h of data.http_logs || []) {
      const st = h.StatusCode;
      combined.push({ ts: h.TimestampUtc, kind: "HTTP", level: st >= 500 ? "ERROR" : st >= 400 ? "WARN" : "HTTP", text: `${h.ClientIp} "${h.Method} ${h.Path}" ${st} ${h.DurationMs}ms`, device: `${h.DeviceInfo || "Unknown"} · ${h.UserAgent || ""}`, exception: h.Error || "", traceId: h.TraceId || "" });
    }
    combined.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    const pane = el("logs-console-pane");
    pane.innerHTML = combined.slice(-250).map((line) => {
      const isErr = line.level === "ERROR" || line.level === "CRIT";
      const isWarn = line.level === "WARN";
      return `<div class="console-line ${isErr ? "lvl-err" : isWarn ? "lvl-warn" : ""}"><span class="c-time">${esc(String(line.ts).slice(11, 19))}</span><span class="c-tag ${isErr ? "err" : isWarn ? "warn" : line.kind === "HTTP" ? "ok" : "info"}">[${esc(line.level)}]</span><span class="c-msg">${esc(line.text)}</span>${line.device ? `<span class="c-device">📱 ${esc(line.device)}</span>` : ""}${line.traceId ? `<button class="link-btn" data-jump-trace="${esc(line.traceId)}">trace:${esc(line.traceId.slice(0, 8))}</button>` : ""}${line.exception ? `<div class="c-exc">${esc(line.exception)}</div>` : ""}</div>`;
    }).join("") || `<div class="muted small">Waiting for live console & request activity...</div>`;
    if (el("console-autoscroll").checked) pane.scrollTop = pane.scrollHeight;
    pane.querySelectorAll("[data-jump-trace]").forEach((b) => b.addEventListener("click", () => { el("traces-filter").value = b.dataset.jumpTrace; switchTab("traces"); }));
    return;
  }

  const q = new URLSearchParams({ limit: "150", status: filterVal === "ERROR" || filterVal === "WARN" ? "4xx+" : filterVal, search: searchVal });
  const { ok, data } = await api(`/api/ui/logs?${q.toString()}`);
  if (!ok) {
    showAlert(data.error || "Unable to load logs");
    return;
  }
  el("logs-tbody").innerHTML = (data.logs || []).map((l) => {
    const st = l.StatusCode;
    return `<tr><td>${esc(String(l.TimestampUtc).slice(11, 19))}</td><td><span class="pill ${st >= 500 ? "pill-danger" : st >= 400 ? "pill-warn" : "pill-ok"}">${esc(st)}</span></td><td><code>${esc(l.Method)} ${esc(l.Path)}</code>${l.Error ? ` <span class="pill pill-danger">${esc(l.Error)}</span>` : ""}</td><td>${esc(l.DurationMs)} ms</td><td title="${esc(l.UserAgent)}">${esc(l.DeviceInfo || l.UserAgent || "-")}</td><td>${esc(l.ClientIp)}</td><td><button class="link-btn" data-jump-trace="${esc(l.TraceId)}">${esc(l.TraceId)}</button></td></tr>`;
  }).join("") || `<tr><td colspan="7" class="muted">No matching HTTP logs yet.</td></tr>`;
  el("logs-tbody").querySelectorAll("[data-jump-trace]").forEach((b) => b.addEventListener("click", () => { el("traces-filter").value = b.dataset.jumpTrace; switchTab("traces"); }));
}

async function loadEvents() {
  const cat = el("events-category-filter").value;
  const { data } = await api(`/api/ui/events${cat ? `?category=${encodeURIComponent(cat)}` : ""}`);
  el("events-list").innerHTML = (data.events || []).map((ev) => {
    const sev = ev.severity || "INFO";
    const badge = sev === "ERROR" || sev === "CRIT" ? "pill-danger" : sev === "WARN" ? "pill-warn" : "pill-ok";
    return `<div class="event-row"><div><div class="event-title"><span class="pill ${badge}">${esc(ev.category)}</span> ${esc(ev.title)}</div><div class="event-meta">${esc(ev.detail || "")} · Actor: <code>${esc(ev.actor || "system")}</code></div></div><div class="muted small">${esc(String(ev.ts_utc).slice(0, 19).replace("T", " "))} UTC</div></div>`;
  }).join("") || `<div class="muted small">No operational events recorded yet.</div>`;
}

async function loadTraces() {
  const tid = el("traces-filter").value.trim();
  const { data } = await api(`/api/ui/traces${tid ? `?trace_id=${encodeURIComponent(tid)}` : ""}`);
  el("traces-tbody").innerHTML = (data.traces || []).map((t) => `<tr><td>${esc(String(t.start_time_utc).slice(11, 19))}</td><td><code>${esc(t.name || `${t.http_method} ${t.http_route}`)}</code></td><td><span class="pill ${t.is_error ? "pill-danger" : "pill-ok"}">HTTP ${esc(t.http_status)}</span></td><td>${esc(t.duration_ms)} ms</td><td>${esc(t.client_ip || "-")}</td><td><code>${esc(t.trace_id)}</code></td></tr>`).join("") || `<tr><td colspan="6" class="muted">No OTLP traces recorded yet.</td></tr>`;
}

function renderSqlBanner(containerId, sqlText) {
  const box = el(containerId);
  if (!sqlText) { box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;"><div><strong>One-Time Supabase Setup Needed:</strong> Run <code>server/sql/control_plane.sql</code> in Supabase Dashboard -> SQL Editor so Feature Flags & Access Rules persist in Postgres.</div><button type="button" class="btn btn-primary" id="${containerId}-copy">Copy SQL</button></div>`;
  el(`${containerId}-copy`).addEventListener("click", async () => { await navigator.clipboard.writeText(sqlText); el(`${containerId}-copy`).textContent = "Copied!"; });
}

async function loadFlags() {
  const { ok, data } = await api("/api/ui/flags");
  if (!ok) { showAlert(data.error || "Failed to load feature flags"); return; }
  renderSqlBanner("flags-sql-banner", data.needs_sql_setup ? data.control_plane_sql : null);
  el("flags-grid").innerHTML = (data.flags || []).map((f) => {
    const warn = (f.Key === "maintenance_mode" || f.Key === "read_only_mode") && f.Enabled;
    return `<div class="flag-card ${warn ? "flag-warn" : ""}"><div><div><strong>${esc(f.Key)}</strong></div><div class="muted small">${esc(f.Description || "Runtime toggle")}</div></div><label class="switch"><input type="checkbox" data-flag-key="${esc(f.Key)}" ${f.Enabled ? "checked" : ""} /><span class="slider"></span></label></div>`;
  }).join("");
  document.querySelectorAll("[data-flag-key]").forEach((chk) => chk.addEventListener("change", async () => {
    const { ok: uOk, data: uData } = await api(`/api/ui/flags/${encodeURIComponent(chk.dataset.flagKey)}`, { method: "POST", body: JSON.stringify({ enabled: chk.checked }) });
    if (!uOk) { chk.checked = !chk.checked; showAlert(uData.error || "Could not update flag"); }
    else { showAlert(""); loadFlags(); }
  }));
}

async function loadFirewall() {
  const { ok, data } = await api("/api/ui/access");
  renderSqlBanner("firewall-sql-banner", data.needs_sql_setup ? data.control_plane_sql : null);
  if (!ok && !data.needs_sql_setup) { showAlert(data.error || "Could not load access rules"); return; }
  showAlert("");
  el("rules-tbody").innerHTML = (data.rules || []).map((r) => `<tr><td><span class="pill ${r.rule_type === "ip_allow" ? "pill-ok" : "pill-danger"}">${esc(r.rule_type)}</span></td><td><code>${esc(r.target_value)}</code></td><td>${esc(r.reason || "-")}</td><td>${esc(String(r.created_at || "").slice(0, 19).replace("T", " "))}</td><td><button class="btn btn-ghost" data-del-rule="${esc(r.id)}">Remove</button></td></tr>`).join("") || `<tr><td colspan="5" class="muted">No active firewall/access rules configured.</td></tr>`;
  document.querySelectorAll("[data-del-rule]").forEach((btn) => btn.addEventListener("click", async () => { await api(`/api/ui/access/${encodeURIComponent(btn.dataset.delRule)}`, { method: "DELETE" }); loadFirewall(); }));
}

async function loadDatabase() {
  const { ok, data } = await api("/api/ui/database");
  if (!ok) { showAlert(data.error || "Failed to load database stats"); return; }
  renderSqlBanner("db-sql-banner", !data.control_plane_tables_ready ? data.control_plane_sql : null);
  el("db-tables-tbody").innerHTML = Object.entries(data.tables || {}).map(([name, count]) => `<tr><td><code>public.${esc(name)}</code></td><td>${count === null ? "-" : esc(count)}</td><td><span class="pill ${count === null ? "pill-warn" : "pill-ok"}">${count === null ? "Missing Table" : "Ready"}</span></td></tr>`).join("");
}

async function loadGrafanaStatus(forceReload = false) {
  const checkBtn = el("check-grafana-btn");
  const refreshBtn = el("refresh-now-btn");
  const box = el("grafana-status-box");
  const embedCard = el("grafana-embed-card");
  if (checkBtn) { checkBtn.disabled = true; checkBtn.textContent = "Checking..."; }
  if (refreshBtn && currentTab === "grafana") { refreshBtn.disabled = true; refreshBtn.textContent = "Refreshing..."; }
  try {
    const { ok, data } = await api("/api/ui/grafana-status");
    if (!ok) {
      showAlert(data.error || "Failed to check Grafana/Prometheus status");
      return;
    }
    const host = window.location.hostname || "localhost";
    const proto = window.location.protocol === "https:" ? "https:" : "http:";
    const grafanaUrl = `${proto}//${host}:3001`;
    const promUrl = `${proto}//${host}:9090`;
    if (el("open-grafana-link")) el("open-grafana-link").href = grafanaUrl;
    if (el("open-prometheus-link")) el("open-prometheus-link").href = promUrl;

    box.innerHTML = `
      <div class="uptime-row"><span>Backup Grafana UI (<code>${esc(grafanaUrl)}</code>)</span><span class="pill ${data.grafana_online ? "pill-ok" : "pill-warn"}">${data.grafana_online ? `Online (${esc(data.grafana_latency_ms || 0)} ms)` : "Stopped"}</span></div>
      <div class="uptime-row"><span>Backup Prometheus UI (<code>${esc(promUrl)}</code>)</span><span class="pill ${data.prometheus_online ? "pill-ok" : "pill-warn"}">${data.prometheus_online ? `Online (${esc(data.prometheus_latency_ms || 0)} ms)` : "Stopped"}</span></div>
      <div class="uptime-row"><span>Run BOTH Custom DevControl + Grafana at once:</span><code>${esc(data.switch_cmd_both)}</code></div>
      <div class="uptime-row"><span>Switch to Grafana stack only:</span><code>${esc(data.switch_cmd_grafana_only)}</code></div>
      <div class="muted small" style="margin-top:4px;">Last checked: <code>${esc(data.checked_at_utc || "just now")}</code>${data.grafana_online && data.grafana_probe_url ? ` · Target: <code>${esc(data.grafana_probe_url)}</code>` : ""}</div>
    `;
    if (data.grafana_online) {
      embedCard.classList.remove("hidden");
      const iframe = el("grafana-iframe");
      if (!iframe.src || forceReload) iframe.src = grafanaUrl;
    } else {
      embedCard.classList.add("hidden");
    }
  } finally {
    if (checkBtn) { checkBtn.disabled = false; checkBtn.textContent = "Check Status"; }
    if (refreshBtn) { refreshBtn.disabled = false; refreshBtn.textContent = "Refresh"; }
  }
}

async function loadSecurityInfo() {
  const { data } = await api("/api/ui/security/info");
  el("security-summary").innerHTML = `
    <div class="uptime-row"><span>Admin Username</span><code>${esc(data.username)}</code></div>
    <div class="uptime-row"><span>Secret Key Prefix</span><code>${esc(data.secret_key_prefix)}</code></div>
    <div class="uptime-row"><span>Recovery Code Prefix</span><code>${esc(data.recovery_code_prefix)}</code></div>
    <div class="uptime-row"><span>Key Version</span><code>v${esc(data.key_version)}</code></div>
    <div class="uptime-row"><span>Brute-Force Protection</span><span>${esc(data.lockout_policy)}</span></div>
  `;
}

async function runEdgeAudit() {
  el("edge-audit-results").innerHTML = `<span class="muted">Running live probe...</span>`;
  const { data } = await api("/api/ui/edge-audit");
  const renderProbe = (label, item) => `
    <div class="card" style="padding:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong>${esc(label)}: ${esc(item.url)}</strong>
        <span class="pill ${item.ok ? "pill-ok" : "pill-danger"}">HTTP ${esc(item.status_code)} (${esc(item.latency_ms)}ms)</span>
      </div>
      <div class="muted small" style="margin-bottom:8px;">Server/CDN: <code>${esc(item.cdn_server)}</code> | Cache-Control: <code>${esc(item.cache_control || "none")}</code></div>
      <div class="list-stack">${Object.entries(item.security_headers || {}).map(([k, v]) => `<div class="uptime-row"><span><code>${esc(k)}</code></span><span class="pill ${v ? "pill-ok" : "pill-warn"}">${v ? esc(v) : "Missing"}</span></div>`).join("")}</div>
    </div>`;
  el("edge-audit-results").innerHTML = renderProbe("Frontend", data.frontend) + renderProbe("Backend API", data.backend);
}

async function boot() {
  el("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    el("login-error").classList.add("hidden");
    const { ok, data } = await api("/api/ui/login", {
      method: "POST",
      body: JSON.stringify({ username: el("username-input").value, password: el("password-input").value, secret_key: el("secret-key-input").value }),
    });
    if (ok && data.authenticated) {
      el("password-input").value = "";
      el("secret-key-input").value = "";
      showApp(data.username);
    } else {
      el("login-error").textContent = data.error || "Invalid login credentials";
      el("login-error").classList.remove("hidden");
    }
  });

  el("toggle-recover-btn").addEventListener("click", () => el("recover-box").classList.toggle("hidden"));
  el("recover-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    el("recover-error").classList.add("hidden");
    const { ok, data } = await api("/api/ui/recover", {
      method: "POST",
      body: JSON.stringify({
        recovery_key: el("rec-key-input").value,
        new_username: el("rec-user-input").value,
        new_password: el("rec-pw-input").value,
      }),
    });
    if (!ok) {
      el("recover-error").textContent = data.error || "Recovery failed";
      el("recover-error").classList.remove("hidden");
    } else {
      el("recover-new-secret").textContent = data.new_secret_key;
      el("recover-success").classList.remove("hidden");
      el("username-input").value = data.username;
      el("secret-key-input").value = data.new_secret_key;
    }
  });
  el("copy-recover-secret-btn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(el("recover-new-secret").textContent);
    el("copy-recover-secret-btn").textContent = "Copied!";
  });

  el("logout-btn").addEventListener("click", async () => { await api("/api/ui/logout", { method: "POST" }); showLogin(); });
  document.querySelectorAll(".nav-item").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));
  el("quick-grafana-switch").addEventListener("click", () => switchTab("grafana"));
  el("check-grafana-btn").addEventListener("click", () => loadGrafanaStatus(true));

  el("refresh-now-btn").addEventListener("click", async () => {
    const btn = el("refresh-now-btn");
    btn.disabled = true;
    btn.textContent = "Refreshing...";
    try {
      if (currentTab === "grafana") await loadGrafanaStatus(true);
      else await loadActiveTab();
    } finally {
      btn.disabled = false;
      btn.textContent = "Refresh";
    }
  });
  el("mode-console-btn").addEventListener("click", () => setLogsViewMode("console"));
  el("mode-table-btn").addEventListener("click", () => setLogsViewMode("table"));
  el("logs-apply-btn").addEventListener("click", loadLogs);
  el("events-refresh-btn").addEventListener("click", loadEvents);
  el("events-category-filter").addEventListener("change", loadEvents);
  el("traces-apply-btn").addEventListener("click", loadTraces);
  el("traces-clear-btn").addEventListener("click", () => { el("traces-filter").value = ""; loadTraces(); });

  // Devices tab
  el("devices-search-btn").addEventListener("click", loadDevices);
  el("devices-filter").addEventListener("change", loadDevices);
  el("devices-clear-btn").addEventListener("click", async () => {
    if (!confirm("Clear persisted visitor device history? Active visits will re-appear as traffic arrives.")) return;
    await api("/api/ui/devices/clear-history", { method: "POST" });
    loadDevices();
  });

  // Users modal
  el("users-search-btn").addEventListener("click", loadUsers);
  el("users-role-filter").addEventListener("change", loadUsers);
  el("open-add-user-btn").addEventListener("click", openAddUserModal);
  el("close-user-modal").addEventListener("click", () => el("user-form-modal").classList.add("hidden"));
  el("close-details-modal").addEventListener("click", () => el("user-details-modal").classList.add("hidden"));
  el("cdms-user-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    el("user-form-error").classList.add("hidden");
    const uid = el("u-id").value.trim();
    const isEdit = Boolean(uid);
    const payload = isEdit
      ? {
          Name: el("u-name").value.trim(),
          Email: el("u-email").value.trim(),
          Phone: el("u-phone").value.trim(),
          NewPassword: el("u-password").value || null,
          LoginId: el("u-login-id").value.trim(),
          UnitId: el("u-unit").value || null,
          Rank: el("u-rank").value.trim() || null,
          IsApproved: el("u-approved").checked,
          LoginAccess: el("u-login-access").checked,
          Gender: el("u-gender").value.trim(),
          BloodGroup: el("u-blood").value.trim(),
          City: el("u-city").value.trim(),
          State: el("u-state").value.trim(),
        }
      : {
          Role: Number(el("u-role").value),
          Name: el("u-name").value.trim(),
          Email: el("u-email").value.trim(),
          Phone: el("u-phone").value.trim(),
          Password: el("u-password").value,
          LoginId: el("u-login-id").value.trim(),
          UnitId: el("u-unit").value || null,
          Rank: el("u-rank").value.trim() || null,
          IsApproved: el("u-approved").checked,
          LoginAccess: el("u-login-access").checked,
          Gender: el("u-gender").value.trim(),
          BloodGroup: el("u-blood").value.trim(),
        };

    const res = await api(isEdit ? `/api/ui/users/${encodeURIComponent(uid)}` : "/api/ui/users", {
      method: isEdit ? "PUT" : "POST",
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      el("user-form-error").textContent = res.data.error || "Failed to save user";
      el("user-form-error").classList.remove("hidden");
    } else {
      el("user-form-modal").classList.add("hidden");
      loadUsers();
    }
  });

  // Security keys
  el("rotate-key-btn").addEventListener("click", async () => {
    const { ok, data } = await api("/api/ui/security/rotate-key", { method: "POST" });
    if (!ok) { showAlert(data.error || "Failed to rotate secret key"); return; }
    el("rotated-key-label").textContent = "New Secret Key (copy & save now — shown once!):";
    el("rotated-key-value").textContent = data.new_secret_key;
    el("rotated-key-box").classList.remove("hidden");
    loadSecurityInfo();
  });
  el("gen-recovery-btn").addEventListener("click", async () => {
    const { ok, data } = await api("/api/ui/security/generate-recovery-code", { method: "POST" });
    if (!ok) { showAlert(data.error || "Failed to generate recovery code"); return; }
    el("rotated-key-label").textContent = "One-Time Recovery Code (save offline to reset forgotten credentials!):";
    el("rotated-key-value").textContent = data.recovery_code;
    el("rotated-key-box").classList.remove("hidden");
    loadSecurityInfo();
  });
  el("copy-rotated-key-btn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(el("rotated-key-value").textContent);
    el("copy-rotated-key-btn").textContent = "Copied!";
  });
  el("update-creds-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = el("creds-update-msg");
    const { ok, data } = await api("/api/ui/security/update-credentials", {
      method: "POST",
      body: JSON.stringify({
        current_password: el("sec-curr-password").value,
        current_secret_key: el("sec-curr-key").value,
        new_username: el("sec-new-user").value,
        new_password: el("sec-new-password").value,
      }),
    });
    if (!ok) { msg.textContent = data.error || "Update failed"; msg.style.color = "#fca5a5"; }
    else {
      msg.textContent = `Updated username to '${data.username}' (v${data.key_version})`;
      msg.style.color = "#34d399";
      el("logged-user-badge").textContent = `Admin: ${data.username} (3FA)`;
      el("update-creds-form").reset();
      loadSecurityInfo();
    }
  });

  // Flags, Access, DB, Edge
  el("create-flag-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const { ok, data } = await api(`/api/ui/flags/${encodeURIComponent(el("new-flag-key").value.trim())}`, {
      method: "POST",
      body: JSON.stringify({ enabled: el("new-flag-enabled").checked, description: el("new-flag-desc").value.trim() || null }),
    });
    if (!ok) showAlert(data.error || "Failed to save flag");
    else { el("new-flag-key").value = ""; el("new-flag-desc").value = ""; loadFlags(); }
  });
  el("create-rule-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const { ok, data } = await api("/api/ui/access", {
      method: "POST",
      body: JSON.stringify({ rule_type: el("rule-type").value, target_value: el("rule-target").value.trim(), reason: el("rule-reason").value.trim() }),
    });
    if (!ok) showAlert(data.error || "Failed to add access rule");
    else { el("rule-target").value = ""; el("rule-reason").value = ""; loadFirewall(); }
  });
  el("refresh-cache-btn").addEventListener("click", async () => { await api("/api/ui/cache-refresh", { method: "POST" }); loadFirewall(); });
  el("db-ro-on").addEventListener("click", async () => { await api("/api/ui/flags/read_only_mode", { method: "POST", body: JSON.stringify({ enabled: true }) }); loadDatabase(); });
  el("db-ro-off").addEventListener("click", async () => { await api("/api/ui/flags/read_only_mode", { method: "POST", body: JSON.stringify({ enabled: false }) }); loadDatabase(); });
  el("run-edge-audit-btn").addEventListener("click", runEdgeAudit);
  el("deploy-render-btn").addEventListener("click", async () => { const { data } = await api("/api/ui/deploy/render", { method: "POST" }); el("deploy-result").textContent = JSON.stringify(data); });
  el("deploy-vercel-btn").addEventListener("click", async () => { const { data } = await api("/api/ui/deploy/vercel", { method: "POST" }); el("deploy-result").textContent = JSON.stringify(data); });

  const setupRefresh = () => {
    if (autoRefreshTimer) clearInterval(autoRefreshTimer);
    if (el("auto-refresh-toggle").checked) {
      autoRefreshTimer = setInterval(() => {
        if (!el("app-shell").classList.contains("hidden") && ["overview", "devices", "analytics", "logs", "events", "traces"].includes(currentTab)) {
          loadActiveTab();
        }
      }, 3000);
    }
  };
  el("auto-refresh-toggle").addEventListener("change", setupRefresh);
  setupRefresh();

  const { data } = await api("/api/ui/session");
  if (data.authenticated) showApp(data.username);
  else showLogin();
}

boot();
