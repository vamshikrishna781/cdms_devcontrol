let currentTab = "overview";
let logsViewMode = "console";
let autoRefreshTimer = null;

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
  if (resp.status === 401 && path !== "/api/ui/login") {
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
    else if (currentTab === "analytics") await loadAnalytics();
    else if (currentTab === "logs") await loadLogs();
    else if (currentTab === "events") await loadEvents();
    else if (currentTab === "traces") await loadTraces();
    else if (currentTab === "flags") await loadFlags();
    else if (currentTab === "users") await loadUsers();
    else if (currentTab === "firewall") await loadFirewall();
    else if (currentTab === "database") await loadDatabase();
    else if (currentTab === "security") await loadSecurityInfo();
    else if (currentTab === "grafana") await loadGrafanaStatus();
  } catch (err) {
    if (err.message !== "Unauthorized") {
      showAlert(`Error loading ${currentTab}: ${err.message}`);
    }
  }
}

function renderStatusPills(ov) {
  const pills = [];
  if (ov.backend_connected) {
    pills.push(`<span class="pill pill-ok">API Connected</span>`);
  } else {
    pills.push(`<span class="pill pill-danger">API Offline</span>`);
  }
  if (ov.ready?.supabase_reachable) {
    pills.push(`<span class="pill pill-ok">Supabase Healthy</span>`);
  } else {
    pills.push(`<span class="pill pill-warn">Supabase Check Pending</span>`);
  }
  const flags = ov.status?.flags || [];
  const maint = flags.find((f) => f.Key === "maintenance_mode")?.Enabled;
  const ro = flags.find((f) => f.Key === "read_only_mode")?.Enabled;
  if (maint) pills.push(`<span class="pill pill-danger">MAINTENANCE MODE ON</span>`);
  if (ro) pills.push(`<span class="pill pill-warn">READ-ONLY MODE ON</span>`);
  el("status-pills").innerHTML = pills.join("");
}

