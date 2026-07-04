const state = {
  data: null,
  loading: false,
  adminPassword: localStorage.getItem("eve_admin_password") || "",
  alarmSoundEnabled: localStorage.getItem("eve_alarm_sound_enabled") === "true",
  playedAlarmIds: new Set()
};

const $ = (id) => document.getElementById(id);

function fmtTime(iso) {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(d);
}

function fmtDateTime(iso) {
  if (!iso) return "waiting for first result";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "waiting for first result";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(d);
}

function showToast(msg) {
  const toast = $("toast");
  toast.textContent = msg;
  toast.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.add("hidden"), 4200);
}

function setClock() { $("ukClock").textContent = fmtTime(new Date().toISOString()); }

function modeLabel(mode) {
  if (!mode) return "Waiting";
  if (mode === "weekend_crypto_only") return "Weekend: Crypto Only";
  if (mode === "zones_scanner_off") return "Scanner Off";
  if (mode === "weekday") return "Weekday Markets";
  if (mode === "api_safety_delay") return "API Safety Delay";
  return String(mode).replaceAll("_", " ");
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(state.adminPassword ? { "x-eve-admin-password": state.adminPassword } : {}),
      ...(options.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `Request failed: ${res.status}`);
  return data;
}

async function loadLatest() {
  if (state.loading) return;
  state.loading = true;
  try {
    const data = await api("/.netlify/functions/latest-results");
    state.data = data;
    render(data);
  } catch (err) {
    showToast(err.message || "Could not load EVE Zones results");
  } finally {
    state.loading = false;
  }
}

function render(data) {
  const run = data.latest_run;
  const scannerEnabled = data.scanner_enabled !== false;
  $("scannerState").textContent = scannerEnabled ? "ON" : "OFF";
  $("marketMode").textContent = modeLabel(run?.mode);
  $("nextScan").textContent = fmtTime(data.next_scan_at);
  $("lastScan").textContent = `Last scan: ${fmtDateTime(run?.completed_at || run?.started_at)}`;
  $("openCount").textContent = `Markets open: ${run?.markets_open ?? 0} / ${run?.markets_requested ?? 12}`;
  $("coreStatus").textContent = scannerEnabled ? "SCANNING" : "PAUSED";
  $("toggleBtn").textContent = scannerEnabled ? "Turn Scanner Off" : "Turn Scanner On";
  $("soundBtn").textContent = state.alarmSoundEnabled ? "Alarm Sound Enabled" : "Enable Alarm Sound";

  renderTop(data.top_zone);
  renderLeaders(data);
  renderGrid(data.markets || [], data.price_alarms || []);
  renderAlarmPanel(data.price_alarms || []);
  renderTable(data.markets || []);
  handleTriggeredAlarms(data.price_alarms || []);
}

function zoneClass(type) {
  if (type === "demand") return "bias-bullish";
  if (type === "supply") return "bias-bearish";
  return "bias-mixed";
}

function renderTop(top) {
  const empty = $("topPickEmpty");
  const content = $("topPickContent");
  if (!top) {
    empty.classList.remove("hidden");
    content.classList.add("hidden");
    return;
  }
  empty.classList.add("hidden");
  content.classList.remove("hidden");
  $("topSymbol").textContent = top.symbol;
  $("topScore").textContent = Math.round(Number(top.quality || 0));
  $("topReason").textContent = top.reason || "No reason saved.";
  const pill = $("topZoneType");
  pill.textContent = `${top.zone_type || "zone"} • ${top.status || "watch"}`;
  pill.className = `bias-pill ${zoneClass(top.zone_type)}`;
}

function renderLeader(elId, z, label) {
  const el = $(elId);
  const strong = el.querySelector("strong");
  const small = el.querySelector("small");
  if (!z) {
    strong.textContent = "--";
    small.textContent = "No clean zone";
    return;
  }
  strong.textContent = z.symbol;
  small.textContent = `${Math.round(z.quality || 0)}% • ${label || z.zone_type} • ${formatZone(z.low, z.high, z.symbol)}`;
}

