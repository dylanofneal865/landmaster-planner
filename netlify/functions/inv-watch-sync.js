// ADJUSTMENT & HOLD WATCH -- transactions sync + flagging.
//
// Pulls the Acumatica GI "LM Planner Inventory Transactions" (GI641760)
// into public.inv_transactions, then runs lib/inv-watch-engine.js over
// every part that had an adjustment or a move into hold and keeps
// public.inv_watch_flags current.
//
// THREE ENTRY POINTS
//   1. Scheduled tick (every 15 min, netlify.toml). The pull does not
//      fit a scheduled function's 30 s, so the tick only hands off to
//      inv-watch-sync-background (15-minute limit) and returns. Same
//      shape as acumatica-service-usage-sync.
//   2. runInvWatchSync(opts) -- the shared runner the background
//      function calls.
//   3. probe(env) -- used by inv-watch-probe.js (its own function,
//      because a scheduled function cannot be called by URL): reads ONE
//      small page from the GI and reports the field names it found, how
//      they mapped, sample rows and the triggers in them. Writes
//      nothing. Run it first on a new deploy: it proves the GI's
//      property names and how transfers come through before any row is
//      stored.
//
// RUN SHAPE
//   * Off until enabled: a deploy alone pulls nothing. "Sync now" on the
//     tab turns it on (inv_watch_state 'config'.enabled).
//   * Backfill: one-week windows from INV_WATCH_HISTORY_START to today.
//     The cursor (week + page inside it) is saved in inv_watch_state
//     'sync' after every week and on every stop, so a run that is cut
//     short or times out never repeats work. Spans several runs.
//   * Every request has a hard timeout; a feed that does not answer
//     ends the run with a note on the heartbeat, never silently.
//   * Then incremental: last 3 days every run, last 45 days once a day
//     (catches documents released late).
//   * Flag pass after every write: parts with a new adjustment or hold
//     move, plus every part that still has an open flag.
//
// ISOLATION CONTRACT
//   - Writes ONLY inv_transactions, inv_watch_flags, inv_watch_state,
//     inv_watch_inbox (marks rows processed), its own sync_heartbeats row
//     ("inv-watch-sync"), and one audit row per run that changed something.
//   - READS parts (cost only). Touches no other table.
//   - Never writes to Acumatica. Never writes on-hand.
//
// ENV (same Acumatica / Supabase vars as acumatica-sync.js, plus):
//   ACUMATICA_INV_TRAN_GI_NAME      default "LM Planner Inventory Transactions"
//   INV_WATCH_HISTORY_START         default 2026-01-01 (the GI's own date filter)
//   INV_WATCH_HISTORY_COMPLETE      "1" once the GI goes back to go-live
//   INV_WATCH_HOLD_LOCATIONS        default "INVHOLD,LMHOLD"
//   INV_WATCH_FLAG_LOOKBACK_DAYS    default 30 (older adjustments are evidence, not flags)
//   INV_WATCH_MIN_UNITS / _MIN_USD  default 5 / 50
//   INV_WATCH_FLAG_ITEM_TYPES       default base_bom,options,service,kit (planner item types that get flags)
//   INV_WATCH_PAGE_SIZE             default 1000 (lower it if the GI answers slowly)
//   FS_EDIT_TOKEN                   shared write token (hand-off + probe)

const { createClient } = require("@supabase/supabase-js");
const { beat: _beat, fail: _fail, guard: _guard } = require("./_heartbeat.js");
const Engine = require("../../lib/inv-watch-engine.js");
const Counts = require("../../lib/inv-count-checks.js");
const { _applyOp: applyFlagOp } = require("./inv-watch-write.js");

const HB = "inv-watch-sync";
const BACKGROUND_FN = "inv-watch-sync-background";
const HANDOFF_TIMEOUT_MS = 8000;
const PAGE_SIZE = 1000;
const MAX_PAGES_PER_WINDOW = 200;
const BACKFILL_WINDOW_DAYS = 7;
// One request may take this long and no longer. Without it a request
// that never answers would sit until the platform kills the run, and a
// killed run writes no note: the one failure this file must never have.
const REQUEST_TIMEOUT_MS = 100000;
const UPSERT_BATCH = 500;
const MAX_PNS_PER_RUN = 400;
// Raise this when a count-check rule changes: every candidate part is then
// looked at once more. Otherwise only parts with new transactions are.
const COUNT_RULES_VERSION = 2;
// Stock by location and transactions are read from Acumatica a few minutes
// apart. A part is checked once its newest line is this old.
const COUNT_SETTLE_MS = 15 * 60000;

const FIELD_CANDIDATES = {
  refNbr: ["RefNbr", "ReferenceNbr", "RefNumber"],
  lineNbr: ["Line", "LineNbr", "LineNumber"],
  docType: ["DocType", "DocumentType"],
  tranType: ["TranType", "TransactionType"],
  date: ["Date", "TranDate", "TransactionDate"],
  branch: ["Branch", "BranchID"],
  pn: ["Part", "InventoryID", "Inventory_ID"],
  warehouse: ["Warehouse", "SiteID"],
  location: ["Location", "LocationID"],
  toWarehouse: ["ToWarehouse", "ToSiteID"],
  toLocation: ["ToLocation", "ToLocationID"],
  qty: ["Qty", "Quantity"],
  direction: ["Direction", "InvtMult"],
  uom: ["UOM"],
  unitCost: ["UnitCost"],
  cost: ["Cost", "ExtCost", "TranCost"],
  reasonCode: ["ReasonCode"],
  lineDesc: ["LineDesc", "TranDesc"],
  poReceipt: ["POReceipt", "POReceiptNbr"],
  soNbr: ["SONbr", "SOOrderNbr"],
  shipmentNbr: ["ShipmentNbr"],
  released: ["Released"],
  status: ["Status"],
  sourceModule: ["SourceModule", "OrigModule"],
  sourceRef: ["SourceRef", "OrigRefNbr"],
  docDesc: ["DocDesc", "Description"],
  piRef: ["PIRef", "PIID"],
  createdBy: ["CreatedBy", "CreatedByID"],
  createdOn: ["CreatedOn", "CreatedDateTime"],
};
const REQUIRED = ["refNbr", "lineNbr", "docType", "date", "pn", "qty", "direction"];

/* ---------------- parsing (pure, tested) ---------------- */

function decodeEntities(s) {
  if (typeof s !== "string") return s;
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&amp;/g, "&");   // MUST be last
}
function splitEntries(xml) { return String(xml || "").split(/<entry[^>]*>/i).slice(1); }

// One pass over an entry: every <d:Name ...>value</d:Name> (and the
// self-closed null form) into { Name: value|null }, plus declared types.
function parseEntry(raw) {
  const out = {}, types = {};
  const re = /<d:([A-Za-z0-9_]+)((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/d:\1>)/g;
  let m;
  while ((m = re.exec(raw))) {
    const attrs = m[2] || "";
    const t = attrs.match(/m:type="([^"]+)"/i);
    if (t) types[m[1]] = t[1];
    out[m[1]] = /m:null="true"/i.test(attrs) || m[3] === undefined ? null : decodeEntities(m[3].trim());
  }
  return { fields: out, types };
}

// Map logical field -> the property name this feed actually uses.
function detectFieldMap(fieldNames) {
  const lower = new Map(fieldNames.map(n => [n.toLowerCase(), n]));
  const map = {}, missing = [];
  for (const [logical, cands] of Object.entries(FIELD_CANDIDATES)) {
    const hit = cands.map(c => lower.get(c.toLowerCase())).find(Boolean);
    if (hit) map[logical] = hit; else missing.push(logical);
  }
  return { map, missing, missingRequired: missing.filter(k => REQUIRED.includes(k)) };
}