function renderSvgChart(history) {
  const box = el("history-chart");
  if (!history || history.length < 2) {
    box.innerHTML = `<div class="muted small">Collecting telemetry snapshots... chart appears after ~30 seconds.</div>`;
    return;
  }
  const w = 520;
  const h = 150;
  const pad = 16;
  const vals = history.map((pt) => Number(pt.avg_latency_ms || 0));
  const maxVal = Math.max(...vals, 10);
  const stepX = (w - pad * 2) / Math.max(1, vals.length - 1);
  const pts = vals
    .map((v, i) => {
      const x = pad + i * stepX;
      const y = h - pad - (v / maxVal) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const latestReq = history[history.length - 1]?.total_requests ?? 0;
  el("chart-caption").textContent = `Max avg latency: ${maxVal.toFixed(1)} ms | Total requests: ${latestReq}`;
  box.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="Latency chart">
      <polyline fill="none" stroke="#3b82f6" stroke-width="2.5" points="${pts}" />
    </svg>
  `;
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
  el("overview-kpis").innerHTML = kpis
    .map(
      ([label, val, sub]) => `
    <div class="kpi-card">
      <div class="kpi-label">${esc(label)}</div>
      <div class="kpi-value">${esc(val)}</div>
      <div class="kpi-sub">${esc(sub)}</div>
    </div>`
    )
    .join("");

  renderSvgChart(data.history || []);

  el("uptime-summary").textContent = `${data.uptime_pct ?? 100}% healthy`;
  el("uptime-list").innerHTML =
    (data.uptime_checks || [])
      .map(
        (u) => `
      <div class="uptime-row">
        <span>${esc(u.ts_utc.slice(11, 19))} UTC — ${esc(u.target)}</span>
        <span class="pill ${u.ok ? "pill-ok" : "pill-danger"}">HTTP ${esc(u.status_code)} (${esc(u.latency_ms)}ms)</span>
      </div>`
      )
      .join("") || `<div class="muted small">Waiting for first heartbeat probe...</div>`;

  const routes = m.routes || [];
  el("routes-tbody").innerHTML =
    routes
      .map(
        (r) => `
      <tr>
        <td><code>${esc(r.route)}</code></td>
        <td>${esc(r.requests)}</td>
        <td>${r.errors > 0 ? `<span class="pill pill-warn">${esc(r.errors)}</span>` : "0"}</td>
        <td>${esc(r.avg_ms)} ms</td>
      </tr>`
      )
      .join("") || `<tr><td colspan="4" class="muted">No API requests recorded yet.</td></tr>`;
}

async function loadAnalytics() {
  const { data } = await api("/api/ui/overview");
  const m = data.metrics || {};
  const vitals = m.web_vitals || [];

  el("vitals-grid").innerHTML =
    vitals
      .map(
        (v) => `
      <div class="kpi-card">
        <div class="kpi-label">${esc(v.metric)}</div>
        <div class="kpi-value">${esc(v.avg)}${v.metric === "CLS" ? "" : " ms"}</div>
        <div class="kpi-sub">Samples: ${esc(v.samples)} | Good: ${esc(v.good)} | Warn: ${esc(v.needs_improvement)} | Poor: ${esc(v.poor)}</div>
      </div>`
      )
      .join("") || `<div class="muted">No frontend Core Web Vitals recorded yet — visit the app frontend first!</div>`;

  const routes = m.routes || [];
  el("analytics-routes-tbody").innerHTML =
    routes
      .map((r) => {
        const errRate = r.requests > 0 ? ((r.errors / r.requests) * 100).toFixed(1) : "0.0";
        return `
        <tr>
          <td><code>${esc(r.route)}</code></td>
          <td>${esc(r.requests)}</td>
          <td>${esc(r.errors)}</td>
          <td>${esc(errRate)}%</td>
          <td>${esc(r.avg_ms)} ms</td>
        </tr>`;
      })
      .join("") || `<tr><td colspan="5" class="muted">No route traffic yet.</td></tr>`;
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
    const q = new URLSearchParams({
      limit: "200",
      level: filterVal === "5xx" ? "ERROR" : filterVal,
      search: searchVal,
    });
    const { ok, data } = await api(`/api/ui/console-logs?${q.toString()}`);
    if (!ok) {
      showAlert(data.error || "Unable to load console logs");
      return;
    }

    const combined = [];
    for (const c of data.console_logs || []) {
      combined.push({
        ts: c.TimestampUtc,
        kind: "APP",
        level: c.Level,
        text: `[${c.Category}] ${c.Message}`,
        device: "",
        exception: c.Exception || "",
        traceId: c.TraceId || "",
      });
    }
    for (const h of data.http_logs || []) {
      const st = h.StatusCode;
      const lvl = st >= 500 ? "ERROR" : st >= 400 ? "WARN" : "HTTP";
      combined.push({
        ts: h.TimestampUtc,
        kind: "HTTP",
        level: lvl,
        text: `${h.ClientIp} "${h.Method} ${h.Path}" ${st} ${h.DurationMs}ms`,
        device: `${h.DeviceInfo || "Unknown"} · ${h.UserAgent || ""}`,
        exception: h.Error || "",
        traceId: h.TraceId || "",
      });
    }

    combined.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));

    const pane = el("logs-console-pane");
    pane.innerHTML =
      combined
        .slice(-250)
        .map((line) => {
          const isErr = line.level === "ERROR" || line.level === "CRIT";
          const isWarn = line.level === "WARN";
          const rowCls = isErr ? "lvl-err" : isWarn ? "lvl-warn" : "";
          const tagCls = isErr ? "err" : isWarn ? "warn" : line.kind === "HTTP" ? "ok" : "info";
          const tsShort = String(line.ts).slice(11, 19);
          return `
          <div class="console-line ${rowCls}">
            <span class="c-time">${esc(tsShort)}</span>
            <span class="c-tag ${tagCls}">[${esc(line.level)}]</span>
            <span class="c-msg">${esc(line.text)}</span>
            ${line.device ? `<span class="c-device">📱 ${esc(line.device)}</span>` : ""}
            ${line.traceId ? `<button class="link-btn" data-jump-trace="${esc(line.traceId)}">trace:${esc(line.traceId.slice(0, 8))}</button>` : ""}
            ${line.exception ? `<div class="c-exc">${esc(line.exception)}</div>` : ""}
          </div>`;
        })
        .join("") || `<div class="muted small">Waiting for live console & request activity...</div>`;

    if (el("console-autoscroll").checked) {
      pane.scrollTop = pane.scrollHeight;
    }

    pane.querySelectorAll("[data-jump-trace]").forEach((btn) => {
      btn.addEventListener("click", () => {
        el("traces-filter").value = btn.dataset.jumpTrace;
        switchTab("traces");
      });
    });
    return;
  }

  // Table view
  const q = new URLSearchParams({
    limit: "150",
    status: filterVal === "ERROR" ? "4xx+" : filterVal === "WARN" ? "4xx+" : filterVal,
    search: searchVal,
  });
  const { ok, data } = await api(`/api/ui/logs?${q.toString()}`);
  if (!ok) {
    showAlert(data.error || "Unable to load logs");
    return;
  }
  const logs = data.logs || [];
  el("logs-tbody").innerHTML =
    logs
      .map((l) => {
        const st = l.StatusCode;
        const badge = st >= 500 ? "pill-danger" : st >= 400 ? "pill-warn" : "pill-ok";
        return `
        <tr>
          <td>${esc(String(l.TimestampUtc).slice(11, 19))}</td>
          <td><span class="pill ${badge}">${esc(st)}</span></td>
          <td><code>${esc(l.Method)} ${esc(l.Path)}</code>${l.Error ? ` <span class="pill pill-danger">${esc(l.Error)}</span>` : ""}</td>
          <td>${esc(l.DurationMs)} ms</td>
          <td title="${esc(l.UserAgent)}">${esc(l.DeviceInfo || l.UserAgent || "-")}</td>
          <td>${esc(l.ClientIp)}</td>
          <td><button class="link-btn" data-jump-trace="${esc(l.TraceId)}">${esc(l.TraceId)}</button></td>
        </tr>`;
      })
      .join("") || `<tr><td colspan="7" class="muted">No matching HTTP logs yet.</td></tr>`;

  el("logs-tbody").querySelectorAll("[data-jump-trace]").forEach((btn) => {
    btn.addEventListener("click", () => {
      el("traces-filter").value = btn.dataset.jumpTrace;
      switchTab("traces");
    });
  });
}

async function loadEvents() {
  const cat = el("events-category-filter").value;
  const q = cat ? `?category=${encodeURIComponent(cat)}` : "";
  const { data } = await api(`/api/ui/events${q}`);
  const events = data.events || [];
  el("events-list").innerHTML =
    events
      .map((ev) => {
        const sev = ev.severity || "INFO";
        const badge = sev === "ERROR" || sev === "CRIT" ? "pill-danger" : sev === "WARN" ? "pill-warn" : "pill-ok";
        return `
        <div class="event-row">
          <div>
            <div class="event-title">
              <span class="pill ${badge}">${esc(ev.category)}</span>
              ${esc(ev.title)}
            </div>
            <div class="event-meta">${esc(ev.detail || "")} · Actor: <code>${esc(ev.actor || "system")}</code></div>
          </div>
          <div class="muted small">${esc(String(ev.ts_utc).slice(0, 19).replace("T", " "))} UTC</div>
        </div>`;
      })
      .join("") || `<div class="muted small">No operational events recorded yet.</div>`;
}

async function loadTraces() {
  const tid = el("traces-filter").value.trim();
  const q = tid ? `?trace_id=${encodeURIComponent(tid)}` : "";
  const { data } = await api(`/api/ui/traces${q}`);
  const traces = data.traces || [];
  el("traces-tbody").innerHTML =
    traces
      .map((t) => {
        const badge = t.is_error ? "pill-danger" : "pill-ok";
        return `
        <tr>
          <td>${esc(String(t.start_time_utc).slice(11, 19))}</td>
          <td><code>${esc(t.name || `${t.http_method} ${t.http_route}`)}</code></td>
          <td><span class="pill ${badge}">HTTP ${esc(t.http_status)}</span></td>
          <td>${esc(t.duration_ms)} ms</td>
          <td>${esc(t.client_ip || "-")}</td>
          <td><code>${esc(t.trace_id)}</code></td>
        </tr>`;
      })
      .join("") || `<tr><td colspan="6" class="muted">No OTLP traces recorded yet.</td></tr>`;
}

function renderSqlBanner(containerId, sqlText) {
  const box = el(containerId);
  if (!sqlText) {
    box.classList.add("hidden");
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
      <div>
        <strong>One-Time Supabase Setup Needed:</strong> Run <code>server/sql/control_plane.sql</code> in Supabase Dashboard -> SQL Editor so Feature Flags & Access Rules persist in Postgres.
      </div>
      <button type="button" class="btn btn-primary" id="${containerId}-copy">Copy SQL</button>
    </div>
  `;
  el(`${containerId}-copy`).addEventListener("click", async () => {
    await navigator.clipboard.writeText(sqlText);
    el(`${containerId}-copy`).textContent = "Copied!";
  });
}

async function loadFlags() {
  const { ok, data } = await api("/api/ui/flags");
  if (!ok) {
    showAlert(data.error || "Failed to load feature flags");
    return;
  }
  renderSqlBanner("flags-sql-banner", data.needs_sql_setup ? data.control_plane_sql : null);
  const flags = data.flags || [];
  el("flags-grid").innerHTML = flags
    .map((f) => {
      const warn = (f.Key === "maintenance_mode" || f.Key === "read_only_mode") && f.Enabled;
      return `
      <div class="flag-card ${warn ? "flag-warn" : ""}">
        <div>
          <div><strong>${esc(f.Key)}</strong></div>
          <div class="muted small">${esc(f.Description || "Runtime toggle")}</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-flag-key="${esc(f.Key)}" ${f.Enabled ? "checked" : ""} />
          <span class="slider"></span>
        </label>
      </div>`;
    })
    .join("");

  document.querySelectorAll("[data-flag-key]").forEach((chk) => {
    chk.addEventListener("change", async () => {
      const key = chk.dataset.flagKey;
      const { ok: uOk, data: uData } = await api(`/api/ui/flags/${encodeURIComponent(key)}`, {
        method: "POST",
        body: JSON.stringify({ enabled: chk.checked }),
      });
      if (!uOk) {
        chk.checked = !chk.checked;
        showAlert(uData.error || "Could not update flag (run control_plane.sql in Supabase first)");
      } else {
        showAlert("");
        loadFlags();
      }
    });
  });
}

async function loadFirewall() {
  const { ok, data } = await api("/api/ui/access");
  renderSqlBanner("firewall-sql-banner", data.needs_sql_setup ? data.control_plane_sql : null);
  if (!ok && !data.needs_sql_setup) {
    showAlert(data.error || "Could not load access rules");
    return;
  }
  showAlert("");
  const rules = data.rules || [];
  el("rules-tbody").innerHTML =
    rules
      .map(
        (r) => `
      <tr>
        <td><span class="pill ${r.rule_type === "ip_allow" ? "pill-ok" : "pill-danger"}">${esc(r.rule_type)}</span></td>
        <td><code>${esc(r.target_value)}</code></td>
        <td>${esc(r.reason || "-")}</td>
        <td>${esc(String(r.created_at || "").slice(0, 19).replace("T", " "))}</td>
        <td><button class="btn btn-ghost" data-del-rule="${esc(r.id)}">Remove</button></td>
      </tr>`
      )
      .join("") || `<tr><td colspan="5" class="muted">No active firewall/access rules configured.</td></tr>`;

  document.querySelectorAll("[data-del-rule]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api(`/api/ui/access/${encodeURIComponent(btn.dataset.delRule)}`, { method: "DELETE" });
      loadFirewall();
    });
  });
}

