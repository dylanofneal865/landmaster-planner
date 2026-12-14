// Netlify Scheduled Function + shared runner — refreshes Acumatica-sourced
// sales-order rows in the Supabase `usage` table from the "LM Planner
// Service Usage" GI and refreshes parts.data.daily on SERVICE parts.
//
// Schedule: 06:00 UTC daily (see netlify.toml).
//
// ── TWO DOORS, ONE RUNNER (Dec 14 2026) ────────────────────────────
// Netlify gives a SCHEDULED function 30 s. This pull had grown past that
// (the GI had no date bound), so from Dec 4 the run was killed before it
// finished, and on Dec 13 it was killed in the middle of the old
// delete-then-insert rebuild: Postgres finished the delete, nothing was
// re-inserted, and every sync-owned usage row was gone.
//
//   * THIS file keeps the schedule. On the cron tick it only STARTS the
//     work in acumatica-service-usage-sync-background (15-minute limit)
//     and returns. Same pattern as the PO pass.
//   * runServiceUsageSync below is the one implementation. The background
//     function calls it; so does a dry run.
//
// ── DESIGN CONTRACT ────────────────────────────────────────────────
//   1. Sync-owned rows in `usage` are namespaced by id prefix
//      `us_acumatica-`:
//        - direct sales:  `us_acumatica-so_<orderNbr>_<pn>`
//        - kit explosion: `us_acumatica-so-kit_<orderNbr>_<topKitPn>_<leafPn>`
//      Nothing outside that prefix is ever written or deleted. The
//      May 12 imported rows, manual logs and every other usage row are
//      read (for the rate math) and never touched. Grep: every delete
//      goes through _assertSyncOwned.
//   2. SAFE REBUILD. Upsert first, delete second, and only delete
//      sync-owned ids that are no longer in the feed. A run that dies at
//      any point leaves a superset of good rows, never an empty table.
//      The run refuses to shrink the sync-owned set below 80% of what is
//      already there (failure note, nothing written) unless ?force=1.
//   3. RATES ONLY AFTER A COMPLETE REBUILD. If any upsert or delete
//      failed, or the run ran out of time, the daily-rate step is
//      skipped entirely: a rate computed from a half-rebuilt table is
//      worse than yesterday's rate.
//   4. RATE WRITE TOUCHES ONLY `daily`. Each changed part is re-read
//      immediately before its write and updated with a guard on the
//      row's updated_at, so a part another process changed in between
//      (the 2-minute on-hand sync) is re-read and retried instead of
//      being overwritten with a stale copy. itemType === "service" is
//      the HARD GATE (grep `_isService`), checked on the fresh row too.
//   5. NO SILENT EXIT. Every way out that is not a full success writes
//      sync_heartbeats.note = "ERROR <ts>: <reason>" (last_ok untouched).
//      A real run also writes that note the moment it starts and at each
//      stage, so a run the platform kills leaves "started … did not
//      finish — last stage: X" on the Settings card instead of nothing.
//      The success heartbeat overwrites it.
//   6. BOUNDED PULL. Only the last PULL_MONTHS months are requested
//      ($filter on the GI's order-date column, OData v3 literal chosen
//      from the feed's own m:type, with a fallback form and then an
//      unfiltered pull). Rows older than the bound are dropped here even
//      if the server ignored the filter. The rate math only needs 180
//      days.
//   7. PAGING advances by the rows actually returned and stops on an
//      empty page, so a server-side page cap cannot truncate the feed.
//   8. DRY RUN (?dry=1 on the background function) does every read and
//      all the math and writes nothing to usage, parts or the heartbeat.
//      A background function cannot return a body, so the dry run leaves
//      ONE row in `audit` (type "service-usage-sync-dry") holding its
//      report; that is its only write.
//
// Rate formula (unchanged): daily = round(units in last 180 CALENDAR
// days / 180, 3), over ALL usage rows for the part. Mirrors
// js/40-demand.js computeDemand.
//
// Kit explosion (unchanged): a sold pn with resolvable components
// (bom_links, stripped-suffix bom_links, kit_boms) is exploded to leaves;
// recursion only into components tagged itemType === "kit".
//
// Required env vars: same as acumatica-sync.js.

const { createClient } = require("@supabase/supabase-js");
const { beat: _beat, fail: _fail, guard: _guard, remainingMs: _remainingMs } = require("./_heartbeat.js");

const HB = "acumatica-service-usage-sync";
const BACKGROUND_FN = "acumatica-service-usage-sync-background";
const SYNC_ID_PREFIX = "us_acumatica-";
const PULL_MONTHS = 13;
const DEMAND_WINDOW_DAYS = 180;
const MIN_KEEP_RATIO = 0.8;
const PAGE_SIZE = 1000;
const MAX_PAGES = 400;
const FETCH_TIMEOUT_MS = 120000;
const HANDOFF_TIMEOUT_MS = 8000;
// Time the run keeps in hand before a stage that must not be cut short.
const STAGE_MARGIN_MS = 15000;