const toNum = (v) => { const n = parseFloat(String(v == null ? "" : v).trim()); return Number.isFinite(n) ? n : 0; };
const toStr = (v) => { const s = String(v == null ? "" : v).trim(); return s || null; };
function toDateStr(v) { const m = String(v || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; }
function toBool(v) {
  if (v == null) return null;
  const s = String(v).trim().toLowerCase();
  if (s === "true" || s === "1" || s === "yes") return true;
  if (s === "false" || s === "0" || s === "no") return false;
  return null;
}
function toTs(v) {
  const s = String(v || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return null;
  return /(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : s + "Z";   // Acumatica audit stamps are UTC
}

function normalizeRow(fields, map) {
  const g = (k) => (map[k] ? fields[map[k]] : null);
  const refNbr = toStr(g("refNbr")), lineNbr = toStr(g("lineNbr")), pn = toStr(g("pn")), date = toDateStr(g("date"));
  if (!refNbr || !lineNbr || !pn || !date) return null;
  // SIGN. Stock effect = Direction x Qty, and BOTH can be negative: an
  // adjustment that takes stock out comes through as Qty -5, Direction +1
  // (seen on the live feed 12/14/2026), while an issue is Qty 5,
  // Direction -1. Stored as qty >= 0 and direction = the sign of the effect.
  const dirRaw = toNum(g("direction")), qtyRaw = toNum(g("qty"));
  const effect = (dirRaw === 0 ? 1 : dirRaw) * qtyRaw;
  const relRaw = toBool(g("released")), statusRaw = toStr(g("status"));
  const row = {
    id: [toStr(g("docType")) || "?", refNbr, lineNbr].map(s => String(s).replace(/::/g, "_")).join("::"),
    ref_nbr: refNbr, line_nbr: lineNbr, doc_type: toStr(g("docType")), tran_type: toStr(g("tranType")),
    tran_date: date, branch: toStr(g("branch")), pn,
    warehouse: toStr(g("warehouse")), location: toStr(g("location")),
    to_warehouse: toStr(g("toWarehouse")), to_location: toStr(g("toLocation")),
    qty: Math.abs(qtyRaw), direction: effect > 0 ? 1 : effect < 0 ? -1 : (dirRaw < 0 ? -1 : 1),
    uom: toStr(g("uom")), unit_cost: Math.abs(toNum(g("unitCost"))), ext_cost: Math.abs(toNum(g("cost"))),
    reason_code: toStr(g("reasonCode")), line_desc: toStr(g("lineDesc")),
    po_receipt: toStr(g("poReceipt")), so_nbr: toStr(g("soNbr")), shipment_nbr: toStr(g("shipmentNbr")),
    released: relRaw != null ? relRaw : (statusRaw ? /^(r|released|completed)$/i.test(statusRaw) : null), status: statusRaw,
    source_module: toStr(g("sourceModule")), source_ref: toStr(g("sourceRef")),
    doc_desc: toStr(g("docDesc")), pi_ref: toStr(g("piRef")),
    created_by: toStr(g("createdBy")), created_on: toTs(g("createdOn")),
  };
  row.kind = Engine.classify(row).kind;
  return row;
}

function dateLiteral(iso, form) {
  return form === "datetimeoffset" ? `datetimeoffset'${iso}T00:00:00Z'` : `datetime'${iso}T00:00:00'`;
}
function windowFilter(field, fromIso, toIso, form) {
  return `${field} ge ${dateLiteral(fromIso, form)} and ${field} lt ${dateLiteral(toIso, form)}`;
}
function addDaysIso(iso, n) { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function nextMonthIso(iso) { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); }

function configFromEnv(e, stateCfg) {
  const s = stateCfg || {};
  const list = (v, d) => String(v || d).split(",").map(x => x.trim()).filter(Boolean);
  return {
    holdLocations: s.holdLocations || list(e.INV_WATCH_HOLD_LOCATIONS, "INVHOLD,LMHOLD"),
    minUnits: Number(s.minUnits ?? e.INV_WATCH_MIN_UNITS ?? 5),
    countCheck: s.countCheck || null,                 // overrides Engine.DEFAULTS.countCheck, field by field
    minUsd: Number(s.minUsd ?? e.INV_WATCH_MIN_USD ?? 50),
    historyStart: s.historyStart || e.INV_WATCH_HISTORY_START || "2026-01-01",
    historyComplete: s.historyComplete != null ? !!s.historyComplete : String(e.INV_WATCH_HISTORY_COMPLETE || "") === "1",
    flagLookbackDays: Number(s.flagLookbackDays ?? e.INV_WATCH_FLAG_LOOKBACK_DAYS ?? 30),
    // A fixed first day for the list ("nothing older ever shows"). When it
    // is not set the window is flagLookbackDays back from the first run.
    flagStart: /^\d{4}-\d{2}-\d{2}$/.test(String(s.flagStart || e.INV_WATCH_FLAG_START || "")) ? String(s.flagStart || e.INV_WATCH_FLAG_START) : null,
    digestMax: Number(s.digestMax ?? e.INV_WATCH_DIGEST_MAX ?? 10),
    ownUsers: Array.isArray(s.ownUsers) ? s.ownUsers : String(e.INV_WATCH_OWN_USERS ?? "doneal").split(",").map(x => x.trim()).filter(Boolean),
    // Finished units and other do-not-order items are adjusted for sales and
    // RMA paperwork, not stock accuracy. Flags open only for parts the
    // planner buys or builds with.
    flagItemTypes: s.flagItemTypes || list(e.INV_WATCH_FLAG_ITEM_TYPES, "base_bom,options,service,kit"),
  };
}

/* ---------------- flag rows (pure, tested) ---------------- */

// Turn one part's lines into the flag rows to insert and the updates
// for flags that already exist. Never changes status / reason / emailed
// fields of an existing flag except to auto-close one that has BOTH a
// reason and a fix.
function planFlags({ pn, lines, existing, cfg, flagSince, partCost, nowIso, eligible, part }) {
  const material = (t) => Engine.isMaterialOrNeeded(t, cfg, part || null);
  const inserts = [], updates = [];
  const byKey = new Map((existing || []).map(f => [f.key, f]));
  const triggers = Engine.findTriggers(lines, cfg);
  const seen = new Map();
  for (const t of triggers) {
    if (!(t.value > 0) && partCost > 0) t.value = Math.round(t.qty * partCost * 100) / 100;
    const inv = Engine.investigate(t, lines, { cfg });
    seen.set(t.key, Object.assign({}, t, inv));
    const old = byKey.get(t.key);
    if (old && old.status === "closed") continue;
    if (!old) {
      if (eligible === false) continue;
      if (String(t.tran_date) < String(flagSince)) continue;
      if (!material(t) || inv.quiet) continue;
    }
    const core = {
      pn, type: t.type, ref_nbr: t.ref_nbr, tran_date: t.tran_date, created_on: t.created_on, created_by: t.created_by,
      qty: t.qty, value: t.value, location: t.location, from_location: t.from_location, to_location: t.to_location,
      reason_code: t.reason_code, line_desc: t.line_desc, pi_ref: t.pi_ref,
      verdict: inv.verdict, confidence: inv.confidence, ask: inv.ask, split: inv.split, evidence: inv.evidence, updated_at: nowIso,
    };
    if (!old) inserts.push(Object.assign({ key: t.key, status: "open" }, core));
    else updates.push({ key: t.key, patch: core });
  }
  // WITHDRAW. A flag nobody has acted on, whose trigger is gone (the
  // document was reversed, or the rules no longer call it a trigger) or
  // now reads as quiet or below the threshold, is closed as "withdrawn".
  // A flag someone has emailed or answered is never withdrawn.
  const withdrawn = new Set();
  for (const f of (existing || [])) {
    if (f.type === "STUCK" || f.type === "COUNT_CHECK") continue;   // owned by the stuck-stock pass and the count pass
    if (f.status !== "open" || f.emailed_at || String(f.reason || "").trim()) continue;
    const now = seen.get(f.key);
    const tooOld = flagSince && String(f.tran_date) < String(flagSince);   // the list starts at flagSince
    if (!tooOld && now && !now.quiet && material(now) && eligible !== false) continue;
    withdrawn.add(f.key);
    const i = updates.findIndex(u => u.key === f.key);
    if (i >= 0) updates.splice(i, 1);
    updates.push({ key: f.key, patch: { status: "closed", closed_at: nowIso, closed_by: "sync", closed_how: "withdrawn", updated_at: nowIso } });
  }
  // Fixed / activity for everything still open on this part.
  const open = (existing || []).filter(f => f.type !== "STUCK" && f.type !== "COUNT_CHECK" && f.status !== "closed" && !withdrawn.has(f.key)).map(f => Object.assign({}, f, seen.get(f.key) || {}, { status: f.status, reason: f.reason, fixed_at: f.fixed_at }))
    .concat(inserts.map(f => Object.assign({ reason: null, fixed_at: null }, f)));
  for (const f of open) {
    const fx = Engine.checkFixed(f, lines, cfg);
    const patch = { activity: fx.activity };
    if (fx.fixed && !f.fixed_at) { patch.fixed_at = nowIso; patch.fixed_how = fx.how; }
    if ((fx.fixed || f.fixed_at) && String(f.reason || "").trim()) {
      Object.assign(patch, { status: "closed", closed_at: nowIso, closed_by: "sync", closed_how: "fixed" });
    }
    const ins = inserts.find(i => i.key === f.key);
    if (ins) Object.assign(ins, patch);
    else {
      const u = updates.find(x => x.key === f.key);
      if (u) Object.assign(u.patch, patch); else updates.push({ key: f.key, patch: Object.assign({ updated_at: nowIso }, patch) });
    }
  }
  return { inserts, updates, triggers: triggers.length };
}

/* ---------------- I/O ---------------- */

function clientFromEnv() {
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return null;
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
}
function giBaseUrl(e) {
  const gi = encodeURIComponent(e.ACUMATICA_INV_TRAN_GI_NAME || "LM Planner Inventory Transactions");
  return `${e.ACUMATICA_BASE_URL}/OData/${e.ACUMATICA_COMPANY || "LIVE"}/${gi}`;
}
async function fetchPage(url, e, fetchImpl, timeoutMs) {
  const auth = Buffer.from(`${e.ACUMATICA_USERNAME}:${e.ACUMATICA_PASSWORD}`).toString("base64");
  const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : REQUEST_TIMEOUT_MS;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  let timer = null;
  const timedOut = new Promise(res => { timer = setTimeout(() => { if (ctrl) ctrl.abort(); res({ ok: false, status: 0, text: `no answer from Acumatica in ${Math.round(limit / 1000)}s`, timedOut: true }); }, limit); });
  const call = (async () => {
    const resp = await (fetchImpl || fetch)(url, { headers: { Authorization: `Basic ${auth}`, Accept: "application/atom+xml" }, signal: ctrl ? ctrl.signal : undefined });
    const text = await resp.text();
    return { ok: resp.ok, status: resp.status, text };
  })().catch(err => ({ ok: false, status: 0, text: (err && err.name === "AbortError") ? `no answer from Acumatica in ${Math.round(limit / 1000)}s` : `request failed: ${(err && err.message) || err}`, timedOut: !!(err && err.name === "AbortError") }));
  try { return await Promise.race([call, timedOut]); } finally { clearTimeout(timer); }
}

// Pull one date window, page by page. onPage(rows) is awaited per page.
// Returns { ok, rows, pages, form } or { ok:false, error }.
async function pullWindow({ e, fromIso, toIso, dateField, form, map, onPage, deadlineAt, shouldStop, log, fetchImpl, top, startSkip, requestTimeoutMs, maxPages }) {
  const base = giBaseUrl(e);
  const forms = form ? [form] : ["datetime", "datetimeoffset"];
  const size = top || PAGE_SIZE;
  let usedForm = null, total = 0, pages = 0, fieldMap = map || null, tagNames = null, types = {};
  // nextSkip on a stopped return = the first page NOT stored yet, so the
  // next run picks up at that page instead of redoing the window.
  for (let skip = Math.max(0, Number(startSkip) || 0), page = 0; page < (maxPages || MAX_PAGES_PER_WINDOW); page++, skip += size) {
    if ((deadlineAt && Date.now() > deadlineAt) || (shouldStop && shouldStop())) return { ok: false, error: "deadline", rows: total, pages, form: usedForm, map: fieldMap, nextSkip: skip };
    let res = null, lastErr = "";
    for (const f of (usedForm ? [usedForm] : forms)) {
      const qs = [`$top=${size}`, `$skip=${skip}`, `$filter=${encodeURIComponent(windowFilter(dateField, fromIso, toIso, f))}`];
      const r = await fetchPage(`${base}?${qs.join("&")}`, e, fetchImpl, requestTimeoutMs);
      if (r.ok) { res = r; usedForm = f; break; }
      lastErr = r.timedOut ? `${r.text} (${fromIso}..${toIso}, row ${skip})` : `HTTP ${r.status} (filter form ${f}): ${r.text.slice(0, 300).replace(/\s+/g, " ")}`;
      log(`window ${fromIso}..${toIso} page ${page} failed — ${lastErr}`);
      if (r.timedOut) break;   // a slow feed is not a filter-syntax problem; do not burn another timeout on the other form
    }
    if (!res) return { ok: false, error: lastErr || "fetch failed", rows: total, pages, form: usedForm, map: fieldMap, nextSkip: skip };
    const entries = splitEntries(res.text);
    pages++;
    const parsed = entries.map(parseEntry);
    if (!fieldMap && parsed.length) {
      tagNames = Object.keys(parsed[0].fields); types = parsed[0].types;
      const d = detectFieldMap(tagNames);
      if (d.missingRequired.length) return { ok: false, error: `GI is missing required column(s): ${d.missingRequired.join(", ")}. Columns seen: ${tagNames.join(", ")}`, tagNames };
      fieldMap = d.map;
      log(`field map: ${JSON.stringify(fieldMap)}${d.missing.length ? ` — not found: ${d.missing.join(", ")}` : ""}`);
    }
    const rows = [];
    for (const p of parsed) { const r = normalizeRow(p.fields, fieldMap || {}); if (r) rows.push(r); }
    total += rows.length;
    if (rows.length && onPage) await onPage(rows, parsed);
    if (entries.length < size) break;
  }
  return { ok: true, rows: total, pages, form: usedForm, map: fieldMap, tagNames, types };
}

// One unfiltered row: learn what this GI calls its columns BEFORE the
// first dated pull, so the $filter is written against the real name of
// the date column instead of a guess.
async function discoverMap(e, fetchImpl, timeoutMs) {
  const r = await fetchPage(`${giBaseUrl(e)}?$top=1`, e, fetchImpl, timeoutMs);
  if (!r.ok) return { ok: false, error: r.timedOut ? r.text : `HTTP ${r.status} from the GI: ${r.text.slice(0, 300).replace(/\s+/g, " ")}` };
  const entries = splitEntries(r.text);
  if (!entries.length) return { ok: false, error: "the GI answered with no rows" };
  const p = parseEntry(entries[0]);
  const tagNames = Object.keys(p.fields);
  const d = detectFieldMap(tagNames);
  if (d.missingRequired.length) return { ok: false, error: `GI is missing required column(s): ${d.missingRequired.join(", ")}. Columns seen: ${tagNames.join(", ")}`, tagNames };
  return { ok: true, map: d.map, missing: d.missing, tagNames, types: p.types };
}

async function loadState(supa) {
  const { data, error } = await supa.from("inv_watch_state").select("key, data").in("key", ["sync", "config"]);
  if (error) throw new Error(`inv_watch_state read failed: ${error.message} (has sql/inv-watch.sql been run?)`);
  const out = { sync: {}, config: {} };
  for (const r of data || []) out[r.key] = r.data || {};
  return out;
}
async function saveSyncState(supa, sync) {
  const { error } = await supa.from("inv_watch_state").upsert({ key: "sync", data: sync, updated_at: new Date().toISOString() });
  if (error) throw new Error(`inv_watch_state write failed: ${error.message}`);
}
async function upsertRows(supa, rows, log) {
  // The same line can appear twice in one page boundary; last wins.
  const byId = new Map(rows.map(r => [r.id, Object.assign({ synced_at: new Date().toISOString() }, r)]));
  const list = [...byId.values()];
  for (let i = 0; i < list.length; i += UPSERT_BATCH) {
    const batch = list.slice(i, i + UPSERT_BATCH);
    let { error } = await supa.from("inv_transactions").upsert(batch);
    if (error) ({ error } = await supa.from("inv_transactions").upsert(batch));
    if (error) throw new Error(`inv_transactions upsert failed: ${error.message}`);
  }
  return list.length;
}
async function linesForPart(supa, pn) {
  const all = [];
  for (let from = 0; from < 200000; from += 1000) {
    const { data, error } = await supa.from("inv_transactions").select("*").eq("pn", pn).order("tran_date", { ascending: true }).order("id", { ascending: true }).range(from, from + 999);
    if (error) throw new Error(`inv_transactions read failed for ${pn}: ${error.message}`);
    all.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return all;
}
async function knownLines(supa, fromIso) {
  const m = new Map();
  for (let from = 0; from < 400000; from += 1000) {
    const { data, error } = await supa.from("inv_transactions").select("id, released").gte("tran_date", fromIso).order("id", { ascending: true }).range(from, from + 999);
    if (error) throw new Error(`inv_transactions read failed: ${error.message}`);
    for (const r of data || []) m.set(r.id, r.released);
    if (!data || data.length < 1000) break;
  }
  return m;
}
const isCandidate = (r, holdSet) => r.kind === "adjustment" || holdSet.has(String(r.location || "").toUpperCase()) || holdSet.has(String(r.to_location || "").toUpperCase());

async function candidatePnsSince(supa, sinceIso, holdList) {
  const pns = new Set();
  const or = [`kind.eq.adjustment`, `location.in.(${holdList.join(",")})`, `to_location.in.(${holdList.join(",")})`].join(",");
  for (let from = 0; from < 500000; from += 1000) {
    const { data, error } = await supa.from("inv_transactions").select("pn").gte("tran_date", sinceIso).or(or).order("id").range(from, from + 999);
    if (error) throw new Error(`candidate scan failed: ${error.message}`);
    for (const r of data || []) pns.add(r.pn);
    if (!data || data.length < 1000) break;
  }
  return pns;
}

// Only what the count checks read. A run can hold 100,000 lines.
const slimLine = (l) => ({ pn: l.pn, kind: l.kind, doc_type: l.doc_type, tran_type: l.tran_type, source_module: l.source_module, po_receipt: l.po_receipt, so_nbr: l.so_nbr, shipment_nbr: l.shipment_nbr,
  ref_nbr: l.ref_nbr, location: l.location, to_location: l.to_location, qty: l.qty, direction: l.direction, uom: l.uom, released: l.released, created_on: l.created_on, tran_date: l.tran_date, doc_desc: l.doc_desc });

async function flagPass({ supa, pns, cfg, flagSince, deadlineAt, log, keepLines }) {
  const nowIso = new Date().toISOString();
  let inserted = 0, updated = 0, closed = 0, done = 0, skipped = 0;
  for (const pn of pns) {
    if (deadlineAt && Date.now() > deadlineAt) break;
    const [lines, ex, part] = await Promise.all([
      linesForPart(supa, pn),
      supa.from("inv_watch_flags").select("*").eq("pn", pn),
      supa.from("parts").select("pn, data").eq("pn", pn).maybeSingle(),
    ]);
    if (ex.error) throw new Error(`inv_watch_flags read failed: ${ex.error.message}`);
    if (keepLines) keepLines.set(pn, lines.map(slimLine));   // the count pass reads the same lines
    const pdata = (part && part.data && part.data.data) || null;
    const partCost = Number(pdata && pdata.cost) || 0;
    const types = (cfg.flagItemTypes || []).map(x => String(x).toLowerCase());
    const eligible = !types.length || (!!pdata && types.includes(String(pdata.itemType || "").toLowerCase()));
    if (!eligible) skipped++;
    const plan = planFlags({ pn, lines, existing: ex.data || [], cfg, flagSince, partCost, nowIso, eligible, part: pdata });
    if (plan.inserts.length) {
      const { error } = await supa.from("inv_watch_flags").upsert(plan.inserts, { onConflict: "key", ignoreDuplicates: true });
      if (error) throw new Error(`inv_watch_flags insert failed: ${error.message}`);
      inserted += plan.inserts.length;
    }
    for (const u of plan.updates) {
      const { error } = await supa.from("inv_watch_flags").update(u.patch).eq("key", u.key).neq("status", "closed");
      if (error) throw new Error(`inv_watch_flags update failed: ${error.message}`);
      updated++; if (u.patch.status === "closed") closed++;
    }
    done++;
  }
  log(`flag pass: ${done}/${pns.length} parts (${skipped} not a planner buy/build part), ${inserted} new flags, ${updated} refreshed, ${closed} closed`);
  return { parts: done, of: pns.length, inserted, updated, closed, skipped };
}

/* ---------------- count checks ---------------- */

async function locationsFor(supa, pns) {
  const by = new Map(pns.map(pn => [pn, { loc: {}, total: null }]));
  for (let i = 0; i < pns.length; i += 100) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supa.from("part_locations").select("pn, location, qty").in("pn", pns.slice(i, i + 100)).order("pn", { ascending: true }).order("location", { ascending: true }).range(from, from + 999);
      if (error) throw new Error(`part_locations read failed: ${error.message}`);
      for (const r of data || []) {
        const p = by.get(r.pn);
        if (!p) continue;
        if (r.location === "__warehouse__") p.total = (p.total || 0) + (Number(r.qty) || 0);
        else p.loc[r.location] = (p.loc[r.location] || 0) + (Number(r.qty) || 0);
      }
      if (!data || data.length < 1000) break;
    }
  }
  return by;
}
async function warehouseRows(supa) {
  const { count, error } = await supa.from("part_locations").select("pn", { count: "exact", head: true }).eq("location", "__warehouse__");
  if (error) throw new Error(`part_locations read failed: ${error.message}`);
  if (count != null) return Number(count);
  const { data, error: e2 } = await supa.from("inv_watch_stuck").select("sentinels").limit(1);   // same number, from the view
  if (e2) throw new Error(`inv_watch_stuck read failed: ${e2.message}`);
  return Number(data && data[0] && data[0].sentinels) || 0;
}
// The inventory sync deletes and re-inserts part_locations every few
// minutes. Read it with a full table on both sides of the read, and try
// again when a refresh is in the way.
async function settledLocations(supa, pns, base, log, opts) {
  const o = opts || {}, tries = o.tries || 12, waitMs = o.waitMs == null ? 5000 : o.waitMs;
  let seen = 0;
  for (let i = 0; i < tries; i++) {
    if (i && waitMs) await new Promise(ok => setTimeout(ok, waitMs));
    seen = await warehouseRows(supa);
    if (seen < base * 0.98) continue;
    const locs = await locationsFor(supa, pns);
    seen = await warehouseRows(supa);
    if (seen >= base * 0.98) return locs;
  }
  log(`count checks: inventory still mid-refresh after ${tries} tries (${seen} of about ${base} parts); next run`);
  return null;
}

// Runs right after the flag pass, over the same parts and the same lines.
// Parts whose balance cannot be trusted yet (inventory mid-refresh, or a
// line only minutes old) wait in sync.countPending for the next run.
async function countPass({ supa, pns, lines, cfg, sync, log, nowIso, deadlineAt, readOpts }) {
  const now = nowIso || new Date().toISOString(), nowMs = Date.parse(now);
  const queue = [...new Set([...(Array.isArray(sync.countPending) ? sync.countPending : []), ...pns])];
  if (!queue.length) { sync.countPending = []; return { parts: 0, waiting: 0, inserted: 0, closed: 0, skippedTotal: 0 }; }
  const wait = new Set(queue.slice(MAX_PNS_PER_RUN));
  const batch = queue.slice(0, MAX_PNS_PER_RUN);
  const stop = () => { sync.countPending = queue; return { parts: 0, waiting: queue.length, inserted: 0, closed: 0, skippedTotal: 0 }; };
  if (deadlineAt && Date.now() > deadlineAt) return stop();
  const base = Number(sync.stuckBaseline) || 0;

  const get = async (pn) => { if (!lines.has(pn)) lines.set(pn, (await linesForPart(supa, pn)).map(slimLine)); return lines.get(pn); };
  const ready = [];
  for (const pn of batch) {
    if (deadlineAt && Date.now() > deadlineAt) { wait.add(pn); continue; }
    const newest = (await get(pn)).reduce((m, l) => Math.max(m, Date.parse(l.created_on) || 0), 0);
    if (nowMs - newest < COUNT_SETTLE_MS) wait.add(pn); else ready.push(pn);
  }
  // Swaps need the other parts at the same location on the same document.
  const set = Counts.settings(cfg), since = nowMs - set.windowDays * 86400000;
  const skip = new Set([...(set.skipLocations || []), ...cfg.holdLocations].map(x => String(x).toUpperCase()));
  const spots = new Set(), refs = new Set();
  for (const pn of ready) for (const l of lines.get(pn)) {
    if (l.kind !== "adjustment" || l.released === false || (Date.parse(l.created_on) || 0) < since || skip.has(String(l.location || "").toUpperCase())) continue;
    spots.add(`${l.ref_nbr}::${String(l.location || "").toUpperCase()}`); refs.add(l.ref_nbr);
  }
  const peers = new Set(), refList = [...refs];
  for (let i = 0; i < refList.length; i += 50) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supa.from("inv_transactions").select("id, pn, ref_nbr, location").eq("kind", "adjustment").in("ref_nbr", refList.slice(i, i + 50)).order("id", { ascending: true }).range(from, from + 999);
      if (error) throw new Error(`inv_transactions read failed: ${error.message}`);
      for (const r of data || []) if (spots.has(`${r.ref_nbr}::${String(r.location || "").toUpperCase()}`)) peers.add(r.pn);
      if (!data || data.length < 1000) break;
    }
  }
  const need = [...new Set([...ready, ...peers])];
  for (const pn of need) await get(pn);
  const locs = await settledLocations(supa, need, base, log, readOpts);
  if (!locs) return stop();

  const views = new Map(), only = new Set();
  const known = new Set();
  for (let i = 0; i < ready.length; i += 200) {
    const { data, error } = await supa.from("parts").select("pn").in("pn", ready.slice(i, i + 200));
    if (error) throw new Error(`parts read failed: ${error.message}`);
    for (const r of data || []) known.add(r.pn);
  }
  for (const pn of need) {
    const p = locs.get(pn), usable = Object.values(p.loc).reduce((a, b) => a + b, 0);
    if (p.total == null ? usable > 0 : usable > p.total + 0.01) { if (only.has(pn) || ready.includes(pn)) wait.add(pn); continue; }   // half-written
    views.set(pn, Counts.partView(pn, lines.get(pn), p.loc, p.total == null ? 0 : p.total, cfg));
    if (known.has(pn) && ready.includes(pn)) only.add(pn);     // any part the planner knows, do-not-order included
  }
  const res = Counts.runChecks(views, { cfg, nowIso: now, only });
  const byPn = new Map(Counts.onePerPart(res.found).map(f => [f.pn, f]));
  const existing = new Map();
  const onlyList = [...only];
  for (let i = 0; i < onlyList.length; i += 50) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supa.from("inv_watch_flags").select("*").in("pn", onlyList.slice(i, i + 50)).order("key", { ascending: true }).range(from, from + 999);
      if (error) throw new Error(`inv_watch_flags read failed: ${error.message}`);
      for (const f of data || []) { if (!existing.has(f.pn)) existing.set(f.pn, []); existing.get(f.pn).push(f); }
      if (!data || data.length < 1000) break;
    }
  }
  let inserted = 0, closed = 0;
  for (const pn of only) {
    const plan = Counts.planCounts({ pn, finding: byPn.get(pn) || null, existing: existing.get(pn) || [], view: views.get(pn), cfg, nowIso: now });
    if (plan.inserts.length) {
      const { error } = await supa.from("inv_watch_flags").upsert(plan.inserts, { onConflict: "key", ignoreDuplicates: true });
      if (error) throw new Error(`count flags insert failed: ${error.message}`);
      inserted += plan.inserts.length;
    }
    for (const u of plan.updates) {
      let w = supa.from("inv_watch_flags").update(u.patch).eq("key", u.key);
      w = u.reopen ? w.eq("closed_how", "withdrawn") : w.neq("status", "closed");
      const { error } = await w;
      if (error) throw new Error(`count flags update failed: ${error.message}`);
      if (u.patch.status === "closed") closed++;
      if (u.reopen) inserted++;
    }
  }
  sync.countPending = [...wait];
  const out = { parts: only.size, waiting: wait.size, inserted, closed, skippedTotal: res.skippedTotal.length };
  log(`count checks: ${out.parts} parts, ${inserted} new, ${closed} closed, ${out.waiting} waiting, ${out.skippedTotal} with no total check (ledger does not tie)`);
  return out;
}