async function loadDatabase() {
  const { ok, data } = await api("/api/ui/database");
  if (!ok) {
    showAlert(data.error || "Failed to load database stats");
    return;
  }
  renderSqlBanner("db-sql-banner", !data.control_plane_tables_ready ? data.control_plane_sql : null);
  const tables = data.tables || {};
  el("db-tables-tbody").innerHTML = Object.entries(tables)
    .map(
      ([name, count]) => `
    <tr>
      <td><code>public.${esc(name)}</code></td>
      <td>${count === null ? "-" : esc(count)}</td>
      <td><span class="pill ${count === null ? "pill-warn" : "pill-ok"}">${count === null ? "Missing Table" : "Ready"}</span></td>
    </tr>`
    )
    .join("");
}

async function loadSecurityInfo() {
  const { data } = await api("/api/ui/security/info");
  el("security-summary").innerHTML = `
    <div class="uptime-row"><span>Admin Username</span><code>${esc(data.username)}</code></div>
    <div class="uptime-row"><span>Secret Key Prefix</span><code>${esc(data.secret_key_prefix)}</code></div>
    <div class="uptime-row"><span>Key Version</span><code>v${esc(data.key_version)}</code></div>
    <div class="uptime-row"><span>Unused Offline Recovery Codes</span><code>${esc(data.recovery_codes_remaining ?? 0)}</code></div>
    <div class="uptime-row"><span>Brute-Force Protection</span><span>${esc(data.lockout_policy)}</span></div>
    <div class="uptime-row"><span>Required Factors</span><span>${esc((data.auth_factors || []).join(" + "))}</span></div>
  `;
}