function renderLeaders(data) {
  renderLeader("leaderDemand", data.leaders?.demand, "demand");
  renderLeader("leaderSupply", data.leaders?.supply, "supply");
  const closest = data.leaders?.closest;
  renderLeader("leaderClosest", closest, closest?.zone_type || "closest");
  const weakest = (data.markets || []).filter(m => m.is_open && !m.is_stale).sort((a, b) => Number(a.best_quality || 0) - Number(b.best_quality || 0))[0];
  const card = $("leaderMissing");
  card.querySelector("strong").textContent = weakest ? weakest.symbol : "--";
  card.querySelector("small").textContent = weakest ? `Best zone ${Math.round(weakest.best_quality || 0)}%` : "No open market";
}

function latestAlarmForSymbol(alarms, symbol) {
  return alarms.find((a) => a.symbol === symbol && !a.acknowledged_at) || null;
}

function renderGrid(markets, alarms) {
  const grid = $("marketGrid");
  if (!markets.length) {
    grid.innerHTML = `<div class="market-card"><div class="market-symbol">No scan yet</div><p class="card-reason">Run a manual scan after your Netlify variables and Supabase SQL are set.</p></div>`;
    return;
  }

  grid.innerHTML = markets.map((m) => {
    const score = Math.round(Number(m.best_quality || 0));
    const classes = ["market-card", "mixed"];
    if (!m.is_open || m.is_stale) classes.push("closed");
    if (m.rank === 1) classes.push("best");
    if (score < 55 && m.is_open) classes.push("choppy");
    const rank = m.rank ? `#${m.rank}` : (m.is_open ? "OPEN" : "CLOSED");
    const alarm = latestAlarmForSymbol(alarms, m.symbol);
    const alarmText = alarm ? `${alarm.is_triggered ? "ALARM HIT" : "Alarm"} ${alarm.trigger_direction} ${formatPrice(alarm.target_price, m.symbol)}` : "Custom Alarm";

    return `
      <article class="${classes.join(" ")}">
        <div class="market-meta"><span>${rank}</span><span>${escapeHtml(m.asset_class || "")}</span></div>
        <div class="market-symbol">${escapeHtml(m.symbol)}</div>
        <div class="price-row">Latest: <strong>${formatPrice(m.latest_price, m.symbol)}</strong></div>
        <div class="zone-pair">
          <div class="zone-box demand-zone">
            <span>Demand</span>
            <strong>${m.demand_low && m.demand_high ? formatZone(m.demand_low, m.demand_high, m.symbol) : "No clean demand"}</strong>
            <small>${m.demand_status || "--"} ${m.demand_timeframe ? `• ${m.demand_timeframe.toUpperCase()}` : ""}</small>
          </div>
          <div class="zone-box supply-zone">
            <span>Supply</span>
            <strong>${m.supply_low && m.supply_high ? formatZone(m.supply_low, m.supply_high, m.symbol) : "No clean supply"}</strong>
            <small>${m.supply_status || "--"} ${m.supply_timeframe ? `• ${m.supply_timeframe.toUpperCase()}` : ""}</small>
          </div>
        </div>
        <div class="market-line"><div class="pulse-meter"><div style="width:${score}%"></div></div><div class="score-mini">${score}%</div></div>
        <p class="card-reason">${escapeHtml(m.reason || m.status || "No reason saved.")}</p>
        <div class="alarm-button-row">
          <button class="alarm-btn small demand-alarm" data-symbol="${escapeHtml(m.symbol)}">Alarm Demand</button>
          <button class="alarm-btn small supply-alarm" data-symbol="${escapeHtml(m.symbol)}">Alarm Supply</button>
        </div>
        <button class="alarm-btn custom-alarm ${alarm?.is_triggered ? "alarm-hit" : ""}" data-symbol="${escapeHtml(m.symbol)}" data-price="${m.latest_price || ""}">${escapeHtml(alarmText)}</button>
      </article>
    `;
  }).join("");
}