// Broadcast a data-changed ping via Supabase Realtime's HTTP endpoint.
// Fire-and-forget: failures are logged but never fail the sync.
async function sendBroadcast({ supabaseUrl, serviceKey, tables, log, fetchImpl }) {
  if (!Array.isArray(tables) || tables.length === 0) return;
  const doFetch = typeof fetchImpl === "function" ? fetchImpl : fetch;
  try {
    const resp = await doFetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceKey,
        "Authorization": `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({
        messages: [{
          topic: "landmaster-broadcast",
          event: "data-changed",
          payload: { tables },
        }],
      }),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      log(`broadcast send returned ${resp.status}: ${text.slice(0, 200)}`);
    }
  } catch (e) {
    log(`broadcast send failed: ${(e && e.message) || e}`);
  }
}

// Decode the five XML entities Acumatica emits in OData text fields
// (plus numeric char refs). &amp; MUST be replaced LAST (see
// acumatica-sync.js for the double-decode note).
function decodeEntities(s) {
  if (typeof s !== "string") return s;
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&amp;/g, "&");   // MUST be last
}

// Prefix-optional field extractor — copied verbatim from acumatica-sync.js.
function makeFieldGetters(raw) {
  const get = (field) => {
    const re = new RegExp(`<(?:d:)?${field}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:d:)?${field}>`, "i");
    const m = raw.match(re);
    return m ? decodeEntities(m[1].trim()) : null;
  };
  const isNull = (field) => {
    const re = new RegExp(`<(?:d:)?${field}\\b[^>]*m:null="true"`, "i");
    return re.test(raw);
  };
  return { get, isNull };
}

function getFirstHit(getFn, candidates) {
  for (const f of candidates) {
    const v = getFn(f);
    if (v != null && String(v).trim() !== "") return { field: f, value: String(v).trim() };
  }
  return { field: null, value: "" };
}

function parseFeedDate(v) {
  if (!v) return { ms: NaN, iso: null };
  const s = String(v).trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const ms = Date.UTC(+iso[1], +iso[2] - 1, +iso[3], 12, 0, 0);
    return { ms, iso: new Date(ms).toISOString() };
  }
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (us) {
    const ms = Date.UTC(+us[3], +us[1] - 1, +us[2], 12, 0, 0);
    return { ms, iso: new Date(ms).toISOString() };
  }
  const d = new Date(s);
  const ms = d.getTime();
  return { ms, iso: isFinite(ms) ? new Date(ms).toISOString() : null };
}

function toNum(v) {
  const n = parseFloat(v);
  return isFinite(n) ? n : 0;
}

// Strip a trailing supersession suffix — mirrors _stripKitSuffix in
// js/41-kit-boms.js. "18931-R" → "18931"; "18155-2" is NOT stripped.
function stripKitSuffix(pn) {
  const m = String(pn || "").match(/^(.*)-[A-Za-z]+$/);
  return m ? m[1] : null;
}

// Server-side kit-component resolver — mirrors resolveKitComponents
// priority order in js/41-kit-boms.js:
//   a. direct bom_links parent
//   b. stripped supersession suffix → bom_links
//   c. kit_boms fallback
function makeResolver(bomLinksByParent, kitBomsMap) {
  return function resolveKitComponents(pn) {
    if (!pn) return [];
    if (bomLinksByParent.has(pn)) {
      const rows = bomLinksByParent.get(pn);
      const comps = rows.map(r => ({ pn: r.child, qty: Number(r.qty) || 0 }));
      if (comps.length) return comps;
    }
    const stripped = stripKitSuffix(pn);
    if (stripped && stripped !== pn && bomLinksByParent.has(stripped)) {
      const rows = bomLinksByParent.get(stripped);
      const comps = rows.map(r => ({ pn: r.child, qty: Number(r.qty) || 0 }));
      if (comps.length) return comps;
    }
    const kb = kitBomsMap.get(pn);
    if (kb && Array.isArray(kb.components) && kb.components.length) {
      return kb.components.map(c => ({ pn: c.pn, qty: Number(c.qty) || 0 }));
    }
    return [];
  };
}

// Top-level kit detection is broad on purpose (any sold pn with a
// resolvable BOM explodes): itemType tagging is not complete in Supabase
// for kits that live only in bom_links.
function makeIsKit(_partsItemTypeMap, resolveKitComponents) {
  return function isKit(pn) {
    if (!pn) return false;
    return resolveKitComponents(pn).length > 0;
  };
}

// Recursive kit-to-leaves explosion. Returns Map<leafPn, totalQty>.
// Recursion gate is the STRICT isSubKit (itemType === "kit"), so a
// base_bom weldment inside a service kit is credited as a leaf and its
// raw-steel BOM is not walked. Cycle-guarded via a DFS in-path Set.
function explodeToLeaves(rootKitPn, rootQty, isSubKit, resolveKitComponents) {
  const totals = new Map();
  const inPath = new Set();
  function walk(kitPn, qty) {
    if (inPath.has(kitPn)) return;
    inPath.add(kitPn);
    for (const comp of resolveKitComponents(kitPn)) {
      const q = qty * (Number(comp.qty) || 0);
      if (q <= 0) continue;
      if (isSubKit(comp.pn)) {
        walk(comp.pn, q);
      } else {
        totals.set(comp.pn, (totals.get(comp.pn) || 0) + q);
      }
    }
    inPath.delete(kitPn);
  }
  walk(rootKitPn, rootQty);
  return totals;
}

function _isService(data) {
  return String((data && data.itemType) || "").toLowerCase().trim() === "service";
}

// Every id handed to a usage delete passes through here. Anything that
// is not sync-owned throws, so an imported / manual row cannot be deleted
// by this file even through a future bug in the diff.
function _assertSyncOwned(ids) {
  for (const id of ids) {
    if (typeof id !== "string" || !id.startsWith(SYNC_ID_PREFIX)) {
      throw new Error(`refusing to delete a usage row that is not sync-owned: ${String(id).slice(0, 60)}`);
    }
  }
  return ids;
}

// Midnight UTC, PULL_MONTHS months before `now`.
function pullCutoff(now, months) {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - months, d.getUTCDate(), 0, 0, 0));
}

// OData v3 date literal for the GI's order-date column.
function dateFilterClause(field, cutoff, form) {
  const isoZ = cutoff.toISOString().replace(/\.\d{3}Z$/, "Z");
  if (form === "datetimeoffset") return `${field} ge datetimeoffset'${isoZ}'`;
  return `${field} ge datetime'${isoZ.replace(/Z$/, "")}'`;
}

const PN_CANDIDATES     = ["InventoryID", "Inventory_ID", "InventoryID_"];
const QTY_CANDIDATES    = ["Quantity", "Qty", "OrderQty"];
const DATE_CANDIDATES   = ["SOLine_orderDate", "SOLineorderDate", "OrderDate"];
const ORDER_CANDIDATES  = ["OrderNbr", "SOOrderNbr", "OrderNumber", "OrderNo", "OrderNbr_"];
const STATUS_CANDIDATES = ["Status", "OrderStatus", "SOStatus"];
const CANCELED = new Set(["canceled", "cancelled", "voided", "void", "rejected", "hold", "on hold"]);

// The order-date property exactly as the feed spells it, plus its
// declared Edm type — both needed to write a $filter the server accepts.
function detectDateProperty(entryXml) {
  for (const f of DATE_CANDIDATES) {
    const m = entryXml.match(new RegExp(`<(?:d:)?(${f})(\\s[^>]*)?>`, "i"));
    if (m) {
      const t = (m[2] || "").match(/m:type="([^"]+)"/i);
      return { name: m[1], edmType: t ? t[1] : null };
    }
  }
  return null;
}

/* ------------------------------------------------------------------
   SHARED RUNNER.
   opts: {
     supa            Supabase service-role client (required)
     env             { baseUrl, company, giName, username, password,
                       supabaseUrl, serviceKey }
     dry             true = read + compute only (one audit report row)
     force           true = skip the 80% shrink check
     deadlineAt      epoch ms the run must be finished by
     samplePns       pns to list old/new rates for in the report
     runId           labels the dry-run audit row
     mode            "background" | "inline" (report only)
     log, fetchImpl, now   (injectable for tests)
   }
   Returns { ok, error?, stage, ...report }. Never throws for an
   expected failure; every non-ok return has already written its
   failure note (real runs).
   ------------------------------------------------------------------ */
async function runServiceUsageSync(opts) {
  const o = opts || {};
  const t0 = Date.now();
  const log = typeof o.log === "function" ? o.log : (msg, data) => console.log(`[acumatica-service-usage-sync] ${msg}`, data || "");
  const doFetch = typeof o.fetchImpl === "function" ? o.fetchImpl : fetch;
  const supa = o.supa;
  const env = o.env || {};
  const dry = !!o.dry;
  const force = !!o.force;
  const now = o.now instanceof Date ? o.now : new Date();
  const startedIso = new Date(t0).toISOString();
  const deadlineAt = Number.isFinite(o.deadlineAt) ? o.deadlineAt : t0 + 780000;
  const samplePns = Array.isArray(o.samplePns) ? o.samplePns.map(String).filter(Boolean).slice(0, 50) : [];

  const report = {
    dry, force, mode: o.mode || "inline", startedAt: startedIso,
    stage: "start", timingsMs: {}, rebuildComplete: false, ratesWritten: false,
  };
  let stageName = "start";
  let stageT = t0;
  const timeLeft = () => deadlineAt - Date.now();

  // Dead-man note: says "started, not finished" until the success beat
  // (or a real failure note) replaces it. Real runs only.
  const deadMan = async () => {
    if (dry || !supa) return;
    await _fail(supa, HB, `run started ${startedIso} and did not finish (killed or timed out if this note is still here) — last stage: ${stageName}`, log);
  };
  const stage = async (name) => {
    const t = Date.now();
    report.timingsMs[stageName] = (report.timingsMs[stageName] || 0) + (t - stageT);
    stageName = name; stageT = t; report.stage = name;
    log(`stage: ${name} (${Math.round((t - t0) / 1000)}s in, ${Math.round(timeLeft() / 1000)}s left)`);
    await deadMan();
  };
  const finish = () => {
    const t = Date.now();
    report.timingsMs[stageName] = (report.timingsMs[stageName] || 0) + (t - stageT);
    stageT = t;
    report.durationMs = t - t0;
    return report;
  };
  const writeDryAudit = async () => {
    if (!dry || !supa) return;
    const safeRun = String(o.runId || Date.now()).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || String(Date.now());
    const id = `audit_service_usage_dry_${safeRun}`;
    report.auditId = id;
    try {
      const { error } = await supa.from("audit").upsert([{ id, data: {
        id, ts: new Date().toISOString(), type: "service-usage-sync-dry",
        msg: `Service usage sync DRY RUN — nothing written to usage, parts or the heartbeat${report.error ? " — stopped: " + report.error : ""}`,
        detail: report,
      } }]);
      if (error) log(`dry-run audit row not written: ${error.message}`);
    } catch (e) { log(`dry-run audit row threw: ${(e && e.message) || e}`); }
  };
  // The ONE way out for anything that is not a full success.
  const bail = async (reason, extra) => {
    Object.assign(report, extra || {}, { ok: false, error: reason });
    finish();
    log(`STOPPED at "${stageName}": ${reason}`);
    if (!dry && supa) await _fail(supa, HB, `${reason} (stage: ${stageName}${report.rebuildComplete ? "" : ", usage rebuild not complete — rates not written"})`, log);
    await writeDryAudit();
    return report;
  };

  try {
    if (!supa) return await bail("no Supabase client");
    if (!env.baseUrl || !env.username || !env.password) return await bail("missing Acumatica environment variables");
    await deadMan();

    const giName = env.giName || "LM Planner Service Usage";
    const url = `${env.baseUrl}/OData/${env.company || "LIVE"}/${encodeURIComponent(giName)}`;
    const auth = Buffer.from(`${env.username}:${env.password}`).toString("base64");
    const cutoff = pullCutoff(now, PULL_MONTHS);
    report.gi = giName;
    report.pullFrom = cutoff.toISOString().slice(0, 10);

    const getPage = async (qs) => {
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      const budget = Math.max(5000, Math.min(FETCH_TIMEOUT_MS, timeLeft() - 2000));
      const timer = ctrl ? setTimeout(() => ctrl.abort(), budget) : null;
      const ts = Date.now();
      try {
        const resp = await doFetch(`${url}?${qs}`, {
          headers: { Authorization: `Basic ${auth}`, Accept: "application/atom+xml" },
          signal: ctrl ? ctrl.signal : undefined,
        });
        const text = await resp.text();
        return { ok: resp.ok, status: resp.status, text, ms: Date.now() - ts };
      } catch (err) {
        const aborted = !!(err && err.name === "AbortError");
        return { ok: false, status: 0, text: aborted ? `no answer in ${budget}ms` : ((err && err.message) || String(err)), ms: Date.now() - ts, threw: true };
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    const splitEntries = (xml) => xml.split(/<entry[^>]*>/i).slice(1);

    // ── 1. Probe: one row, to learn the date property + its Edm type ──
    await stage("probe GI");
    const probe = await getPage("$top=1");
    if (!probe.ok) return await bail(`Acumatica fetch failed on the probe (HTTP ${probe.status}): ${probe.text.slice(0, 160)}`);
    const probeEntries = splitEntries(probe.text);
    if (probeEntries.length === 0) return await bail("the GI returned zero entries (probe) — usage and rates left as they were");
    const dateProp = detectDateProperty(probeEntries[0]);
    report.dateProperty = dateProp;

    // ── 2. Bounded, paginated pull ─────────────────────────────────
    await stage("fetch GI");
    const forms = [];
    if (dateProp) {
      const offsetFirst = /offset/i.test(dateProp.edmType || "");
      forms.push(offsetFirst ? "datetimeoffset" : "datetime", offsetFirst ? "datetime" : "datetimeoffset");
    }
    forms.push(null);   // last resort: unfiltered (rows are still bounded below)
    const filterAttempts = [];
    let filterQs = null, filterForm = null, firstPage = null;
    for (const form of forms) {
      const clause = form ? dateFilterClause(dateProp.name, cutoff, form) : null;
      const qs = `$top=${PAGE_SIZE}&$skip=0` + (clause ? `&$filter=${encodeURIComponent(clause)}` : "");
      const r = await getPage(qs);
      filterAttempts.push({ form: form || "none", clause, status: r.status, ms: r.ms });
      if (r.ok) { filterQs = clause ? `&$filter=${encodeURIComponent(clause)}` : ""; filterForm = form || "none"; firstPage = r; break; }
      log(`filter form "${form || "none"}" not accepted (HTTP ${r.status}): ${r.text.slice(0, 160)}`);
      if (timeLeft() < STAGE_MARGIN_MS) break;
    }
    report.filterAttempts = filterAttempts;
    report.filterUsed = filterForm;
    report.serverSideBound = !!(filterForm && filterForm !== "none");
    if (!firstPage) return await bail(`Acumatica fetch failed (no filter form accepted; last HTTP ${filterAttempts.length ? filterAttempts[filterAttempts.length - 1].status : "?"})`);

    const entries = [];
    const pageSizes = [];
    const pageMs = [];
    let skip = 0, pageNum = 0, lastSig = null, endOfFeed = false;
    let page = firstPage;
    while (true) {
      const pageEntries = splitEntries(page.text);
      pageNum++;
      pageSizes.push(pageEntries.length);
      pageMs.push(page.ms);
      if (pageEntries.length === 0) { endOfFeed = true; break; }
      const sig = pageEntries[0].slice(0, 600);
      if (sig === lastSig) return await bail(`GI paging is not advancing (page ${pageNum} repeats page ${pageNum - 1}) — refusing to treat a repeated page as the feed`);
      lastSig = sig;
      for (const e of pageEntries) entries.push(e);
      skip += pageEntries.length;   // advance by ACTUAL rows, not by $top
      if (pageNum >= MAX_PAGES) break;
      if (timeLeft() < STAGE_MARGIN_MS) return await bail(`ran out of time fetching the GI (${pageNum} pages, ${entries.length} rows so far)`, { pagesFetched: pageNum, entries: entries.length });
      page = await getPage(`$top=${PAGE_SIZE}&$skip=${skip}${filterQs}`);
      if (!page.ok) return await bail(`Acumatica fetch failed on page ${pageNum + 1} (HTTP ${page.status}): ${page.text.slice(0, 160)}`, { pagesFetched: pageNum, entries: entries.length });
    }
    report.pagesFetched = pageNum;
    report.entries = entries.length;
    report.pageSize = pageSizes.length ? Math.max(...pageSizes) : 0;
    report.fetchMs = pageMs.reduce((a, b) => a + b, 0);
    report.slowestPageMs = pageMs.length ? Math.max(...pageMs) : 0;
    if (!endOfFeed) return await bail(`hit the ${MAX_PAGES}-page cap without reaching the end of the GI (${entries.length} rows) — refusing to treat a truncated feed as complete`);
    if (entries.length === 0) return await bail("the GI returned zero entries — usage and rates left as they were");
    log(`Fetched ${entries.length} entries across ${pageNum} pages (filter: ${filterForm})`);

    // ── 3. Parse ────────────────────────────────────────────────────
    await stage("parse");
    let detectedPnField = null, detectedQtyField = null, detectedDateField = null;
    let detectedOrderField = null, detectedStatusField = null;
    const skipped = { canceled: 0, noPn: 0, noQty: 0, noDate: 0, noOrder: 0, olderThanBound: 0 };
    const salesByKey = new Map();   // (orderNbr, pn) → sale
    let duplicateLineKeys = 0;
    let minTs = null, maxTs = null;
    const cutoffMs = cutoff.getTime();

    for (const raw of entries) {
      const { get } = makeFieldGetters(raw);

      const pnHit = getFirstHit(get, PN_CANDIDATES);
      if (pnHit.field && !detectedPnField) detectedPnField = pnHit.field;
      if (!pnHit.value) { skipped.noPn++; continue; }
      const pn = pnHit.value;

      const statHit = getFirstHit(get, STATUS_CANDIDATES);
      if (statHit.field && !detectedStatusField) detectedStatusField = statHit.field;
      if (statHit.value && CANCELED.has(statHit.value.toLowerCase())) { skipped.canceled++; continue; }

      const qtyHit = getFirstHit(get, QTY_CANDIDATES);
      if (qtyHit.field && !detectedQtyField) detectedQtyField = qtyHit.field;
      if (!qtyHit.value) { skipped.noQty++; continue; }
      const qty = toNum(qtyHit.value);
      if (qty <= 0) { skipped.noQty++; continue; }

      const dateHit = getFirstHit(get, DATE_CANDIDATES);
      if (dateHit.field && !detectedDateField) detectedDateField = dateHit.field;
      if (!dateHit.value) { skipped.noDate++; continue; }
      const parsed = parseFeedDate(dateHit.value);
      if (!isFinite(parsed.ms) || !parsed.iso) { skipped.noDate++; continue; }

      const orderHit = getFirstHit(get, ORDER_CANDIDATES);
      if (orderHit.field && !detectedOrderField) detectedOrderField = orderHit.field;
      if (!orderHit.value) { skipped.noOrder++; continue; }
      const orderNbr = orderHit.value;

      // Bound applied here too, so the kept set is the same whether or
      // not the server honoured the $filter.
      if (parsed.ms < cutoffMs) { skipped.olderThanBound++; continue; }

      const key = `${orderNbr}::${pn}`;
      if (salesByKey.has(key)) duplicateLineKeys++;
      salesByKey.set(key, { orderNbr, pn, qty: Math.round(qty), ts: parsed.iso });
      if (!minTs || parsed.iso < minTs) minTs = parsed.iso;
      if (!maxTs || parsed.iso > maxTs) maxTs = parsed.iso;
    }
    report.detectedFields = { pn: detectedPnField, qty: detectedQtyField, date: detectedDateField, order: detectedOrderField, status: detectedStatusField };
    report.skipped = skipped;
    report.distinctSales = salesByKey.size;
    report.duplicateLineKeys = duplicateLineKeys;
    report.salesFrom = minTs ? minTs.slice(0, 10) : null;
    report.salesTo = maxTs ? maxTs.slice(0, 10) : null;
    log(`Parsed ${entries.length} entries → ${salesByKey.size} distinct (orderNbr, pn) sales, ${report.salesFrom} to ${report.salesTo}`);

    if (!detectedPnField || !detectedQtyField || !detectedDateField || !detectedOrderField) {
      return await bail(`critical GI field(s) missing — pn:${detectedPnField} qty:${detectedQtyField} date:${detectedDateField} order:${detectedOrderField}`);
    }
    if (salesByKey.size === 0) return await bail("no usable sales lines after filters — usage and rates left as they were");

    // ── 4. Reference data ───────────────────────────────────────────
    await stage("load reference data");
    const pageAll = async (table, columns, orderCol, onRow, fatal) => {
      const PAGE = 1000;
      let from = 0;
      while (true) {
        const { data, error } = await supa.from(table).select(columns).order(orderCol, { ascending: true }).range(from, from + PAGE - 1);
        if (error) {
          if (fatal) return { error };
          log(`WARNING: ${table} fetch failed (non-fatal)`, error.message);
          return { error: null, partial: true };
        }
        if (!data || data.length === 0) break;
        for (const row of data) onRow(row);
        if (data.length < PAGE) break;
        from += PAGE;
      }
      return { error: null };
    };

    const tombstoned = new Set();
    await pageAll("deleted_parts", "id", "id", (row) => { if (row && row.id) tombstoned.add(String(row.id)); }, false);

    const partsMap = new Map();   // pn → data blob (read-only here)
    {
      const r = await pageAll("parts", "pn, data", "pn", (row) => partsMap.set(row.pn, row.data || {}), true);
      if (r.error) return await bail(`parts fetch failed: ${r.error.message}`);
    }
    const bomLinksByParent = new Map();
    {
      const r = await pageAll("bom_links", "id, data", "id", (row) => {
        const d = row.data || {};
        if (!d.parent || !d.child) return;
        if (!bomLinksByParent.has(d.parent)) bomLinksByParent.set(d.parent, []);
        bomLinksByParent.get(d.parent).push({ child: d.child, qty: Number(d.qty) || 0 });
      }, true);
      if (r.error) return await bail(`bom_links fetch failed: ${r.error.message}`);
    }
    const kitBomsMap = new Map();
    {
      const r = await pageAll("kit_boms", "kit_pn, data", "kit_pn", (row) => { if (row.kit_pn && row.data) kitBomsMap.set(row.kit_pn, row.data); }, true);
      if (r.error) return await bail(`kit_boms fetch failed: ${r.error.message}`);
    }
    report.catalogCounts = { parts: partsMap.size, bomLinksParents: bomLinksByParent.size, kitBoms: kitBomsMap.size, tombstones: tombstoned.size };
    if (partsMap.size === 0) return await bail("parts table read back empty — refusing to rebuild against an empty catalog");

    const resolveKitComponents = makeResolver(bomLinksByParent, kitBomsMap);
    const isKit = makeIsKit(partsMap, resolveKitComponents);
    const isSubKit = (pn) => {
      if (!pn) return false;
      if ((partsMap.get(pn) || {}).itemType !== "kit") return false;
      return resolveKitComponents(pn).length > 0;
    };

    // ── 5. Build the new sync-owned set ─────────────────────────────
    await stage("build rows");
    const newRows = new Map();   // id → data
    const built = { directRows: 0, explodedRows: 0, kitSales: 0, directTombstone: 0, directNotInCatalog: 0, leafTombstone: 0, leafNotInCatalog: 0, kitNoBom: 0 };
    for (const sale of salesByKey.values()) {
      if (tombstoned.has(sale.pn)) {
        built.directTombstone++;
      } else if (!partsMap.has(sale.pn)) {
        built.directNotInCatalog++;
      } else {
        newRows.set(`${SYNC_ID_PREFIX}so_${sale.orderNbr}_${sale.pn}`, {
          ts: sale.ts, pn: sale.pn, qty: sale.qty,
          buildLine: "service",
          reason: "Sales order shipment - Acumatica sync",
          user: "acumatica-sync",
          sourceKey: `acumatica-so-${sale.orderNbr}-${sale.pn}`,
        });
        built.directRows++;
      }
      if (!isKit(sale.pn)) continue;
      built.kitSales++;
      const leafTotals = explodeToLeaves(sale.pn, sale.qty, isSubKit, resolveKitComponents);
      if (leafTotals.size === 0) { built.kitNoBom++; continue; }
      for (const [leafPn, totalQty] of leafTotals.entries()) {
        if (tombstoned.has(leafPn)) { built.leafTombstone++; continue; }
        if (!partsMap.has(leafPn)) { built.leafNotInCatalog++; continue; }
        const roundedQty = Math.round(totalQty);
        if (roundedQty <= 0) continue;
        newRows.set(`${SYNC_ID_PREFIX}so-kit_${sale.orderNbr}_${sale.pn}_${leafPn}`, {
          ts: sale.ts, pn: leafPn, qty: roundedQty,
          buildLine: "kit-explosion",
          reason: `From kit ${sale.pn}`,
          user: "acumatica-sync",
          sourceKey: `kit-explosion-acumatica-so-${sale.orderNbr}-${sale.pn}-${leafPn}`,
        });
        built.explodedRows++;
      }
    }
    report.built = built;
    report.newSyncRows = newRows.size;
    log(`Row build: ${built.directRows} direct + ${built.explodedRows} exploded (from ${built.kitSales} kit sales) = ${newRows.size}`);
    if (newRows.size === 0) return await bail("empty write set after tombstone / catalog filters — existing usage rows and rates left as they were");

    // ── 6. Read the usage table once: existing sync rows + everything
    //       else (for the rate math). Nothing here is modified. ───────
    await stage("read usage");
    const existingSync = new Map();   // id → data
    const otherUnitsBySvcPn = new Map();   // in-window units from NON-sync rows, service pns only
    const windowCutoffMs = now.getTime() - DEMAND_WINDOW_DAYS * 86400000;
    let usageScanned = 0, otherRows = 0;
    const addUnits = (map, d) => {
      const pn = d && d.pn;
      if (!pn) return;
      if (!_isService(partsMap.get(pn))) return;
      const tsMs = new Date(d.ts).getTime();
      if (!isFinite(tsMs) || tsMs <= windowCutoffMs) return;   // strict, as computeDemand
      const qty = Number(d.qty) || 0;
      if (qty <= 0) return;
      map.set(pn, (map.get(pn) || 0) + qty);
    };
    {
      const r = await pageAll("usage", "id, data", "id", (row) => {
        usageScanned++;
        const id = String(row.id);
        if (id.startsWith(SYNC_ID_PREFIX)) { existingSync.set(id, row.data || {}); return; }
        otherRows++;
        addUnits(otherUnitsBySvcPn, row.data || {});
      }, true);
      if (r.error) return await bail(`usage read failed: ${r.error.message}`);
    }
    report.usageRowsScanned = usageScanned;
    report.existingSyncRows = existingSync.size;
    report.otherUsageRows = otherRows;

    // ── 7. Diff + the 80% guard ─────────────────────────────────────
    const FIELDS = ["ts", "pn", "qty", "buildLine", "reason", "user", "sourceKey"];
    const same = (a, b) => FIELDS.every(f => String(a[f]) === String(b[f]));
    const toWrite = [];
    let unchanged = 0, added = 0, changed = 0;
    for (const [id, data] of newRows) {
      const ex = existingSync.get(id);
      if (!ex) { toWrite.push({ id, data }); added++; }
      else if (!same(ex, data)) { toWrite.push({ id, data }); changed++; }
      else unchanged++;
    }
    const toDelete = [];
    for (const id of existingSync.keys()) if (!newRows.has(id)) toDelete.push(id);
    report.plan = { add: added, update: changed, unchanged, delete: toDelete.length, resultingSyncRows: newRows.size };
    report.keepRatio = existingSync.size ? Math.round((newRows.size / existingSync.size) * 1000) / 1000 : null;
    log(`Plan: +${added} new, ${changed} changed, ${unchanged} unchanged, -${toDelete.length} stale (existing ${existingSync.size} → ${newRows.size})`);
    if (existingSync.size > 0 && newRows.size < MIN_KEEP_RATIO * existingSync.size) {
      report.shrinkBlocked = !force;
      if (!force) {
        return await bail(`new feed has ${newRows.size} sync rows, under ${Math.round(MIN_KEEP_RATIO * 100)}% of the ${existingSync.size} already stored — nothing written (run with ?force=1 if the drop is real)`);
      }
      log(`80% guard overridden by force (${newRows.size} vs ${existingSync.size})`);
    }

    // ── 8. Safe rebuild: upsert first, then delete only stale
    //       sync-owned ids. ─────────────────────────────────────────
    let upserted = 0, deleted = 0;
    if (!dry) {
      await stage("upsert usage");
      const BATCH = 500;
      for (let i = 0; i < toWrite.length; i += BATCH) {
        if (timeLeft() < STAGE_MARGIN_MS) return await bail(`ran out of time upserting usage (${upserted}/${toWrite.length} written; no deletes done)`, { upserted });
        const batch = toWrite.slice(i, i + BATCH);
        const { error } = await supa.from("usage").upsert(batch);
        if (error) return await bail(`usage upsert failed at row ${i}: ${error.message} (${upserted}/${toWrite.length} written; no deletes done)`, { upserted });
        upserted += batch.length;
      }
      await stage("delete stale usage");
      _assertSyncOwned(toDelete);
      const DEL = 50;
      for (let i = 0; i < toDelete.length; i += DEL) {
        if (timeLeft() < STAGE_MARGIN_MS) return await bail(`ran out of time deleting stale usage rows (${deleted}/${toDelete.length} removed)`, { upserted, deleted });
        const chunk = _assertSyncOwned(toDelete.slice(i, i + DEL));
        const { error } = await supa.from("usage").delete().in("id", chunk);
        if (error) return await bail(`stale usage delete failed at ${i}: ${error.message} (${deleted}/${toDelete.length} removed)`, { upserted, deleted });
        deleted += chunk.length;
      }
      report.rebuildComplete = true;
    }
    report.upserted = upserted;
    report.deleted = deleted;

    // ── 9. Service-part daily rates ─────────────────────────────────
    //   units = non-sync rows (read above, untouched) + the new sync
    //   set — exactly what the table holds once the rebuild is complete,
    //   so a dry run reports the same rates a real run will write.
    await stage("compute rates");
    const unitsBySvcPn = new Map(otherUnitsBySvcPn);
    for (const data of newRows.values()) addUnits(unitsBySvcPn, data);
    const changes = [];   // { pn, oldDaily, newDaily, units }
    const rates = { considered: 0, unchanged: 0, toChange: 0, zeroed: 0, newlyRated: 0, refreshed: 0, tombstoneSkipped: 0 };
    for (const [pn, existing] of partsMap.entries()) {
      if (!_isService(existing)) continue;          // ★ THE GATE ★
      if (tombstoned.has(pn)) { rates.tombstoneSkipped++; continue; }
      rates.considered++;
      const units = unitsBySvcPn.get(pn) || 0;
      const newDaily = Math.round((units / DEMAND_WINDOW_DAYS) * 1000) / 1000;
      const oldDaily = Number(existing.daily) || 0;
      if (newDaily === oldDaily) { rates.unchanged++; continue; }
      changes.push({ pn, oldDaily, newDaily, units });
      rates.toChange++;
      if (newDaily === 0) rates.zeroed++;
      else if (oldDaily === 0) rates.newlyRated++;
      else rates.refreshed++;
    }
    report.rates = rates;
    report.rateFormula = `round(units in last ${DEMAND_WINDOW_DAYS} calendar days / ${DEMAND_WINDOW_DAYS}, 3)`;
    report.samples = samplePns.map(pn => {
      const p = partsMap.get(pn);
      const units = unitsBySvcPn.get(pn) || 0;
      return {
        pn, inCatalog: !!p, itemType: p ? (p.itemType || null) : null,
        currentDaily: p ? (Number(p.daily) || 0) : null,
        units180: units,
        newDaily: Math.round((units / DEMAND_WINDOW_DAYS) * 1000) / 1000,
        wouldWrite: !!p && _isService(p),
      };
    });
    report.biggestChanges = changes.slice().sort((a, b) => Math.abs(b.newDaily - b.oldDaily) - Math.abs(a.newDaily - a.oldDaily)).slice(0, 15);
    log(`Service daily: ${rates.considered} considered — ${rates.toChange} to change (${rates.refreshed} refreshed, ${rates.newlyRated} newly rated, ${rates.zeroed} zeroed), ${rates.unchanged} unchanged`);

    let dailyWritten = 0, dailySkippedFresh = 0, dailyFailed = 0, dailyRetried = 0;
    if (!dry) {
      // Reached only with rebuildComplete === true (every earlier
      // failure returned through bail()).
      await stage("write rates");
      const writeOne = async (c, fresh) => {
        for (let attempt = 0; attempt < 4; attempt++) {
          if (!fresh) {
            const { data, error } = await supa.from("parts").select("pn, data, updated_at").eq("pn", c.pn).limit(1);
            if (error || !data || !data.length) return "failed";
            fresh = data[0];
          }
          const d = fresh.data || {};
          if (!_isService(d)) return "skipped";                       // gate, on the FRESH row
          if ((Number(d.daily) || 0) === c.newDaily) return "skipped";
          // Only `daily` differs from the row as it is RIGHT NOW, and the
          // update only lands if the row has not changed since this read.
          let q = supa.from("parts").update({ data: { ...d, daily: c.newDaily } }).eq("pn", c.pn);
          q = fresh.updated_at == null ? q.is("updated_at", null) : q.eq("updated_at", fresh.updated_at);
          const { data: hit, error } = await q.select("pn");
          if (error) return "failed";
          if (Array.isArray(hit) && hit.length > 0) return "written";
          dailyRetried++;
          fresh = null;   // someone else wrote the row in between: re-read, retry
        }
        return "failed";
      };
      const CH = 100;
      for (let i = 0; i < changes.length; i += CH) {
        if (timeLeft() < STAGE_MARGIN_MS) return await bail(`ran out of time writing rates (${dailyWritten}/${changes.length} written)`, { dailyWritten });
        const chunk = changes.slice(i, i + CH);
        const { data: freshRows, error } = await supa.from("parts").select("pn, data, updated_at").in("pn", chunk.map(c => c.pn));
        if (error) return await bail(`parts re-read failed before the rate write: ${error.message} (${dailyWritten}/${changes.length} written)`, { dailyWritten });
        const freshByPn = new Map((freshRows || []).map(r => [r.pn, r]));
        for (const c of chunk) {
          const res = await writeOne(c, freshByPn.get(c.pn) || null);
          if (res === "written") dailyWritten++;
          else if (res === "skipped") dailySkippedFresh++;
          else dailyFailed++;
        }
      }
      report.ratesWritten = dailyFailed === 0;
    }
    report.dailyWritten = dailyWritten;
    report.dailySkippedOnFreshRead = dailySkippedFresh;
    report.dailyRetried = dailyRetried;
    report.dailyFailed = dailyFailed;
    if (!dry && dailyFailed > 0) return await bail(`${dailyFailed} of ${changes.length} rate writes failed (${dailyWritten} written)`);

    // ── 10. Done ────────────────────────────────────────────────────
    if (dry) {
      report.ok = true;
      finish();
      report.stage = "done (dry run — nothing written)";
      await writeDryAudit();
      return report;
    }

    await stage("finish");
    {
      const tables = [];
      if (upserted > 0 || deleted > 0) tables.push("usage");
      if (dailyWritten > 0) tables.push("parts");
      if (tables.length > 0) await sendBroadcast({ supabaseUrl: env.supabaseUrl, serviceKey: env.serviceKey, tables, log, fetchImpl: o.fetchImpl });
    }
    report.ok = true;
    finish();
    report.stage = "done";

    // Audit row — same {id, data} shape the other syncs use.
    try {
      const auditId = `audit_acumatica_service_usage_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const { error: auditErr } = await supa.from("audit").upsert([{ id: auditId, data: {
        id: auditId,
        ts: new Date().toISOString(),
        type: "service-usage-sync",
        msg: `Service usage sync: ${newRows.size} sync rows in usage (+${added} new, ${changed} changed, -${deleted} stale, ${unchanged} unchanged) from ${entries.length} GI rows — service daily written on ${dailyWritten}/${rates.considered} in ${report.durationMs}ms`,
        detail: Object.assign({ source: "netlify-background-function" }, report),
      } }]);
      if (auditErr) log(`AUDIT WRITE FAILED (${HB}): ${auditErr.message}${auditErr.code ? " (" + auditErr.code + ")" : ""} — the run completed but left no audit row`);
    } catch (e) {
      log("Audit upsert threw (non-fatal)", (e && e.message) || e);
    }

    // Heartbeat: real, complete runs only. Replaces the dead-man note.
    await _beat(supa, HB, "service usage rates written", log);
    log(`Done in ${report.durationMs}ms`);
    return report;
  } catch (err) {
    const why = (err && err.message) || String(err);
    return await bail(`threw: ${why}`);
  }
}