let userLookupsCache = null;

async function ensureUserLookups() {
  if (userLookupsCache) return userLookupsCache;
  const { ok, data } = await api("/api/ui/users/lookups");
  if (ok) userLookupsCache = data;
  return userLookupsCache || { units: [], institutions: [], ranks: [] };
}

function populateUserLookups(lookups) {
  el("um-unit").innerHTML =
    `<option value="">-- Select Unit --</option>` +
    (lookups.units || []).map((u) => `<option value="${esc(u.id)}">${esc(u.name || u.long_name)}</option>`).join("");
  el("um-institution").innerHTML =
    `<option value="">-- Select Institution --</option>` +
    (lookups.institutions || []).map((i) => `<option value="${esc(i.id)}">${esc(i.institution_name)}</option>`).join("");
  el("um-rank").innerHTML =
    `<option value="">-- Select Rank --</option>` +
    (lookups.ranks || []).map((r) => `<option value="${esc(r.id)}">${esc(r.rank_name)} (${esc(r.full_name)})</option>`).join("");
}

async function loadUsers() {
  const q = new URLSearchParams({ limit: "150" });
  const roleVal = el("users-role-filter").value;
  const searchVal = el("users-search").value.trim();
  if (roleVal !== "") q.set("role", roleVal);
  if (searchVal) q.set("search", searchVal);

  const { ok, data } = await api(`/api/ui/users?${q.toString()}`);
  if (!ok) {
    showAlert(data.error || "Failed to load CDMS users");
    return;
  }
  showAlert("");
  const users = data.users || [];
  el("users-tbody").innerHTML =
    users
      .map((u) => {
        const blocked = u.is_blocked;
        const badge = blocked
          ? `<span class="pill pill-danger">Suspended</span>`
          : u.access_enabled === false
            ? `<span class="pill pill-warn">Unapproved / Off</span>`
            : `<span class="pill pill-ok">Active</span>`;
        return `
        <tr>
          <td><strong>${esc(u.name || "-")}</strong></td>
          <td><span class="pill pill-muted">${esc(u.role_label)}</span></td>
          <td><code>${esc(u.identifier || "-")}</code></td>
          <td><div class="small">${esc(u.email)}</div><div class="muted small">${esc(u.phone_number)}</div></td>
          <td>${badge}</td>
          <td class="btn-group">
            <button class="btn btn-secondary" data-edit-user="${esc(u.id)}">Details / Edit</button>
            <button class="btn btn-ghost" data-toggle-ban="${esc(u.id)}" data-currently-blocked="${blocked ? "1" : "0"}">${blocked ? "Restore" : "Suspend"}</button>
            <button class="btn btn-danger" data-del-user="${esc(u.id)}" data-user-name="${esc(u.name || u.identifier)}">Delete</button>
          </td>
        </tr>`;
      })
      .join("") || `<tr><td colspan="6" class="muted">No matching CDMS users found.</td></tr>`;

  document.querySelectorAll("[data-edit-user]").forEach((b) =>
    b.addEventListener("click", () => openEditUserModal(b.dataset.editUser))
  );
  document.querySelectorAll("[data-toggle-ban]").forEach((b) =>
    b.addEventListener("click", async () => {
      const uid = b.dataset.toggleBan;
      const shouldSuspend = b.dataset.currentlyBlocked !== "1";
      await api(`/api/ui/users/${encodeURIComponent(uid)}`, {
        method: "PUT",
        body: JSON.stringify({ SuspendAccess: shouldSuspend }),
      });
      loadUsers();
    })
  );
  document.querySelectorAll("[data-del-user]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm(`Permanently delete user '${b.dataset.userName}' from Auth and all CDMS tables?`)) return;
      await api(`/api/ui/users/${encodeURIComponent(b.dataset.delUser)}`, { method: "DELETE" });
      loadUsers();
    })
  );
}

