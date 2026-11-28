let currentTab = "overview";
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

function showApp() {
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
    else if (currentTab === "traces") await loadTraces();
    else if (currentTab === "flags") await loadFlags();
    else if (currentTab === "firewall") await loadFirewall();
    else if (currentTab === "database") await loadDatabase();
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
      .join("") || `<div class="muted">No frontend Core Web Vitals recorded yet — visit the app frontend in your browser first!</div>`;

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

async function loadLogs() {
  const q = new URLSearchParams({
    limit: "150",
    status: el("logs-status-filter").value,
    search: el("logs-search").value,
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
          <td><code>${esc(l.Method)} ${esc(l.Path)}</code></td>
          <td>${esc(l.DurationMs)} ms</td>
          <td>${esc(l.ClientIp)}</td>
          <td><button class="link-btn" data-jump-trace="${esc(l.TraceId)}">${esc(l.TraceId)}</button></td>
        </tr>`;
      })
      .join("") || `<tr><td colspan="6" class="muted">No matching logs yet.</td></tr>`;

  document.querySelectorAll("[data-jump-trace]").forEach((btn) => {
    btn.addEventListener("click", () => {
      el("traces-filter").value = btn.dataset.jumpTrace;
      switchTab("traces");
    });
  });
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
      .join("") || `<tr><td colspan="6" class="muted">No OTLP traces recorded yet (send requests to the app!).</td></tr>`;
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
        <strong>One-Time Supabase Setup Needed:</strong> Run <code>server/sql/control_plane.sql</code> in your Supabase Dashboard -> SQL Editor so Feature Flags & Access Rules persist in the database.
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
      body: JSON.stringify({ admin_key: el("admin-key-input").value }),
    });
    if (ok && data.authenticated) {
      el("admin-key-input").value = "";
      showApp();
    } else {
      el("login-error").textContent = data.error || "Invalid admin key";
      el("login-error").classList.remove("hidden");
    }
  });

  el("logout-btn").addEventListener("click", async () => {
    await api("/api/ui/logout", { method: "POST" });
    showLogin();
  });

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  el("refresh-now-btn").addEventListener("click", loadActiveTab);
  el("logs-apply-btn").addEventListener("click", loadLogs);
  el("traces-apply-btn").addEventListener("click", loadTraces);
  el("traces-clear-btn").addEventListener("click", () => {
    el("traces-filter").value = "";
    loadTraces();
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
            ["overview", "analytics", "logs", "traces"].includes(currentTab)) {
          loadActiveTab();
        }
      }, 5000);
    }
  };
  el("auto-refresh-toggle").addEventListener("change", setupRefresh);
  setupRefresh();

  const { data } = await api("/api/ui/session");
  if (data.authenticated) showApp();
  else showLogin();
}

boot();
