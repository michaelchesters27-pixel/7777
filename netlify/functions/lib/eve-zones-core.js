const { getSupabase } = require("./supabase");

const DEFAULT_MARKETS = [
  { symbol: "EUR/USD", display_name: "Euro / Dollar", asset_class: "forex", enabled: true, scan_priority: 1 },
  { symbol: "GBP/USD", display_name: "Pound / Dollar", asset_class: "forex", enabled: true, scan_priority: 2 },
  { symbol: "AUD/USD", display_name: "Aussie / Dollar", asset_class: "forex", enabled: true, scan_priority: 3 },
  { symbol: "USD/JPY", display_name: "Dollar / Yen", asset_class: "forex", enabled: true, scan_priority: 4 },
  { symbol: "USD/CAD", display_name: "Dollar / Cad", asset_class: "forex", enabled: true, scan_priority: 5 },
  { symbol: "EUR/JPY", display_name: "Euro / Yen", asset_class: "forex", enabled: true, scan_priority: 6 },
  { symbol: "GBP/JPY", display_name: "Pound / Yen", asset_class: "forex", enabled: true, scan_priority: 7 },
  { symbol: "XAU/USD", display_name: "Gold", asset_class: "metal", enabled: true, scan_priority: 8 },
  { symbol: "BTC/USD", display_name: "Bitcoin", asset_class: "crypto", enabled: true, scan_priority: 9 }
];

const ALLOWED_SCAN_SYMBOLS = new Set(DEFAULT_MARKETS.map((m) => m.symbol));

const INTERVALS = [
  { key: "h1", td: "1h", outputsize: 260 },
  { key: "m15", td: "15min", outputsize: 260 },
  { key: "m5", td: "5min", outputsize: 260 }
];

function clamp(n, min, max) { return Math.max(min, Math.min(max, Number.isFinite(n) ? n : 0)); }
function round(n, dp = 2) { const p = Math.pow(10, dp); return Math.round((Number(n) || 0) * p) / p; }
function mean(arr) { const clean = arr.filter(Number.isFinite); return clean.length ? clean.reduce((a, b) => a + b, 0) / clean.length : 0; }
function median(arr) { const clean = arr.filter(Number.isFinite).sort((a, b) => a - b); if (!clean.length) return 0; const m = Math.floor(clean.length / 2); return clean.length % 2 ? clean[m] : (clean[m - 1] + clean[m]) / 2; }

function atr(candles, period = 14) {
  const trs = [];
  for (let i = 1; i < candles.length; i += 1) {
    const high = candles[i].high, low = candles[i].low, prevClose = candles[i - 1].close;
    trs.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  if (trs.length < period) return [];
  const out = [];
  let prev = mean(trs.slice(0, period));
  for (let i = 0; i < trs.length; i += 1) {
    if (i < period - 1) { out.push(null); continue; }
    if (i === period - 1) { out.push(prev); continue; }
    prev = (prev * (period - 1) + trs[i]) / period;
    out.push(prev);
  }
  return [null, ...out];
}

function parseTwelveDataValues(payload) {
  if (!payload) return [];
  if (payload.status === "error") throw new Error(payload.message || payload.code || "Twelve Data returned an error.");
  if (!Array.isArray(payload.values)) return [];
  return payload.values.map((v) => ({
    datetime: v.datetime,
    open: Number(v.open),
    high: Number(v.high),
    low: Number(v.low),
    close: Number(v.close),
    volume: v.volume === undefined ? null : Number(v.volume)
  })).filter((v) => v.datetime && [v.open, v.high, v.low, v.close].every(Number.isFinite)).reverse();
}

function dateParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).formatToParts(date);
  const obj = {};
  for (const p of parts) obj[p.type] = p.value;
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { weekday: obj.weekday, dayOfWeek: weekdays[obj.weekday], year: Number(obj.year), month: Number(obj.month), day: Number(obj.day), hour: Number(obj.hour), minute: Number(obj.minute), second: Number(obj.second) };
}

function sessionScore(market, londonMinutes) {
  const hour = Math.floor(londonMinutes / 60);
  if (market.asset_class === "crypto") { if (hour >= 12 && hour <= 22) return 85; if (hour >= 7 && hour < 12) return 75; return 65; }
  if (market.asset_class === "metal") { if (hour >= 12 && hour <= 21) return 100; if (hour >= 7 && hour < 12) return 85; if (hour >= 22 || hour < 1) return 55; return 45; }
  if (market.asset_class === "forex") { if (hour >= 7 && hour < 12) return 95; if (hour >= 12 && hour <= 17) return 100; if (hour >= 18 && hour <= 21) return 65; if (hour >= 23 || hour < 6) return 45; return 60; }
  return 50;
}