async function openAddUserModal() {
  const lookups = await ensureUserLookups();
  populateUserLookups(lookups);
  el("user-modal-title").textContent = "Add New CDMS User";
  el("user-modal-form").reset();
  el("um-id").value = "";
  el("um-role").disabled = false;
  el("um-identifier").disabled = false;
  el("um-pw-label").textContent = "Password (required on create)";
  el("um-approved").checked = true;
  el("um-suspended").checked = false;
  el("um-extra-meta").textContent = "";
  el("um-error").classList.add("hidden");
  el("user-modal").classList.remove("hidden");
}

async function openEditUserModal(userId) {
  const lookups = await ensureUserLookups();
  populateUserLookups(lookups);
  const { ok, data } = await api(`/api/ui/users/${encodeURIComponent(userId)}`);
  if (!ok) {
    showAlert(data.error || "Failed to load user details");
    return;
  }
  const p = data.profile || {};
  const info = data.user_info || {};
  const rr = data.role_record || {};
  el("user-modal-title").textContent = `Manage User: ${p.name || p.id}`;
  el("um-id").value = p.id;
  el("um-role").value = String(p.role ?? 0);
  el("um-role").disabled = true;
  el("um-identifier").value = rr.regimental_no || rr.staff_id || "";
  el("um-identifier").disabled = true;
  el("um-name").value = p.name || "";
  el("um-email").value = p.email || "";
  el("um-phone").value = p.phone_number || "";
  el("um-password").value = "";
  el("um-pw-label").textContent = "Reset Password (optional)";
  el("um-unit").value = rr.unit_id || "";
  el("um-institution").value = rr.institution_id || "";
  el("um-rank").value = rr.rank ? String(rr.rank) : "";
  el("um-gender").value = info.gender || "";
  el("um-blood").value = info.blood_group || "";
  el("um-city").value = info.city || "";
  el("um-approved").checked = rr.is_approved ?? rr.login_access ?? true;
  el("um-suspended").checked = Boolean(data.is_blocked);
  const lastSignIn = data.auth?.last_sign_in_at ? data.auth.last_sign_in_at.slice(0, 19).replace("T", " ") : "Never";
  el("um-extra-meta").textContent = `Profile ID: ${p.id} · Last Sign-In: ${lastSignIn}`;
  el("um-error").classList.add("hidden");
  el("user-modal").classList.remove("hidden");
}