function renderAlarmPanel(alarms) {
  const list = $("alarmList");
  if (!alarms.length) {
    list.innerHTML = `<div class="alarm-empty">No price alarms set.</div>`;
    return;
  }
  list.innerHTML = alarms.map((a) => {
    const stateText = a.acknowledged_at ? "Acknowledged" : a.is_triggered ? "Triggered" : a.is_active ? "Active" : "Inactive";
    const classes = ["alarm-item"];
    if (a.is_triggered && !a.acknowledged_at) classes.push("triggered");
    return `
      <div class="${classes.join(" ")}">
        <div>
          <strong>${escapeHtml(a.symbol)}</strong>
          <span>${stateText} • ${escapeHtml(a.label || "price alarm")} • ${a.trigger_direction} ${formatPrice(a.target_price, a.symbol)}</span>
          <small>Last checked: ${formatPrice(a.last_checked_price, a.symbol)} ${a.last_checked_at ? `at ${fmtTime(a.last_checked_at)}` : ""}</small>
        </div>
        <div class="alarm-actions">
          ${a.is_triggered && !a.acknowledged_at ? `<button class="ghost-btn ack-alarm" data-id="${a.id}">Acknowledge</button>` : ""}
          <button class="ghost-btn delete-alarm" data-id="${a.id}">Delete</button>
        </div>
      </div>`;
  }).join("");
}

function renderTable(markets) {
  const body = $("rankingBody");
  if (!markets.length) {
    body.innerHTML = `<tr><td colspan="9">No zone scans saved yet.</td></tr>`;
    return;
  }
  body.innerHTML = markets.map((m) => `
    <tr>
      <td>${m.rank || "—"}</td>
      <td><strong>${escapeHtml(m.symbol)}</strong></td>
      <td>${escapeHtml(m.asset_class || "")}</td>
      <td>${m.demand_low && m.demand_high ? formatZone(m.demand_low, m.demand_high, m.symbol) : "—"}</td>
      <td>${m.demand_quality ? `${Math.round(m.demand_quality)}%` : "—"}</td>
      <td>${m.supply_low && m.supply_high ? formatZone(m.supply_low, m.supply_high, m.symbol) : "—"}</td>
      <td>${m.supply_quality ? `${Math.round(m.supply_quality)}%` : "—"}</td>
      <td>${formatPrice(m.latest_price, m.symbol)}</td>
      <td>${escapeHtml(m.status || "")}</td>
    </tr>`).join("");
}

function handleTriggeredAlarms(alarms) {
  const active = alarms.filter((a) => a.is_triggered && !a.acknowledged_at);
  const banner = $("alarmBanner");
  if (!active.length) {
    banner.classList.add("hidden");
    return;
  }
  const first = active[0];
  $("alarmTitle").textContent = "EVE ZONES ALARM";
  $("alarmText").textContent = `${first.symbol} hit ${formatPrice(first.target_price, first.symbol)} (${first.label || first.trigger_direction})`;
  banner.classList.remove("hidden");
  if (state.alarmSoundEnabled) {
    for (const alarm of active) {
      if (!state.playedAlarmIds.has(alarm.id)) {
        state.playedAlarmIds.add(alarm.id);
        playAlarmSound();
      }
    }
  }
}

function playAlarmSound() {
  try {
    const audio = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(740, audio.currentTime);
    osc.frequency.setValueAtTime(980, audio.currentTime + 0.18);
    gain.gain.setValueAtTime(0.0001, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.35, audio.currentTime + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.65);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.7);
  } catch (err) {}
}

function formatZone(low, high, symbol) {
  return `${formatPrice(low, symbol)} – ${formatPrice(high, symbol)}`;
}