/* ---------------- inbox + daily email ---------------- */

// INBOX. The scheduled Claude task that sends the daily email and reads
// inventory's replies never edits a flag. It only INSERTS rows into
// inv_watch_inbox, and this function applies them through the same
// rules the tab uses (inv-watch-write applyOp): a reason is required to
// answer, a closed flag is not touched, reason + fix closes.
//   action 'emailed'   flag_key            the flag went out in an email
//   action 'followup'  flag_key            it went out again
//   action 'answer'    flag_key, text      inventory's reason, their words
// Other actions (the task's own bookkeeping) are left alone.
async function processInbox(supa, log) {
  const { data, error } = await supa.from("inv_watch_inbox").select("*").is("processed_at", null).in("action", ["emailed", "followup", "answer"]).order("id", { ascending: true }).limit(500);
  if (error) { log(`inbox read failed: ${error.message}`); return { applied: 0, failed: 0, error: error.message }; }
  let applied = 0, failed = 0;
  for (const r of data || []) {
    const by = String(r.by || "daily email").slice(0, 80);
    let res;
    if (r.action === "answer") res = await applyFlagOp(supa, { op: "answer", key: r.flag_key, reason: r.text, by }, {});
    else res = await applyFlagOp(supa, { op: "emailed", keys: [r.flag_key], by, followUp: r.action === "followup" }, {});
    const ok = !!(res && res.ok) && (r.action === "answer" || res.updated > 0);
    if (ok) applied++; else failed++;
    const { error: uErr } = await supa.from("inv_watch_inbox").update({ processed_at: new Date().toISOString(), result: ok ? (res.status || "ok") : `not applied: ${(res && res.error) || "flag closed or not found"}` }).eq("id", r.id);
    if (uErr) log(`inbox row ${r.id} could not be marked: ${uErr.message}`);
  }
  if (applied || failed) log(`inbox: ${applied} applied, ${failed} not applied`);
  return { applied, failed };
}