async function loadGrafanaStatus() {
  const { data } = await api("/api/ui/grafana-status");
  el("open-grafana-link").href = data.grafana_url || "http://localhost:3001";
  el("open-prom-link").href = data.prometheus_url || "http://localhost:9090";

  const box = el("grafana-status-box");
  const embedWrap = el("grafana-embed-wrap");
  const gBadge = data.grafana_running ? `<span class="pill pill-ok">Running (:3001)</span>` : `<span class="pill pill-muted">Stopped</span>`;
  const pBadge = data.prometheus_running ? `<span class="pill pill-ok">Running (:9090)</span>` : `<span class="pill pill-muted">Stopped</span>`;

  box.innerHTML = `
    <div class="uptime-row"><span>Grafana Backup Stack</span>${gBadge}</div>
    <div class="uptime-row"><span>Prometheus Metrics Server</span>${pBadge}</div>
    <div class="sql-banner" style="margin:6px 0 0;">
      <div class="small"><strong>Switch or Run Both From <code>server/</code>:</strong></div>
      <div class="small" style="margin-top:6px;">
        Run BOTH Custom DevControl + Grafana together: <code>./local-test.sh both-up</code><br/>
        Run Grafana Backup Stack only: <code>./local-test.sh grafana-up</code>
      </div>
    </div>
  `;

  if (data.grafana_running) {
    embedWrap.classList.remove("hidden");
    const iframe = el("grafana-iframe");
    if (iframe.src !== data.grafana_url) iframe.src = data.grafana_url;
  } else {
    embedWrap.classList.add("hidden");
  }
}

async function runEdgeAudit() {
  el("edge-audit-results").innerHTML = `<span class="muted">Running live probe...</span>`;
  const { data } = await api("/api/ui/edge-audit");
  const renderProbe = (label, item) => {
    const hdrRows = Object.entries(item.security_headers || {})
      .map(
        ([k, v]) => `
        <div class="uptime-row">
          <span><code>${esc(k)}</code></span>
          <span class="pill ${v ? "pill-ok" : "pill-warn"}">${v ? esc(v) : "Missing"}</span>
        </div>`
      )
      .join("");
    return `
      <div class="card" style="padding:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <strong>${esc(label)}: ${esc(item.url)}</strong>
          <span class="pill ${item.ok ? "pill-ok" : "pill-danger"}">HTTP ${esc(item.status_code)} (${esc(item.latency_ms)}ms)</span>
        </div>
        <div class="muted small" style="margin-bottom:8px;">Server/CDN: <code>${esc(item.cdn_server)}</code> | Cache-Control: <code>${esc(item.cache_control || "none")}</code></div>
        <div class="list-stack">${hdrRows}</div>
      </div>`;
  };
  el("edge-audit-results").innerHTML =
    renderProbe("Frontend", data.frontend) + renderProbe("Backend API", data.backend);
}