// ── Hand-off to the background function ────────────────────────────
function siteOrigin(event) {
  const env = process.env.URL;
  if (env && /^https?:\/\//i.test(env)) return env.replace(/\/+$/, "");
  try {
    if (event && event.rawUrl) return new URL(event.rawUrl).origin;
  } catch (_) { /* fall through to the host header */ }
  const h = event && event.headers && (event.headers.host || event.headers.Host);
  return h ? `https://${h}` : null;
}

// The background function only accepts a real run from a caller that
// sends the shared edit token (env FS_EDIT_TOKEN, the same secret
// frame-schedule-write checks) in the x-fs-edit-token header.
async function handOff(event, fetchImpl) {
  const token = process.env.FS_EDIT_TOKEN || "";
  if (!token) return { ok: false, why: "env FS_EDIT_TOKEN is not set, so the background function would refuse the run" };
  const origin = siteOrigin(event);
  if (!origin) return { ok: false, why: "no site URL (env URL, event.rawUrl and host header all missing)" };
  const url = `${origin}/.netlify/functions/${BACKGROUND_FN}`;
  const doFetch = typeof fetchImpl === "function" ? fetchImpl : fetch;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), HANDOFF_TIMEOUT_MS) : null;
  try {
    const resp = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-fs-edit-token": token },
      body: JSON.stringify({ source: HB }),
      signal: ctrl ? ctrl.signal : undefined,
    });
    // A background function answers 202 the moment it is queued. (It
    // answers 202 to a caller with a bad token too; that run refuses
    // inside the function and the tick note above stays in place.)
    if (resp.status === 202) return { ok: true, status: 202, url };
    return { ok: false, why: `HTTP ${resp.status} from ${url} (expected 202)` };
  } catch (err) {
    const aborted = !!(err && err.name === "AbortError");
    return { ok: false, why: aborted ? `no answer from ${url} in ${HANDOFF_TIMEOUT_MS}ms` : `${url} threw: ${(err && err.message) || err}` };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function clientFromEnv() {
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return null;
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
}

function envFromProcess() {
  const e = process.env;
  return {
    baseUrl: e.ACUMATICA_BASE_URL,
    company: e.ACUMATICA_COMPANY || "LIVE",
    giName: e.ACUMATICA_SERVICE_USAGE_GI_NAME || "LM Planner Service Usage",
    username: e.ACUMATICA_USERNAME,
    password: e.ACUMATICA_PASSWORD,
    supabaseUrl: e.SUPABASE_URL,
    serviceKey: e.SUPABASE_SERVICE_KEY,
  };
}

// The scheduled door: start the background run and return. It never
// runs the sync inline — the work does not fit in a scheduled
// function's 30 s, and a run cut short is exactly what this file exists
// to prevent. A failed hand-off is reported on the Settings card.
exports.handler = _guard(HB, async (event) => {
  const log = (msg, data) => console.log(`[acumatica-service-usage-sync] ${msg}`, data || "");
  const supa = clientFromEnv();
  const tickIso = new Date().toISOString();
  // Proof the cron fired, visible without Netlify's logs. The background
  // run overwrites this within seconds of starting.
  await _fail(supa, HB, `scheduled tick fired ${tickIso}; background run not started yet (if this note is still here, the hand-off did not land)`, log);
  const handed = await handOff(event);
  if (handed.ok) {
    log(`handed off to ${BACKGROUND_FN} (202)`);
    return { statusCode: 200, body: JSON.stringify({ handedOff: true, to: BACKGROUND_FN }) };
  }
  log(`hand-off FAILED: ${handed.why}`);
  await _fail(supa, HB, `scheduled tick fired ${tickIso} but the hand-off to ${BACKGROUND_FN} failed: ${handed.why}`, log);
  return { statusCode: 200, body: JSON.stringify({ handedOff: false, why: handed.why }) };
});

exports._runServiceUsageSync = runServiceUsageSync;
exports._handOff = handOff;
exports._clientFromEnv = clientFromEnv;
exports._envFromProcess = envFromProcess;
exports._internals = { pullCutoff, dateFilterClause, detectDateProperty, explodeToLeaves, makeResolver, parseFeedDate, _assertSyncOwned, SYNC_ID_PREFIX, PULL_MONTHS, MIN_KEEP_RATIO };