function easternParts(now) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false });
  const p = Object.fromEntries(f.formatToParts(now).map(x => [x.type, x.value]));
  return { iso: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
}

// STUCK STOCK (pure, tested). The inventory sync already stores, per
// part, what is physically in the warehouse and what sits in each usable
// location (part_locations). The difference is stock that is in the
// building but cannot be used: hold, mostly. The view inv_watch_stuck
// lines that up with the hold ledger and the last move into hold.
//   stuckRows -- rows of inv_watch_stuck
//   parts     -- Map pn -> parts.data
//   flags     -- every flag that is not closed
// Returns the run-out risks (worst first), and the STUCK flags to open,
// refresh or close. A part gets a STUCK flag only when the line needs it
// and no open hold-move flag already covers it, so there is always
// something to mark as sent and to hang the reason on.
function planStuck({ stuckRows, parts, flags, cfg, nowIso, todayIso }) {
  // A flag that was withdrawn keeps its key, so a new one never reuses a
  // key from earlier the same day.
  const stamp = String(nowIso || "").slice(11, 16).replace(":", "") || "0000";
  const types = (cfg.flagItemTypes || []).map(x => String(x).toLowerCase());
  const inserts = [], updates = [], risks = [];
  const byPn = new Map();
  for (const f of flags || []) { if (!byPn.has(f.pn)) byPn.set(f.pn, []); byPn.get(f.pn).push(f); }
  const touched = (f) => !!f.emailed_at || String(f.reason || "").trim() !== "";
  const seenPn = new Set();
  for (const row of stuckRows || []) {
    const pn = row.pn, p = parts.get(pn);
    seenPn.add(pn);
    if (!p || (types.length && !types.includes(String(p.itemType || "").toLowerCase()))) continue;
    const stuck = Number(row.stuck) || 0;
    const r = Engine.riskOf(p, stuck, cfg);
    const mine = byPn.get(pn) || [];
    const hold = mine.filter(f => f.type === "HOLD_IN" && !f.fixed_at);
    const sf = mine.find(f => f.type === "STUCK");
    const inHold = (Number(row.hold_ledger) || 0) > 0 && (Number(row.hold_ledger) || 0) >= stuck * 0.5;
    const value = Math.round(stuck * (Number(p.cost) || 0) * 100) / 100;
    if (!r.level) {
      // Not short any more. A flag nobody acted on goes away; one that was sent stays until it is explained.
      if (sf && !touched(sf)) updates.push({ key: sf.key, patch: { status: "closed", closed_at: nowIso, closed_by: "sync", closed_how: "withdrawn", updated_at: nowIso } });
      continue;
    }
    let keys = hold.map(f => f.key);
    if (hold.length) {
      if (sf && !touched(sf)) updates.push({ key: sf.key, patch: { status: "closed", closed_at: nowIso, closed_by: "sync", closed_how: "withdrawn", updated_at: nowIso } });
      else if (sf) keys.push(sf.key);
    } else if (sf) {
      keys = [sf.key];
      if (Number(sf.qty) !== stuck) updates.push({ key: sf.key, patch: { qty: stuck, value, updated_at: nowIso } });
    } else {
      const key = `STUCK::${pn}::${todayIso}::${stamp}`;
      keys = [key];
      inserts.push({
        key, pn, type: "STUCK", status: "open", ref_nbr: row.last_in_ref || "", tran_date: row.last_in_date || todayIso, created_by: row.last_in_by || "",
        qty: stuck, value, location: inHold ? "hold" : "", from_location: "", to_location: "", verdict: null, confidence: null,
        ask: "", split: {}, evidence: { stuck: { physical: Number(row.physical) || 0, usable: Number(row.usable) || 0, hold_ledger: Number(row.hold_ledger) || 0 } }, updated_at: nowIso,
      });
    }
    risks.push(Object.assign({}, r, { pn, desc: p.desc || "", inHold, lastRef: row.last_in_ref || "", lastDate: row.last_in_date || "", lastFrom: row.last_in_from || "", lastTo: row.last_in_to || "", createdBy: row.last_in_by || "", keys }));
  }
  // Stock that is no longer stuck at all: the fix is in.
  for (const f of flags || []) {
    if (f.type !== "STUCK" || seenPn.has(f.pn)) continue;
    if (!touched(f)) updates.push({ key: f.key, patch: { status: "closed", closed_at: nowIso, closed_by: "sync", closed_how: "withdrawn", updated_at: nowIso } });
    else if (String(f.reason || "").trim()) updates.push({ key: f.key, patch: { fixed_at: f.fixed_at || nowIso, fixed_how: "no longer stuck", status: "closed", closed_at: nowIso, closed_by: "sync", closed_how: "fixed", updated_at: nowIso } });
    else if (!f.fixed_at) updates.push({ key: f.key, patch: { fixed_at: nowIso, fixed_how: "no longer stuck", updated_at: nowIso } });
  }
  risks.sort((a, b) => (a.rank - b.rank) || (a.cover - b.cover) || (b.daily - a.daily));
  return { risks, inserts, updates };
}