function formatPrice(value, symbol = "") {
  const n = Number(value);
  if (!Number.isFinite(n)) return "--";
  let dp = 2;
  if (String(symbol).includes("JPY")) dp = 3;
  if (["EUR/USD", "GBP/USD", "AUD/USD", "USD/CAD"].includes(symbol)) dp = 5;
  if (String(symbol).includes("BTC")) dp = 0;
  if (String(symbol).includes("ETH") || String(symbol).includes("SOL")) dp = 2;
  return n.toLocaleString("en-GB", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>'"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[ch]));
}

async function toggleScanner() {
  const enabled = !(state.data?.scanner_enabled !== false);
  try {
    await api("/.netlify/functions/toggle-scanner", { method: "POST", body: JSON.stringify({ enabled }) });
    showToast(enabled ? "EVE Zones scanner turned ON" : "EVE Zones scanner turned OFF");
    await loadLatest();
  } catch (err) { showToast(err.message); }
}

async function manualScan() {
  try {
    $("manualScanBtn").disabled = true;
    showToast("EVE Zones scan started. Wait 20-40 seconds.");
    await api("/.netlify/functions/manual-scan", { method: "POST", body: JSON.stringify({}) });
    await loadLatest();
  } catch (err) {
    showToast(err.message);
  } finally {
    $("manualScanBtn").disabled = false;
  }
}

async function createCustomAlarm(symbol, latest) {
  const target = prompt(`Set price alarm for ${symbol}. Current/latest price: ${formatPrice(latest, symbol)}`);
  if (!target) return;
  try {
    await api("/.netlify/functions/price-alarms", { method: "POST", body: JSON.stringify({ action: "create", symbol, target_price: Number(String(target).replace(/,/g, "")), trigger_direction: "auto", label: "custom price" }) });
    showToast(`${symbol} price alarm set`);
    await loadLatest();
  } catch (err) { showToast(err.message); }
}

async function createZoneAlarm(symbol, type) {
  try {
    const result = await api("/.netlify/functions/price-alarms", { method: "POST", body: JSON.stringify({ action: "create_zone_alarm", symbol, zone_type: type }) });
    showToast(result.message || `${symbol} ${type} alarm set`);
    await loadLatest();
  } catch (err) { showToast(err.message); }
}

async function deleteAlarm(id) {
  try {
    await api("/.netlify/functions/price-alarms", { method: "POST", body: JSON.stringify({ action: "delete", id }) });
    await loadLatest();
  } catch (err) { showToast(err.message); }
}

async function acknowledgeAlarm(id) {
  try {
    await api("/.netlify/functions/price-alarms", { method: "POST", body: JSON.stringify({ action: "acknowledge", id }) });
    await loadLatest();
  } catch (err) { showToast(err.message); }
}

async function acknowledgeAll() {
  try {
    await api("/.netlify/functions/price-alarms", { method: "POST", body: JSON.stringify({ action: "acknowledge_all" }) });
    await loadLatest();
  } catch (err) { showToast(err.message); }
}

function ensurePassword() {
  const current = state.adminPassword || "";
  const next = prompt("Enter EVE admin password", current);
  if (next === null) return;
  state.adminPassword = next.trim();
  localStorage.setItem("eve_admin_password", state.adminPassword);
  showToast("Admin password saved on this device");
}

function enableSound() {
  state.alarmSoundEnabled = true;
  localStorage.setItem("eve_alarm_sound_enabled", "true");
  playAlarmSound();
  render(state.data || {});
}

function attachEvents() {
  $("refreshBtn").addEventListener("click", loadLatest);
  $("toggleBtn").addEventListener("click", async () => { if (!state.adminPassword) ensurePassword(); await toggleScanner(); });
  $("manualScanBtn").addEventListener("click", async () => { if (!state.adminPassword) ensurePassword(); await manualScan(); });
  $("passwordBtn").addEventListener("click", ensurePassword);
  $("soundBtn").addEventListener("click", enableSound);
  $("ackAllBtn").addEventListener("click", async () => { if (!state.adminPassword) ensurePassword(); await acknowledgeAll(); });
  $("ackBannerBtn").addEventListener("click", async () => { if (!state.adminPassword) ensurePassword(); await acknowledgeAll(); });

  document.body.addEventListener("click", async (e) => {
    const custom = e.target.closest(".custom-alarm");
    if (custom) { if (!state.adminPassword) ensurePassword(); return createCustomAlarm(custom.dataset.symbol, custom.dataset.price); }
    const demand = e.target.closest(".demand-alarm");
    if (demand) { if (!state.adminPassword) ensurePassword(); return createZoneAlarm(demand.dataset.symbol, "demand"); }
    const supply = e.target.closest(".supply-alarm");
    if (supply) { if (!state.adminPassword) ensurePassword(); return createZoneAlarm(supply.dataset.symbol, "supply"); }
    const del = e.target.closest(".delete-alarm");
    if (del) { if (!state.adminPassword) ensurePassword(); return deleteAlarm(del.dataset.id); }
    const ack = e.target.closest(".ack-alarm");
    if (ack) { if (!state.adminPassword) ensurePassword(); return acknowledgeAlarm(ack.dataset.id); }
  });
}

attachEvents();
setClock();
setInterval(setClock, 1000);
loadLatest();
setInterval(loadLatest, 30000);