function marketOpenInfo(market, now = new Date()) {
  const ny = dateParts(now, "America/New_York");
  const london = dateParts(now, "Europe/London");
  const minutesNY = ny.hour * 60 + ny.minute;
  const minutesLondon = london.hour * 60 + london.minute;
  if (market.asset_class === "crypto") return { is_open: true, mode: "crypto_24_7", reason: "Crypto open 24/7", session_score: sessionScore(market, minutesLondon) };
  if (market.asset_class === "forex") {
    const open = (ny.dayOfWeek === 0 && minutesNY >= 17 * 60 + 5) || (ny.dayOfWeek >= 1 && ny.dayOfWeek <= 4) || (ny.dayOfWeek === 5 && minutesNY <= 16 * 60 + 55);
    return { is_open: open, mode: open ? "weekday" : "closed", reason: open ? "Forex market open" : "Forex market closed", session_score: open ? sessionScore(market, minutesLondon) : 0 };
  }
  if (market.asset_class === "metal") {
    const broadlyOpen = (ny.dayOfWeek === 0 && minutesNY >= 18 * 60 + 5) || (ny.dayOfWeek >= 1 && ny.dayOfWeek <= 4) || (ny.dayOfWeek === 5 && minutesNY <= 16 * 60 + 55);
    const dailyBreak = ny.dayOfWeek >= 1 && ny.dayOfWeek <= 5 && minutesNY >= 16 * 60 + 55 && minutesNY < 18 * 60 + 5;
    const open = broadlyOpen && !dailyBreak;
    return { is_open: open, mode: open ? "weekday" : "closed", reason: open ? "Metal market open" : "Metal market closed / daily break", session_score: open ? sessionScore(market, minutesLondon) : 0 };
  }
  return { is_open: false, mode: "closed", reason: "Unknown market type", session_score: 0 };
}