async function readAll(supa, table, cols, orderCol) {
  const out = [];
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await supa.from(table).select(cols).order(orderCol, { ascending: true }).range(from, from + 999);
    if (error) throw new Error(`${table} read failed: ${error.message}`);
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

// DAILY EMAIL. Rebuilt on every run and stored whole in inv_watch_state
// 'digest', so whatever sends it (the scheduled task, or a mailbox added
// later) copies tested wording instead of composing its own. The stuck-
// stock pass runs first, because parts the line is out of lead the email.
// SETTLED READ. The inventory sync (every two minutes) deletes
// part_locations and inserts it again, in batches. A read inside that
// window sees a fraction of the parts, which would look like "nothing is
// stuck any more" for everything missing. Each row of the view carries
// `sentinels`, the number of parts with a warehouse row in the same
// snapshot; a read is accepted only when that count is within 2% of the
// last accepted one. A count that stays low for half an hour is taken as
// real and becomes the new baseline.
function stuckReadSettled(rows, baseline) {
  const base = Number(baseline) || 0;
  if (!rows.length) return { ok: base === 0, sentinels: 0 };
  const n = Number(rows[0].sentinels);
  if (!Number.isFinite(n)) return { ok: true, sentinels: null };        // older view: no count to check
  return { ok: base === 0 || n >= base * 0.98, sentinels: n };
}
async function readStuckSettled(supa, mem, log, opts) {
  const o = opts || {};
  const tries = o.tries || 4, waitMs = o.waitMs == null ? 4000 : o.waitMs;
  let last = null;
  for (let i = 0; i < tries; i++) {
    const rows = await readAll(supa, "inv_watch_stuck", "*", "pn");
    last = stuckReadSettled(rows, mem.stuckBaseline);
    if (last.ok) {
      if (last.sentinels != null) mem.stuckBaseline = last.sentinels;
      mem.stuckLowSince = null;
      return { ok: true, rows, sentinels: last.sentinels };
    }
    if (i < tries - 1 && waitMs) await new Promise(r => setTimeout(r, waitMs));
  }
  const nowMs = Date.now();
  if (!mem.stuckLowSince) mem.stuckLowSince = new Date(nowMs).toISOString();
  else if (nowMs - Date.parse(mem.stuckLowSince) > 30 * 60000) {
    log(`stuck stock: ${last.sentinels} parts with a warehouse row for 30 minutes (was ${mem.stuckBaseline}); taking it as real`);
    mem.stuckBaseline = last.sentinels; mem.stuckLowSince = null;
    return { ok: true, rows: await readAll(supa, "inv_watch_stuck", "*", "pn"), sentinels: last.sentinels };
  }
  log(`stuck stock: read ${last.sentinels} of about ${mem.stuckBaseline} parts (inventory is mid-refresh); nothing changed this run`);
  return { ok: false, rows: [], sentinels: last.sentinels };
}

async function buildDigestState(supa, cfg, contacts, log, now, mem, readOpts) {
  const nowIso = (now || new Date()).toISOString();
  const et = easternParts(now || new Date());
  let all = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supa.from("inv_watch_flags").select("*").neq("status", "closed").order("key", { ascending: true }).range(from, from + 999);
    if (error) throw new Error(`inv_watch_flags read failed: ${error.message}`);
    all.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  // Stuck stock. If the view is not there yet the email still goes out
  // without the "needed on the line" section. If the read is not a
  // settled one, this run changes nothing: no flag is opened or closed
  // and the stored email is left as it was.
  let stuckRows = [], stuckErr = null, sentinels = null;
  try {
    const rd = await readStuckSettled(supa, mem || {}, log, readOpts);
    if (!rd.ok) return null;
    stuckRows = rd.rows; sentinels = rd.sentinels;
  } catch (err) { stuckErr = (err && err.message) || String(err); log(`stuck stock not read: ${stuckErr}`); }
  const pns = [...new Set(all.map(f => f.pn).concat(stuckRows.map(r => r.pn)))];
  const parts = new Map();
  const coverByPn = {};
  for (let i = 0; i < pns.length; i += 200) {
    const { data, error } = await supa.from("parts").select("pn, data").in("pn", pns.slice(i, i + 200));
    if (error) throw new Error(`parts read failed: ${error.message}`);
    for (const r of data || []) {
      parts.set(r.pn, r.data || {});
      const onHand = Number(r.data && r.data.onHand), daily = Number(r.data && r.data.daily);
      if (Number.isFinite(onHand) && Number.isFinite(daily) && daily > 0) coverByPn[r.pn] = onHand / daily;
    }
  }
  const sp = planStuck({ stuckRows, parts, flags: all, cfg, nowIso, todayIso: et.iso });
  if (sp.inserts.length) {
    const { error } = await supa.from("inv_watch_flags").upsert(sp.inserts, { onConflict: "key", ignoreDuplicates: true });
    if (error) throw new Error(`stuck flags insert failed: ${error.message}`);
    all = all.concat(sp.inserts);
  }
  for (const u of sp.updates) {
    const { error } = await supa.from("inv_watch_flags").update(u.patch).eq("key", u.key).neq("status", "closed");
    if (error) throw new Error(`stuck flags update failed: ${error.message}`);
    const f = all.find(x => x.key === u.key);
    if (f) Object.assign(f, u.patch);
  }
  // The part description goes with each flag so the email can name the part.
  all = all.filter(f => f.status !== "closed").map(f => Object.assign({}, f, { desc: (parts.get(f.pn) || {}).desc || "" }));

  const pick = Engine.pickDigest(all, { cfg, todayIso: et.iso, coverByPn, max: cfg.digestMax || 10, risks: sp.risks });
  // The email is read in Eastern time: the greeting follows that clock.
  const [y, m, d] = et.iso.split("-").map(Number);
  const asEastern = new Date(y, m - 1, d, et.hour, 0, 0);
  // The email is two sections: what the line needs, and what to count.
  // Hold moves, adjustments and follow-ups stay on the tab.
  const mail = Engine.buildDigest({ urgent: pick.urgent, countChecks: pick.countChecks }, { now: asEastern });
  const lvl = (l) => sp.risks.filter(r => r.level === l).length;
  const digest = {
    date: et.iso, builtAt: nowIso,
    to: (contacts && contacts.to) || [], cc: (contacts && contacts.cc) || [],
    subject: mail.subject, body: mail.body, lines: mail.lines, count: mail.count,
    sheet: mail.sheet,                                   // what the count sheet PDF prints (tools/count-sheet.py)
    counts: { urgent: pick.urgent.length, countChecks: pick.countChecks.length, countsWaiting: pick.countsWaiting, fresh: 0, followUps: 0, notFixed: 0, forOwner: pick.forOwner.length, open: all.length,
      out: lvl("out"), runningOut: lvl("urgent"), short: lvl("short"), stuckError: stuckErr, sentinels },
    // Parts the line is out of, or about to be, with stock stuck. The task
    // that sends the email tells purchasing about each new one the same day.
    urgent: sp.risks.filter(r => r.level === "out" || r.level === "urgent").slice(0, 40).map(r => ({ pn: r.pn, desc: r.desc, level: r.level, avail: r.avail, daily: r.daily, cover: r.cover, stuck: r.stuck, coverIfReleased: r.coverIfReleased, inHold: r.inHold, lastRef: r.lastRef, lastDate: r.lastDate, lastFrom: r.lastFrom, lastTo: r.lastTo, createdBy: r.createdBy, keys: r.keys })),
    forOwner: pick.forOwner.slice(0, 25).map(f => ({ key: f.key, pn: f.pn, ref_nbr: f.ref_nbr, qty: f.qty, verdict: f.verdict, type: f.type, created_by: f.created_by, followup_count: f.followup_count, emailed_at: f.emailed_at })),
  };
  const { error } = await supa.from("inv_watch_state").upsert({ key: "digest", data: digest, updated_at: digest.builtAt });
  if (error) throw new Error(`digest write failed: ${error.message}`);
  return digest;
}

/* ---------------- the runner ---------------- */

async function runInvWatchSync(opts) {
  const o = opts || {};
  const e = o.env || process.env;
  const log = o.log || ((m, d) => console.log(`[inv-watch-sync] ${m}`, d || ""));
  const supa = o.supa;
  const t0 = Date.now();
  const bail = async (stage, error) => { await _fail(supa, HB, `${stage}: ${error}`, log); return { ok: false, stage, error }; };
  if (!supa) return { ok: false, stage: "config", error: "no Supabase client (SUPABASE_URL / SUPABASE_SERVICE_KEY)" };
  if (!e.ACUMATICA_BASE_URL || !e.ACUMATICA_USERNAME || !e.ACUMATICA_PASSWORD) return bail("config", "missing Acumatica env vars");

  let state;
  try { state = await loadState(supa); } catch (err) { return bail("state", err.message); }
  // GO-LIVE GATE. Deploying this code starts nothing. The sync stays off
  // until "Sync now" is pressed on the tab (inv-watch-write op runNow
  // sets config.enabled), so the feed can be checked first.
  if (!(state.config && state.config.enabled) && !o.force) {
    log("not enabled yet (press Sync now on the Adjustments & Holds tab) — nothing pulled");
    return { ok: true, skipped: "not enabled" };
  }
  const sync = state.sync || {};
  // ONE RUN AT A TIME. A run takes a 14-minute lease; a second start while
  // it is held (Sync now pressed twice, or the tick firing during a long
  // first load) does nothing. Two runs walking the first load together
  // could leave the cursor ahead of a week that never finished.
  if (sync.leaseUntil && Date.parse(sync.leaseUntil) > Date.now() && !o.force) {
    log(`another run holds the lease until ${sync.leaseUntil} — nothing pulled`);
    return { ok: true, skipped: "another run is in progress" };
  }
  sync.leaseUntil = new Date(Date.now() + 14 * 60000).toISOString();
  try { await saveSyncState(supa, sync); } catch (err) { return bail("state", err.message); }
  try {
    return await runLeased({ o, e, log, supa, t0, bail, state, sync });
  } finally {
    sync.leaseUntil = null;
    try { await saveSyncState(supa, sync); } catch (err) { log(`could not release the lease: ${err.message}`); }
  }
}

async function runLeased({ o, e, log, supa, t0, bail, state, sync }) {
  const cfg = configFromEnv(e, state.config);
  const holdSet = new Set(cfg.holdLocations.map(s => s.toUpperCase()));
  const todayIso = new Date().toISOString().slice(0, 10);
  const tomorrow = addDaysIso(todayIso, 1);
  // The list starts on a fixed day. Moving that day re-looks at every
  // candidate part once, the same way the end of the first load does.
  const wantSince = cfg.flagStart || sync.flagSince || addDaysIso(todayIso, -cfg.flagLookbackDays);
  const windowMoved = !!sync.flagSince && sync.flagSince !== wantSince;
  sync.flagSince = wantSince;
  if (windowMoved) log(`list start moved to ${wantSince}: every candidate part will be looked at again`);
  if (!sync.fieldMap) {
    let d;
    try { d = await discoverMap(e, o.fetchImpl, o.requestTimeoutMs); } catch (err) { return bail("discover", (err && err.message) || String(err)); }
    if (!d.ok) return bail("discover", d.error);
    sync.fieldMap = d.map;
    log(`field map: ${JSON.stringify(d.map)}${d.missing.length ? ` — not found: ${d.missing.join(", ")}` : ""}`);
  }
  const dateField = sync.fieldMap.date;
  // Every incremental run re-reads the last few days, so "was in the pull"
  // is not "is new". `known` holds what is already stored for the window
  // (id -> released); only a line that is new, or newly released, sends
  // its part back through the flag pass.
  const touched = new Set(), pulled = new Set();
  let known = null;
  let rowsWritten = 0, pages = 0, newLines = 0;
  const onPage = async (rows) => {
    rowsWritten += await upsertRows(supa, rows, log);
    for (const r of rows) {
      if (known && known.has(r.id) && known.get(r.id) === r.released) continue;
      newLines++;
      pulled.add(r.pn);
      if (r.tran_date >= sync.flagSince && isCandidate(r, holdSet)) touched.add(r.pn);
    }
  };
  const pageSize = Math.max(1, Math.min(1000, Number(o.pageSize || e.INV_WATCH_PAGE_SIZE) || PAGE_SIZE));
  const pull = async (fromIso, toIso, startSkip) => {
    const r = await pullWindow({ e, fromIso, toIso, dateField, form: sync.filterForm, map: sync.fieldMap, onPage, deadlineAt: o.deadlineAt, shouldStop: o.shouldStop, log, fetchImpl: o.fetchImpl, top: pageSize, startSkip, requestTimeoutMs: o.requestTimeoutMs });
    pages += r.pages || 0;
    if (r.form) sync.filterForm = r.form;
    if (r.map) sync.fieldMap = r.map;
    return r;
  };

  try {
    let mode = "incremental", backfillJustFinished = false;
    if (!sync.backfillDone) {
      mode = "backfill";
      let cur = sync.backfillNext || cfg.historyStart;
      let startSkip = Number(sync.backfillSkip) || 0;
      while (cur < tomorrow) {
        const step = addDaysIso(cur, BACKFILL_WINDOW_DAYS);
        const end = step < tomorrow ? step : tomorrow;
        const r = await pull(cur, end, startSkip);
        if (!r.ok) {
          // Save the week AND the page inside it, so no run ever repeats work.
          sync.backfillNext = cur; sync.backfillSkip = Number(r.nextSkip) || 0;
          await saveSyncState(supa, sync);
          if (r.error === "deadline") { await _beat(supa, HB, `first load in progress: through ${cur}, ${rowsWritten} lines this run`, log); return { ok: true, mode, partial: true, through: cur, rowsWritten, pages }; }
          return bail("backfill", `${cur}..${end}: ${r.error}`);
        }
        log(`backfill ${cur}..${end}: ${r.rows} rows`);
        cur = end; startSkip = 0; sync.backfillNext = cur; sync.backfillSkip = 0;
        await saveSyncState(supa, sync);
      }
      sync.backfillDone = true; backfillJustFinished = true;
    } else {
      const deep = sync.lastDeepDay !== todayIso;
      const fromIso = addDaysIso(todayIso, deep ? -45 : -3);
      known = await knownLines(supa, fromIso);
      const r = await pull(fromIso, tomorrow);
      if (!r.ok) { await saveSyncState(supa, sync); return bail("incremental", r.error); }
      if (deep) sync.lastDeepDay = todayIso;
    }

    // Flag pass. A QUEUE, not a one-shot list: parts waiting to be looked
    // at are kept in state (pendingPns) until they have been, so a first
    // load with more candidates than one run can handle loses none of
    // them (566 candidates against a 400-part run on the first live load,
    // 12/14/2026). New candidates go on the queue; parts with an open flag
    // are refreshed only when something of theirs was pulled this run.
    // A rescan (asked for through inv-watch-write op "rescan", e.g. after
    // changing thresholds or hold locations) re-queues every candidate
    // part in the flag window, exactly like the end of the first load.
    if (sync.countVersion !== COUNT_RULES_VERSION) { sync.rescanPending = true; sync.countVersion = COUNT_RULES_VERSION; }
    if (windowMoved) sync.rescanPending = true;          // survives a run that dies before the flag pass
    const rescan = !!(state.config && state.config.rescanRequested) || !!sync.rescanPending;
    const fresh = (backfillJustFinished || rescan) ? new Set([...(await candidatePnsSince(supa, sync.flagSince, cfg.holdLocations)), ...touched]) : touched;
    if (rescan) {
      const { error: rErr } = await supa.from("inv_watch_state").upsert({ key: "config", data: Object.assign({}, state.config, { rescanRequested: false }), updated_at: new Date().toISOString() });
      if (rErr) log(`could not clear the rescan request: ${rErr.message}`);
    }
    sync.rescanPending = false;                          // its parts are on the queue below
    const queue = [...new Set([...(Array.isArray(sync.pendingPns) ? sync.pendingPns : []), ...fresh])];
    const { data: openRows, error: openErr } = await supa.from("inv_watch_flags").select("pn").neq("status", "closed");
    if (openErr) throw new Error(`inv_watch_flags read failed: ${openErr.message}`);
    const refresh = [...new Set((openRows || []).map(r => r.pn))].filter(pn => (backfillJustFinished || rescan || pulled.has(pn)) && !queue.includes(pn));
    const ordered = [...queue, ...refresh].slice(0, MAX_PNS_PER_RUN);
    const keepLines = new Map();
    const fp = await flagPass({ supa, pns: ordered, cfg, flagSince: sync.flagSince, deadlineAt: o.deadlineAt, log, keepLines });
    const doneSet = new Set(ordered.slice(0, fp.parts));
    sync.pendingPns = queue.filter(pn => !doneSet.has(pn));
    fp.waiting = sync.pendingPns.length;

    // Count checks, over the same parts. The flags above are already saved;
    // a problem here must not fail the sync. Its parts are tried again.
    try { fp.countChecks = await countPass({ supa, pns: [...doneSet], lines: keepLines, cfg, sync, log, deadlineAt: o.deadlineAt }); }
    catch (err) {
      fp.countChecks = { error: (err && err.message) || String(err) };
      sync.countPending = [...new Set([...(sync.countPending || []), ...doneSet])];
      log(`count checks failed: ${fp.countChecks.error}`);
    }

    // Replies and sent-marks recorded by the daily-email task, then today's email.
    let inbox = { applied: 0, failed: 0 }, digestCount = null;
    try {
      inbox = await processInbox(supa, log);
      const dg = await buildDigestState(supa, cfg, state.config && state.config.contacts, log, o.now, sync, o.stuckRead);
      digestCount = dg ? dg.counts : { skipped: "inventory mid-refresh" };
    } catch (err) {
      // The flags are already saved; a digest problem must not fail the sync.
      log(`inbox/digest step failed: ${(err && err.message) || err}`);
      inbox.error = (err && err.message) || String(err);
    }

    sync.lastRunAt = new Date().toISOString();
    sync.lastRun = { mode, rowsWritten, newLines, pages, flags: fp, inbox, digest: digestCount, ms: Date.now() - t0 };
    await saveSyncState(supa, sync);
    if (fp.inserted > 0 || fp.closed > 0 || mode === "backfill") {
      const auditId = `audit_inv_watch_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const { error: aErr } = await supa.from("audit").upsert([{ id: auditId, data: { id: auditId, ts: new Date().toISOString(), type: "inv-watch-sync", msg: `Adjustment & hold watch (${mode}): ${rowsWritten} transaction lines, ${fp.inserted} new flags, ${fp.closed} closed`, detail: sync.lastRun } }]);
      if (aErr) log(`AUDIT WRITE FAILED: ${aErr.message}`);
    }
    await _beat(supa, HB, `${mode}: ${mode === "backfill" ? rowsWritten : newLines} ${mode === "backfill" ? "lines" : "new lines"}, ${fp.inserted} new flags, ${fp.closed} closed${fp.waiting ? `, ${fp.waiting} parts still to look at` : ""}`, log);
    return { ok: true, mode, rowsWritten, pages, flags: fp };
  } catch (err) {
    try { await saveSyncState(supa, sync); } catch (_) {}
    return bail("run", (err && err.message) || String(err));
  }
}

// Read-only look at the feed. Nothing is written anywhere.
async function probe(e, fetchImpl) {
  const log = () => {};
  const todayIso = new Date().toISOString().slice(0, 10);
  const got = [], raw = [];
  // The probe runs inside an ordinary function (about 10 s on some plans, 26 s at most), so each request gets 8 s.
  const disc = await discoverMap(e, fetchImpl, 8000);
  if (!disc.ok) return { ok: false, error: disc.error, columnsSeen: disc.tagNames || null };
  const r = await pullWindow({ e, fromIso: addDaysIso(todayIso, -3), toIso: addDaysIso(todayIso, 1), dateField: disc.map.date, map: disc.map, onPage: async (rows, parsed) => { got.push(...rows); for (const p of parsed) raw.push(p.fields); }, log, fetchImpl, top: 1000, requestTimeoutMs: 15000, maxPages: 1 });
  if (!r.ok) return { ok: false, error: r.error, columnsSeen: disc.tagNames };
  r.tagNames = disc.tagNames; r.types = disc.types;
  const cfg = configFromEnv(e, {});
  const count = (k) => got.reduce((m, x) => { const v = String(x[k] || "<blank>"); m[v] = (m[v] || 0) + 1; return m; }, {});
  const byPn = new Map();
  for (const x of got) { if (!byPn.has(x.pn)) byPn.set(x.pn, []); byPn.get(x.pn).push(x); }
  const triggers = [];
  for (const [, ls] of byPn) triggers.push(...Engine.findTriggers(ls, cfg));
  const d = detectFieldMap(r.tagNames || []);
  return {
    ok: true, rows: got.length, filterForm: r.form, columnsSeen: r.tagNames, columnTypes: r.types, fieldMap: r.map, notFound: d.missing,
    docTypes: count("doc_type"), tranTypes: count("tran_type"), kinds: count("kind"), sourceModules: count("source_module"), released: count("released"),
    transfersSample: got.filter(x => x.kind === "transfer").slice(0, 6),
    adjustmentsSample: got.filter(x => x.kind === "adjustment").slice(0, 6),
    triggersInSample: triggers.slice(0, 20),
    rawSigns: raw.filter(f => /adj/i.test(String(f[r.map.docType] || ""))).slice(0, 12).map(f => ({ ref: f[r.map.refNbr], qty: f[r.map.qty], direction: f[r.map.direction], cost: f[r.map.cost], docDesc: f[r.map.docDesc] || null })),
    negativeQtyByDocType: raw.reduce((m, f) => { if (parseFloat(f[r.map.qty]) < 0) { const k = String(f[r.map.docType]); m[k] = (m[k] || 0) + 1; } return m; }, {}),
    note: "Sample is the first 1000 lines of the last 3 days. Triggers here are found without history, so no verdicts.",
  };
}

function siteOrigin(event) {
  const env = process.env.URL;
  if (env && /^https?:\/\//i.test(env)) return env.replace(/\/+$/, "");
  try { if (event && event.rawUrl) return new URL(event.rawUrl).origin; } catch (_) { /* fall through */ }
  const h = event && event.headers && (event.headers.host || event.headers.Host);
  return h ? `https://${h}` : null;
}
async function handOff(event, fetchImpl) {
  const token = process.env.FS_EDIT_TOKEN || "";
  if (!token) return { ok: false, why: "env FS_EDIT_TOKEN is not set, so the background function would refuse the run" };
  const origin = siteOrigin(event);
  if (!origin) return { ok: false, why: "no site URL" };
  const url = `${origin}/.netlify/functions/${BACKGROUND_FN}`;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), HANDOFF_TIMEOUT_MS) : null;
  try {
    const resp = await (fetchImpl || fetch)(url, { method: "POST", headers: { "Content-Type": "application/json", "x-fs-edit-token": token }, body: JSON.stringify({ source: HB }), signal: ctrl ? ctrl.signal : undefined });
    return resp.status === 202 ? { ok: true } : { ok: false, why: `HTTP ${resp.status} from ${url} (expected 202)` };
  } catch (err) {
    return { ok: false, why: `${url}: ${(err && err.message) || err}` };
  } finally { if (timer) clearTimeout(timer); }
}

exports.handler = _guard(HB, async (event) => {
  const log = (m, d) => console.log(`[inv-watch-sync] ${m}`, d || "");
  const handed = await handOff(event);
  if (handed.ok) return { statusCode: 200, body: JSON.stringify({ handedOff: true, to: BACKGROUND_FN }) };
  log(`hand-off FAILED: ${handed.why}`);
  await _fail(clientFromEnv(), HB, `scheduled tick could not start the background run: ${handed.why}`, log);
  return { statusCode: 200, body: JSON.stringify({ handedOff: false, why: handed.why }) };
});

exports._runInvWatchSync = runInvWatchSync;
exports._clientFromEnv = clientFromEnv;
exports._probe = probe;
exports._internals = { countPass, processInbox, buildDigestState, planStuck, stuckReadSettled, readStuckSettled, easternParts, discoverMap, parseEntry, splitEntries, detectFieldMap, normalizeRow, windowFilter, planFlags, configFromEnv, pullWindow, probe, nextMonthIso, addDaysIso, FIELD_CANDIDATES, REQUIRED };