async function boot() {
  el("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    el("login-error").classList.add("hidden");
    const { ok, data } = await api("/api/ui/login", {
      method: "POST",
      body: JSON.stringify({
        username: el("username-input").value,
        password: el("password-input").value,
        secret_key: el("secret-key-input").value,
      }),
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

  el("logout-btn").addEventListener("click", async () => {
    await api("/api/ui/logout", { method: "POST" });
    showLogin();
  });

  el("open-forgot-btn").addEventListener("click", () => {
    el("login-form").classList.add("hidden");
    el("forgot-panel").classList.remove("hidden");
    el("recover-error").classList.add("hidden");
    el("recover-success").classList.add("hidden");
  });
  el("back-to-login-btn").addEventListener("click", () => {
    el("forgot-panel").classList.add("hidden");
    el("login-form").classList.remove("hidden");
  });
  el("recover-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    el("recover-error").classList.add("hidden");
    const { ok, data } = await api("/api/ui/recover", {
      method: "POST",
      body: JSON.stringify({
        username: el("rec-username").value.trim(),
        recovery_code: el("rec-code").value.trim(),
        new_password: el("rec-new-pw").value,
      }),
    });
    if (!ok) {
      el("recover-error").textContent = data.error || "Recovery failed";
      el("recover-error").classList.remove("hidden");
      return;
    }
    el("recover-new-key").textContent = data.new_secret_key;
    el("recover-success").classList.remove("hidden");
    el("recover-form").classList.add("hidden");
    el("recover-continue-btn").onclick = () => showApp(data.username);
  });
  el("copy-recover-key-btn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(el("recover-new-key").textContent);
    el("copy-recover-key-btn").textContent = "Copied!";
  });

  el("switch-grafana-btn").addEventListener("click", () => switchTab("grafana"));
  el("grafana-check-btn").addEventListener("click", loadGrafanaStatus);

  el("users-search-btn").addEventListener("click", loadUsers);
  el("users-role-filter").addEventListener("change", loadUsers);
  el("open-add-user-btn").addEventListener("click", openAddUserModal);
  el("close-user-modal").addEventListener("click", () => el("user-modal").classList.add("hidden"));
  el("user-modal-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    el("um-error").classList.add("hidden");
    const uid = el("um-id").value;
    let res;
    if (!uid) {
      res = await api("/api/ui/users", {
        method: "POST",
        body: JSON.stringify({
          Role: Number(el("um-role").value),
          Identifier: el("um-identifier").value.trim(),
          Name: el("um-name").value.trim(),
          Email: el("um-email").value.trim(),
          Phone: el("um-phone").value.trim(),
          Password: el("um-password").value,
          UnitId: el("um-unit").value || null,
          InstitutionId: el("um-institution").value || null,
          RankId: el("um-rank").value ? Number(el("um-rank").value) : null,
          Gender: el("um-gender").value.trim() || null,
          BloodGroup: el("um-blood").value.trim() || null,
          IsApproved: el("um-approved").checked,
          LoginAccess: el("um-approved").checked,
        }),
      });
    } else {
      res = await api(`/api/ui/users/${encodeURIComponent(uid)}`, {
        method: "PUT",
        body: JSON.stringify({
          Name: el("um-name").value.trim(),
          Email: el("um-email").value.trim(),
          PhoneNumber: el("um-phone").value.trim(),
          NewPassword: el("um-password").value || null,
          UnitId: el("um-unit").value || null,
          InstitutionId: el("um-institution").value || null,
          RankId: el("um-rank").value ? Number(el("um-rank").value) : null,
          Gender: el("um-gender").value.trim(),
          BloodGroup: el("um-blood").value.trim(),
          City: el("um-city").value.trim(),
          IsApproved: el("um-approved").checked,
          LoginAccess: el("um-approved").checked,
          SuspendAccess: el("um-suspended").checked,
        }),
      });
    }
    if (!res.ok) {
      el("um-error").textContent = res.data.error || "Save failed";
      el("um-error").classList.remove("hidden");
      return;
    }
    el("user-modal").classList.add("hidden");
    loadUsers();
  });

  el("gen-recovery-codes-btn").addEventListener("click", async () => {
    const { ok, data } = await api("/api/ui/security/generate-recovery-codes", { method: "POST" });
    if (!ok) {
      showAlert(data.error || "Failed to generate recovery codes");
      return;
    }
    el("recovery-codes-grid").innerHTML = (data.recovery_codes || []).map((c) => `<code>${esc(c)}</code>`).join("");
    el("recovery-codes-box").classList.remove("hidden");
    loadSecurityInfo();
  });

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  el("refresh-now-btn").addEventListener("click", loadActiveTab);
  el("mode-console-btn").addEventListener("click", () => setLogsViewMode("console"));
  el("mode-table-btn").addEventListener("click", () => setLogsViewMode("table"));
  el("logs-apply-btn").addEventListener("click", loadLogs);
  el("events-refresh-btn").addEventListener("click", loadEvents);
  el("events-category-filter").addEventListener("change", loadEvents);
  el("traces-apply-btn").addEventListener("click", loadTraces);
  el("traces-clear-btn").addEventListener("click", () => {
    el("traces-filter").value = "";
    loadTraces();
  });

  el("rotate-key-btn").addEventListener("click", async () => {
    const { ok, data } = await api("/api/ui/security/rotate-key", { method: "POST" });
    if (!ok) {
      showAlert(data.error || "Failed to rotate secret key");
      return;
    }
    el("rotated-key-value").textContent = data.new_secret_key;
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
    if (!ok) {
      msg.textContent = data.error || "Update failed";
      msg.style.color = "#fca5a5";
    } else {
      msg.textContent = `Updated username to '${data.username}' (v${data.key_version})`;
      msg.style.color = "#34d399";
      el("logged-user-badge").textContent = `Admin: ${data.username} (3FA)`;
      el("update-creds-form").reset();
      loadSecurityInfo();
    }
  });

  el("create-flag-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const key = el("new-flag-key").value.trim();
    const description = el("new-flag-desc").value.trim() || null;
    const enabled = el("new-flag-enabled").checked;
    const { ok, data } = await api(`/api/ui/flags/${encodeURIComponent(key)}`, {
      method: "POST",
      body: JSON.stringify({ enabled, description }),
    });
    if (!ok) showAlert(data.error || "Failed to save flag");
    else {
      el("new-flag-key").value = "";
      el("new-flag-desc").value = "";
      loadFlags();
    }
  });

  el("create-rule-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const { ok, data } = await api("/api/ui/access", {
      method: "POST",
      body: JSON.stringify({
        rule_type: el("rule-type").value,
        target_value: el("rule-target").value.trim(),
        reason: el("rule-reason").value.trim(),
      }),
    });
    if (!ok) showAlert(data.error || "Failed to add access rule");
    else {
      el("rule-target").value = "";
      el("rule-reason").value = "";
      loadFirewall();
    }
  });

  el("refresh-cache-btn").addEventListener("click", async () => {
    await api("/api/ui/cache-refresh", { method: "POST" });
    loadFirewall();
  });

  el("db-ro-on").addEventListener("click", async () => {
    await api("/api/ui/flags/read_only_mode", { method: "POST", body: JSON.stringify({ enabled: true }) });
    loadDatabase();
  });
  el("db-ro-off").addEventListener("click", async () => {
    await api("/api/ui/flags/read_only_mode", { method: "POST", body: JSON.stringify({ enabled: false }) });
    loadDatabase();
  });

  el("run-edge-audit-btn").addEventListener("click", runEdgeAudit);
  el("deploy-render-btn").addEventListener("click", async () => {
    const { data } = await api("/api/ui/deploy/render", { method: "POST" });
    el("deploy-result").textContent = JSON.stringify(data);
  });
  el("deploy-vercel-btn").addEventListener("click", async () => {
    const { data } = await api("/api/ui/deploy/vercel", { method: "POST" });
    el("deploy-result").textContent = JSON.stringify(data);
  });

  const setupRefresh = () => {
    if (autoRefreshTimer) clearInterval(autoRefreshTimer);
    if (el("auto-refresh-toggle").checked) {
      autoRefreshTimer = setInterval(() => {
        if (!el("app-shell").classList.contains("hidden") &&
            ["overview", "analytics", "logs", "events", "traces"].includes(currentTab)) {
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