function parseCandleDate(candleDatetime) {
  const s = String(candleDatetime || "").replace(" ", "T");
  const d = new Date(s.endsWith("Z") ? s : `${s}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function timeframeMs(intervalKey) { return intervalKey === "m5" ? 5 * 60 * 1000 : intervalKey === "m15" ? 15 * 60 * 1000 : 60 * 60 * 1000; }
function isFresh(candleDatetime, intervalKey, now = new Date()) { const d = parseCandleDate(candleDatetime); if (!d) return false; const maxAge = intervalKey === "m5" ? 20 * 60 * 1000 : timeframeMs(intervalKey) * 3; return now.getTime() - d.getTime() <= maxAge; }

function pricePrecision(symbol) {
  if (symbol.includes("JPY")) return 3;
  if (["EUR/USD", "GBP/USD", "AUD/USD", "USD/CAD"].includes(symbol)) return 5;
  if (symbol.includes("BTC")) return 0;
  return 2;
}

function zoneTimeframeWeight(tf) {
  if (tf === "m15") return 22;
  if (tf === "h1") return 18;
  if (tf === "m5") return 14;
  return 12;
}

function candleBodyTop(c) { return Math.max(c.open, c.close); }
function candleBodyBottom(c) { return Math.min(c.open, c.close); }

function countM5Invalidations(zone, m5Candles) {
  const created = parseCandleDate(zone.created_at);
  let consecutive = 0;
  let touches = 0;
  for (const c of m5Candles || []) {
    const d = parseCandleDate(c.datetime);
    if (!created || !d || d <= created) continue;
    const overlaps = c.high >= zone.low && c.low <= zone.high;
    if (overlaps) touches += 1;
    const closedBeyond = zone.type === "demand" ? c.close < zone.low : c.close > zone.high;
    if (closedBeyond) consecutive += 1;
    else consecutive = 0;
    if (consecutive >= 2) return { broken: true, m5_touches: touches };
  }
  return { broken: false, m5_touches: touches };
}

function detectZonesForTf(candles, tf, symbol) {
  if (!Array.isArray(candles) || candles.length < 80) return [];
  const atrs = atr(candles, 14);
  const candidates = [];
  const last = candles[candles.length - 1];
  const current = last.close;
  const maxLookbackStart = Math.max(3, candles.length - 190);

  for (let baseEnd = maxLookbackStart + 3; baseEnd < candles.length - 3; baseEnd += 1) {
    for (const baseLen of [1, 2, 3, 4]) {
      const baseStart = baseEnd - baseLen + 1;
      if (baseStart < maxLookbackStart) continue;
      const base = candles.slice(baseStart, baseEnd + 1);
      const after = candles.slice(baseEnd + 1, Math.min(candles.length, baseEnd + 4));
      if (!after.length) continue;
      const atrNow = atrs[baseEnd] || median(atrs.slice(Math.max(0, baseEnd - 60), baseEnd).filter(Number.isFinite)) || Math.abs(current * 0.001) || 1;
      const baseHigh = Math.max(...base.map((c) => c.high));
      const baseLow = Math.min(...base.map((c) => c.low));
      const baseBodyTop = Math.max(...base.map(candleBodyTop));
      const baseBodyBottom = Math.min(...base.map(candleBodyBottom));
      const baseRange = baseHigh - baseLow;
      const baseRangeAtr = baseRange / atrNow;
      if (baseRangeAtr > 1.75) continue;

      const maxAfterHigh = Math.max(...after.map((c) => c.high));
      const minAfterLow = Math.min(...after.map((c) => c.low));
      const maxAfterClose = Math.max(...after.map((c) => c.close));
      const minAfterClose = Math.min(...after.map((c) => c.close));
      const demandMoveAtr = (maxAfterClose - baseHigh) / atrNow;
      const supplyMoveAtr = (baseLow - minAfterClose) / atrNow;
      const ageBars = candles.length - 1 - baseEnd;
      const agePenalty = clamp(ageBars / 160, 0, 1) * 10;

      if (demandMoveAtr >= 1.15 && maxAfterHigh > baseHigh) {
        const low = baseLow;
        const high = Math.max(baseBodyTop, baseLow + atrNow * 0.05);
        const touchCount = countTouches(candles, baseEnd + 4, low, high);
        const distanceAtr = Math.max(0, current - high) / atrNow;
        const zone = buildCandidate({ type: "demand", tf, symbol, low, high, baseRangeAtr, moveAtr: demandMoveAtr, touchCount, distanceAtr, agePenalty, baseEnd, candles, current });
        if (zone) candidates.push(zone);
      }

      if (supplyMoveAtr >= 1.15 && minAfterLow < baseLow) {
        const low = Math.min(baseBodyBottom, baseHigh - atrNow * 0.05);
        const high = baseHigh;
        const touchCount = countTouches(candles, baseEnd + 4, low, high);
        const distanceAtr = Math.max(0, low - current) / atrNow;
        const zone = buildCandidate({ type: "supply", tf, symbol, low, high, baseRangeAtr, moveAtr: supplyMoveAtr, touchCount, distanceAtr, agePenalty, baseEnd, candles, current });
        if (zone) candidates.push(zone);
      }
    }
  }
  return candidates;
}

function countTouches(candles, startIndex, low, high) {
  let touches = 0;
  let inZone = false;
  for (let i = startIndex; i < candles.length; i += 1) {
    const overlaps = candles[i].high >= low && candles[i].low <= high;
    if (overlaps && !inZone) touches += 1;
    inZone = overlaps;
  }
  return touches;
}

function buildCandidate({ type, tf, symbol, low, high, baseRangeAtr, moveAtr, touchCount, distanceAtr, agePenalty, baseEnd, candles, current }) {
  if (!(high > low)) return null;
  const tightness = clamp(100 - baseRangeAtr * 42, 0, 100);
  const displacement = clamp(moveAtr * 28, 0, 100);
  const freshness = touchCount === 0 ? 100 : touchCount === 1 ? 78 : touchCount === 2 ? 58 : 38;
  const distance = clamp(100 - Math.max(0, distanceAtr - 1.5) * 12, 10, 100);
  const timeframe = zoneTimeframeWeight(tf);
  let quality = displacement * 0.30 + tightness * 0.22 + freshness * 0.20 + timeframe + distance * 0.10 - agePenalty;
  quality = clamp(quality, 0, 100);
  const status = touchCount === 0 ? "Fresh" : touchCount === 1 ? "Tapped" : touchCount <= 3 ? "Used" : "Heavily used";
  const dp = pricePrecision(symbol);
  return {
    type,
    timeframe: tf,
    low: round(low, dp),
    high: round(high, dp),
    quality: round(quality, 2),
    status,
    touch_count: touchCount,
    created_at: candles[baseEnd]?.datetime || null,
    base_index: baseEnd,
    reason: `${tf.toUpperCase()} ${status.toLowerCase()} ${type}: tight base, ${round(moveAtr, 2)} ATR displacement, ${round(baseRangeAtr, 2)} ATR base range.`,
    raw: { baseRangeAtr: round(baseRangeAtr, 3), moveAtr: round(moveAtr, 3), distanceAtr: round(distanceAtr, 3), current: round(current, dp) }
  };
}

function chooseBestZones(symbol, candlesByTf) {
  const m5 = candlesByTf.m5 || [];
  const latest = m5[m5.length - 1];
  const latestPrice = latest?.close || null;
  const candidates = [];
  for (const tf of ["h1", "m15", "m5"]) {
    candidates.push(...detectZonesForTf(candlesByTf[tf] || [], tf, symbol));
  }

  const valid = [];
  for (const z of candidates) {
    const inv = countM5Invalidations(z, m5);
    if (inv.broken) continue;
    const current = Number(latestPrice);
    if (Number.isFinite(current)) {
      if (z.type === "demand" && current < z.low) continue;
      if (z.type === "supply" && current > z.high) continue;
    }
    const adjusted = { ...z, m5_touches: inv.m5_touches };
    // Do not force weak rubbish zones onto the screen.
    if (adjusted.quality >= 52) valid.push(adjusted);
  }

  const demands = valid.filter((z) => z.type === "demand").sort((a, b) => b.quality - a.quality);
  const supplies = valid.filter((z) => z.type === "supply").sort((a, b) => b.quality - a.quality);
  return { demand: demands[0] || null, supply: supplies[0] || null, candidates: valid.length, latestPrice };
}

function resultForClosedMarket(market, openInfo) {
  return {
    symbol: market.symbol, display_name: market.display_name, asset_class: market.asset_class,
    is_open: false, is_stale: false, rank: null, latest_price: null, latest_candle_at: null,
    demand: null, supply: null, best_quality: 0, status: "Closed", reason: openInfo.reason, raw: { openInfo }
  };
}

function scoreMarketZones(market, candlesByTf, openInfo, now = new Date()) {
  if (!openInfo.is_open) return resultForClosedMarket(market, openInfo);
  const latestM5 = candlesByTf.m5?.[candlesByTf.m5.length - 1];
  const fresh = latestM5 && isFresh(latestM5.datetime, "m5", now);
  if (!fresh) {
    return {
      symbol: market.symbol, display_name: market.display_name, asset_class: market.asset_class,
      is_open: false, is_stale: true, rank: null, latest_price: latestM5?.close || null, latest_candle_at: latestM5?.datetime || null,
      demand: null, supply: null, best_quality: 0, status: "Stale / excluded", reason: "Latest M5 candle is stale, so EVE Zones excluded this market.", raw: { openInfo }
    };
  }
  const zones = chooseBestZones(market.symbol, candlesByTf);
  const demand = zones.demand;
  const supply = zones.supply;
  const bestQuality = Math.max(demand?.quality || 0, supply?.quality || 0);
  let status = "No clean zones";
  if (bestQuality >= 85) status = "Excellent zones";
  else if (bestQuality >= 75) status = "Strong zones";
  else if (bestQuality >= 65) status = "Good zones";
  else if (bestQuality >= 52) status = "Watch zones";
  const bits = [];
  if (demand) bits.push(`Demand ${demand.low}–${demand.high} ${demand.status} ${demand.timeframe.toUpperCase()} ${Math.round(demand.quality)}%`);
  else bits.push("No clean demand");
  if (supply) bits.push(`Supply ${supply.low}–${supply.high} ${supply.status} ${supply.timeframe.toUpperCase()} ${Math.round(supply.quality)}%`);
  else bits.push("No clean supply");
  return {
    symbol: market.symbol,
    display_name: market.display_name,
    asset_class: market.asset_class,
    is_open: true,
    is_stale: false,
    latest_price: zones.latestPrice,
    latest_candle_at: latestM5?.datetime || null,
    demand,
    supply,
    best_quality: round(bestQuality, 2),
    status,
    reason: bits.join(". "),
    raw: { openInfo, candidates: zones.candidates }
  };
}

async function fetchCandles(symbol, interval, outputsize) {
  const apiKey = process.env.TWELVEDATA_API_KEY;
  if (!apiKey) throw new Error("TWELVEDATA_API_KEY is not set in Netlify environment variables.");
  const url = new URL("https://api.twelvedata.com/time_series");
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("interval", interval);
  url.searchParams.set("outputsize", String(outputsize));
  url.searchParams.set("apikey", apiKey);
  url.searchParams.set("format", "JSON");
  url.searchParams.set("timezone", "UTC");
  const exchange = process.env.TWELVEDATA_EXCHANGE;
  if (exchange) url.searchParams.set("exchange", exchange);
  const res = await fetch(url.toString());
  if (!res.ok) throw new Error(`Twelve Data HTTP ${res.status} for ${symbol} ${interval}`);
  return parseTwelveDataValues(await res.json());
}

async function loadSettings(sb) {
  const { data, error } = await sb.from("eve_settings").select("key,value,updated_at");
  if (error) throw error;
  const settings = {};
  for (const row of data || []) settings[row.key] = row.value;
  if (settings.zones_scanner_enabled === undefined) settings.zones_scanner_enabled = true;
  return settings;
}

async function setScannerEnabled(enabled, changedBy = "admin") {
  const sb = getSupabase();
  const { error } = await sb.from("eve_settings").upsert({ key: "zones_scanner_enabled", value: Boolean(enabled), updated_at: new Date().toISOString(), changed_by: changedBy });
  if (error) throw error;
  return Boolean(enabled);
}

async function loadMarkets(sb) {
  const { data, error } = await sb.from("eve_markets").select("symbol,display_name,asset_class,enabled,scan_priority").eq("enabled", true).order("scan_priority", { ascending: true });
  if (error) throw error;
  if (!data || !data.length) return DEFAULT_MARKETS;

  // Safety filter: even if old rows remain enabled in Supabase,
  // this scanner only burns Twelve Data calls on the approved reduced list.
  const filtered = data.filter((m) => ALLOWED_SCAN_SYMBOLS.has(m.symbol));
  return filtered.length ? filtered : DEFAULT_MARKETS;
}

function isManualUnsafeMoment(now = new Date()) {
  const minute = now.getUTCMinutes();
  const mod = minute % 5;
  // Bias scanner runs at 00/05/10...; block zones manual scan for that minute and the minute after.
  return mod === 0 || mod === 1;
}


const SCHEDULED_SCAN_LOCK_MINUTES = Number(process.env.SCHEDULED_SCAN_LOCK_MINUTES || 4);

async function skipIfRecentScheduledRun(sb, tableName, currentRunId, startedAt, source, force) {
  if (source !== "scheduled" || force) return null;

  const lockMinutes = Number.isFinite(SCHEDULED_SCAN_LOCK_MINUTES) && SCHEDULED_SCAN_LOCK_MINUTES > 0
    ? SCHEDULED_SCAN_LOCK_MINUTES
    : 4;
  const cutoffIso = new Date(startedAt.getTime() - lockMinutes * 60 * 1000).toISOString();
  const startedIso = startedAt.toISOString();

  const { data: recentRun, error } = await sb
    .from(tableName)
    .select("id,started_at,completed_at,mode,source")
    .neq("id", currentRunId)
    .eq("source", "scheduled")
    .neq("mode", "skipped_recent_run")
    .gte("started_at", cutoffIso)
    .lt("started_at", startedIso)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  if (!recentRun) return null;

  const completedAt = new Date();
  const notes = `Scheduled scan skipped: another scheduled run already started at ${recentRun.started_at} within the last ${lockMinutes} minutes. No Twelve Data calls made.`;

  const { error: updateError } = await sb.from(tableName).update({
    completed_at: completedAt.toISOString(),
    mode: "skipped_recent_run",
    markets_requested: 0,
    markets_scanned: 0,
    markets_open: 0,
    errors: [],
    notes
  }).eq("id", currentRunId);
  if (updateError) throw updateError;

  return {
    ok: true,
    skipped: true,
    scan_id: currentRunId,
    mode: "skipped_recent_run",
    reason: "recent_scheduled_run",
    recent_scan_id: recentRun.id,
    recent_started_at: recentRun.started_at,
    lock_minutes: lockMinutes,
    message: notes,
    started_at: startedIso,
    completed_at: completedAt.toISOString()
  };
}

async function runScan({ source = "scheduled", force = false } = {}) {
  const startedAt = new Date();
  if (source === "manual" && !force && isManualUnsafeMoment(startedAt)) {
    return { ok: true, delayed: true, mode: "api_safety_delay", message: "API safety lock: wait until the staggered zones window. Bias scanner may be using this minute." };
  }

  const sb = getSupabase();
  const settings = await loadSettings(sb);
  const scannerEnabled = settings.zones_scanner_enabled !== false;

  const runInsert = await sb.from("eve_zones_scan_runs").insert({
    started_at: startedAt.toISOString(),
    mode: scannerEnabled ? "starting" : "zones_scanner_off",
    scanner_enabled: scannerEnabled,
    source,
    markets_requested: 0,
    markets_scanned: 0,
    markets_open: 0,
    errors: []
  }).select("id").single();
  if (runInsert.error) throw runInsert.error;
  const runId = runInsert.data.id;

  const recentRunSkip = await skipIfRecentScheduledRun(sb, "eve_zones_scan_runs", runId, startedAt, source, force);
  if (recentRunSkip) return recentRunSkip;

  if (!scannerEnabled && !force) {
    await sb.from("eve_zones_scan_runs").update({ completed_at: new Date().toISOString(), mode: "zones_scanner_off", notes: "Zones scanner is OFF. No Twelve Data calls made." }).eq("id", runId);
    return { ok: true, scan_id: runId, mode: "zones_scanner_off", scanner_enabled: false, markets: [], message: "Zones scanner is OFF. No Twelve Data calls made." };
  }

  const markets = await loadMarkets(sb);
  const now = new Date();
  const openInfos = markets.map((m) => ({ market: m, openInfo: marketOpenInfo(m, now) }));
  const openMarkets = openInfos.filter((x) => x.openInfo.is_open);
  const cryptoOnly = openMarkets.length > 0 && openMarkets.every((x) => x.market.asset_class === "crypto");
  const mode = cryptoOnly ? "weekend_crypto_only" : "weekday";
  const results = [];
  const errors = [];

  for (const { market, openInfo } of openInfos) {
    try {
      if (!openInfo.is_open) { results.push(scoreMarketZones(market, {}, openInfo, now)); continue; }
      const candlesByTf = {};
      for (const tf of INTERVALS) candlesByTf[tf.key] = await fetchCandles(market.symbol, tf.td, tf.outputsize);
      results.push(scoreMarketZones(market, candlesByTf, openInfo, now));
    } catch (err) {
      errors.push({ symbol: market.symbol, message: err.message || String(err) });
      results.push({
        symbol: market.symbol, display_name: market.display_name, asset_class: market.asset_class,
        is_open: false, is_stale: true, rank: null, latest_price: null, latest_candle_at: null,
        demand: null, supply: null, best_quality: 0, status: "Error / excluded", reason: err.message || "Data error", raw: { error: err.message || String(err), openInfo }
      });
    }
  }

  const rankable = results.filter((r) => r.is_open && !r.is_stale && r.best_quality > 0);
  rankable.sort((a, b) => b.best_quality - a.best_quality);
  rankable.forEach((r, i) => { r.rank = i + 1; });
  const top = rankable[0] || null;
  const topZone = top ? topZoneFromResult(top) : null;

  const rows = results.map((r) => rowFromResult(r, runId));
  if (rows.length) {
    const { error: insertError } = await sb.from("eve_zones_market_zones").insert(rows);
    if (insertError) throw insertError;
    await checkPriceAlarms(sb, rows);
  }

  const completedAt = new Date();
  const { error: updateRunError } = await sb.from("eve_zones_scan_runs").update({
    completed_at: completedAt.toISOString(), mode, scanner_enabled: scannerEnabled,
    markets_requested: markets.length, markets_scanned: openMarkets.length, markets_open: rankable.length,
    top_symbol: top?.symbol || null, top_zone_type: topZone?.zone_type || null, errors,
    notes: errors.length ? "Zone scan completed with one or more market errors." : "Zone scan completed."
  }).eq("id", runId);
  if (updateRunError) throw updateRunError;

  return { ok: true, scan_id: runId, mode, scanner_enabled: scannerEnabled, markets_requested: markets.length, markets_scanned: openMarkets.length, markets_open: rankable.length, top_symbol: top?.symbol || null, errors, started_at: startedAt.toISOString(), completed_at: completedAt.toISOString() };
}

function topZoneFromResult(r) {
  if (!r) return null;
  const d = r.demand;
  const s = r.supply;
  let chosen = null;
  if (d && (!s || d.quality >= s.quality)) chosen = d;
  else if (s) chosen = s;
  if (!chosen) return null;
  return { symbol: r.symbol, zone_type: chosen.type, low: chosen.low, high: chosen.high, quality: chosen.quality, status: chosen.status, reason: chosen.reason };
}

function rowFromResult(r, runId) {
  return {
    scan_id: runId,
    symbol: r.symbol,
    display_name: r.display_name,
    asset_class: r.asset_class,
    is_open: r.is_open,
    is_stale: Boolean(r.is_stale),
    rank: r.rank || null,
    latest_price: r.latest_price || null,
    latest_candle_at: r.latest_candle_at || null,
    demand_low: r.demand?.low || null,
    demand_high: r.demand?.high || null,
    demand_quality: r.demand?.quality || null,
    demand_status: r.demand?.status || null,
    demand_timeframe: r.demand?.timeframe || null,
    demand_reason: r.demand?.reason || null,
    supply_low: r.supply?.low || null,
    supply_high: r.supply?.high || null,
    supply_quality: r.supply?.quality || null,
    supply_status: r.supply?.status || null,
    supply_timeframe: r.supply?.timeframe || null,
    supply_reason: r.supply?.reason || null,
    best_quality: r.best_quality || 0,
    status: r.status,
    reason: r.reason,
    raw: r.raw || {}
  };
}

function nextStaggeredScanIso(from = new Date()) {
  const d = new Date(from.getTime());
  d.setUTCSeconds(0, 0);
  const m = d.getUTCMinutes();
  let add = null;
  for (let i = 0; i <= 60; i += 1) {
    const test = (m + i) % 60;
    if (test % 5 === 2) { add = i === 0 ? 5 : i; break; }
  }
  d.setUTCMinutes(m + (add ?? 2));
  return d.toISOString();
}

async function getLatestResults() {
  const sb = getSupabase();
  const settings = await loadSettings(sb);
  // Show the latest real scan on the dashboard. Duplicate scheduled runs are recorded
  // in eve_zones_scan_runs as skipped_recent_run, but they must not wipe the visible result.
  const { data: run, error: runError } = await sb
    .from("eve_zones_scan_runs")
    .select("id,started_at,completed_at,mode,scanner_enabled,markets_requested,markets_scanned,markets_open,top_symbol,top_zone_type,source,notes,errors")
    .neq("mode", "skipped_recent_run")
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (runError) throw runError;
  let rows = [];
  if (run?.id) {
    const { data, error } = await sb.from("eve_zones_market_zones").select("id,symbol,display_name,asset_class,is_open,is_stale,rank,latest_price,latest_candle_at,demand_low,demand_high,demand_quality,demand_status,demand_timeframe,demand_reason,supply_low,supply_high,supply_quality,supply_status,supply_timeframe,supply_reason,best_quality,status,reason,created_at").eq("scan_id", run.id).order("rank", { ascending: true, nullsFirst: false }).order("best_quality", { ascending: false });
    if (error) throw error;
    rows = data || [];
  }
  const topRow = rows.find((r) => r.rank === 1) || null;
  const top_zone = topRow ? topZoneFromRow(topRow) : null;
  const leaders = buildLeaders(rows);
  const alarms = await loadPriceAlarms(sb);
  const now = new Date();
  const markets = await loadMarkets(sb);
  const liveOpenStatus = markets.map((market) => ({ symbol: market.symbol, is_open_now: marketOpenInfo(market, now).is_open, asset_class: market.asset_class }));
  return { ok: true, generated_at: now.toISOString(), next_scan_at: nextStaggeredScanIso(now), scanner_enabled: settings.zones_scanner_enabled !== false, latest_run: run || null, markets: rows, top_zone, leaders, price_alarms: alarms, live_open_status: liveOpenStatus };
}

function topZoneFromRow(r) {
  if (!r) return null;
  const dQ = Number(r.demand_quality || 0);
  const sQ = Number(r.supply_quality || 0);
  if (!dQ && !sQ) return null;
  if (dQ >= sQ) return { symbol: r.symbol, zone_type: "demand", low: r.demand_low, high: r.demand_high, quality: dQ, status: r.demand_status, reason: r.demand_reason || r.reason };
  return { symbol: r.symbol, zone_type: "supply", low: r.supply_low, high: r.supply_high, quality: sQ, status: r.supply_status, reason: r.supply_reason || r.reason };
}

function buildLeaders(rows) {
  const open = (rows || []).filter((r) => r.is_open && !r.is_stale);
  const demandRows = open.filter((r) => Number(r.demand_quality || 0) > 0).map((r) => ({ symbol: r.symbol, zone_type: "demand", low: r.demand_low, high: r.demand_high, quality: Number(r.demand_quality), status: r.demand_status }));
  const supplyRows = open.filter((r) => Number(r.supply_quality || 0) > 0).map((r) => ({ symbol: r.symbol, zone_type: "supply", low: r.supply_low, high: r.supply_high, quality: Number(r.supply_quality), status: r.supply_status }));
  const demand = demandRows.sort((a, b) => b.quality - a.quality)[0] || null;
  const supply = supplyRows.sort((a, b) => b.quality - a.quality)[0] || null;
  const allZones = [...demandRows, ...supplyRows];
  const priceBySymbol = new Map(open.map((r) => [r.symbol, Number(r.latest_price)]));
  const closest = allZones.map((z) => {
    const p = priceBySymbol.get(z.symbol);
    const distance = !Number.isFinite(p) ? Infinity : p < z.low ? z.low - p : p > z.high ? p - z.high : 0;
    return { ...z, distance };
  }).sort((a, b) => a.distance - b.distance || b.quality - a.quality)[0] || null;
  return { demand, supply, closest };
}

async function getLatestPriceForSymbol(sb, symbol) {
  const { data, error } = await sb.from("eve_zones_market_zones").select("latest_price,created_at").eq("symbol", symbol).not("latest_price", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return Number(data?.latest_price) || null;
}

async function getLatestZoneForSymbol(sb, symbol, zoneType) {
  const fields = zoneType === "demand" ? "demand_high,demand_low,demand_quality,demand_status" : "supply_high,supply_low,supply_quality,supply_status";
  const { data, error } = await sb.from("eve_zones_market_zones").select(`symbol,latest_price,${fields},created_at`).eq("symbol", symbol).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  if (zoneType === "demand" && data.demand_high && data.demand_low) return { symbol, zone_type: "demand", trigger_price: Number(data.demand_high), low: Number(data.demand_low), high: Number(data.demand_high), quality: Number(data.demand_quality || 0), latest_price: Number(data.latest_price) || null };
  if (zoneType === "supply" && data.supply_low && data.supply_high) return { symbol, zone_type: "supply", trigger_price: Number(data.supply_low), low: Number(data.supply_low), high: Number(data.supply_high), quality: Number(data.supply_quality || 0), latest_price: Number(data.latest_price) || null };
  return null;
}

async function loadPriceAlarms(sb = getSupabase()) {
  const { data, error } = await sb.from("eve_zones_price_alarms").select("id,symbol,target_price,trigger_direction,is_active,is_triggered,triggered_at,acknowledged_at,last_checked_price,last_checked_at,created_at,updated_at,label,zone_type").order("is_triggered", { ascending: false }).order("created_at", { ascending: false });
  if (error) { if (String(error.message || "").toLowerCase().includes("eve_zones_price_alarms")) return []; throw error; }
  return data || [];
}

async function createPriceAlarm({ symbol, target_price, trigger_direction = "auto", label = null, zone_type = null }) {
  const sb = getSupabase();
  const target = Number(target_price);
  if (!symbol) throw new Error("Market symbol is required.");
  if (!Number.isFinite(target) || target <= 0) throw new Error("Valid target price is required.");
  const markets = await loadMarkets(sb);
  if (!markets.find((m) => m.symbol === symbol)) throw new Error(`Unknown or disabled market: ${symbol}`);
  const latestPrice = await getLatestPriceForSymbol(sb, symbol);
  let direction = String(trigger_direction || "auto").toLowerCase();
  if (direction === "auto") direction = latestPrice !== null && target < latestPrice ? "below" : "above";
  if (!["above", "below"].includes(direction)) throw new Error("Alarm direction must be above, below or auto.");
  const { data, error } = await sb.from("eve_zones_price_alarms").insert({ symbol, target_price: target, trigger_direction: direction, is_active: true, is_triggered: false, last_checked_price: latestPrice, last_checked_at: latestPrice === null ? null : new Date().toISOString(), label, zone_type }).select("id,symbol,target_price,trigger_direction,is_active,is_triggered,last_checked_price,created_at,label,zone_type").single();
  if (error) throw error;
  return data;
}

async function createZoneAlarm({ symbol, zone_type }) {
  const sb = getSupabase();
  const type = String(zone_type || "").toLowerCase();
  if (!["demand", "supply"].includes(type)) throw new Error("zone_type must be demand or supply.");
  const z = await getLatestZoneForSymbol(sb, symbol, type);
  if (!z) throw new Error(`No clean ${type} zone found for ${symbol}.`);
  const direction = type === "demand" ? "below" : "above";
  return createPriceAlarm({ symbol, target_price: z.trigger_price, trigger_direction: direction, label: `${type} zone`, zone_type: type });
}

async function deletePriceAlarm(id) { const sb = getSupabase(); if (!id) throw new Error("Alarm id is required."); const { error } = await sb.from("eve_zones_price_alarms").delete().eq("id", id); if (error) throw error; return true; }
async function acknowledgePriceAlarm(id) { const sb = getSupabase(); if (!id) throw new Error("Alarm id is required."); const { data, error } = await sb.from("eve_zones_price_alarms").update({ is_active: false, acknowledged_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id).select("id,symbol,target_price,trigger_direction,is_triggered,acknowledged_at").single(); if (error) throw error; return data; }
async function acknowledgeAllTriggeredAlarms() { const sb = getSupabase(); const { error } = await sb.from("eve_zones_price_alarms").update({ is_active: false, acknowledged_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("is_triggered", true).is("acknowledged_at", null); if (error) throw error; return true; }

async function checkPriceAlarms(sb, zoneRows) {
  const rowsWithPrices = (zoneRows || []).filter((r) => Number.isFinite(Number(r.latest_price)) && r.is_open && !r.is_stale);
  if (!rowsWithPrices.length) return { checked: 0, triggered: 0 };
  const symbols = [...new Set(rowsWithPrices.map((r) => r.symbol))];
  const { data: alarms, error } = await sb.from("eve_zones_price_alarms").select("id,symbol,target_price,trigger_direction,last_checked_price").eq("is_active", true).eq("is_triggered", false).in("symbol", symbols);
  if (error) { if (String(error.message || "").toLowerCase().includes("eve_zones_price_alarms")) return { checked: 0, triggered: 0 }; throw error; }
  if (!alarms || !alarms.length) return { checked: 0, triggered: 0 };
  const priceBySymbol = new Map(rowsWithPrices.map((r) => [r.symbol, Number(r.latest_price)]));
  const nowIso = new Date().toISOString();
  let triggered = 0;
  for (const alarm of alarms) {
    const current = priceBySymbol.get(alarm.symbol);
    if (!Number.isFinite(current)) continue;
    const target = Number(alarm.target_price);
    const hit = alarm.trigger_direction === "above" ? current >= target : current <= target;
    const update = { last_checked_price: current, last_checked_at: nowIso, updated_at: nowIso };
    if (hit) { update.is_triggered = true; update.is_active = false; update.triggered_at = nowIso; triggered += 1; }
    const { error: updateError } = await sb.from("eve_zones_price_alarms").update(update).eq("id", alarm.id);
    if (updateError) throw updateError;
  }
  return { checked: alarms.length, triggered };
}

module.exports = {
  DEFAULT_MARKETS,
  runScan,
  getLatestResults,
  setScannerEnabled,
  createPriceAlarm,
  createZoneAlarm,
  deletePriceAlarm,
  acknowledgePriceAlarm,
  acknowledgeAllTriggeredAlarms,
  loadPriceAlarms,
  marketOpenInfo,
  nextStaggeredScanIso
};
